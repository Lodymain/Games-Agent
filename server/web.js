import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import net from "node:net";
import { parse } from "node-html-parser";
import { estimateTokens } from "./token-budget.js";
import {
  buildFormSubmission,
  compactWebPage,
  findWebForm,
  getWebForms,
  getWebLinkEntries,
  hasPasswordInput,
  isSensitiveWebParameter,
  normalizeMaxTokens,
  normalizeWebText,
} from "./web-content.js";

const DEFAULT_TIMEOUT_MS = 10000;
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const SESSION_TTL_MS = 30 * 60 * 1000;
const PASSWORD_ENV_PATTERN = /^VOICEFORGE_WEB_PASSWORD(?:_[A-Z0-9_]+)?$/;
const sessions = new Map();

function webError(message, code = "WEB_ERROR", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function normalizeUrl(value, label = "url") {
  if (value === undefined || value === null || String(value).trim() === "") {
    throw webError(`${label} is required.`);
  }
  let target;
  try {
    target = value instanceof URL ? new URL(value.href) : new URL(String(value));
  } catch {
    throw webError(`${label} must be a valid HTTP(S) URL.`);
  }
  if (!["http:", "https:"].includes(target.protocol)) {
    throw webError(`${label} must use HTTP or HTTPS.`);
  }
  if (target.username || target.password) {
    throw webError(`${label} must not contain embedded credentials.`);
  }
  target.hash = "";
  return target;
}

function isPrivateIpv4(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

function isPrivateIp(address) {
  let ip = String(address).toLowerCase().split("%")[0].replace(/^\[|\]$/g, "");
  if (ip.startsWith("::ffff:")) return isPrivateIp(ip.slice(7));
  if (ip.startsWith("::") && ip.includes(".")) return isPrivateIp(ip.slice(ip.lastIndexOf(":") + 1));
  if (net.isIP(ip) === 4) return isPrivateIpv4(ip);
  if (net.isIP(ip) !== 6) return true;
  const parts = ip.split(":");
  const numbers = parts.map((part) => part === "" ? 0 : Number.parseInt(part, 16));
  const last = numbers.at(-1);
  if ((last === 0 || last === 1) && numbers.slice(0, -1).every((part) => part === 0)) return true;
  const first = numbers[0] || 0;
  return (
    (first & 0xfe00) === 0xfc00 || // unique local addresses
    (first & 0xffc0) === 0xfe80 || // link-local addresses
    (first & 0xff00) === 0xff00 // multicast
  );
}

async function assertUrlAllowed(target, allowPrivateNetwork) {
  if (allowPrivateNetwork) return;
  const hostname = target.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw webError("Local and private network addresses require explicit allowPrivateNetwork=true.", "WEB_NETWORK_BLOCKED", 403);
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw webError("Local and private network addresses require explicit allowPrivateNetwork=true.", "WEB_NETWORK_BLOCKED", 403);
    }
    return;
  }

  let addresses;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw webError("The web host could not be resolved.", "WEB_DNS_FAILED", 502);
  }
  if (addresses.some(({ address }) => isPrivateIp(address))) {
    throw webError("The web host resolves to a private network address; explicit authorization is required.", "WEB_NETWORK_BLOCKED", 403);
  }
}

function pruneSessions() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.lastUsedAt > SESSION_TTL_MS) sessions.delete(id);
  }
}

function createSession(args = {}) {
  pruneSessions();
  const session = {
    id: randomUUID(),
    cookies: new Map(),
    page: null,
    allowPrivateNetwork: args.allowPrivateNetwork === true,
    lastUsedAt: Date.now(),
  };
  sessions.set(session.id, session);
  return session;
}

function resolveSession(args, { create = false } = {}) {
  let session;
  if (args.sessionId !== undefined) {
    if (typeof args.sessionId !== "string" || !args.sessionId) {
      throw webError("sessionId must be a non-empty string.");
    }
    session = sessions.get(args.sessionId);
    if (!session) throw webError("The web session was not found or has expired.", "WEB_SESSION_NOT_FOUND", 404);
  } else if (create) {
    session = createSession(args);
  } else {
    throw webError("A sessionId is required, or provide url to create a one-shot session.");
  }
  if (args.allowPrivateNetwork === true) session.allowPrivateNetwork = true;
  session.lastUsedAt = Date.now();
  return session;
}

function discardSession(session) {
  sessions.delete(session.id);
}

function responseCookies(headers) {
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const value = headers.get("set-cookie");
  return value ? [value] : [];
}

function defaultCookiePath(url) {
  const lastSlash = url.pathname.lastIndexOf("/");
  return lastSlash <= 0 ? "/" : url.pathname.slice(0, lastSlash + 1);
}

function storeCookies(session, headers, url) {
  const requestHost = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  for (const header of responseCookies(headers)) {
    const parts = header.split(";");
    const pair = parts.shift() || "";
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    const attributes = {};
    for (const part of parts) {
      const [key, ...rest] = part.split("=");
      attributes[key.trim().toLowerCase()] = rest.join("=").trim();
    }
    const domain = String(attributes.domain || requestHost).toLowerCase().replace(/^\./, "");
    if (requestHost !== domain && !requestHost.endsWith(`.${domain}`)) continue;
    const path = attributes.path || defaultCookiePath(url);
    const key = `${name}|${domain}|${path}`;
    const maxAge = Number(attributes["max-age"]);
    const expires = attributes.expires ? Date.parse(attributes.expires) : NaN;
    if (maxAge === 0 || (Number.isFinite(expires) && expires <= Date.now())) {
      session.cookies.delete(key);
      continue;
    }
    session.cookies.set(key, {
      name,
      value,
      domain,
      path,
      secure: "secure" in attributes,
      expires: Number.isFinite(maxAge) ? Date.now() + maxAge * 1000 : Number.isFinite(expires) ? expires : null,
    });
  }
}

function cookieHeader(session, url) {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const now = Date.now();
  const cookies = [];
  for (const [key, cookie] of session.cookies) {
    if (cookie.expires !== null && cookie.expires <= now) {
      session.cookies.delete(key);
      continue;
    }
    if (cookie.secure && url.protocol !== "https:") continue;
    if (host !== cookie.domain && !host.endsWith(`.${cookie.domain}`)) continue;
    if (!url.pathname.startsWith(cookie.path)) continue;
    cookies.push(cookie);
  }
  cookies.sort((a, b) => b.path.length - a.path.length);
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

async function readLimitedBody(response) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    throw webError("The web response exceeds the 2 MB safety limit.", "WEB_RESPONSE_TOO_LARGE", 413);
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > MAX_RESPONSE_BYTES) {
      throw webError("The web response exceeds the 2 MB safety limit.", "WEB_RESPONSE_TOO_LARGE", 413);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function decodeBody(buffer, contentType) {
  const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1] || "utf-8";
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return new TextDecoder("utf-8").decode(buffer);
  }
}

async function fetchPage(session, target, options = {}) {
  let currentUrl = normalizeUrl(target);
  let method = options.method || "GET";
  let body = options.body;
  let redirects = 0;

  while (true) {
    if (options.requireHttps === true && currentUrl.protocol !== "https:" && !session.allowPrivateNetwork) {
      throw webError("Form submissions require HTTPS unless allowPrivateNetwork=true is used for a local test.", "WEB_HTTPS_REQUIRED", 403);
    }
    await assertUrlAllowed(currentUrl, session.allowPrivateNetwork);
    const headers = {
      accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
      "user-agent": "VoiceForge-Web/1.0",
    };
    const cookie = cookieHeader(session, currentUrl);
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers["content-type"] = "application/x-www-form-urlencoded";

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    timeout.unref?.();
    let response;
    try {
      response = await fetch(currentUrl, {
        method,
        headers,
        body: method === "GET" ? undefined : body,
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      throw webError("The web request failed or timed out.", "WEB_FETCH_FAILED", 502);
    } finally {
      clearTimeout(timeout);
    }

    storeCookies(session, response.headers, currentUrl);
    const location = response.headers.get("location");
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      if (redirects >= MAX_REDIRECTS) {
        if (response.body) await response.body.cancel().catch(() => {});
        throw webError("Too many web redirects.", "WEB_REDIRECT_LIMIT", 502);
      }
      let nextUrl;
      try {
        nextUrl = normalizeUrl(new URL(location, currentUrl), "redirect URL");
      } catch {
        if (response.body) await response.body.cancel().catch(() => {});
        throw webError("The web redirect was invalid.", "WEB_REDIRECT_INVALID", 502);
      }
      if (method !== "GET" && nextUrl.origin !== currentUrl.origin && options.allowCrossOrigin !== true) {
        if (response.body) await response.body.cancel().catch(() => {});
        throw webError("Cross-origin redirects for form submissions are disabled.", "WEB_CROSS_ORIGIN", 403);
      }
      if (response.body) await response.body.cancel().catch(() => {});
      redirects += 1;
      currentUrl = nextUrl;
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      continue;
    }

    const contentType = response.headers.get("content-type") || "";
    const buffer = await readLimitedBody(response);
    const isHtml = !contentType || /html|xml/i.test(contentType);
    const isText = /text\/|application\/json/i.test(contentType);
    const rawText = isHtml || isText ? decodeBody(buffer, contentType) : "";
    let document;
    try {
      document = isHtml || isText ? parse(rawText) : parse("");
    } catch {
      throw webError("The web response could not be parsed.", "WEB_PARSE_FAILED", 502);
    }
    const page = {
      url: currentUrl,
      status: response.status,
      contentType,
      document,
      isHtml,
      rawCharacters: isHtml || isText ? rawText.length : buffer.length,
      rawTokens: isHtml || isText ? estimateTokens(rawText) : 0,
    };
    session.page = page;
    session.lastUsedAt = Date.now();
    return page;
  }
}

function requirePage(session) {
  if (!session.page) throw webError("Navigate to a page before using this tool.", "WEB_PAGE_REQUIRED");
  return session.page;
}

function redactSecrets(value, secrets) {
  if (typeof value === "string") {
    let result = value;
    for (const secret of secrets) {
      if (!secret) continue;
      result = result.split(secret).join("[redacted]");
      const encoded = encodeURIComponent(secret);
      if (encoded !== secret) result = result.split(encoded).join("[redacted]");
    }
    return result;
  }
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, secrets));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactSecrets(item, secrets)]));
  }
  return value;
}

function pageResult(session, args, extra = {}, includeSession = true, secrets = []) {
  const querySecrets = session.page?.url
    ? [...session.page.url.searchParams.entries()]
        .filter(([key]) => isSensitiveWebParameter(key))
        .map(([, value]) => value)
    : [];
  return redactSecrets({
    ...(includeSession ? { sessionId: session.id } : {}),
    ...compactWebPage(session.page, args),
    ...extra,
  }, [...querySecrets, ...secrets]);
}

async function navigateIfRequested(session, args) {
  if (args.url !== undefined) await fetchPage(session, normalizeUrl(args.url));
  else requirePage(session);
}

function formNames(form) {
  return new Set(form.controls.map((control) => control.getAttribute("name")?.trim()).filter(Boolean));
}

function assertFormOrigin(session, submission, args) {
  if (submission.url.origin !== session.page.url.origin && args.allowCrossOrigin !== true) {
    throw webError("Cross-origin form actions are disabled; set allowCrossOrigin=true only for an authorized site.", "WEB_CROSS_ORIGIN", 403);
  }
}

async function submitForm(session, form, overrides, args) {
  const submission = buildFormSubmission(form, overrides);
  assertFormOrigin(session, submission, args);
  if (submission.url.protocol !== "https:" && !session.allowPrivateNetwork) {
    throw webError("Form submissions require HTTPS unless allowPrivateNetwork=true is used for a local test.", "WEB_HTTPS_REQUIRED", 403);
  }
  await fetchPage(session, submission.url, {
    method: submission.method,
    body: submission.body,
    allowCrossOrigin: args.allowCrossOrigin === true,
    requireHttps: true,
  });
  return submission;
}

async function navigateTool(args) {
  const createsSession = args.sessionId === undefined;
  const session = resolveSession(args, { create: createsSession });
  try {
    await fetchPage(session, normalizeUrl(args.url));
    return pageResult(session, args);
  } catch (error) {
    if (createsSession) discardSession(session);
    throw error;
  }
}

async function extractTool(args) {
  const temporary = args.sessionId === undefined && args.url !== undefined;
  const session = resolveSession(args, { create: temporary });
  try {
    await navigateIfRequested(session, args);
    return pageResult(session, args, {}, !temporary);
  } finally {
    if (temporary) discardSession(session);
  }
}

async function clickTool(args) {
  const session = resolveSession(args);
  const page = requirePage(session);
  const entries = getWebLinkEntries(page.document, page.url);
  let entry;
  if (args.linkIndex !== undefined) {
    if (!Number.isInteger(args.linkIndex) || args.linkIndex < 0) throw webError("linkIndex must be a non-negative integer.");
    entry = entries[args.linkIndex];
  } else if (args.href !== undefined) {
    entry = entries.find((candidate) => candidate.url === args.href || candidate.element.getAttribute("href") === args.href);
  } else if (args.text !== undefined) {
    const wanted = normalizeWebText(args.text).toLocaleLowerCase();
    entry = entries.find((candidate) => normalizeWebText(candidate.text).toLocaleLowerCase() === wanted);
  }
  if (!entry) throw webError("The requested link was not found on the current page.", "WEB_LINK_NOT_FOUND", 404);
  await fetchPage(session, normalizeUrl(entry.url));
  return pageResult(session, args);
}

async function submitTool(args) {
  if (args.authorized !== true) throw webError("authorized=true is required before submitting a form.", "WEB_AUTHORIZATION_REQUIRED", 403);
  const fields = args.fields || {};
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw webError("fields must be an object.");
  if (Object.keys(fields).some((name) => /password|passwd|pwd|secret|token|api[_-]?key/i.test(name))) {
    throw webError("Sensitive fields must use web.login with passwordEnv; do not place passwords or tokens in form fields.", "WEB_SENSITIVE_FIELD", 403);
  }

  const temporary = args.sessionId === undefined && args.url !== undefined;
  const session = resolveSession(args, { create: temporary });
  try {
    await navigateIfRequested(session, args);
    const form = findWebForm(getWebForms(session.page.document, session.page.url), args.formIndex ?? 0);
    const submission = await submitForm(session, form, fields, args);
    return pageResult(session, args, {
      submission: { formIndex: form.index, method: submission.method, status: session.page.status },
    }, !temporary, Object.values(fields).map(String));
  } finally {
    if (temporary) discardSession(session);
  }
}

async function loginTool(args) {
  if (args.authorized !== true) throw webError("authorized=true is required before logging in.", "WEB_AUTHORIZATION_REQUIRED", 403);
  if (typeof args.passwordEnv !== "string" || !PASSWORD_ENV_PATTERN.test(args.passwordEnv)) {
    throw webError("passwordEnv must name a dedicated VOICEFORGE_WEB_PASSWORD environment variable.");
  }
  const username = args.username ?? args.email;
  const password = process.env[args.passwordEnv];
  if (typeof username !== "string" || !username.trim()) throw webError("username or email is required.");
  if (typeof password !== "string" || !password) throw webError(`Environment variable ${args.passwordEnv} is not set or empty.`);

  const temporary = args.sessionId === undefined && args.url !== undefined;
  const session = resolveSession(args, { create: temporary });
  try {
    await navigateIfRequested(session, args);
    const form = findWebForm(getWebForms(session.page.document, session.page.url), args.formIndex ?? 0);
    if (form.method !== "POST") throw webError("Login forms must use POST so passwords are not placed in URLs.", "WEB_LOGIN_METHOD", 403);
    const names = formNames(form);
    const usernameField = args.usernameField || ["username", "email", "login"].find((name) => names.has(name));
    const passwordField = args.passwordField || ["password", "passwd", "pwd"].find((name) => names.has(name));
    if (!usernameField || !names.has(usernameField)) throw webError("The username field was not found; set usernameField explicitly.");
    if (!passwordField || !names.has(passwordField)) throw webError("The password field was not found; set passwordField explicitly.");

    await submitForm(session, form, { [usernameField]: username, [passwordField]: password }, args);
    if (args.followupUrl !== undefined) {
      const followupUrl = normalizeUrl(args.followupUrl, "followupUrl");
      if (session.page.url.href !== followupUrl.href) await fetchPage(session, followupUrl);
    }
    const verification = hasPasswordInput(session.page.document) ? "review-required" : "no-password-form-detected";
    return pageResult(session, args, {
      login: { submitted: true, authenticated: null, verification },
    }, !temporary, [password]);
  } finally {
    if (temporary) discardSession(session);
  }
}

async function closeTool(args) {
  const session = resolveSession(args);
  discardSession(session);
  return { sessionId: session.id, closed: true };
}

export async function executeWebTool(name, arguments_ = {}) {
  const args = arguments_ && typeof arguments_ === "object" && !Array.isArray(arguments_) ? arguments_ : {};
  if (name !== "web.close") normalizeMaxTokens(args.maxTokens);
  switch (name) {
    case "web.navigate": return navigateTool(args);
    case "web.extract": return extractTool(args);
    case "web.click": return clickTool(args);
    case "web.submit": return submitTool(args);
    case "web.login": return loginTool(args);
    case "web.close": return closeTool(args);
    default: throw webError(`Unknown web tool: ${name}`);
  }
}

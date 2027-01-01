import { estimateTokens } from "./token-budget.js";

const SKIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "head",
  "iframe",
  "object",
  "embed",
  "canvas",
  "svg",
  "input",
  "button",
  "select",
  "textarea",
]);

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tr",
  "ul",
]);

export function normalizeWebText(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\r/g, "")
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isHidden(element) {
  if (element.hasAttribute("hidden")) return true;
  if (String(element.getAttribute("aria-hidden") || "").toLowerCase() === "true") return true;
  return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(element.getAttribute("style") || "");
}

function walkText(node) {
  if (node.nodeType === 3) return node.textContent || "";
  if (node.nodeType !== 1 && node.nodeType !== 9) return "";

  const tag = String(node.tagName || "").toLowerCase();
  if (SKIP_TAGS.has(tag) || (tag && isHidden(node))) return "";
  if (tag === "br") return "\n";

  const content = (node.childNodes || []).map(walkText).join("");
  return BLOCK_TAGS.has(tag) ? `\n${content}\n` : content;
}

export function extractWebText(document) {
  return normalizeWebText(walkText(document));
}

export function getWebTitle(document) {
  return normalizeWebText(document.querySelector("title")?.textContent || "").slice(0, 200);
}

export function isSensitiveWebParameter(name) {
  return /token|secret|password|passwd|pwd|api[_-]?key|session|code/i.test(name);
}

export function publicWebUrl(value) {
  const target = new URL(value.href || value);
  for (const key of target.searchParams.keys()) {
    if (isSensitiveWebParameter(key)) {
      target.searchParams.set(key, "[redacted]");
    }
  }
  target.hash = "";
  return target.href;
}

function resolveHttpUrl(value, baseUrl) {
  try {
    const target = new URL(value, baseUrl);
    return ["http:", "https:"].includes(target.protocol) ? target : null;
  } catch {
    return null;
  }
}

export function getWebLinkEntries(document, pageUrl) {
  const entries = [];
  const seen = new Set();
  for (const anchor of document.querySelectorAll("a[href]")) {
    const href = anchor.getAttribute("href")?.trim();
    if (!href) continue;
    const target = resolveHttpUrl(href, pageUrl);
    if (!target || seen.has(target.href)) continue;
    seen.add(target.href);
    entries.push({
      text: normalizeWebText(anchor.textContent).slice(0, 180) || target.pathname || target.href,
      url: target.href,
      element: anchor,
    });
    if (entries.length >= 100) break;
  }
  return entries;
}

export function getWebLinks(document, pageUrl, limit = 24) {
  return getWebLinkEntries(document, pageUrl)
    .slice(0, limit)
    .map(({ text, url }) => ({ text, href: publicWebUrl(url) }));
}

function controlName(control) {
  return control.getAttribute("name")?.trim() || "";
}

function controlType(control) {
  const tag = String(control.tagName || "").toLowerCase();
  if (tag !== "input") return tag;
  return String(control.getAttribute("type") || "text").trim().toLowerCase();
}

function controlRequired(control) {
  return control.hasAttribute("required");
}

export function getWebForms(document, pageUrl) {
  return document.querySelectorAll("form").map((element, index) => {
    const actionValue = element.getAttribute("action")?.trim();
    const action = actionValue ? resolveHttpUrl(actionValue, pageUrl) : new URL(pageUrl);
    const method = String(element.getAttribute("method") || "get").trim().toUpperCase();
    const controls = element.querySelectorAll("input, textarea, select, button");
    return {
      index,
      element,
      action,
      method,
      enctype: String(element.getAttribute("enctype") || "application/x-www-form-urlencoded").toLowerCase(),
      controls,
    };
  });
}

export function publicFormMetadata(form) {
  return {
    index: form.index,
    action: form.action ? publicWebUrl(form.action) : "",
    method: form.method,
    fields: form.controls
      .map((control) => ({
        name: controlName(control),
        type: controlType(control),
        required: controlRequired(control),
      }))
      .filter((field) => field.name)
      .slice(0, 40),
  };
}

export function findWebForm(forms, index = 0) {
  if (!Number.isInteger(index) || index < 0) throw new Error("formIndex must be a non-negative integer.");
  const form = forms[index];
  if (!form) throw new Error(`Form ${index} was not found on the current page.`);
  return form;
}

function readControlValue(control) {
  if (control.hasAttribute("disabled")) return undefined;
  const tag = String(control.tagName || "").toLowerCase();
  const type = controlType(control);

  if (tag === "textarea") return control.textContent || "";
  if (tag === "select") {
    const selected = control.querySelector("option[selected]") || control.querySelector("option");
    if (!selected) return "";
    return selected.getAttribute("value") ?? selected.textContent ?? "";
  }
  if (tag !== "input") return undefined;
  if (["submit", "button", "reset", "file", "image"].includes(type)) return undefined;
  if (["checkbox", "radio"].includes(type)) {
    return control.hasAttribute("checked") ? control.getAttribute("value") || "on" : undefined;
  }
  if (type === "password") return undefined;
  return control.getAttribute("value") ?? "";
}

function assertOverrideValue(name, value) {
  if (!["string", "number", "boolean"].includes(typeof value)) {
    throw new Error(`Form field ${name} must be a string, number, or boolean.`);
  }
}

export function buildFormSubmission(form, overrides = {}) {
  if (!form.action) throw new Error("The form action is not a valid HTTP(S) URL.");
  if (!["GET", "POST"].includes(form.method)) throw new Error("Only GET and POST forms are supported.");
  if (form.enctype && form.enctype !== "application/x-www-form-urlencoded") {
    throw new Error("Only application/x-www-form-urlencoded forms are supported.");
  }

  const names = new Set(form.controls.map(controlName).filter(Boolean));
  const params = new URLSearchParams();
  for (const control of form.controls) {
    const name = controlName(control);
    if (!name) continue;
    const value = readControlValue(control);
    if (value !== undefined) params.append(name, value);
  }

  for (const [name, value] of Object.entries(overrides)) {
    if (!names.has(name)) throw new Error(`Form field ${name} was not found.`);
    assertOverrideValue(name, value);
    params.delete(name);
    params.append(name, String(value));
  }

  if (form.method === "GET") {
    if (Object.keys(overrides).some((name) => /password|passwd|pwd|secret|token/i.test(name))) {
      throw new Error("Sensitive fields must use a POST form; credentials are not allowed in GET URLs.");
    }
    const target = new URL(form.action);
    target.search = params.toString();
    return { url: target, method: "GET", body: undefined };
  }

  return { url: new URL(form.action), method: "POST", body: params.toString() };
}

export function hasPasswordInput(document) {
  return document.querySelectorAll("input[type='password']").length > 0;
}

export function normalizeMaxTokens(value) {
  const maxTokens = Number(value ?? 1200);
  if (!Number.isInteger(maxTokens) || maxTokens < 100 || maxTokens > 8000) {
    throw new Error("maxTokens must be an integer from 100 to 8000.");
  }
  return maxTokens;
}

export function truncateTextByTokens(text, maxTokens) {
  const budget = Math.max(20, Number(maxTokens) || 1200);
  if (estimateTokens(text) <= budget) return { text, truncated: false };

  // Character estimates are deliberately conservative; trim at a word boundary
  // and then verify the estimate instead of silently cutting through a word.
  let end = Math.max(1, budget * 4 - 1);
  const whitespace = text.lastIndexOf(" ", end);
  if (whitespace > end * 0.55) end = whitespace;
  let candidate = `${text.slice(0, end).trimEnd()}…`;
  while (candidate.length > 1 && estimateTokens(candidate) > budget) {
    end -= 1;
    const nextWhitespace = text.lastIndexOf(" ", end);
    if (nextWhitespace > end * 0.55) end = nextWhitespace;
    candidate = `${text.slice(0, end).trimEnd()}…`;
  }
  return { text: candidate, truncated: true };
}

export function compactWebPage(page, options = {}) {
  const maxTokens = normalizeMaxTokens(options.maxTokens);
  const includeLinks = options.includeLinks !== false;
  const includeForms = options.includeForms !== false;
  const title = getWebTitle(page.document);
  const allLinks = getWebLinkEntries(page.document, page.url);
  const allForms = getWebForms(page.document, page.url);
  const linkLimit = Math.min(24, Math.max(4, Math.floor(maxTokens / 100)));
  const formLimit = Math.min(8, Math.max(1, Math.floor(maxTokens / 300)));
  const links = includeLinks
    ? allLinks.slice(0, linkLimit).map(({ text, url }) => ({ text, href: publicWebUrl(url) }))
    : [];
  const forms = includeForms ? allForms.slice(0, formLimit).map(publicFormMetadata) : [];
  const linksCapped = includeLinks && allLinks.length > links.length;
  const formsCapped = includeForms && allForms.length > forms.length;
  const metadataTokens = estimateTokens(JSON.stringify({ title, links, forms }));
  const textBudget = Math.max(40, maxTokens - Math.min(metadataTokens, Math.floor(maxTokens * 0.35)));
  const textResult = truncateTextByTokens(extractWebText(page.document), textBudget);
  const content = { title, text: textResult.text, links, forms };
  const returnedTokens = estimateTokens(JSON.stringify(content));
  const rawTokens = page.rawTokens ?? 0;
  const savedTokens = Math.max(0, rawTokens - returnedTokens);
  const warnings = [];

  if (!page.isHtml && page.contentType && !page.contentType.includes("text/")) {
    warnings.push("The response was not HTML; no text extraction was performed.");
  }
  if (!textResult.text) warnings.push("No readable text was found; the page may require JavaScript.");
  if (textResult.truncated) warnings.push("Extracted text was truncated; increase maxTokens or narrow the request.");
  if (linksCapped) warnings.push("Links were capped to reduce context size.");
  if (formsCapped) warnings.push("Forms were capped to reduce context size.");
  if (page.status >= 400) warnings.push(`The site returned HTTP ${page.status}; review the response.`);

  return {
    url: publicWebUrl(page.url),
    status: page.status,
    title,
    text: textResult.text,
    links,
    forms,
    metrics: {
      rawHtmlTokens: rawTokens,
      returnedTokens,
      savedTokens,
      savedPercent: rawTokens ? Math.round((savedTokens / rawTokens) * 100) : 0,
      textTokens: estimateTokens(textResult.text),
      sourceCharacters: page.rawCharacters ?? 0,
      note: "Character-based estimates, not provider billing; maxTokens budgets extracted text, with metadata additional.",
    },
    quality: {
      status: warnings.length ? "review" : "ok",
      reviewRequired: warnings.length > 0,
      warnings,
      textCharacters: textResult.text.length,
      links: links.length,
      forms: forms.length,
      truncated: textResult.truncated || linksCapped || formsCapped,
    },
  };
}

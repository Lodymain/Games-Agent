import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { executeAgentTool } from "../server/agent-tools.js";
import { createVoiceForgeServer } from "../server/index.js";
import { handleMcpMessage } from "../mcp/server.js";

async function readBody(request) {
  let body = "";
  for await (const chunk of request) body += chunk;
  return body;
}

function html(response, body, status = 200, headers = {}) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  response.end(body);
}

async function createSite(context) {
  const state = { formBodies: [], loginBodies: [], dashboardRequests: 0 };
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/public") {
      html(response, `<!doctype html><html><head><title>Public &amp; useful</title><style>.x{color:red}</style></head><body>
        <h1>Hello &amp; welcome</h1><p>This is useful content.</p>
        <p>Token echo: ${url.searchParams.get("token") || ""}</p>
        <div style="display:none">hidden secret</div><script>secretScript(); const padding = "${"x".repeat(5000)}";</script>
        <a href="/next?token=link-secret">Next page</a>
        <form action="/submit" method="post"><input type="hidden" name="csrf" value="abc"><input name="message"></form>
      </body></html>`);
      return;
    }
    if (url.pathname === "/next") {
      html(response, "<h1>Next page</h1><p>Next content</p>");
      return;
    }
    if (url.pathname === "/long") {
      html(response, `<h1>Long evidence</h1><p>${"Detailed evidence with useful context. ".repeat(100)}</p>`);
      return;
    }
    if (url.pathname === "/login") {
      html(response, `<title>Login</title><h1>Login</h1><form action="/session" method="post">
        <input type="hidden" name="csrf" value="login-csrf"><input name="email"><input type="password" name="password">
      </form>`);
      return;
    }
    if (url.pathname === "/session" && request.method === "POST") {
      const body = await readBody(request);
      state.loginBodies.push(body);
      const params = new URLSearchParams(body);
      if (params.get("email") === "alice" && params.get("password") === "super-secret-value" && params.get("csrf") === "login-csrf") {
        response.writeHead(303, { location: "/dashboard", "set-cookie": "session=abc; HttpOnly; Path=/" });
        response.end();
      } else {
        const attemptedPassword = params.get("password") || "";
        html(response, `<h1>Login failed</h1><p>${attemptedPassword}</p><form><input type=password name=password></form>`, 401);
      }
      return;
    }
    if (url.pathname === "/dashboard") {
      state.dashboardRequests += 1;
      if (!request.headers.cookie?.includes("session=abc")) {
        html(response, "<h1>Forbidden</h1>", 403);
      } else {
        html(response, "<h1>Dashboard</h1><p>Authorized content</p>");
      }
      return;
    }
    if (url.pathname === "/submit" && request.method === "POST") {
      const body = await readBody(request);
      state.formBodies.push(body);
      const message = new URLSearchParams(body).get("message") || "";
      html(response, `<h1>Form received</h1><p>Thanks for ${message}</p>`);
      return;
    }
    html(response, "<h1>Not found</h1>", 404);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  }));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, state };
}

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

test("web tools compact HTML, preserve useful metadata, and follow links", async (context) => {
  const { baseUrl } = await createSite(context);
  const page = await call("web.navigate", {
    url: `${baseUrl}/public?token=url-secret`,
    allowPrivateNetwork: true,
    maxTokens: 300,
  });

  assert.ok(page.sessionId);
  assert.match(page.text, /Hello & welcome/);
  assert.match(page.text, /useful content/);
  assert.doesNotMatch(page.text, /secretScript|hidden secret/);
  assert.equal(page.forms[0].fields.some((field) => Object.hasOwn(field, "value")), false);
  assert.ok(page.metrics.savedTokens > 0);
  assert.ok(page.metrics.rawHtmlTokens > page.metrics.returnedTokens);
  assert.equal(page.quality.reviewRequired, false);
  assert.doesNotMatch(page.url, /url-secret/);
  assert.doesNotMatch(JSON.stringify(page), /url-secret/);
  assert.doesNotMatch(JSON.stringify(page.links), /link-secret/);

  const clicked = await call("web.click", { sessionId: page.sessionId, text: "Next page" });
  assert.match(clicked.url, /\/next\?/);
  assert.match(clicked.text, /Next content/);
  assert.doesNotMatch(clicked.url, /link-secret/);

  await call("web.navigate", { sessionId: page.sessionId, url: `${baseUrl}/public` });
  await assert.rejects(
    call("web.submit", { sessionId: page.sessionId, fields: { message: "hello" } }),
    /authorized=true/,
  );
  const submitted = await call("web.submit", {
    sessionId: page.sessionId,
    fields: { message: "hello" },
    authorized: true,
  });
  assert.equal(submitted.submission.method, "POST");
  assert.match(submitted.text, /Form received/);
  assert.match(submitted.text, /\[redacted\]/);
  assert.doesNotMatch(JSON.stringify(submitted), /hello/);

  const closed = await call("web.close", { sessionId: page.sessionId });
  assert.equal(closed.closed, true);
  await assert.rejects(call("web.extract", { sessionId: page.sessionId }), /not found|expired/);
});

test("web login uses runtime environment credentials, keeps cookies, and never returns the password", async (context) => {
  const { baseUrl, state } = await createSite(context);
  process.env.VOICEFORGE_WEB_PASSWORD_TEST = "super-secret-value";
  context.after(() => delete process.env.VOICEFORGE_WEB_PASSWORD_TEST);

  const loginPage = await call("web.navigate", { url: `${baseUrl}/login`, allowPrivateNetwork: true });
  const result = await call("web.login", {
    sessionId: loginPage.sessionId,
    username: "alice",
    passwordEnv: "VOICEFORGE_WEB_PASSWORD_TEST",
    authorized: true,
    followupUrl: `${baseUrl}/dashboard`,
  });

  assert.equal(result.url, `${baseUrl}/dashboard`);
  assert.equal(result.login.submitted, true);
  assert.equal(result.login.authenticated, null);
  assert.equal(result.login.verification, "no-password-form-detected");
  assert.match(result.text, /Authorized content/);
  assert.equal(state.dashboardRequests, 1, "the redirect target should not be fetched twice");
  assert.match(state.loginBodies[0], /csrf=login-csrf/);
  assert.match(state.loginBodies[0], /email=alice/);
  assert.match(state.loginBodies[0], /password=super-secret-value/);
  assert.doesNotMatch(JSON.stringify(result), /super-secret-value/);

  const extracted = await call("web.extract", { sessionId: result.sessionId });
  assert.match(extracted.text, /Authorized content/);
  await call("web.close", { sessionId: result.sessionId });
});

test("one-shot extraction redacts sensitive query values and unsafe requests are rejected", async (context) => {
  const { baseUrl } = await createSite(context);
  const result = await call("web.extract", {
    url: `${baseUrl}/public?token=do-not-return`,
    allowPrivateNetwork: true,
  });
  assert.equal(result.sessionId, undefined);
  assert.doesNotMatch(result.url, /do-not-return/);
  assert.doesNotMatch(JSON.stringify(result), /do-not-return/);
  assert.doesNotMatch(JSON.stringify(result.links), /link-secret/);

  await assert.rejects(
    call("web.navigate", { url: `${baseUrl}/public` }),
    /allowPrivateNetwork=true/,
  );
  await assert.rejects(
    call("web.navigate", { url: `http://alice:do-not-leak@127.0.0.1:${new URL(baseUrl).port}/public` }),
    /embedded credentials/,
  );
  await assert.rejects(
    call("web.login", {
      url: `${baseUrl}/login`,
      username: "alice",
      passwordEnv: "PATH",
      authorized: true,
      allowPrivateNetwork: true,
    }),
    /dedicated VOICEFORGE_WEB_PASSWORD/,
  );
});

test("compact extraction reports truncation and failed login needs review", async (context) => {
  const { baseUrl } = await createSite(context);
  const longPage = await call("web.navigate", {
    url: `${baseUrl}/long`,
    allowPrivateNetwork: true,
    maxTokens: 100,
  });
  assert.equal(longPage.quality.truncated, true);
  assert.equal(longPage.quality.reviewRequired, true);
  assert.ok(longPage.quality.warnings.some((warning) => /truncated/i.test(warning)));
  assert.ok(longPage.text.endsWith("…"));

  process.env.VOICEFORGE_WEB_PASSWORD_TEST = "wrong-secret";
  context.after(() => delete process.env.VOICEFORGE_WEB_PASSWORD_TEST);
  const loginPage = await call("web.navigate", { url: `${baseUrl}/login`, allowPrivateNetwork: true });
  const failed = await call("web.login", {
    sessionId: loginPage.sessionId,
    username: "alice",
    passwordEnv: "VOICEFORGE_WEB_PASSWORD_TEST",
    authorized: true,
  });
  assert.equal(failed.status, 401);
  assert.equal(failed.login.verification, "review-required");
  assert.equal(failed.quality.reviewRequired, true);
  assert.doesNotMatch(JSON.stringify(failed), /wrong-secret/);
  await call("web.close", { sessionId: loginPage.sessionId });
});

test("web tools execute through both HTTP and MCP transports", async (context) => {
  const { baseUrl } = await createSite(context);
  const app = createVoiceForgeServer();
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => {
    app.close(resolve);
    app.closeAllConnections?.();
  }));
  const appUrl = `http://127.0.0.1:${app.address().port}`;
  const arguments_ = { url: `${baseUrl}/public`, allowPrivateNetwork: true, maxTokens: 300 };

  const httpResponse = await fetch(`${appUrl}/api/tools/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "web.extract", arguments: arguments_ }),
  });
  assert.equal(httpResponse.status, 200);
  const httpPayload = await httpResponse.json();
  assert.match(httpPayload.text, /useful content/);

  const mcpResponse = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 91,
    method: "tools/call",
    params: { name: "web.extract", arguments: arguments_ },
  });
  assert.equal(mcpResponse.error, undefined);
  assert.match(mcpResponse.result.structuredContent.text, /useful content/);
});

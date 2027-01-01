---
name: web-research
description: Research authorized websites with compact context, safe form handling, and quality checks.
---

# Token-aware authorized web research

Use this skill only for sites and accounts you own or are authorized to access. Never ask for a password in chat, bypass CAPTCHA/2FA, or attempt unauthorized access.

1. Call `web.navigate` with the target URL and a modest `maxTokens` budget. Use `allowPrivateNetwork: true` only for an explicitly authorized local test.
2. Review `quality.warnings`. If the page has no readable text, it may require JavaScript; do not claim that a browser login or rendering succeeded.
3. Use `web.extract` for a fresh compact view or `web.click` for a relevant link. Prefer the returned compact metadata over raw HTML.
4. For a server-rendered form, use `web.submit` with `authorized: true`. For login, use `web.login` with `passwordEnv` set to a dedicated `VOICEFORGE_WEB_PASSWORD…` variable so the password is read from the server environment and is not placed in tool output.
5. Preserve hidden fields internally, keep the session ID private, and call `web.close` when finished. Closing a session does not log out the remote site.
6. Return only the useful extracted facts, source URL, and any review warning. Do not repeat schemas, cookies, known submitted values, passwords, or unrelated page content.

Token counts are character-based estimates, not provider billing. Compact extraction saves context by removing noise; it must not remove important evidence or fabricate quality.

HTTP: `POST /api/tools/call` with a registered `web.*` name.
MCP: call `web.navigate`, `web.extract`, `web.click`, `web.submit`, `web.login`, or `web.close`.
CLI: `node cli/tools.js call web.extract '{"url":"https://example.com","maxTokens":800}'` for a one-shot request.

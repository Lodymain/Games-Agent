import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { executeAgentTool } from "../server/agent-tools.js";
import { handleMcpMessage } from "../mcp/server.js";
import { createVoiceForgeServer } from "../server/index.js";

const pythonAvailable = spawnSync("python3", ["--version"], { stdio: "ignore" }).status === 0;
const pythonSkip = pythonAvailable ? false : "Python 3 is required for this test";

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

test("Python AST extracts compact symbols without executing source", { skip: pythonSkip }, async () => {
  const source = `import os
raise RuntimeError("must not execute")
class Example:
    def method(self):
        return 1
`;
  const result = await call("code.python_ast", { source });
  assert.equal(result.language, "python");
  assert.equal(result.valid, true);
  assert.equal(result.stats.functions, 1);
  assert.equal(result.stats.classes, 1);
  assert.equal(result.stats.imports, 1);
  assert.ok(result.symbols.some((symbol) => symbol.name === "Example"));
  assert.ok(result.symbols.some((symbol) => symbol.name === "method"));
  assert.equal(result.quality.reviewRequired, false);
  assert.doesNotMatch(JSON.stringify(result), /must not execute/);
  assert.ok(result.metrics.sourceTokens > 0);
});

test("Python AST returns syntax diagnostics without echoing source", { skip: pythonSkip }, async () => {
  const result = await call("code.python_ast", { source: "def broken(:\n" });
  assert.equal(result.valid, false);
  assert.equal(result.quality.reviewRequired, true);
  assert.ok(result.diagnostics.length > 0);
  assert.match(result.diagnostics[0].message, /syntax/i);
  assert.doesNotMatch(JSON.stringify(result), /def broken/);
});

test("JavaScript and TypeScript parsers analyze JS, JSX, TS, and TSX statically", async () => {
  const javascript = await call("code.javascript_ast", {
    source: 'import value from "value";\nexport function greet(name) { return `Hello ${name}`; }\nthrow new Error("must not execute");\n',
  });
  assert.equal(javascript.language, "javascript");
  assert.equal(javascript.valid, true);
  assert.equal(javascript.stats.functions, 1);
  assert.equal(javascript.stats.imports, 1);
  assert.ok(javascript.symbols.some((symbol) => symbol.name === "greet"));
  assert.doesNotMatch(JSON.stringify(javascript), /must not execute/);

  const jsx = await call("code.javascript_ast", {
    source: "export const View = () => <div>Hello</div>;\n",
    jsx: true,
  });
  assert.equal(jsx.language, "javascript-jsx");
  assert.equal(jsx.valid, true);

  const typescript = await call("code.typescript_ast", {
    source: "interface User { name: string }\nexport function greet(user: User): string { return user.name; }\n",
  });
  assert.equal(typescript.language, "typescript");
  assert.equal(typescript.valid, true);
  assert.equal(typescript.stats.functions, 1);
  assert.ok(typescript.symbols.some((symbol) => symbol.kind === "interface" && symbol.name === "User"));

  const tsx = await call("code.typescript_ast", {
    source: "export const View = () => <div>Hello</div>;\n",
    tsx: true,
  });
  assert.equal(tsx.language, "typescript-tsx");
  assert.equal(tsx.valid, true);
});

test("code tools report invalid syntax and enforce source limits", async () => {
  const invalid = await call("code.javascript_ast", { source: "const broken = ;\n" });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.quality.reviewRequired, true);
  assert.ok(invalid.diagnostics.length > 0);

  await assert.rejects(
    call("code.typescript_ast", { source: "x".repeat(200001) }),
    /200000 characters or fewer/,
  );
});

test("code tools are discoverable and executable through MCP", async () => {
  const list = await handleMcpMessage({ jsonrpc: "2.0", id: 101, method: "tools/list" });
  assert.equal(list.result.tools.length, 93);
  assert.ok(list.result.tools.some((tool) => tool.name === "code.python_ast"));
  assert.ok(list.result.tools.some((tool) => tool.name === "code.javascript_ast"));
  assert.ok(list.result.tools.some((tool) => tool.name === "code.typescript_ast"));

  const discovery = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 102,
    method: "tools/call",
    params: { name: "list_agent_tools", arguments: { category: "code" } },
  });
  assert.equal(discovery.result.structuredContent.tools.length, 7);

  const response = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 103,
    method: "tools/call",
    params: { name: "code.javascript_ast", arguments: { source: "const answer = 42;\n" } },
  });
  assert.equal(response.error, undefined);
  assert.equal(response.result.structuredContent.language, "javascript");
  assert.equal(response.result.structuredContent.valid, true);
});

test("code tools execute through the HTTP generic tool endpoint", async (context) => {
  const app = createVoiceForgeServer();
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => {
    app.close(resolve);
    app.closeAllConnections?.();
  }));
  const response = await fetch(`http://127.0.0.1:${app.address().port}/api/tools/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "code.typescript_ast",
      arguments: { source: "const answer: number = 42;\n" },
    }),
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.language, "typescript");
  assert.equal(payload.valid, true);
});

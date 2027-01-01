import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { executeAgentTool } from "../server/agent-tools.js";
import { handleMcpMessage } from "../mcp/server.js";
import { createVoiceForgeServer } from "../server/index.js";

const cases = {
  "regex.genius": { action: "test", pattern: "^\\d+$", text: "123" },
  "diagram.forge": { description: { nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b" }] } },
  "data.deduplicator": { records: [{ a: 1 }, { a: 1 }, { a: 2 }] },
  "error.doctor": { error: "TypeError: Cannot read property x" },
  "query.optimizer": { sql: "select * from users" },
};

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

test("RegexGenius creates, tests, and explains bounded patterns", async () => {
  const created = await call("regex.genius", { action: "create", parts: [{ type: "literal", value: "id-" }, { type: "digits", quantifier: "+" }] });
  assert.equal(created.valid, true);
  assert.equal(created.pattern, "id-\\d+");
  const tested = await call("regex.genius", cases["regex.genius"]);
  assert.equal(tested.matched, true);
  assert.equal(tested.match, "123");
  const explained = await call("regex.genius", { action: "explain", pattern: "^\\d+$" });
  assert.ok(explained.tokens.some((token) => token.meaning === "digit"));
  await assert.rejects(call("regex.genius", { action: "test", pattern: "(a+)+$", text: "aaaa" }), /unsafe/);
});

test("DiagramForge emits Mermaid from validated structured data", async () => {
  const result = await call("diagram.forge", cases["diagram.forge"]);
  assert.equal(result.format, "mermaid");
  assert.match(result.text, /flowchart TD/);
  assert.match(result.text, /a --> b/);
  assert.equal(result.nodeCount, 2);
  await assert.rejects(call("diagram.forge", { description: { nodes: [{ id: "a" }], edges: [{ from: "a", to: "missing" }] } }), /unknown node/);
});

test("DataDeduplicator canonicalizes records and supports text input", async () => {
  const result = await call("data.deduplicator", { records: [{ b: 2, a: 1 }, { a: 1, b: 2 }, { a: 3 }] });
  assert.equal(result.inputCount, 3);
  assert.equal(result.uniqueCount, 2);
  assert.equal(result.duplicateCount, 1);
  assert.deepEqual(result.unique[0], { a: 1, b: 2 });
  const lines = await call("data.deduplicator", { text: "One\none\nOne\n", normalize: "lowercase" });
  assert.equal(lines.uniqueCount, 1);
  assert.equal(lines.duplicateCount, 2);
});

test("ErrorDoctor and QueryOptimizer return compact heuristic diagnostics", async () => {
  const error = await call("error.doctor", cases["error.doctor"]);
  assert.equal(error.category, "type");
  assert.equal(error.reviewRequired, true);
  assert.equal(Object.hasOwn(error, "stack"), false);
  const query = await call("query.optimizer", cases["query.optimizer"]);
  assert.equal(query.operation, "select");
  assert.deepEqual(query.tables, ["users"]);
  assert.equal(query.executed, false);
  assert.ok(query.suggestions.some((suggestion) => /LIMIT/.test(suggestion)));
});

test("all five tools are wired through agent, MCP, HTTP, and CLI", async (context) => {
  const names = Object.keys(cases);
  const registry = await handleMcpMessage({ jsonrpc: "2.0", id: 700, method: "tools/list" });
  assert.equal(registry.result.tools.length, 93);
  for (const name of names) {
    assert.ok(registry.result.tools.some((tool) => tool.name === name), name);
    const direct = await call(name, cases[name]);
    assert.ok(direct && typeof direct === "object", name);
    const mcp = await handleMcpMessage({ jsonrpc: "2.0", id: 701, method: "tools/call", params: { name, arguments: cases[name] } });
    assert.equal(mcp.error, undefined, name);
    assert.ok(mcp.result.structuredContent, name);
    const cli = spawnSync(process.execPath, ["cli/tools.js", "call", name, JSON.stringify(cases[name])], { encoding: "utf8" });
    assert.equal(cli.status, 0, `${name}: ${cli.stderr}`);
    assert.doesNotThrow(() => JSON.parse(cli.stdout), name);
  }
  const discovered = await handleMcpMessage({ jsonrpc: "2.0", id: 702, method: "tools/call", params: { name: "list_agent_tools", arguments: { category: "developer" } } });
  assert.ok(discovered.result.structuredContent.tools.some((tool) => tool.name === "regex.genius"));
  assert.equal(discovered.result.structuredContent.tools.find((tool) => tool.name === "regex.genius").inputSchema, undefined);

  const server = createVoiceForgeServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const name of names) {
    const response = await fetch(`${base}/api/tools/call`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, arguments: cases[name] }) });
    assert.equal(response.status, 200, name);
    const body = await response.json();
    assert.ok(body && typeof body === "object", name);
    assert.ok(Object.keys(body).length > 0, name);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { executeAgentTool } from "../server/agent-tools.js";
import { P2_TOOL_REGISTRY } from "../server/p2-tools.js";
import { handleMcpMessage } from "../mcp/server.js";
import { createXZARVONServer } from "../server/index.js";
import { GROUP1_API_CASES, GROUP1_CREATIVE_CASES, GROUP1_DEPENDENCY_CASES, GROUP1_EVENT_CASES, GROUP1_MEDIA_CASES, GROUP1_TEST_CASES, GROUP1_TEXT_CASES } from "./group1-fixtures.js";
import { GROUP2_CASES } from "./group2-fixtures.js";

const audioSamples = Array.from({ length: 160 }, (_, index) => Math.sin(index / 10) * 0.5);
const cases = {
  ...GROUP1_MEDIA_CASES,
  ...GROUP1_TEXT_CASES,
  ...GROUP1_EVENT_CASES,
  ...GROUP1_API_CASES,
  ...GROUP1_TEST_CASES,
  ...GROUP1_DEPENDENCY_CASES,
  ...GROUP1_CREATIVE_CASES,
  ...GROUP2_CASES,
  "regex.genius": { action: "test", pattern: "^\\d+$", text: "123" },
  "diagram.forge": { description: { nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b" }] } },
  "data.deduplicator": { records: [{ a: 1 }, { a: 1 }, { a: 2 }] },
  "error.doctor": { error: "TypeError: Cannot read property x" },
  "query.optimizer": { sql: "select * from users" },
  "color.lab": { colors: ["#000000", "#ffffff"], background: "#ffffff" },
  "config.manager": { action: "merge", base: { a: 1, nested: { x: 1 } }, overrides: { nested: { y: 2 } } },
  "cache.inspector": { entries: [{ key: "a", size: 10, hits: 2, expiresAt: 5 }, { key: "b", size: 20, hits: 1, expiresAt: 1 }], now: 2 },
  "decision.engine": { criteria: [{ id: "cost", weight: 2 }, { id: "quality", weight: 1 }], alternatives: [{ id: "a", scores: { cost: 2, quality: 4 }, risks: { delivery: 0.2 } }, { id: "b", scores: { cost: 4, quality: 2 }, risks: { delivery: 0.1 } }] },
  "api.inspector": { document: { openapi: "3.0.0", paths: { "/users": { get: { operationId: "listUsers", parameters: [], responses: { 200: {} } } } } } },
  "task.decomposer": { tasks: [{ id: "a", title: "A" }, { id: "b", dependsOn: ["a"] }, { id: "c", dependsOn: ["a"] }] },
  "batch.processor": { items: [" A ", "a", "B"], operations: [{ type: "trim" }, { type: "lowercase" }, { type: "deduplicate" }, { type: "sort" }] },
  "backup.engine": { action: "create", entries: [{ id: "one", content: { hello: "world" } }] },
  "universal.clipboard": { entries: [" One ", "One", "Two"], query: "one" },
  "local.search": { documents: [{ id: "a", text: "alpha beta alpha" }, { id: "b", text: "gamma" }], query: "alpha" },
  "fact.checker": { claims: [{ id: "c", text: "alpha beta" }], evidence: [{ id: "e", text: "alpha beta", support: "supports", claim: "c" }] },
  "git.pilot": { diff: "diff --git a/a.js b/a.js\n@@ -1 +1 @@\n-old\n+new\n", log: "commit abc1234\n" },
  "code.architect": { modules: [{ name: "a", source: "import { b } from './b'; export function a() {}" }, { name: "b", source: "export class B {}" }] },
  "audio.splitter": { samples: audioSamples, sampleRate: 8000, segmentSeconds: 0.01 },
  "waveform.generator": { durationSeconds: 0.01, sampleRate: 8000, frequency: 440 },
};

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

function checkResult(name, result) {
  assert.ok(result && typeof result === "object", name);
  assert.equal(typeof result.method, "string", name);
  assert.doesNotThrow(() => JSON.stringify(result), name);
  switch (name) {
    case "color.lab": assert.equal(result.palette.length, 2); assert.equal(result.bestPair.ratio, 21); break;
    case "config.manager": assert.deepEqual(result.config.nested, { x: 1, y: 2 }); break;
    case "cache.inspector": assert.equal(result.activeCount, 1); assert.equal(result.expiredCount, 1); assert.equal(result.totalBytes, 30); break;
    case "decision.engine": assert.equal(result.ranking[0].id, "b"); assert.equal(result.reviewRequired, true); break;
    case "api.inspector": assert.equal(result.operationCount, 1); assert.equal(result.endpoints[0].method, "GET"); break;
    case "task.decomposer": assert.equal(result.levels.length, 2); assert.equal(result.executed, false); break;
    case "batch.processor": assert.deepEqual(result.items, ["a", "b"]); break;
    case "backup.engine": assert.equal(result.entryCount, 1); assert.match(result.manifest.entries[0].sha256, /^[0-9a-f]{64}$/); break;
    case "universal.clipboard": assert.equal(result.entryCount, 2); assert.equal(result.matchCount, 1); break;
    case "local.search": assert.equal(result.matchCount, 1); assert.equal(result.results[0].id, "a"); break;
    case "fact.checker": assert.equal(result.claims[0].status, "supported-by-supplied-evidence"); assert.equal(result.reviewRequired, true); break;
    case "git.pilot": assert.deepEqual(result.files, ["a.js"]); assert.equal(result.additions, 1); assert.equal(result.deletions, 1); break;
    case "code.architect": assert.equal(result.modules.length, 2); assert.equal(result.edges.length, 1); break;
    case "audio.splitter": assert.equal(result.segmentCount, 2); assert.equal(result.durationSeconds, 0.02); break;
    case "waveform.generator": assert.equal(result.format, "svg"); assert.match(result.svg, /<svg/); assert.ok(result.points.length > 0); break;
    default: break;
  }
}

test("all 52 local tools are deterministic and return compact JSON-compatible results", async () => {
  assert.equal(P2_TOOL_REGISTRY.length, 52);
  assert.equal(new Set(P2_TOOL_REGISTRY.map((tool) => tool.name)).size, 52);
  for (const name of Object.keys(cases)) {
    const first = await call(name, cases[name]);
    const second = await call(name, cases[name]);
    assert.deepEqual(first, second, name);
    checkResult(name, first);
    assert.ok(JSON.stringify(first).length < 20000, `${name} returned an unexpectedly large result`);
  }
});

test("backup verify detects matching and changed supplied content", async () => {
  const created = await call("backup.engine", cases["backup.engine"]);
  const verified = await call("backup.engine", { action: "verify", manifest: created.manifest, entries: cases["backup.engine"].entries });
  assert.equal(verified.valid, true);
  const changed = await call("backup.engine", { action: "verify", manifest: created.manifest, entries: [{ id: "one", content: { hello: "changed" } }] });
  assert.equal(changed.valid, false);
  assert.equal(changed.mismatches[0].issue, "changed");
});

test("audio splitter accepts supplied WAV base64 and bounded segment audio", async () => {
  const pcm = Buffer.alloc(audioSamples.length * 2);
  audioSamples.forEach((sample, index) => pcm.writeInt16LE(Math.round(sample * 32767), index * 2));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24); header.writeUInt32LE(16000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
  const result = await call("audio.splitter", { wav: Buffer.concat([header, pcm]).toString("base64"), segmentSeconds: 0.01, includeAudio: true });
  assert.equal(result.segmentCount, 2);
  assert.equal(result.segments[0].mimeType, "audio/wav");
  assert.ok(result.segments[0].audioBase64.length > 0);
});

test("invalid inputs are rejected without executing operations", async () => {
  const invalid = [
    ["color.lab", { colors: ["not-a-color"] }],
    ["config.manager", { config: JSON.parse('{"__proto__":{"polluted":true}}') }],
    ["cache.inspector", { entries: [{ key: "x", size: -1 }] }],
    ["decision.engine", { criteria: [{ id: "x", weight: 0 }], alternatives: [{ id: "a", scores: { x: 1 } }] }],
    ["api.inspector", { document: {} }],
    ["task.decomposer", { tasks: [{ id: "a", dependsOn: ["b"] }, { id: "b", dependsOn: ["a"] }] }],
    ["batch.processor", { items: [1], operations: [{ type: "unknown" }] }],
    ["backup.engine", { entries: [{ id: "x" }] }],
    ["universal.clipboard", { entries: "not-an-array" }],
    ["local.search", { documents: ["x"], query: "" }],
    ["fact.checker", { claims: [] }],
    ["git.pilot", {}],
    ["code.architect", { modules: [] }],
    ["audio.splitter", { samples: [2] }],
    ["waveform.generator", { frequency: 100000 }],
  ];
  for (const [name, args] of invalid) await assert.rejects(call(name, args), undefined, name);
});

test("dispatcher enforces regex, input, and output bounds", async () => {
  await assert.rejects(call("regex.genius", { action: "test", pattern: "(a{2,4}){2,4}$", text: "aaaa" }), /unsafe/);
  await assert.rejects(call("config.manager", { config: { text: "x".repeat(1000001) } }), /1000000/);
  await assert.rejects(call("cache.inspector", { entries: [{ key: "large", value: "x".repeat(200000) }], includeValues: true }), /100000/);
});

test("all tools are discoverable and callable through MCP, HTTP, and CLI", async (context) => {
  const listed = await handleMcpMessage({ jsonrpc: "2.0", id: 800, method: "tools/list" });
  assert.equal(listed.result.tools.length, 125);
  for (const tool of P2_TOOL_REGISTRY) {
    assert.ok(listed.result.tools.some((entry) => entry.name === tool.name && entry.inputSchema), tool.name);
    const response = await handleMcpMessage({ jsonrpc: "2.0", id: 801, method: "tools/call", params: { name: tool.name, arguments: cases[tool.name] } });
    assert.equal(response.error, undefined, `${tool.name}: ${response.error?.message}`);
    assert.equal(response.result.structuredContent.method !== undefined, true, tool.name);
  }
  const discovery = await handleMcpMessage({ jsonrpc: "2.0", id: 802, method: "tools/call", params: { name: "list_agent_tools", arguments: {} } });
  for (const tool of P2_TOOL_REGISTRY) {
    const summary = discovery.result.structuredContent.tools.find((entry) => entry.name === tool.name);
    assert.ok(summary, tool.name);
    assert.equal(summary.inputSchema, undefined, tool.name);
  }

  const server = createXZARVONServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const tool of P2_TOOL_REGISTRY) {
    const response = await fetch(`${base}/api/tools/call`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: tool.name, arguments: cases[tool.name] }) });
    assert.equal(response.status, 200, tool.name);
    const body = await response.json();
    assert.equal(typeof body.method, "string", tool.name);
    const cli = spawnSync(process.execPath, ["cli/tools.js", "call", tool.name, JSON.stringify(cases[tool.name])], { encoding: "utf8", timeout: 10000 });
    assert.equal(cli.status, 0, `${tool.name}: ${cli.stderr}`);
    const output = JSON.parse(cli.stdout);
    assert.equal(typeof output.method, "string", tool.name);
  }
  const cliList = spawnSync(process.execPath, ["cli/tools.js", "tools", "--json"], { encoding: "utf8", timeout: 10000 });
  assert.equal(cliList.status, 0, cliList.stderr);
  const cliTools = JSON.parse(cliList.stdout);
  assert.equal(cliTools.length, 120);
  assert.ok(cliTools.some((tool) => tool.name === "waveform.generator"));
});

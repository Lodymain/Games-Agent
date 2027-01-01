import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { executeAgentTool } from "../server/agent-tools.js";
import { handleMcpMessage } from "../mcp/server.js";
import { createVoiceForgeServer } from "../server/index.js";
import { forgeData, parseData, serializeData } from "../server/data-tools.js";
import { inferSchema, validateSchema, verifyResult } from "../server/validation.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

test("DataForge handles bounded JSON, JSONL, CSV/TSV, XML, and YAML subset round trips", async () => {
  const json = await call("data.forge", { data: "a: 1\nitems:\n  - one\n  - two\n", from: "yaml", to: "json" });
  assert.deepEqual(json.value, { a: 1, items: ["one", "two"] });

  const csv = await call("data.forge", { data: 'name,note\nOne,"a,b"\n', from: "csv", to: "json" });
  assert.deepEqual(csv.value, [{ name: "One", note: "a,b" }]);
  const tsv = forgeData({ data: [{ name: "One", note: "a\tb" }], from: "json", to: "tsv" });
  assert.match(tsv.text, /"a\tb"/);
  assert.deepEqual(parseData(tsv.text, "tsv"), [{ name: "One", note: "a\tb" }]);

  const jsonl = forgeData({ data: '{"a":1}\n{"a":2}\n', from: "jsonl", to: "jsonl" });
  assert.equal(jsonl.rowCount, 2);
  assert.deepEqual(parseData(jsonl.text, "jsonl"), [{ a: 1 }, { a: 2 }]);
  assert.equal(serializeData({ a: 1 }, "json"), '{"a":1}');

  const xml = await call("data.forge", { data: '<root><item id="1">A &amp; B</item></root>', from: "xml", to: "json" });
  assert.deepEqual(xml.value, { root: { item: { "@id": "1", "#text": "A & B" } } });
  const yamlRoundTrip = forgeData({ data: { "odd:key": "value", list: [1, true] }, from: "json", to: "yaml" });
  assert.deepEqual(parseData(yamlRoundTrip.text, "yaml"), { "odd:key": "value", list: [1, true] });

  assert.equal((await call("data.detect", { data: "<root/>", filename: "sample.xml" })).format, "xml");
  await assert.rejects(call("data.forge", { data: "<!DOCTYPE x [<!ENTITY a 'b'>]><x>&a;</x>", from: "xml" }), /doctypes|entities/i);
  await assert.rejects(call("data.forge", { data: "a: &anchor\n", from: "yaml" }), /anchors|unsupported/i);
  await assert.rejects(call("data.forge", { data: "a,b\n1,2,3\n", from: "csv" }), /more fields/);
});

test("ResponseValidator and SchemaInfer are deterministic and bounded", async () => {
  const schema = { type: "object", required: ["a"], properties: { a: { type: "integer", minimum: 1 } }, additionalProperties: false };
  assert.deepEqual(await call("response.validate", { value: { a: 2 }, schema }), { valid: true, errors: [] });
  const invalid = await call("response.validate", { value: { a: 0, extra: true }, schema });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.length >= 2);

  const inferred = inferSchema([{ a: 1, b: "x" }, { a: 2 }]);
  assert.equal(inferred.type, "array");
  assert.deepEqual(inferred.items.required, ["a"]);
  assert.deepEqual(inferred.items.properties.b, { type: "string" });
  const fromText = await call("schema.infer", { data: "a: 1\n", from: "yaml" });
  assert.equal(fromText.schema.properties.a.type, "integer");
  assert.equal(JSON.stringify(fromText).includes('"a": 1'), false);

  assert.equal(validateSchema("123", { pattern: "^\\d+$" }).valid, true);
  const unsafe = validateSchema("aaaa", { pattern: "(a+)+$" });
  assert.equal(unsafe.valid, false);
  assert.match(unsafe.errors[0].message, /unsafe|unsupported/);
  assert.deepEqual(verifyResult({ a: 1 }, schema, { a: 1 }), { valid: true, errors: [], expectedMatch: true });
  assert.equal(verifyResult({ a: 2 }, schema, { a: 1 }).valid, false);
});

test("CodeMetrics and DependencyMapper inspect source without executing it", async () => {
  const source = 'import value from "./value.js";\nexport function choose(flag) { if (flag) { return value; } return 0; }\nthrow new Error("must not execute");\n';
  const metrics = await call("code.metrics", { source, filename: "sample.js" });
  assert.equal(metrics.stats.functions, 1);
  assert.ok(metrics.stats.cyclomaticComplexity >= 2);
  assert.equal(JSON.stringify(metrics).includes("must not execute"), false);
  assert.match(metrics.method, /lexical/);

  const dependencies = await call("code.dependencies", {
    files: [
      { name: "main.js", source: 'import "./value.js"; export const x = require("pkg");' },
      { name: "value.js", source: "export default 1;" },
    ],
  });
  assert.deepEqual(dependencies.nodes.map((node) => node.id), ["main.js", "value.js"]);
  assert.ok(dependencies.edges.some((edge) => edge.target === "./value.js" && edge.external === false));
  assert.ok(dependencies.edges.some((edge) => edge.target === "pkg" && edge.external === true));
  await assert.rejects(call("code.dependencies", { files: [{ name: "same.js", source: "" }, { name: "same.js", source: "" }] }), /Duplicate/);
});

test("ArtifactManager versions, verifies deletion, cleans dry runs, and serves registered downloads", async (context) => {
  const directory = await mkdtemp(path.join(ROOT, "output", "test-artifacts-"));
  const previous = process.env.XZARVON_ARTIFACT_DIR;
  process.env.XZARVON_ARTIFACT_DIR = directory;
  const server = createVoiceForgeServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (previous === undefined) delete process.env.XZARVON_ARTIFACT_DIR;
    else process.env.XZARVON_ARTIFACT_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });

  const first = await call("artifact.save", { id: "demo", name: "note", content: "one", mimeType: "text/plain", metadata: { kind: "test" } });
  assert.equal(first.version, 1);
  assert.equal(first.filePath, undefined);
  const download = await fetch(`${baseUrl}${first.url}`);
  assert.equal(download.status, 200);
  assert.equal(await download.text(), "one");

  const second = await call("artifact.save", { id: "demo", content: "two", mimeType: "text/plain" });
  assert.equal(second.version, 2);
  assert.equal(second.versions.length, 2);
  const historical = await call("artifact.get", { id: "demo", version: 1, includeContent: true });
  assert.equal(historical.content, "one");
  const listed = await call("artifact.list", {});
  assert.equal(listed.artifacts[0].versionCount, 2);
  assert.equal(listed.artifacts[0].content, undefined);
  await assert.rejects(call("artifact.delete", { id: "demo" }), /confirmed/);
  await assert.rejects(call("artifact.save", { id: "bad", content: "x", metadata: { nested: { password: "no" } } }), /Credentials/);

  const binary = await call("artifact.save", { id: "binary", dataBase64: Buffer.from([0, 1, 2]).toString("base64"), mimeType: "application/octet-stream", extension: "bin" });
  const binaryGet = await call("artifact.get", { id: "binary", includeContent: true });
  assert.equal(binaryGet.encoding, "base64");
  assert.deepEqual(Buffer.from(binaryGet.dataBase64, "base64"), Buffer.from([0, 1, 2]));
  assert.equal(binary.version, 1);

  await call("artifact.save", { id: "temporary", content: "delete me", mimeType: "text/plain" });
  const deleted = await call("artifact.delete", { id: "temporary", confirmed: true });
  assert.equal(deleted.deleted, 1);
  assert.equal(deleted.remainingVersions, 0);
  await assert.rejects(call("artifact.get", { id: "temporary" }), /not found/i);

  await new Promise((resolve) => setTimeout(resolve, 5));
  const dryRun = await call("artifact.clean", { maxAgeDays: 0 });
  assert.equal(dryRun.dryRun, true);
  assert.ok(dryRun.candidateCount >= 1);
  await assert.rejects(call("artifact.clean", { maxAgeDays: 0, apply: true }), /confirmed/);
  const cleaned = await call("artifact.clean", { maxAgeDays: 0, apply: true, confirmed: true });
  assert.ok(cleaned.removedCount >= 1);
  assert.equal((await call("artifact.list", {})).count, 0);
  const missing = await fetch(`${baseUrl}/api/artifacts/artifact-demo-1-000000000000.txt`);
  assert.equal(missing.status, 404);
});

test("HUB discovery, routing, workflows, verification, templates, and benchmarks stay explicit", async () => {
  const discovered = await call("hub.discover", { query: "DataForge" });
  assert.ok(discovered.tools.some((tool) => tool.name === "data.forge"));
  assert.equal(discovered.tools[0].inputSchema, undefined);
  const routed = await call("hub.route", { objective: "convert CSV to JSON" });
  assert.equal(routed.recommended.name, "data.forge");
  assert.equal(routed.executed, false);

  const workflow = await call("hub.workflow", {
    objective: "convert and validate",
    includeOutputs: true,
    maxTokens: 1000,
    steps: [
      { tool: "data.forge", args: { data: "a: 1\n", from: "yaml", to: "json" }, verify: { schema: { type: "object", required: ["value"] } } },
      { tool: "response.validate", args: { value: "{{steps.0.result.value}}", schema: { type: "object", required: ["a"] } }, verify: { expected: { valid: true, errors: [] } } },
    ],
  });
  assert.equal(workflow.failed, false);
  assert.equal(workflow.completedSteps, 2);
  assert.equal(workflow.steps[1].output.valid, true);
  assert.match(workflow.method, /never evaluated code/);

  await assert.rejects(call("hub.workflow", { objective: "write", steps: [{ tool: "artifact.save", args: { content: "no" } }] }), /side effects/);
  const verified = await call("hub.verify", { result: { a: 1 }, schema: { type: "object" }, expected: { a: 1 } });
  assert.equal(verified.valid, true);
  const made = await call("tool.make", { name: "demo.tool", description: "A deterministic template", language: "python", inputSchema: { type: "object" } });
  assert.equal(made.executed, false);
  assert.ok(made.files.some((file) => file.name === "demo_tool.py"));
  assert.ok(made.files.some((file) => file.name === "demo_tool_test.py"));
  assert.equal(made.files.some((file) => file.name.includes("..")), false);
  const benchmark = await call("tool.benchmark", { tool: "data.detect", arguments: { data: "a: 1" }, iterations: 2 });
  assert.equal(benchmark.iterations, 2);
  assert.ok(benchmark.timings.meanMs >= 0);
});

test("new local tools are discoverable through MCP and generic HTTP", async () => {
  const list = await handleMcpMessage({ jsonrpc: "2.0", id: 900, method: "tools/list" });
  for (const name of ["data.forge", "response.validate", "artifact.save", "hub.workflow", "tool.make"]) {
    assert.ok(list.result.tools.some((tool) => tool.name === name), name);
  }
  const server = createVoiceForgeServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/tools/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "data.forge", arguments: { data: '{"ok":true}', from: "json", to: "json" } }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).value, { ok: true });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

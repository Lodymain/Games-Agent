import test from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { executeAgentTool } from "../server/agent-tools.js";
import { handleMcpMessage } from "../mcp/server.js";

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

test("persistent memory, search, cleaner, snapshots, graph, and extraction work together", async (context) => {
  const database = `output/test-memory-${process.pid}-${Date.now()}.sqlite`;
  const previous = process.env.XZARVON_MEMORY_DB;
  process.env.XZARVON_MEMORY_DB = database;
  context.after(async () => {
    if (previous === undefined) delete process.env.XZARVON_MEMORY_DB;
    else process.env.XZARVON_MEMORY_DB = previous;
    for (const suffix of ["", "-wal", "-shm"]) await rm(`${database}${suffix}`, { force: true });
  });

  const first = await call("memory.vault", {
    action: "put",
    text: "SQLite database stores agent data securely.",
    namespace: "demo",
    metadata: { importance: 5 },
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.memory.text, undefined);
  const second = await call("memory.vault", {
    action: "put",
    text: "Agent uses PostgreSQL for persistent records.",
    namespace: "demo",
  });
  const duplicate = await call("memory.vault", {
    action: "put",
    text: "SQLite database stores agent data securely.",
    namespace: "demo",
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.memory.id, first.memory.id);

  const fetched = await call("memory.vault", { action: "get", id: first.memory.id });
  assert.equal(fetched.memory.text, "SQLite database stores agent data securely.");
  const scoped = await call("memory.vault", { action: "get", id: first.memory.id, namespace: "demo" });
  assert.equal(scoped.memory.namespace, "demo");
  await assert.rejects(
    call("memory.vault", { action: "get", id: first.memory.id, namespace: "other" }),
    /Memory not found/,
  );
  await assert.rejects(
    call("memory.vault", { action: "put", id: first.memory.id, namespace: "other", text: "Must not overwrite." }),
    /another namespace/,
  );
  const listed = await call("memory.vault", { action: "list", namespace: "demo" });
  assert.equal(listed.count, 2);
  assert.equal(listed.memories[0].text, undefined);

  const keyword = await call("memory.search", { query: "SQLite", namespace: "demo" });
  assert.equal(keyword.results[0].id, first.memory.id);
  const semantic = await call("memory.search", { query: "base de dados", namespace: "demo" });
  assert.equal(semantic.results[0].id, first.memory.id);
  assert.match(semantic.method, /hybrid/);
  const noMatch = await call("memory.search", { query: "quantum", namespace: "demo" });
  assert.equal(noMatch.count, 0);

  const updated = await call("memory.update", { id: first.memory.id, metadata: { reviewed: true } });
  assert.equal(updated.memory.metadata.importance, 5);
  assert.equal(updated.memory.metadata.reviewed, true);
  assert.equal(updated.memory.text, undefined);
  const duplicateUpdate = await call("memory.update", { id: second.memory.id, text: first.memory.text || fetched.memory.text });
  assert.equal(duplicateUpdate.duplicate, true);

  const archived = await call("memory.vault", {
    action: "put",
    text: "Old archived note.",
    namespace: "demo",
    metadata: { archived: true },
  });
  const oldReport = await call("memory.clean", { namespace: "demo", maxAgeDays: 0 });
  assert.equal(oldReport.dryRun, true);
  assert.ok(oldReport.candidateCount >= 3);
  const cleanReport = await call("memory.clean", { namespace: "demo" });
  assert.ok(cleanReport.candidates.some((entry) => entry.id === archived.memory.id && entry.reasons.includes("irrelevant")));
  assert.equal(cleanReport.removedCount, 0);
  const unconfirmed = await call("memory.clean", { namespace: "demo", apply: true });
  assert.equal(unconfirmed.dryRun, true);
  assert.equal(unconfirmed.removedCount, 0);
  const cleaned = await call("memory.clean", { namespace: "demo", apply: true, confirmed: true });
  assert.ok(cleaned.removedCount >= 1);
  await assert.rejects(call("memory.vault", { action: "get", id: archived.memory.id }), /Memory not found/);

  const snapshot1 = await call("memory.snapshot", { action: "put", taskId: "task-1", state: { step: 1 } });
  const snapshot2 = await call("memory.snapshot", { action: "put", taskId: "task-1", state: { step: 2, items: ["a"] } });
  assert.equal(snapshot1.version, 1);
  assert.equal(snapshot2.version, 2);
  const historical = await call("memory.snapshot", { action: "get", taskId: "task-1", version: 1 });
  assert.deepEqual(historical.state, { step: 1 });
  await assert.rejects(
    call("memory.snapshot", { action: "get", taskId: "task-1", version: 0 }),
    /positive integer/,
  );
  const snapshot = await call("memory.snapshot", { action: "get", taskId: "task-1" });
  assert.deepEqual(snapshot.state, { step: 2, items: ["a"] });
  await assert.rejects(
    call("memory.snapshot", { action: "put", taskId: "task-1", namespace: "other", state: { step: 3 } }),
    /another namespace/,
  );
  const snapshots = await call("memory.snapshot", { action: "list" });
  assert.ok(snapshots.snapshots.some((entry) => entry.taskId === "task-1" && entry.version === 2));
  await call("memory.snapshot", { action: "delete", taskId: "task-1" });
  await assert.rejects(call("memory.snapshot", { action: "get", taskId: "task-1" }), /Snapshot not found/);

  const graph = await call("knowledge.graph", {
    action: "upsert",
    namespace: "graph",
    entities: [{ name: "SQLite", type: "technology" }, { name: "Agent", type: "person" }],
    relations: [{ source: "SQLite", target: "Agent", relation: "uses" }],
  });
  assert.equal(graph.graph.nodes.length, 2);
  assert.equal(graph.graph.edges.length, 1);
  const sqlite = graph.graph.nodes.find((node) => node.name === "SQLite");
  await assert.rejects(
    call("knowledge.graph", {
      action: "upsert", namespace: "other",
      relations: [{ source: sqlite.id, target: "Other", relation: "uses" }],
    }),
    /another namespace/,
  );
  const neighborhood = await call("knowledge.graph", { action: "query", namespace: "graph", entity: sqlite.id, depth: 1 });
  assert.ok(neighborhood.nodes.some((node) => node.name === "Agent"));
  assert.equal(neighborhood.edges[0].relation, "uses");
  const byName = await call("knowledge.graph", { action: "query", namespace: "graph", entity: "SQLite" });
  assert.equal(byName.nodes[0].name, "SQLite");
  const withMetadata = await call("knowledge.graph", { action: "query", namespace: "graph", entity: sqlite.id, includeMetadata: true });
  assert.deepEqual(withMetadata.nodes[0].metadata, {});
  const graphSearch = await call("knowledge.graph", { action: "query", namespace: "graph", query: "base de dados" });
  assert.ok(graphSearch.nodes.some((node) => node.name === "SQLite"));

  await call("knowledge.graph", {
    action: "upsert", namespace: "extract", entities: [{ name: "Unrelated", type: "topic" }],
  });
  const extracted = await call("knowledge.extract", {
    namespace: "extract",
    maxMemories: 4,
    documents: [{
      title: "Architecture",
      html: "<html><style>hidden</style><body><h1>Important decision</h1><p>SQLite is used by Agent for memory. Contact agent@example.com.</p><script>doNotExtract()</script></body></html>",
    }],
    conversations: [[{ role: "user", content: "Important: use PostgreSQL for persistent memory." }]],
    webPages: [{ url: "https://example.com/doc", html: "<p>Web fact: Rust provides static metrics.</p>" }],
  });
  assert.ok(extracted.memories.length > 0);
  assert.ok(extracted.counts.entities > 0);
  assert.ok(!extracted.graph.nodes.some((node) => node.name === "Unrelated"));
  assert.doesNotMatch(JSON.stringify(extracted), /doNotExtract|hidden/);
  assert.match(extracted.method, /no network request/);
  const extractedSearch = await call("memory.search", { query: "PostgreSQL", namespace: "extract" });
  assert.ok(extractedSearch.results.length > 0);
  const limited = await call("knowledge.extract", {
    namespace: "limited",
    maxMemories: 1,
    documents: ["First important fact.", "Second important fact."],
  });
  assert.equal(limited.memories.length, 1);
  assert.ok(limited.counts.relations <= 500);
  assert.equal(limited.counts.relationsTruncated, false);

  const largeText = `x${"\n".repeat(199999)}`;
  const large = await call("memory.vault", {
    action: "put", text: largeText, namespace: "large", includeText: true,
  });
  const largeGet = await call("memory.vault", { action: "get", id: large.memory.id });
  assert.equal(largeGet.memory.text.length, largeText.length);
});

test("memory tools validate input and are discoverable through MCP", async () => {
  await assert.rejects(call("memory.search", { query: "" }), /non-empty string/);
  await assert.rejects(call("memory.vault", { action: "put", text: "x", id: "../bad" }), /invalid characters/);
  await assert.rejects(call("memory.vault", { action: "list", namespace: 0 }), /namespace/);
  await assert.rejects(call("memory.vault", { action: "put", text: "x", path: "/tmp/not-allowed" }), /runtime environment/);
  await assert.rejects(call("knowledge.extract", { documents: [] }), /At least one/);
  await assert.rejects(call("knowledge.extract", { conversations: [["not-a-message"]] }), /message must be an object/);
  await assert.rejects(call("knowledge.extract", { documents: ["x"], maxMemories: true }), /maxMemories/);

  const response = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 401,
    method: "tools/call",
    params: { name: "list_agent_tools", arguments: { category: "memory" } },
  });
  assert.equal(response.result.structuredContent.tools.length, 7);
  assert.deepEqual(
    response.result.structuredContent.tools.map((tool) => tool.name).sort(),
    ["knowledge.extract", "knowledge.graph", "memory.clean", "memory.search", "memory.snapshot", "memory.update", "memory.vault"].sort(),
  );
  const list = await handleMcpMessage({ jsonrpc: "2.0", id: 402, method: "tools/list" });
  assert.equal(list.result.tools.length, 103);
});

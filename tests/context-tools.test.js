import test from "node:test";
import assert from "node:assert/strict";
import { executeAgentTool } from "../server/agent-tools.js";
import { executeContextTool } from "../server/context-tools.js";
import { estimateTokens } from "../server/token-budget.js";
import { handleMcpMessage } from "../mcp/server.js";
import { createVoiceForgeServer } from "../server/index.js";

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

test("context compression and diff return compact reviewable output", async () => {
  const compressed = await call("context.smart_context", {
    text: "Goal: ship safely. Decision: use SQLite. Important: keep authorization. Well, extra detail. ".repeat(20),
    maxTokens: 20,
  });
  assert.ok(estimateTokens(compressed.context) <= 20);
  assert.match(compressed.method, /extractive/);
  assert.equal(compressed.quality.reviewRequired, true);

  const diff = await call("context.diff_answer", {
    before: "one\ntwo\nthree",
    after: "one\nchanged\nthree\nfour",
  });
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.changes[0], { beforeStart: 2, afterStart: 2, before: ["two"], after: ["changed"] });
  assert.deepEqual(diff.changes[1], { beforeStart: 4, afterStart: 4, before: [], after: ["four"] });
  assert.doesNotMatch(JSON.stringify(diff.changes), /one|three/);

  const semantic = await call("context.semantic_diff", { before: "The cat sits.", after: "The cat sleeps." });
  assert.equal(semantic.exact, false);
  assert.ok(semantic.similarity >= 0 && semantic.similarity <= 1);
  assert.match(semantic.method, /not model-based/);
  assert.equal(semantic.reviewRequired, true);
});

test("recall and tool routing rank supplied candidates without executing", async () => {
  const recall = await call("context.recall", {
    query: "SQLite local",
    memories: ["Use SQLite for local data", "Authorize every request", "Unrelated recipe"],
    maxItems: 2,
  });
  assert.equal(recall.results[0].text, "Use SQLite for local data");
  assert.match(recall.method, /keyword overlap/);

  const noMatch = await call("context.recall", { query: "quantum", memories: ["SQLite local"] });
  assert.deepEqual(noMatch.results, []);
  assert.equal(noMatch.quality.reviewRequired, true);

  const routed = await call("context.tool_router", {
    task: "parse TypeScript source",
    tools: [
      { name: "mesh.create", description: "Create a mesh" },
      { name: "code.typescript_ast", description: "Parse TypeScript statically" },
      { name: "context.recall" },
    ],
  });
  assert.equal(routed.recommended.name, "code.typescript_ast");
  assert.equal(routed.executed, false);
  assert.match(routed.method, /validate/);
});

test("JSON shrink preserves scalar values and profiler reports redundancy", async () => {
  const input = { z: null, empty: "", zero: 0, no: false, list: [], nested: { value: 1 } };
  const shrunk = await call("context.json_shrink", { value: input, removeEmpty: true, sortKeys: true, includeJson: true });
  assert.deepEqual(shrunk.value, { no: false, nested: { value: 1 }, zero: 0 });
  assert.equal(shrunk.json, '{"nested":{"value":1},"no":false,"zero":0}');
  assert.deepEqual(input, { z: null, empty: "", zero: 0, no: false, list: [], nested: { value: 1 } });

  const profiled = await call("context.token_profiler", {
    text: "Same idea. Same idea. Well, this is a prompt.",
    optimizedText: "Same idea. This is a prompt.",
  });
  assert.equal(profiled.profiles[0].label, "prompt");
  assert.ok(profiled.profiles[0].repeatedSentences.length > 0);
  assert.ok(profiled.profiles[0].suggestions.some((suggestion) => /duplicate/i.test(suggestion)));
  assert.ok(profiled.beforeAfter.savedTokens >= 0);
});

test("prompt compilation, budgeting, and optimization validate their results", async () => {
  const compiled = await call("context.prompt_compiler", {
    instructions: "Use {{task}}. Follow {{missing}}.",
    sections: { Rules: ["Be concise", "Be safe"] },
    variables: { task: "summarize" },
  });
  assert.match(compiled.prompt, /Use summarize/);
  assert.match(compiled.prompt, /## Rules/);
  assert.deepEqual(compiled.missingVariables, ["missing"]);
  assert.equal(compiled.valid, false);

  const budget = await call("context.context_budget", {
    totalTokens: 30,
    instructions: "Follow the rules.",
    context: "A context sentence. Another context sentence.",
    result: "Expected result.",
  });
  assert.equal(budget.withinBudget, true);
  assert.ok(Object.values(budget.allocations).reduce((sum, value) => sum + value, 0) <= 30);
  for (const section of ["instructions", "context", "result"]) {
    assert.ok(estimateTokens(budget.selected[section]) <= budget.allocations[section]);
  }

  const optimized = await call("context.prompt_optimizer", { prompt: "Well, do this. Do this. Follow instructions." });
  assert.doesNotMatch(optimized.optimizedPrompt, /Well|Do this\. Do this/);
  assert.ok(optimized.beforeAfter.afterTokens <= optimized.beforeAfter.beforeTokens);
});

test("deduplication, summarization, and context management retain explicit limits", async () => {
  const deduplicated = await call("context.deduplicator", { text: "Same idea. Same idea. Another idea." });
  assert.equal(deduplicated.text, "Same idea.\nAnother idea.");
  assert.equal(deduplicated.removedCount, 1);
  assert.equal(deduplicated.quality.reviewRequired, false);

  const objects = await call("context.deduplicator", { items: [{ b: 2, a: 1 }, { a: 1, b: 2 }, { a: 3 }] });
  assert.equal(objects.items.length, 2);
  assert.equal(objects.removedCount, 1);

  const summary = await call("context.summarizer", { text: "First important fact. Second fact. Third fact.", maxTokens: 5 });
  assert.ok(estimateTokens(summary.summary) <= 5);
  assert.match(summary.method, /extractive/);
  assert.equal(summary.quality.reviewRequired, true);

  const managed = await call("context.manager", {
    sections: { rules: "Be safe. Be concise.", notes: "A note. Another note." },
    priorities: { rules: 2, notes: 1 },
    maxTokens: 8,
  });
  assert.ok(managed.selected.rules);
  assert.ok(managed.omitted.some((entry) => entry.section === "notes"));
  assert.ok(managed.remainingTokens >= 0);
});

test("context tools are available through MCP and HTTP", async (context) => {
  const list = await handleMcpMessage({ jsonrpc: "2.0", id: 201, method: "tools/list" });
  assert.equal(list.result.tools.length, 42);
  assert.ok(list.result.tools.some((tool) => tool.name === "context.smart_context"));

  const discovery = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 202,
    method: "tools/call",
    params: { name: "list_agent_tools", arguments: { category: "context" } },
  });
  assert.equal(discovery.result.structuredContent.tools.length, 14);

  const mcpResult = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 203,
    method: "tools/call",
    params: { name: "context.json_shrink", arguments: { value: { a: null, b: 1 }, removeEmpty: true } },
  });
  assert.equal(mcpResult.error, undefined);
  assert.deepEqual(mcpResult.result.structuredContent.value, { b: 1 });

  const server = createVoiceForgeServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/tools/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "context.diff_answer", arguments: { before: "a", after: "b" } }),
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.changed, true);
});

test("context tools reject invalid input without side effects", async () => {
  await assert.rejects(call("context.smart_context", { text: "" }), /non-empty string/);
  await assert.rejects(call("context.tool_router", { task: "x", tools: [] }), /at least one tool/);
  await assert.rejects(call("context.prompt_compiler", { instructions: "Hello {{name}}", variables: { name: {} } }), /scalar value/);
  assert.throws(() => executeContextTool("context.unknown", {}), /Unknown context tool/);
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  chunkText,
  createSpeechPlan,
  estimateTokens,
  normalizeSpeechText,
} from "../server/token-budget.js";

test("normalizes whitespace and estimates tokens", () => {
  assert.equal(normalizeSpeechText("  Hello\n\n world  "), "Hello\nworld");
  assert.equal(estimateTokens("four"), 1);
  assert.equal(estimateTokens(""), 0);
});

test("creates sentence-aware chunks", () => {
  const chunks = chunkText("One sentence. Another sentence. A third sentence.", 40);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 40));
});

test("reports estimated savings without changing the original input", () => {
  const input = "Well, hello. This is a test. Um, this is a test.";
  const plan = createSpeechPlan(input);
  assert.equal(plan.originalText, input);
  assert.ok(plan.metrics.optimizedTokens <= plan.metrics.originalTokens);
  assert.ok(plan.metrics.savedTokens >= 0);
  assert.equal(plan.metrics.chunkCount, plan.chunks.length);
  assert.match(plan.metrics.note, /estimates/);
});

test("can optionally remove exact duplicate sentences", () => {
  const plan = createSpeechPlan("Same idea. Same idea. Another idea.", {
    deduplicate: true,
    removeFiller: false,
  });
  assert.equal(plan.speechText, "Same idea. Another idea.");
});

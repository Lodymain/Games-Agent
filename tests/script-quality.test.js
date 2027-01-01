import test from "node:test";
import assert from "node:assert/strict";
import { analyzeScript, buildCreativeBrief } from "../server/script-quality.js";

test("quality analysis identifies generic wording", () => {
  const generic = analyzeScript(
    "In today's world, things are very important and you know what I mean. This is stuff like that and basically a game changer.",
  );
  assert.ok(generic.genericPhrases.length > 0);
  assert.ok(generic.score < 80);
});

test("quality analysis rewards specific and varied wording", () => {
  const specific = analyzeScript(
    "A focused coding session starts when you remove one distraction. For example, close the extra tabs before you begin. That small change gives your attention a clear boundary and makes the next hour more useful.",
  );
  assert.ok(specific.score >= 80);
  assert.equal(specific.issues.length, 0);
});

test("creative brief includes a structured agent prompt", () => {
  const brief = buildCreativeBrief({ topic: "focused coding sessions" });
  assert.match(brief.agentPrompt, /focused coding sessions/);
  assert.ok(brief.structure.length >= 4);
  assert.ok(brief.qualityChecklist.length >= 4);
});

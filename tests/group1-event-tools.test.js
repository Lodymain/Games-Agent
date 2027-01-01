import test from "node:test";
import assert from "node:assert/strict";
import { executeAgentTool } from "../server/agent-tools.js";
import { GROUP1_EVENT_TOOL_REGISTRY } from "../server/group1-event-tools.js";

const call = async (name, args) => (await executeAgentTool(name, args)).payload;
const emptyState = () => ({ sequence: 0, topics: [] });

async function expectError(name, args, code) {
  await assert.rejects(call(name, args), (error) => {
    if (code) assert.equal(error.code, code);
    return true;
  });
}

test("event.bus is registered with bounded pub/sub schema", () => {
  assert.equal(GROUP1_EVENT_TOOL_REGISTRY.length, 1);
  assert.equal(GROUP1_EVENT_TOOL_REGISTRY[0].name, "event.bus");
  assert.equal(GROUP1_EVENT_TOOL_REGISTRY[0].inputSchema.type, "object");
  assert.ok(GROUP1_EVENT_TOOL_REGISTRY[0].inputSchema.properties.dryRun);
  assert.ok(GROUP1_EVENT_TOOL_REGISTRY[0].inputSchema.properties.confirm);
});

test("event.bus supports confirmed standalone pub/sub and per-subscriber drain", async () => {
  const busId = "group1-event-standalone-test";
  await call("event.bus", { action: "reset", busId, confirm: true });
  const subscribed = await call("event.bus", { action: "subscribe", busId, topic: "news", subscriber: "alice", confirm: true });
  assert.equal(subscribed.subscribed, true);
  assert.equal(subscribed.committed, true);
  const published = await call("event.bus", { action: "publish", busId, topic: "news", payload: { hello: "world" }, confirm: true });
  assert.equal(published.delivered, 1);
  assert.equal(published.event.sequence, 1);
  const drained = await call("event.bus", { action: "drain", busId, topic: "news", subscriber: "alice", confirm: true });
  assert.equal(drained.eventCount, 1);
  assert.deepEqual(drained.events[0].payload, { hello: "world" });
  assert.equal(drained.queuedEvents, 0);
  await call("event.bus", { action: "reset", busId, confirm: true });
});

test("event.bus dry runs and state composition do not mutate the source", async () => {
  const initial = emptyState();
  const subscribed = await call("event.bus", { action: "subscribe", state: initial, topic: "pure", subscriber: "a", confirm: true });
  assert.equal(subscribed.transient, true);
  assert.equal(subscribed.committed, false);
  assert.equal(initial.topics.length, 0);
  const published = await call("event.bus", { action: "publish", state: subscribed.state, topic: "pure", payload: 1, confirm: true });
  assert.equal(published.state.topics[0].subscribers[0].events.length, 1);
  assert.equal(subscribed.state.topics[0].subscribers[0].events.length, 0);
  const drained = await call("event.bus", { action: "drain", state: published.state, topic: "pure", subscriber: "a", confirm: true });
  assert.equal(drained.events[0].payload, 1);
  assert.equal(published.state.topics[0].subscribers[0].events.length, 1);

  const busId = "group1-event-dry-run-test";
  await call("event.bus", { action: "reset", busId, confirm: true });
  await call("event.bus", { action: "subscribe", busId, topic: "dry", subscriber: "a", confirm: true });
  await call("event.bus", { action: "publish", busId, topic: "dry", payload: "committed", confirm: true });
  const preview = await call("event.bus", { action: "publish", busId, topic: "dry", payload: "preview", dryRun: true });
  assert.equal(preview.committed, false);
  assert.equal(preview.queuedEvents, 2);
  const inspected = await call("event.bus", { action: "inspect", busId });
  assert.equal(inspected.queuedEvents, 1);
  await call("event.bus", { action: "reset", busId, confirm: true });
});

test("event.bus requires confirmation and rejects malformed or excessive input", async () => {
  await expectError("event.bus", { action: "publish", busId: "group1-event-unconfirmed", topic: "x", payload: 1 }, "EVENT_BUS_CONFIRMATION_REQUIRED");
  await expectError("event.bus", { action: "drain", state: emptyState(), topic: "x", subscriber: "missing", confirm: true }, "EVENT_BUS_SUBSCRIBER_NOT_FOUND");
  await expectError("event.bus", { action: "publish", state: emptyState(), topic: "x", payload: "x".repeat(10001), confirm: true }, "EVENT_BUS_PAYLOAD_TOO_LARGE");
  const duplicateTopics = { sequence: 0, topics: [{ name: "x", subscribers: [] }, { name: "x", subscribers: [] }] };
  await expectError("event.bus", { action: "inspect", state: duplicateTopics }, "EVENT_BUS_STATE_INVALID");
  const fullQueue = {
    sequence: 100,
    topics: [{ name: "full", subscribers: [{ id: "a", events: Array.from({ length: 100 }, (_, index) => ({ sequence: index + 1, payload: null })) }] }],
  };
  await expectError("event.bus", { action: "publish", state: fullQueue, topic: "full", payload: "overflow", confirm: true }, "EVENT_BUS_QUEUE_FULL");
});

test("event.bus treats hostile payloads and path-like identifiers as inert data", async () => {
  const malicious = JSON.parse('{"__proto__":{"polluted":true}}');
  await expectError("event.bus", { action: "publish", state: emptyState(), topic: "x", payload: malicious, confirm: true }, "P2_UNSAFE_KEY");
  assert.equal({}.polluted, undefined);
  const result = await call("event.bus", { action: "subscribe", state: emptyState(), topic: "../topic", subscriber: "../subscriber", confirm: true });
  assert.equal(result.state.topics[0].name, "../topic");
  assert.match(result.method, /no network, daemon, filesystem/);
});

test("hub.run shares an isolated event bus across confirmed steps", async () => {
  const plan = {
    objective: "event bus integration",
    confirm: true,
    saveArtifact: false,
    steps: [
      { tool: "event.bus", args: { action: "subscribe", topic: "run", subscriber: "a" } },
      { tool: "event.bus", args: { action: "publish", topic: "run", payload: { x: 1 } } },
      { tool: "event.bus", args: { action: "drain", topic: "run", subscriber: "a" } },
    ],
  };
  const first = await call("hub.run", plan);
  const second = await call("hub.run", plan);
  assert.equal(first.failed, false);
  assert.equal(second.failed, false);
  assert.equal(first.calledCount, 3);
  const firstDrain = first.results.at(-1);
  const secondDrain = second.results.at(-1);
  assert.equal(firstDrain.eventCount, 1);
  assert.deepEqual(firstDrain.events[0].payload, { x: 1 });
  assert.equal(firstDrain.events[0].sequence, 1);
  assert.equal(secondDrain.events[0].sequence, 1, "a new hub.run must not inherit the previous run bus");
});

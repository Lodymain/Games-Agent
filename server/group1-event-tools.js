import {
  assertSafeKeys,
  canonicalize,
  p2Error,
  requireBoolean,
  requireEnum,
  requireNumber,
  requireObject,
  requireText,
} from "./p2-utils.js";

const MAX_TOPICS = 32;
const MAX_SUBSCRIBERS = 64;
const MAX_EVENTS_PER_SUBSCRIBER = 100;
const MAX_QUEUED_EVENTS = 1000;
const MAX_PAYLOAD_CHARACTERS = 10000;
const MAX_STATE_CHARACTERS = 100000;
const MAX_NAMED_BUSES = 32;

function invalid(message, code = "EVENT_BUS_INVALID", statusCode = 400) {
  throw p2Error(message, code, statusCode);
}

function emptyState() {
  return { sequence: 0, topics: [] };
}

function normalizeState(value) {
  if (value === undefined) return emptyState();
  const state = assertSafeKeys(canonicalize(requireObject(value, "state")), "state");
  if (JSON.stringify(state).length > MAX_STATE_CHARACTERS) invalid("Event bus state exceeds 100000 JSON characters.", "EVENT_BUS_STATE_TOO_LARGE", 413);
  const sequence = requireNumber(state.sequence, "state.sequence", { min: 0, max: 1000000000, integer: true });
  if (!Array.isArray(state.topics) || state.topics.length > MAX_TOPICS) invalid(`state.topics must contain 0–${MAX_TOPICS} topics.`, "EVENT_BUS_STATE_INVALID");
  let queuedEvents = 0;
  const topicNames = new Set();
  const topics = state.topics.map((topic, topicIndex) => {
    requireObject(topic, `state.topics[${topicIndex}]`);
    const name = requireText(topic.name, `state.topics[${topicIndex}].name`, { max: 100 });
    if (topicNames.has(name)) invalid(`Duplicate event topic: ${name}.`, "EVENT_BUS_STATE_INVALID");
    topicNames.add(name);
    if (!Array.isArray(topic.subscribers) || topic.subscribers.length > MAX_SUBSCRIBERS) invalid(`Topic ${name} must contain 0–${MAX_SUBSCRIBERS} subscribers.`, "EVENT_BUS_STATE_INVALID");
    const subscriberIds = new Set();
    const subscribers = topic.subscribers.map((subscriber, subscriberIndex) => {
      requireObject(subscriber, `state.topics[${topicIndex}].subscribers[${subscriberIndex}]`);
      const id = requireText(subscriber.id, `state.topics[${topicIndex}].subscribers[${subscriberIndex}].id`, { max: 100 });
      if (subscriberIds.has(id)) invalid(`Duplicate subscriber ${id} on topic ${name}.`, "EVENT_BUS_STATE_INVALID");
      subscriberIds.add(id);
      if (!Array.isArray(subscriber.events) || subscriber.events.length > MAX_EVENTS_PER_SUBSCRIBER) invalid(`Subscriber ${id} must contain 0–${MAX_EVENTS_PER_SUBSCRIBER} events.`, "EVENT_BUS_STATE_INVALID");
      const events = subscriber.events.map((event, eventIndex) => {
        requireObject(event, `state.topics[${topicIndex}].subscribers[${subscriberIndex}].events[${eventIndex}]`);
        const eventSequence = requireNumber(event.sequence, "event.sequence", { min: 1, max: 1000000000, integer: true });
        if (eventSequence > sequence) invalid("Event sequence cannot exceed state.sequence.", "EVENT_BUS_STATE_INVALID");
        if (!Object.hasOwn(event, "payload")) invalid("Event payload is required.", "EVENT_BUS_STATE_INVALID");
        const payload = assertSafeKeys(canonicalize(event.payload), "event.payload");
        if (JSON.stringify(payload).length > MAX_PAYLOAD_CHARACTERS) invalid("Event payload exceeds 10000 JSON characters.", "EVENT_BUS_PAYLOAD_TOO_LARGE", 413);
        return { sequence: eventSequence, payload };
      });
      queuedEvents += events.length;
      if (queuedEvents > MAX_QUEUED_EVENTS) invalid(`Event bus cannot contain more than ${MAX_QUEUED_EVENTS} queued events.`, "EVENT_BUS_TOO_LARGE", 413);
      return { id, events };
    });
    return { name, subscribers };
  });
  return { sequence, topics };
}

export function createEventBus(initialState) {
  return { state: normalizeState(initialState) };
}

const DEFAULT_BUS = createEventBus();
const NAMED_BUSES = new Map();

function resolveBus(args, context) {
  if (context?.eventBus) {
    if (args.state !== undefined) invalid("state is managed by hub.run; omit it when using the run bus.", "EVENT_BUS_STATE_CONFLICT");
    return { bus: context.eventBus, busId: null, transient: false, namedNew: false };
  }
  if (args.state !== undefined) return { bus: createEventBus(args.state), busId: null, transient: true, namedNew: false };
  if (args.busId !== undefined) {
    const busId = requireText(args.busId, "busId", { max: 100 });
    const existing = NAMED_BUSES.get(busId);
    if (existing) return { bus: existing, busId, transient: false, namedNew: false };
    if (NAMED_BUSES.size >= MAX_NAMED_BUSES) invalid(`At most ${MAX_NAMED_BUSES} named event buses may be retained.`, "EVENT_BUS_TOO_MANY_BUSES", 413);
    return { bus: createEventBus(), busId, transient: true, namedNew: true };
  }
  return { bus: DEFAULT_BUS, busId: null, transient: false, namedNew: false };
}

function topic(state, name, create = false) {
  let entry = state.topics.find((candidate) => candidate.name === name);
  if (!entry && create) {
    if (state.topics.length >= MAX_TOPICS) invalid(`Event bus cannot contain more than ${MAX_TOPICS} topics.`, "EVENT_BUS_TOO_MANY_TOPICS", 413);
    entry = { name, subscribers: [] };
    state.topics.push(entry);
  }
  return entry;
}

function subscriber(entry, id, create = false) {
  let item = entry.subscribers.find((candidate) => candidate.id === id);
  if (!item && create) {
    if (entry.subscribers.length >= MAX_SUBSCRIBERS) invalid(`Topic ${entry.name} cannot contain more than ${MAX_SUBSCRIBERS} subscribers.`, "EVENT_BUS_TOO_MANY_SUBSCRIBERS", 413);
    item = { id, events: [] };
    entry.subscribers.push(item);
  }
  return item;
}

function queuedEventCount(state) {
  return state.topics.reduce((total, entry) => total + entry.subscribers.reduce((sum, item) => sum + item.events.length, 0), 0);
}

function applyAction(action, args, state) {
  const topicName = ["subscribe", "unsubscribe", "publish", "drain"].includes(action)
    ? requireText(args.topic, "topic", { max: 100 })
    : null;
  const subscriberId = ["subscribe", "unsubscribe", "drain"].includes(action)
    ? requireText(args.subscriber, "subscriber", { max: 100 })
    : null;
  if (action === "subscribe") {
    const entry = topic(state, topicName, true);
    const existing = subscriber(entry, subscriberId);
    if (existing) return { subscribed: false, alreadySubscribed: true };
    subscriber(entry, subscriberId, true);
    return { subscribed: true, alreadySubscribed: false };
  }
  if (action === "unsubscribe") {
    const entry = topic(state, topicName);
    const existing = entry ? subscriber(entry, subscriberId) : null;
    if (!existing) return { unsubscribed: false };
    entry.subscribers = entry.subscribers.filter((item) => item.id !== subscriberId);
    return { unsubscribed: true };
  }
  if (action === "publish") {
    if (!Object.hasOwn(args, "payload")) invalid("publish requires a JSON payload.", "EVENT_BUS_PAYLOAD_REQUIRED");
    const payload = assertSafeKeys(canonicalize(args.payload), "payload");
    if (JSON.stringify(payload).length > MAX_PAYLOAD_CHARACTERS) invalid("Event payload exceeds 10000 JSON characters.", "EVENT_BUS_PAYLOAD_TOO_LARGE", 413);
    const entry = topic(state, topicName, true);
    if (state.sequence >= 1000000000) invalid("Event bus sequence limit reached.", "EVENT_BUS_TOO_LARGE", 413);
    const deliveries = entry.subscribers.length;
    const projectedEvents = queuedEventCount(state) + deliveries;
    if (projectedEvents > MAX_QUEUED_EVENTS) invalid(`Event bus cannot contain more than ${MAX_QUEUED_EVENTS} queued events.`, "EVENT_BUS_TOO_LARGE", 413);
    if (entry.subscribers.some((item) => item.events.length >= MAX_EVENTS_PER_SUBSCRIBER)) invalid(`A subscriber queue exceeds ${MAX_EVENTS_PER_SUBSCRIBER} events.`, "EVENT_BUS_QUEUE_FULL", 413);
    const event = { sequence: state.sequence + 1, payload };
    state.sequence = event.sequence;
    for (const item of entry.subscribers) item.events.push({ sequence: event.sequence, payload });
    return { delivered: deliveries, event };
  }
  if (action === "drain") {
    const entry = topic(state, topicName);
    const item = entry ? subscriber(entry, subscriberId) : null;
    if (!item) invalid(`Subscriber ${subscriberId} is not registered on topic ${topicName}.`, "EVENT_BUS_SUBSCRIBER_NOT_FOUND", 404);
    const events = item.events;
    item.events = [];
    return { events, eventCount: events.length };
  }
  if (action === "reset") return { reset: true };
  return {};
}

export async function executeGroup1EventTool(name, args = {}, context = {}) {
  if (name !== "event.bus") throw p2Error(`Unknown group 1 event tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
  const action = requireEnum(args.action || "inspect", "action", ["inspect", "subscribe", "unsubscribe", "publish", "drain", "reset"]);
  const dryRun = requireBoolean(args.dryRun, "dryRun", false);
  const confirm = requireBoolean(args.confirm, "confirm", false);
  const resolved = resolveBus(args, context);
  const mutation = action !== "inspect";
  if (mutation && !dryRun && !confirm && context?.confirmed !== true) {
    throw p2Error("Mutating event.bus requires confirm:true, or dryRun:true for a non-committing preview.", "EVENT_BUS_CONFIRMATION_REQUIRED", 403);
  }
  // Always apply to a clone so errors and dry runs cannot partially mutate a bus.
  const working = createEventBus(resolved.bus.state);
  const details = action === "reset" ? applyAction("reset", args, working.state) : applyAction(action, args, working.state);
  if (action === "reset") working.state = emptyState();
  if (JSON.stringify(working.state).length > MAX_STATE_CHARACTERS) invalid("Event bus state exceeds 100000 JSON characters.", "EVENT_BUS_STATE_TOO_LARGE", 413);
  const committed = mutation && !dryRun && (!resolved.transient || resolved.namedNew);
  if (committed && resolved.namedNew) NAMED_BUSES.set(resolved.busId, working);
  else if (committed) resolved.bus.state = working.state;
  const state = working.state;
  return {
    action,
    ...details,
    dryRun,
    committed,
    transient: resolved.transient && !committed,
    busId: resolved.busId,
    state,
    topicCount: state.topics.length,
    subscriberCount: state.topics.reduce((total, entry) => total + entry.subscribers.length, 0),
    queuedEvents: queuedEventCount(state),
    method: "bounded in-memory pub/sub; hub.run uses an isolated per-run bus; no network, daemon, filesystem, or persistent storage",
    limitations: "Direct mutations require confirm:true unless dryRun:true; standalone callers can pass the returned state or reuse a bounded busId.",
  };
}

export const GROUP1_EVENT_TOOL_REGISTRY = [
  {
    name: "event.bus",
    category: "hub",
    description: "EventBus: bounded in-memory pub/sub with subscribe, publish, drain, inspect, and reset; hub.run supplies an isolated per-run bus. Mutations require confirmation outside a confirmed run.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["inspect", "subscribe", "unsubscribe", "publish", "drain", "reset"] },
        busId: { type: "string", maxLength: 100, description: "Optional named standalone bus; hub.run ignores this and uses its own bus." },
        state: { type: "object", description: "Previous returned state for standalone composition; not accepted inside hub.run." },
        topic: { type: "string", maxLength: 100 },
        subscriber: { type: "string", maxLength: 100 },
        payload: { description: "JSON payload for publish; at most 10000 JSON characters." },
        dryRun: { type: "boolean", default: false, description: "Preview a mutation without committing it." },
        confirm: { type: "boolean", default: false, description: "Confirm a standalone in-memory mutation; hub.run confirmation covers its steps." },
      },
    },
  },
];

import { canonicalize, stableJson } from "./p2-utils.js";
import {
  array,
  boolean,
  compact,
  enumeration,
  group2Error,
  hash,
  identifier,
  integer,
  jsonValue,
  object,
  scanSecrets,
  text,
} from "./group2-utils.js";
import {
  currentCatalog,
  mutationDecision,
  normalizePlan,
  stateFor,
} from "./group2-shared.js";
import { saveGroup2Artifact } from "./group2-io.js";

const GENESIS = "0".repeat(64);
const MAX_CHAIN_ENTRIES = 200;
const MAX_CHAINS = 20;
const MAX_REPLAY_PLANS = 50;
const MAX_HANDLES = 200;
const MAX_SESSIONS = 100;
const MAX_CALLS = 100;

function invalid(message, code = "GROUP2_STATE_INVALID", statusCode = 400) {
  throw group2Error(message, code, statusCode);
}

function own(value, key) {
  return Object.hasOwn(value, key);
}

function valueInput(value, label) {
  if (typeof value === "string") return text(value, label, { max: 500000, allowEmpty: true });
  return jsonValue(value, label, 500000);
}

function suppliedValue(args, label = "value") {
  const keys = [label, "result", "data"].filter((key) => own(args, key));
  if (keys.length !== 1) invalid(`Provide exactly one of ${keys.join(" or ") || label}.`, "GROUP2_STATE_VALUE_REQUIRED");
  return valueInput(args[keys[0]], keys[0]);
}

function stateMap(context, kind, create) {
  return stateFor(context, kind, create);
}

function chainId(args) {
  return identifier(args.chainId ?? args.sessionId ?? "default", "chainId", { max: 100 });
}

function getChain(map, id, create = false) {
  let chain = map.get(id);
  if (!chain && create) {
    if (map.size >= MAX_CHAINS) invalid("Too many audit chains are retained; use a bounded chainId or verify a supplied chain.", "GROUP2_CHAIN_LIMIT", 413);
    chain = { entries: [], headHash: GENESIS };
    map.set(id, chain);
  }
  return chain || { entries: [], headHash: GENESIS };
}

function auditEntryHash(entry) {
  return hash(stableJson({ index: entry.index, event: entry.event, previousHash: entry.previousHash }));
}

function auditAppend(args, context) {
  const id = chainId(args);
  const decision = mutationDecision(args, context);
  const map = stateMap(context, "auditChains", () => new Map());
  const chain = getChain(map, id, !decision.dryRun);
  const value = suppliedValue(args, "event");
  const scanned = scanSecrets(value);
  const index = chain.entries.length;
  if (index >= MAX_CHAIN_ENTRIES) invalid("Audit chain is full; verify/export it before appending more entries.", "GROUP2_CHAIN_FULL", 413);
  const entry = { index, event: scanned.redacted, previousHash: chain.headHash };
  entry.hash = auditEntryHash(entry);
  if (!decision.dryRun) {
    chain.entries.push(entry);
    chain.headHash = entry.hash;
  }
  return {
    action: "append", chainId: id, index, hash: entry.hash, previousHash: entry.previousHash,
    entryCount: decision.dryRun ? index : chain.entries.length,
    secretFindings: scanned.findingCount, dryRun: decision.dryRun, committed: decision.committed,
    method: "bounded in-memory SHA-256 hash chain over secret-scanned/redacted JSON events; no persistent audit file was written",
    limitations: "The chain is process-local and isolated per hub.run bus; it is not a trusted timestamping or tamper-proof external log.",
  };
}

function suppliedChainEntries(args, map, id) {
  if (args.entries !== undefined) return array(args.entries, "entries", { min: 0, max: MAX_CHAIN_ENTRIES });
  if (args.chain !== undefined) {
    const chain = object(args.chain, "chain");
    if (!Array.isArray(chain.entries) || chain.entries.length > MAX_CHAIN_ENTRIES) invalid("chain.entries must contain at most 200 items.", "GROUP2_CHAIN_INVALID");
    return chain.entries;
  }
  return getChain(map, id).entries;
}

function auditVerify(args, context) {
  const id = chainId(args);
  const map = stateMap(context, "auditChains", () => new Map());
  const input = suppliedChainEntries(args, map, id);
  const errors = [];
  let previousHash = GENESIS;
  const checked = input.map((value, index) => {
    const entry = object(value, `entries[${index}]`);
    const entryIndex = integer(entry.index, `entries[${index}].index`, { min: 0, max: MAX_CHAIN_ENTRIES, fallback: index });
    if (entryIndex !== index) errors.push({ index, issue: "non-sequential-index" });
    const event = valueInput(entry.event, `entries[${index}].event`);
    const scanned = scanSecrets(event);
    const normalized = { index: entryIndex, event: scanned.redacted, previousHash: entry.previousHash };
    const expectedPrevious = index === 0 ? GENESIS : input[index - 1]?.hash;
    if (entry.previousHash !== expectedPrevious) errors.push({ index, issue: "previous-hash-mismatch" });
    const expectedHash = auditEntryHash(normalized);
    if (entry.hash !== expectedHash) errors.push({ index, issue: "entry-hash-mismatch" });
    previousHash = entry.hash || expectedHash;
    return { index: entryIndex, hash: entry.hash || expectedHash, previousHash: entry.previousHash, secretFindings: scanned.findingCount };
  });
  return {
    action: "verify", chainId: id, valid: errors.length === 0, errors: errors.slice(0, 100),
    entryCount: checked.length, headHash: previousHash,
    truncated: errors.length > 100,
    method: "read-only verification of bounded SHA-256 audit entries with sequential indexes and previous-hash links",
    limitations: "Verification detects accidental or supplied-chain tampering but does not establish a trusted external timestamp or identity.",
  };
}

function auditList(args, context) {
  const id = chainId(args);
  const map = stateMap(context, "auditChains", () => new Map());
  const chain = getChain(map, id);
  const entries = chain.entries.slice(-100).map((entry) => ({ index: entry.index, hash: entry.hash, previousHash: entry.previousHash, event: compact(entry.event, 2000) }));
  return {
    action: "list", chainId: id, entryCount: chain.entries.length, entries,
    headHash: chain.headHash, truncated: chain.entries.length > entries.length,
    method: "compact read-only listing of a process-local redacted audit chain; no file or network access",
  };
}

function replayId(args, planHash) {
  return identifier(args.planId || `g2run_${planHash.slice(0, 24)}`, "planId", { max: 100 });
}

function replayPlan(args) {
  if (args.plan !== undefined) return normalizePlan(args.plan);
  if (Array.isArray(args.steps)) return normalizePlan({ objective: args.objective || args.task || "replay", steps: args.steps });
  return normalizePlan(args);
}

async function dispatcher(context) {
  if (typeof context?.executeTool === "function") return context.executeTool;
  const { executeAgentTool } = await import("./agent-tools.js");
  return (name, args, toolContext) => executeAgentTool(name, args, toolContext);
}

function recordedPlan(map, args) {
  if (args.planId !== undefined) {
    const id = identifier(args.planId, "planId", { max: 100 });
    const record = map.get(id);
    if (!record) invalid(`Replay plan not found: ${id}.`, "GROUP2_REPLAY_NOT_FOUND", 404);
    return { id, ...record };
  }
  const plan = replayPlan(args);
  const planHash = hash(stableJson(plan));
  return { id: replayId(args, planHash), plan, planHash };
}

async function runReplay(args, context) {
  const action = enumeration(args.action || "record", "action", ["record", "replay", "compare"]);
  const map = stateMap(context, "replayPlans", () => new Map());
  if (action === "compare") {
    const leftRecord = recordedPlan(map, { ...args, plan: args.left ?? args.plan, planId: args.leftId });
    const rightRecord = recordedPlan(map, { ...args, plan: args.right ?? args.plan, planId: args.rightId });
    const left = leftRecord.plan || leftRecord.record?.plan;
    const right = rightRecord.plan || rightRecord.record?.plan;
    if (!left || !right) invalid("compare requires left/right plans or recorded planIds.", "GROUP2_REPLAY_COMPARE_REQUIRED");
    const leftHash = hash(stableJson(left));
    const rightHash = hash(stableJson(right));
    return { action, equal: stableJson(left) === stableJson(right), leftHash, rightHash, method: "canonical JSON comparison of explicit or recorded hub.run plans; no plan was executed" };
  }
  if (action === "record") {
    const plan = replayPlan(args);
    const planHash = hash(stableJson(plan));
    const id = replayId(args, planHash);
    const decision = mutationDecision(args, context);
    const existing = map.get(id);
    if (decision.dryRun) return { action, planId: id, planHash, recorded: false, dryRun: true, committed: false, method: "dry-run recording of a bounded hub.run plan; no plan was stored or executed" };
    if (existing && existing.planHash !== planHash) invalid("planId already identifies a different plan.", "GROUP2_REPLAY_ID_CONFLICT", 409);
    if (map.size >= MAX_REPLAY_PLANS && !existing) invalid("Too many replay plans are retained.", "GROUP2_REPLAY_LIMIT", 413);
    map.set(id, { plan, planHash });
    return { action, planId: id, planHash, recorded: true, dryRun: false, committed: true, method: "bounded process-local recording of an explicit hub.run plan; no step was executed" };
  }
  const record = recordedPlan(map, args);
  const plan = record.plan || record.record?.plan;
  const planHash = record.planHash || record.record?.planHash || hash(stableJson(plan));
  if (!plan) invalid("A recorded plan or explicit plan is required for replay.", "GROUP2_REPLAY_REQUIRED");
  const decision = mutationDecision(args, context, { defaultDryRun: true });
  const execute = await dispatcher(context);
  const hubArgs = {
    ...plan,
    confirm: !decision.dryRun,
    ...(args.authorized !== undefined ? { authorized: args.authorized } : {}),
    ...(args.allowSideEffects !== undefined ? { allowSideEffects: args.allowSideEffects } : {}),
    ...(args.allowTools !== undefined ? { allowTools: args.allowTools } : {}),
  };
  const dispatched = await execute("hub.run", hubArgs, { ...context, confirmed: decision.confirmed });
  const result = dispatched && own(dispatched, "payload") ? dispatched.payload : dispatched;
  return {
    action: "replay", planId: record.id, planHash, dryRun: decision.dryRun,
    result: compact(result, 20000), method: "explicit hub.run plan replay with dry-run by default; confirmation and side-effect authorization remain separate",
    limitations: "Replay executes only the recorded explicit plan and never recursively invokes run.replay; review authorization before confirmed replay.",
  };
}

function handleMap(context) {
  return stateMap(context, "resultHandles", () => new Map());
}

function handleId(value) {
  return identifier(value, "handle", { max: 100 });
}

function getHandle(map, value) {
  const id = handleId(value);
  const record = map.get(id);
  if (!record) invalid(`Result handle not found: ${id}.`, "GROUP2_HANDLE_NOT_FOUND", 404);
  return record;
}

function handleSummary(record) {
  return { handle: record.handle, sha256: record.sha256, bytes: record.bytes, sequence: record.sequence, secretFindings: record.secretFindings };
}

function sliceValue(value, offset, limit) {
  if (Array.isArray(value) || typeof value === "string") {
    const sliced = value.slice(offset, offset + limit);
    return { value: sliced, total: value.length, truncated: offset + limit < value.length };
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    return { value: Object.fromEntries(entries.slice(offset, offset + limit)), total: entries.length, truncated: offset + limit < entries.length };
  }
  return { value: offset === 0 && limit > 0 ? value : null, total: 1, truncated: offset > 0 };
}

async function resultHandles(args, context) {
  const action = enumeration(args.action || "store", "action", ["store", "slice", "get", "list", "delete"]);
  const map = handleMap(context);
  if (action === "list") {
    const records = [...map.values()].sort((left, right) => left.sequence - right.sequence).slice(-100);
    return { action, count: map.size, handles: records.map(handleSummary), truncated: map.size > records.length, method: "compact metadata-only listing of bounded process-local result handles" };
  }
  if (action === "get") {
    const record = getHandle(map, args.handle);
    return { action, ...handleSummary(record), value: compact(record.value, 20000), method: "bounded read of a process-local result handle; no artifact content is returned unless explicitly stored" };
  }
  if (action === "slice") {
    let record = null;
    let value;
    if (args.handle !== undefined) { record = getHandle(map, args.handle); value = record.value; }
    else value = suppliedValue(args);
    const offset = integer(args.offset, "offset", { min: 0, max: 1000000, fallback: 0 });
    const limit = integer(args.limit, "limit", { min: 1, max: 1000, fallback: 100 });
    const sliced = sliceValue(value, offset, limit);
    return {
      action, ...(record ? { handle: record.handle, sha256: record.sha256 } : {}),
      offset, limit, total: sliced.total, value: compact(sliced.value, 20000), truncated: sliced.truncated,
      method: "bounded array/string/object-entry slicing of an inline value or process-local result handle; no code was evaluated",
    };
  }
  if (action === "delete") {
    const record = getHandle(map, args.handle);
    const decision = mutationDecision(args, context);
    if (!decision.dryRun) map.delete(record.handle);
    return { action, handle: record.handle, deleted: !decision.dryRun, dryRun: decision.dryRun, committed: decision.committed, method: "confirmed deletion of a process-local result handle; ArtifactManager artifacts are not deleted" };
  }

  const value = suppliedValue(args);
  const scanned = scanSecrets(value);
  const storedValue = scanned.redacted;
  const serialized = stableJson(storedValue);
  const digest = hash(serialized);
  const id = args.handle === undefined ? `g2h_${digest.slice(0, 24)}` : handleId(args.handle);
  const existing = map.get(id);
  if (existing && existing.sha256 !== digest) invalid("handle already identifies a different value.", "GROUP2_HANDLE_CONFLICT", 409);
  const persist = boolean(args.persist, "persist", false);
  const implicitDryRun = persist && args.dryRun === undefined && args.confirm === undefined && args.confirmed === undefined;
  const decision = mutationDecision(implicitDryRun ? { ...args, dryRun: true } : args, context);
  const record = existing || { handle: id, value: storedValue, sha256: digest, bytes: Buffer.byteLength(serialized), sequence: map.size + 1, secretFindings: scanned.findingCount };
  let artifact = null;
  let planned = null;
  if (persist) {
    const saved = await saveGroup2Artifact(
      { ...args, confirm: args.confirm ?? (context?.confirmed === true ? true : undefined) },
      { id, name: args.name || `result-${id}`, content: serialized, extension: "json", mimeType: "application/json", metadata: { source: "result.handles", handle: id } },
    );
    artifact = saved.artifact;
    planned = saved.planned;
  }
  if (!decision.dryRun) {
    if (map.size >= MAX_HANDLES && !existing) invalid("Too many result handles are retained.", "GROUP2_HANDLE_LIMIT", 413);
    map.set(id, record);
  }
  return {
    action, ...handleSummary(record), summary: compact(storedValue, 2000),
    secretFindings: scanned.findingCount, persist, dryRun: decision.dryRun, committed: decision.committed,
    artifact, planned, method: "bounded process-local result handle with compact summary and optional dry-run-by-default ArtifactManager persistence",
    limitations: "Handles are ephemeral and isolated per hub.run bus; persistence requires an explicit write decision and does not provide authorization by itself.",
  };
}

function loopSessionId(args) {
  return identifier(args.sessionId || "default", "sessionId", { max: 100 });
}

function loopCall(args) {
  if (!own(args, "call")) invalid("call is required.", "GROUP2_LOOP_CALL_REQUIRED");
  if (typeof args.call === "string") return { tool: text(args.call, "call", { max: 200, allowEmpty: false }) };
  return object(args.call, "call");
}

function getLoopSession(map, id, create = false) {
  let session = map.get(id);
  if (!session && create) {
    if (map.size >= MAX_SESSIONS) invalid("Too many loop-guard sessions are retained.", "GROUP2_LOOP_LIMIT", 413);
    session = { calls: [] };
    map.set(id, session);
  }
  return session || { calls: [] };
}

function loopEvaluation(session, call, args) {
  const callHash = call === null ? null : hash(stableJson(call));
  const maxCalls = integer(args.maxCalls, "maxCalls", { min: 1, max: 1000, fallback: 20 });
  const maxRepeat = integer(args.maxRepeat, "maxRepeat", { min: 1, max: 1000, fallback: 3 });
  const repeatCount = callHash === null ? 0 : session.calls.filter((entry) => entry.callHash === callHash).length;
  const reasons = [];
  if (session.calls.length + (callHash === null ? 0 : 1) > maxCalls) reasons.push("maxCalls-exceeded");
  if (repeatCount >= maxRepeat) reasons.push("repeat-limit-exceeded");
  return { callHash, repeatCount, maxCalls, maxRepeat, blocked: reasons.length > 0, reasons };
}

async function loopGuard(args, context) {
  const action = enumeration(args.action || "check", "action", ["record", "check", "reset"]);
  const id = loopSessionId(args);
  const map = stateMap(context, "loopSessions", () => new Map());
  if (action === "reset") {
    const decision = mutationDecision(args, context);
    const existed = map.delete(id);
    return { action, sessionId: id, reset: !decision.dryRun, existed, dryRun: decision.dryRun, committed: decision.committed, method: "confirmed reset of a bounded process-local loop-guard session" };
  }
  const decision = action === "record" ? mutationDecision(args, context) : null;
  const session = getLoopSession(map, id, action === "record" && !decision.dryRun);
  const call = action === "record" || own(args, "call") ? loopCall(args) : null;
  const evaluation = loopEvaluation(session, call, args);
  if (action === "check") {
    return {
      action, sessionId: id, call: call ? compact(call, 2000) : null,
      callHash: evaluation.callHash, callCount: session.calls.length,
      repeatCount: evaluation.repeatCount, blocked: evaluation.blocked, reasons: evaluation.reasons,
      recent: session.calls.slice(-20).map((entry) => ({ sequence: entry.sequence, callHash: entry.callHash, tool: entry.tool })),
      method: "read-only bounded loop detection over recent calls in a process-local session; no call was executed",
      limitations: "Exact-call heuristics can miss semantically equivalent loops and do not prove that a call is safe.",
    };
  }
  const record = { sequence: session.calls.length + 1, callHash: evaluation.callHash, tool: typeof call.tool === "string" ? call.tool : null, call };
  if (!decision.dryRun) {
    session.calls.push(record);
    if (session.calls.length > MAX_CALLS) session.calls = session.calls.slice(-MAX_CALLS);
  }
  return {
    action, sessionId: id, call: compact(call, 2000), callHash: evaluation.callHash,
    callCount: decision.dryRun ? session.calls.length + 1 : session.calls.length,
    repeatCount: evaluation.repeatCount, blocked: evaluation.blocked, reasons: evaluation.reasons,
    dryRun: decision.dryRun, committed: decision.committed,
    method: "bounded process-local exact-call recording and repeat/max-call loop guard; no tool was executed by the guard",
    limitations: "State is ephemeral and isolated per hub.run bus; semantic loop detection and persistent rate limiting are not provided.",
  };
}

export async function executeGroup2StateTool(name, args = {}, context = {}) {
  if (name === "audit.chain") {
    const action = enumeration(args.action || "list", "action", ["append", "verify", "list"]);
    if (action === "append") return auditAppend(args, context);
    if (action === "verify") return auditVerify(args, context);
    return auditList(args, context);
  }
  if (name === "run.replay") return runReplay(args, context);
  if (name === "result.handles") return resultHandles(args, context);
  if (name === "loop.guard") return loopGuard(args, context);
  throw group2Error(`Unknown Group 2 state tool: ${name}`, "GROUP2_UNKNOWN_TOOL", 404);
}

const objectSchema = { type: "object" };
export const GROUP2_STATE_TOOL_REGISTRY = [
  {
    name: "audit.chain", category: "hub",
    description: "AuditChain: bounded process-local SHA-256 hash chaining of secret-scanned/redacted events with append, verify, and list actions.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["append", "verify", "list"] }, chainId: { type: "string", maxLength: 100 }, sessionId: { type: "string", maxLength: 100 }, event: {}, value: {}, data: {}, entries: { type: "array", maxItems: 200 }, chain: objectSchema, dryRun: { type: "boolean" }, confirm: { type: "boolean" }, confirmed: { type: "boolean" } } },
  },
  {
    name: "run.replay", category: "hub",
    description: "RunReplay: record, compare, and replay explicit hub.run plans with dry-run by default and independent confirmation/side-effect authorization.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["record", "replay", "compare"] }, planId: { type: "string", maxLength: 100 }, leftId: { type: "string" }, rightId: { type: "string" }, plan: objectSchema, left: objectSchema, right: objectSchema, objective: { type: "string" }, task: { type: "string" }, steps: { type: "array", maxItems: 20 }, dryRun: { type: "boolean" }, confirm: { type: "boolean" }, confirmed: { type: "boolean" }, authorized: { type: "boolean" }, allowSideEffects: { type: "boolean" }, allowTools: { type: "array", maxItems: 100 } } },
  },
  {
    name: "result.handles", category: "artifacts",
    description: "ResultHandles: store, slice, get, list, and delete bounded process-local result handles with compact summaries and optional dry-run ArtifactManager persistence.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["store", "slice", "get", "list", "delete"] }, handle: { type: "string", maxLength: 100 }, value: {}, result: {}, data: {}, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 1000 }, persist: { type: "boolean" }, name: { type: "string", maxLength: 200 }, dryRun: { type: "boolean" }, confirm: { type: "boolean" }, confirmed: { type: "boolean" } } },
  },
  {
    name: "loop.guard", category: "hub",
    description: "LoopGuard: bounded exact-call recording/check/reset for repeat and max-call loop heuristics in isolated process-local sessions.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["record", "check", "reset"] }, sessionId: { type: "string", maxLength: 100 }, call: {}, maxCalls: { type: "integer", minimum: 1, maximum: 1000 }, maxRepeat: { type: "integer", minimum: 1, maximum: 1000 }, dryRun: { type: "boolean" }, confirm: { type: "boolean" }, confirmed: { type: "boolean" } } },
  },
];

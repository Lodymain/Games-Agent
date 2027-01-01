import { performance } from "node:perf_hooks";
import { estimateTokens } from "./token-budget.js";
import { validateSchema, verifyResult } from "./validation.js";
import { assertSafeKeys, canonicalize, sha256, stableJson } from "./p2-utils.js";
import { createEventBus } from "./group1-event-tools.js";

const MAX_STEPS = 20;
const MAX_CANDIDATES = 100;
// The new config/api tools only inspect caller-supplied JSON. Keep external
// and persistent prefixes here; read-only inspection must not need side-effect authorization.
const SIDE_EFFECT_PREFIXES = ["web.", "db.", "memory.", "knowledge.", "file.", "artifact."];
const BLOCKED_WORKFLOW_TOOLS = new Set(["hub.workflow", "hub.run", "tool.benchmark"]);

function hubError(message, code = "HUB_INVALID_REQUEST", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function requireObject(value, label = "arguments") {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw hubError(`${label} must be an object.`);
  return value;
}

function requiredText(value, label, maximum = 200000) {
  if (typeof value !== "string" || !value.trim()) throw hubError(`${label} must be a non-empty string.`);
  if (value.length > maximum) throw hubError(`${label} is too large.`);
  return value;
}

function integer(value, fallback, minimum, maximum, label) {
  const resolved = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(resolved) || resolved < minimum || resolved > maximum) throw hubError(`${label} must be an integer from ${minimum} to ${maximum}.`);
  return resolved;
}

function toolList(context) {
  if (typeof context.listTools !== "function") throw hubError("Tool registry is unavailable.", "HUB_REGISTRY_UNAVAILABLE", 503);
  return context.listTools();
}

async function execute(context, name, args) {
  if (typeof context.executeTool !== "function") throw hubError("Tool dispatcher is unavailable.", "HUB_DISPATCH_UNAVAILABLE", 503);
  const result = await context.executeTool(name, args);
  return result && Object.hasOwn(result, "payload") ? result.payload : result;
}

function toolHasSideEffects(name) {
  return SIDE_EFFECT_PREFIXES.some((prefix) => name.startsWith(prefix))
    || name.startsWith("sprite.")
    || ["mesh.export_obj", "mesh.export_glb", "synthesize_speech"].includes(name);
}

function assertToolAllowed(name, args, tools) {
  if (!tools.some((tool) => tool.name === name)) throw hubError(`Unknown tool: ${name}.`, "HUB_UNKNOWN_TOOL", 404);
  if (BLOCKED_WORKFLOW_TOOLS.has(name)) throw hubError("Recursive workflows are not allowed.", "HUB_RECURSIVE_WORKFLOW");
  const sideEffect = toolHasSideEffects(name);
  const explicitlyAllowed = args.authorized === true
    && args.allowSideEffects === true
    && Array.isArray(args.allowTools)
    && args.allowTools.includes(name);
  if (sideEffect && !explicitlyAllowed) throw hubError(`Tool ${name} has side effects; explicit authorized:true, allowSideEffects:true, and an allowTools entry are required.`, "HUB_SIDE_EFFECTS_BLOCKED", 403);
}

function discover(args, context) {
  const query = typeof args.query === "string" ? args.query.toLocaleLowerCase() : "";
  const category = args.category;
  if (category !== undefined && typeof category !== "string") throw hubError("category must be a string.");
  const matchingTools = toolList(context).filter((tool) => {
    if (category && tool.category !== category) return false;
    if (!query) return true;
    return `${tool.name} ${tool.category} ${tool.description || ""}`.toLocaleLowerCase().includes(query);
  });
  const tools = matchingTools.slice(0, MAX_CANDIDATES);
  const includeSchema = args.includeSchema === true;
  const summaries = tools.map((tool) => ({
    name: tool.name,
    category: tool.category,
    description: tool.description,
    parameters: Object.keys(tool.inputSchema?.properties || {}),
    ...(includeSchema ? { inputSchema: tool.inputSchema } : {}),
  }));
  return {
    tools: summaries,
    count: summaries.length,
    truncated: matchingTools.length > tools.length,
    metrics: { estimatedTokens: estimateTokens(JSON.stringify(summaries)) },
  };
}

async function route(args, context) {
  const task = requiredText(args.task || args.objective, "task");
  const candidates = args.tools || toolList(context).map(({ name, description, category }) => ({ name, description, category })).slice(0, MAX_CANDIDATES);
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > MAX_CANDIDATES) throw hubError("tools must contain 1–100 candidates.");
  const result = await execute(context, "context.tool_router", { task, tools: candidates });
  return { ...result, discovery: args.tools ? "supplied" : "registry", executed: false };
}

function getPath(value, path) {
  if (!path) return value;
  let current = value;
  for (const part of path.split(".")) {
    if (!part || current === null || current === undefined || !Object.hasOwn(Object(current), part)) return undefined;
    current = current[part];
  }
  return current;
}

function resolveReferences(value, history, previous, depth = 0) {
  if (depth > 20) throw hubError("Argument reference nesting is too deep.");
  if (typeof value === "string") {
    if (value === "{{previous}}") return previous;
    const exact = value.match(/^\{\{\s*steps\.(\d+)\.result(?:\.([A-Za-z0-9_.-]+))?\s*\}\}$/);
    if (exact) {
      const step = history[Number(exact[1])];
      if (!step) throw hubError(`Reference to missing step ${exact[1]}.`);
      return getPath(step.result, exact[2]);
    }
    return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (original, reference) => {
      let replacement;
      if (reference === "previous") replacement = previous;
      else {
        const referenceMatch = reference.match(/^steps\.(\d+)\.result(?:\.(.+))?$/);
        if (!referenceMatch) return original;
        const step = history[Number(referenceMatch[1])];
        if (!step) throw hubError(`Reference to missing step ${referenceMatch[1]}.`);
        replacement = getPath(step.result, referenceMatch[2]);
      }
      if (replacement === undefined || replacement === null || typeof replacement === "object") throw hubError("Embedded references must resolve to scalar values.");
      return String(replacement);
    });
  }
  if (Array.isArray(value)) return value.map((item) => resolveReferences(item, history, previous, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveReferences(item, history, previous, depth + 1)]));
  return value;
}

function compactOutput(value) {
  if (value === undefined) return undefined;
  let text;
  try { text = JSON.stringify(value, (key, item) => Buffer.isBuffer(item) ? { bytes: item.length } : item); } catch { return "[unserializable result]"; }
  if (text === undefined) return String(value);
  if (text.length <= 4000) {
    try { return JSON.parse(text); } catch { return text; }
  }
  return { truncated: true, preview: text.slice(0, 4000), originalCharacters: text.length };
}

function artifactReferences(value, found = new Set(), seen = new Set(), depth = 0) {
  if (!value || typeof value !== "object" || depth > 20 || seen.has(value)) return found;
  seen.add(value);
  if (typeof value.url === "string" && value.url.startsWith("/api/artifacts/")) found.add(value.url);
  // Tool results are normally JSON, but keep this traversal bounded even for
  // a custom dispatcher result containing cycles or a very large object.
  for (const item of Object.values(value).slice(0, 1000)) artifactReferences(item, found, seen, depth + 1);
  return found;
}

async function workflow(args, context) {
  requiredText(args.objective, "objective");
  if (!Array.isArray(args.steps) || !args.steps.length || args.steps.length > MAX_STEPS) throw hubError(`steps must contain 1–${MAX_STEPS} items.`);
  const maxTokens = integer(args.maxTokens, 3000, 1, 100000, "maxTokens");
  const tools = toolList(context);
  for (const [index, step] of args.steps.entries()) {
    if (!step || typeof step !== "object" || typeof step.tool !== "string") throw hubError(`steps[${index}].tool is required.`);
    if (step.args !== undefined) requireObject(step.args, `steps[${index}].args`);
    assertToolAllowed(step.tool, args, tools);
    if (step.verify !== undefined && (!step.verify || typeof step.verify !== "object" || Array.isArray(step.verify))) throw hubError(`steps[${index}].verify must be an object.`);
  }

  const history = [];
  const summaries = [];
  const references = new Set();
  let previous;
  let failed = false;
  let budgetExceeded = false;
  for (const [index, step] of args.steps.entries()) {
    const resolvedArgs = resolveReferences(step.args || {}, history, previous);
    const result = await execute(context, step.tool, resolvedArgs);
    const verification = step.verify
      ? Object.hasOwn(step.verify, "expected")
        ? verifyResult(result, step.verify.schema, step.verify.expected)
        : verifyResult(result, step.verify.schema)
      : undefined;
    history.push({ index, tool: step.tool, result });
    previous = result;
    for (const reference of artifactReferences(result)) references.add(reference);
    const includeOutput = args.includeOutputs === true || step.includeOutput === true;
    summaries.push({
      index,
      tool: step.tool,
      status: verification && !verification.valid ? "failed" : "ok",
      ...(verification ? { verification } : {}),
      ...(includeOutput ? { output: compactOutput(result) } : {}),
    });
    let budgetStopped = false;
    if (estimateTokens(JSON.stringify(summaries)) > maxTokens) {
      budgetExceeded = true;
      budgetStopped = true;
      const last = summaries[summaries.length - 1];
      if (last.output !== undefined) last.output = { truncated: true, reason: "maxTokens" };
      if (estimateTokens(JSON.stringify(summaries)) > maxTokens) {
        delete last.output;
        last.truncated = true;
      }
    }
    if (verification && !verification.valid) {
      failed = true;
      if (args.stopOnError !== false) break;
    }
    if (budgetStopped) break;
  }
  return {
    steps: summaries,
    completedSteps: summaries.filter((step) => step.status === "ok").length,
    failed,
    budgetExceeded,
    artifactRefs: [...references],
    metrics: { estimatedTokens: estimateTokens(JSON.stringify(summaries)), maxTokens, outputsCompact: args.includeOutputs !== true },
    method: "sequential deterministic workflow; references are data lookups, never evaluated code",
  };
}

function runBoolean(value, label, fallback = false) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw hubError(`${label} must be a boolean.`);
  return value;
}

function runCompact(value, maximum = 1500) {
  if (value === undefined) return undefined;
  let text;
  try { text = JSON.stringify(value, (key, item) => Buffer.isBuffer(item) ? { bytes: item.length } : item); } catch { return "[unserializable result]"; }
  if (text === undefined) return String(value);
  if (text.length <= maximum) {
    try { return JSON.parse(text); } catch { return text; }
  }
  return { truncated: true, preview: text.slice(0, maximum), originalCharacters: text.length };
}

function runError(error) {
  return { code: error?.code || "HUB_TOOL_FAILED", message: String(error?.message || error || "Unknown error").slice(0, 500) };
}

function hasRunReference(value) {
  if (typeof value === "string") return value.includes("{{");
  if (Array.isArray(value)) return value.some(hasRunReference);
  if (value && typeof value === "object") return Object.values(value).some(hasRunReference);
  return false;
}

function assertRunReferences(value, stepIndex, depth = 0) {
  if (depth > 20) throw hubError("Argument reference nesting is too deep.");
  if (typeof value === "string") {
    for (const match of value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
      const reference = match[1].trim();
      if (reference === "previous" && stepIndex === 0) throw hubError("The first step cannot reference previous.");
      const referenceMatch = reference.match(/^steps\.(\d+)\.result(?:\.|$)/);
      if (referenceMatch && Number(referenceMatch[1]) >= stepIndex) {
        throw hubError(`Step ${stepIndex} cannot reference step ${referenceMatch[1]} before it has run.`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) assertRunReferences(item, stepIndex, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) assertRunReferences(item, stepIndex, depth + 1);
  }
}

function validateRunArguments(definition, args, index, skipReferences = false) {
  if (!definition.inputSchema || (skipReferences && hasRunReference(args))) return;
  const validation = validateSchema(args, definition.inputSchema);
  if (!validation.valid) {
    const detail = validation.errors.slice(0, 5).map((error) => `${error.path}: ${error.message}`).join("; ");
    throw hubError(`Invalid arguments for ${definition.name} at step ${index}: ${detail}`, "HUB_INVALID_ARGUMENTS");
  }
}

async function executeRunWithBinary(context, name, args, eventBus) {
  if (typeof context.executeTool !== "function") throw hubError("Tool dispatcher is unavailable.", "HUB_DISPATCH_UNAVAILABLE", 503);
  const dispatched = await context.executeTool(name, args, { eventBus, confirmed: true });
  return {
    result: dispatched && Object.hasOwn(dispatched, "payload") ? dispatched.payload : dispatched,
    binary: dispatched?.binary || null,
    mimeType: dispatched?.mimeType || null,
  };
}

function verifyRunResult(result, specification) {
  if (!specification) return undefined;
  // Use the same ResultVerifier path as hub.verify, including its distinction
  // between an omitted expected value and an explicitly supplied null.
  const verificationArgs = { result };
  if (Object.hasOwn(specification, "schema")) verificationArgs.schema = specification.schema;
  if (Object.hasOwn(specification, "expected")) verificationArgs.expected = specification.expected;
  return verify(verificationArgs);
}

function artifactSummary(saved) {
  const version = saved.versions?.at(-1) || saved;
  const url = saved.url || version.url;
  return {
    id: saved.id,
    version: saved.version ?? version.version,
    ...(saved.filename ? { filename: saved.filename } : {}),
    ...(url ? { url } : {}),
    ...(version.sha256 ? { sha256: version.sha256 } : {}),
    ...(version.bytes !== undefined ? { bytes: version.bytes } : {}),
  };
}

async function saveRunArtifact(context, args) {
  const saved = await execute(context, "artifact.save", args);
  return artifactSummary(saved);
}

function runArtifactExtension(result, mimeType, fallback) {
  const explicit = String(result?.extension || result?.format || "").toLowerCase().replace(/^\./, "");
  const fromMime = String(mimeType || "").split("/").at(-1) || "";
  const candidate = explicit || fromMime;
  const normalized = candidate === "text" ? "txt" : candidate === "yaml" ? "yaml" : candidate;
  return /^[a-z0-9]{1,10}$/.test(normalized) ? normalized : fallback;
}

async function saveRunStepArtifact(context, step, index, result, binary, mimeType, runHash) {
  let content;
  if (binary) {
    content = { dataBase64: binary.toString("base64"), extension: runArtifactExtension(result, mimeType, "bin"), mimeType: mimeType || "application/octet-stream" };
  } else if (result && typeof result.text === "string") {
    content = { content: result.text, extension: runArtifactExtension(result, result.mimeType, "txt"), mimeType: result.mimeType || "text/plain" };
  } else if (result && typeof result.dataBase64 === "string") {
    content = { dataBase64: result.dataBase64, extension: runArtifactExtension(result, result.mimeType, "bin"), mimeType: result.mimeType || "application/octet-stream" };
  } else {
    content = { content: JSON.stringify(runCompact(result, 4000) ?? null), extension: "json", mimeType: "application/json" };
  }
  const digest = sha256(content.content ?? content.dataBase64 ?? "");
  return saveRunArtifact(context, {
    ...content,
    id: `hubstep_${runHash.slice(0, 16)}_${index}_${digest.slice(0, 16)}`,
    name: `hub-${index + 1}-${step.tool}`,
    metadata: { source: "hub.run", runHash, step: index },
  });
}

function boundRunResponse(response) {
  if (JSON.stringify(response).length <= 100000) return response;
  response.objectiveTruncated = response.objective.length > 2000;
  response.objective = response.objective.slice(0, 2000);
  response.plan = response.plan.map((entry) => ({ ...entry, args: "[omitted to bound hub.run output]" }));
  for (const step of response.steps) delete step.output;
  response.results = response.results.map(() => "[omitted to bound hub.run output]");
  if (JSON.stringify(response).length > 100000) throw hubError("hub.run result exceeds 100000 JSON characters.", "HUB_OUTPUT_TOO_LARGE", 413);
  return response;
}

async function run(args, context) {
  let input;
  try { input = assertSafeKeys(canonicalize(args), "hub.run arguments"); } catch (error) { throw hubError(error.message, "HUB_INVALID_ARGUMENTS"); }
  if (JSON.stringify(input).length > 1000000) throw hubError("hub.run arguments exceed 1000000 JSON characters.", "HUB_INPUT_TOO_LARGE", 413);
  if (input.objective !== undefined && input.task !== undefined && input.objective !== input.task) throw hubError("Provide only one objective/task value.");
  const objective = requiredText(input.objective === undefined ? input.task : input.objective, "objective", 20000);
  if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > MAX_STEPS) throw hubError(`steps must contain 1–${MAX_STEPS} items.`);
  const confirmed = runBoolean(input.confirm, "confirm");
  for (const name of ["authorized", "allowSideEffects"]) {
    if (input[name] !== undefined && typeof input[name] !== "boolean") throw hubError(`${name} must be a boolean.`);
  }
  const maxTokens = integer(input.maxTokens, 3000, 1, 100000, "maxTokens");
  const includeOutputs = runBoolean(input.includeOutputs, "includeOutputs");
  const stopOnError = runBoolean(input.stopOnError, "stopOnError", true);
  if (input.saveArtifact !== undefined && input.saveArtifacts !== undefined && input.saveArtifact !== input.saveArtifacts) throw hubError("saveArtifact and saveArtifacts must agree when both are supplied.");
  const saveReportRequested = runBoolean(input.saveArtifact === undefined ? input.saveArtifacts : input.saveArtifact, "saveArtifact", true);
  const saveOutputsRequested = runBoolean(input.saveOutputs, "saveOutputs") || input.saveArtifacts === true;
  const sideEffectsAuthorized = input.authorized === true && input.allowSideEffects === true;
  const finalVerify = input.verify === undefined ? null : requireObject(input.verify, "verify");
  const allowTools = input.allowTools === undefined ? null : input.allowTools;
  if (allowTools !== null && (!Array.isArray(allowTools) || allowTools.length > 100 || allowTools.some((name) => typeof name !== "string" || !name.trim()))) throw hubError("allowTools must contain at most 100 tool names.");
  const allowed = allowTools === null ? null : new Set(allowTools);
  const tools = toolList(context);
  const definitions = new Map(tools.map((tool) => [tool.name, tool]));
  const steps = input.steps.map((step, index) => {
    if (!step || typeof step !== "object" || Array.isArray(step)) throw hubError(`steps[${index}] must be an object.`);
    const tool = requiredText(step.tool, `steps[${index}].tool`, 200);
    const definition = definitions.get(tool);
    if (!definition) throw hubError(`Unknown tool: ${tool}.`, "HUB_UNKNOWN_TOOL", 404);
    if (BLOCKED_WORKFLOW_TOOLS.has(tool)) throw hubError("Recursive workflows are not allowed.", "HUB_RECURSIVE_WORKFLOW");
    if (allowed && !allowed.has(tool)) throw hubError(`Tool ${tool} is not in allowTools.`, "HUB_TOOL_NOT_ALLOWED", 403);
    const stepArgs = step.args === undefined ? {} : requireObject(step.args, `steps[${index}].args`);
    const specification = step.verify === undefined ? null : requireObject(step.verify, `steps[${index}].verify`);
    assertRunReferences(stepArgs, index);
    validateRunArguments(definition, stepArgs, index, true);
    return {
      tool,
      args: stepArgs,
      ...(specification ? { verify: specification } : {}),
      save: runBoolean(step.save, `steps[${index}].save`),
      includeOutput: runBoolean(step.includeOutput, `steps[${index}].includeOutput`),
    };
  });
  const artifactSavingRequested = saveReportRequested || saveOutputsRequested || steps.some((step) => step.save);
  const artifactSavingBlocked = confirmed && artifactSavingRequested && !sideEffectsAuthorized;
  const saveReport = confirmed ? saveReportRequested && sideEffectsAuthorized : saveReportRequested;
  const saveOutputs = confirmed ? saveOutputsRequested && sideEffectsAuthorized : saveOutputsRequested;
  const planHash = sha256(stableJson({ objective, steps }));
  const plan = steps.map((step, index) => ({
    index,
    tool: step.tool,
    args: runCompact(step.args, 1000),
    ...(step.verify ? { verify: runCompact(step.verify, 1000) } : {}),
    ...(step.save ? { save: true } : {}),
  }));
  const base = {
    objective,
    planHash,
    plan,
    dryRun: !confirmed,
    confirmed,
    confirmationRequired: !confirmed,
    saveArtifact: saveReport,
    saveOutputs,
    sideEffectsAuthorized,
    artifactSavingBlocked,
    maxTokens,
    method: "bounded deterministic explicit-plan runner; dry-run by default; references are data lookups, never evaluated code; no autonomous planning or recursive workflows",
  };
  if (!confirmed) {
    const avoidedReport = steps.map((step, index) => ({ index, tool: step.tool, reason: "confirmation-required" }));
    const response = {
      ...base,
      executed: false,
      steps: steps.map((step, index) => ({ index, tool: step.tool, status: "planned" })),
      called: [], avoided: avoidedReport.map((entry) => entry.tool), avoidedReport,
      calledCount: 0, avoidedCount: avoidedReport.length, completedSteps: 0,
      results: [], failed: false, budgetExceeded: false, artifactRefs: [], artifacts: [], artifact: null,
    };
    response.metrics = { estimatedTokens: estimateTokens(JSON.stringify(response)), maxTokens, plannedSteps: steps.length };
    return boundRunResponse(response);
  }

  // confirm:true authorizes only the explicit, non-recursive plan. Side-effecting
  // tools need independent authorized/allowSideEffects flags and an explicit,
  // caller-supplied allowTools entry; never infer that entry from the plan.
  // These flags are caller assertions, not proof of human approval.
  const authorization = {
    ...input,
    authorized: input.authorized === true,
    allowSideEffects: input.allowSideEffects === true,
    allowTools,
  };
  for (const step of steps) assertToolAllowed(step.tool, authorization, tools);

  const history = Array(steps.length);
  const eventBus = createEventBus();
  const summaries = [];
  const called = [];
  const calledIndexes = new Set();
  const artifacts = [];
  const references = new Set();
  const seenCalls = new Map();
  const processed = new Set();
  let previous;
  let failed = false;
  let budgetExceeded = false;
  let stopReason = null;

  for (const [index, step] of steps.entries()) {
    let resolvedArgs;
    try {
      resolvedArgs = resolveReferences(step.args, history, previous);
      resolvedArgs = assertSafeKeys(canonicalize(resolvedArgs), `steps[${index}].args`);
      validateRunArguments(definitions.get(step.tool), resolvedArgs, index);
    } catch (error) {
      processed.add(index);
      failed = true;
      summaries.push({ index, tool: step.tool, status: "avoided", reason: "invalid-resolved-arguments", error: runError(error) });
      if (stopOnError) { stopReason = "stopped-after-failure"; break; }
      continue;
    }
    let callKey;
    try { callKey = `${step.tool}\n${stableJson(resolvedArgs)}`; } catch (error) {
      processed.add(index);
      failed = true;
      summaries.push({ index, tool: step.tool, status: "avoided", reason: "invalid-resolved-arguments", error: runError(error) });
      if (stopOnError) { stopReason = "stopped-after-failure"; break; }
      continue;
    }
    if (seenCalls.has(callKey)) {
      processed.add(index);
      summaries.push({ index, tool: step.tool, status: "avoided", reason: "duplicate-call", duplicateOf: seenCalls.get(callKey) });
      continue;
    }
    seenCalls.set(callKey, index);
    processed.add(index);
    let dispatched;
    try { dispatched = await executeRunWithBinary(context, step.tool, resolvedArgs, eventBus); } catch (error) {
      called.push(step.tool);
      calledIndexes.add(index);
      history[index] = { index, tool: step.tool, result: undefined };
      previous = undefined;
      failed = true;
      summaries.push({ index, tool: step.tool, status: "failed", error: runError(error) });
      if (stopOnError) { stopReason = "stopped-after-failure"; break; }
      continue;
    }
    const { result, binary, mimeType } = dispatched;
    called.push(step.tool);
    calledIndexes.add(index);
    history[index] = { index, tool: step.tool, result };
    previous = result;
    for (const reference of artifactReferences(result)) references.add(reference);
    const verification = verifyRunResult(result, step.verify);
    const summary = {
      index,
      tool: step.tool,
      status: verification && !verification.valid ? "failed" : "ok",
      ...(verification ? { verification } : {}),
    };
    if (includeOutputs || step.includeOutput) summary.output = runCompact(result, 2000);
    summaries.push(summary);
    if (verification && !verification.valid) failed = true;

    if (step.save || saveOutputsRequested) {
      if (artifactSavingBlocked) summary.artifactAvoided = "side-effects-not-authorized";
      else if (verification && !verification.valid) summary.artifactAvoided = "verification-failed";
      else {
        try {
          const saved = await saveRunStepArtifact(context, step, index, result, binary, mimeType, planHash);
          artifacts.push(saved);
          summary.artifact = saved;
          if (saved.url) references.add(saved.url);
        } catch (error) {
          summary.status = "failed";
          summary.artifactError = runError(error);
          failed = true;
        }
      }
    }

    let budgetStopped = false;
    if (estimateTokens(JSON.stringify(summaries)) > maxTokens) {
      budgetExceeded = true;
      budgetStopped = true;
      const last = summaries.at(-1);
      if (last.output !== undefined) last.output = { truncated: true, reason: "maxTokens" };
      if (estimateTokens(JSON.stringify(summaries)) > maxTokens) {
        delete last.output;
        last.truncated = true;
      }
    }
    if (failed && stopOnError) { stopReason = "stopped-after-failure"; break; }
    if (budgetStopped) { stopReason = "token-budget"; break; }
  }

  for (let index = 0; index < steps.length; index += 1) {
    if (processed.has(index)) continue;
    summaries.push({ index, tool: steps[index].tool, status: "avoided", reason: stopReason || "not-reached" });
  }
  summaries.sort((left, right) => left.index - right.index);
  const avoidedReport = summaries.filter((step) => step.status === "avoided").map((step) => ({
    index: step.index, tool: step.tool, reason: step.reason, ...(step.duplicateOf !== undefined ? { duplicateOf: step.duplicateOf } : {}), ...(step.error ? { error: step.error } : {}),
  }));
  const results = [...calledIndexes].sort((left, right) => left - right).map((index) => {
    const record = history.find((entry) => entry?.index === index);
    const value = runCompact(record?.result, 1500);
    return value === undefined ? null : value;
  });
  const finalRecord = [...history].filter(Boolean).at(-1);
  const finalVerification = finalVerify ? verifyRunResult(finalRecord?.result, finalVerify) : undefined;
  const response = {
    ...base,
    executed: calledIndexes.size > 0,
    steps: summaries,
    called,
    avoided: avoidedReport.map((entry) => entry.tool),
    avoidedReport,
    calledCount: calledIndexes.size,
    avoidedCount: avoidedReport.length,
    completedSteps: summaries.filter((step) => step.status === "ok").length,
    results,
    failed,
    budgetExceeded,
    ...(finalVerification ? { verification: finalVerification } : {}),
    artifactRefs: [...references],
    artifacts,
    artifact: null,
  };

  if (saveReport) {
    const report = {
      objective: objective.slice(0, 2000),
      ...(objective.length > 2000 ? { objectiveTruncated: true } : {}),
      planHash,
      confirmed: true,
      called,
      avoided: response.avoided,
      steps: summaries.map((step) => {
        const record = history.find((entry) => entry?.index === step.index);
        return {
          index: step.index,
          tool: step.tool,
          status: step.status,
          ...(step.reason ? { reason: step.reason } : {}),
          ...(step.verification ? { verification: step.verification } : {}),
          ...(step.error ? { error: step.error } : {}),
          ...(record && record.result !== undefined ? { output: compactOutput(record.result) } : {}),
        };
      }),
      failed,
      budgetExceeded,
      artifactRefs: [...references],
    };
    try {
      const content = JSON.stringify(report);
      const reportHash = sha256(JSON.parse(content));
      const saved = await saveRunArtifact(context, {
        id: `hub_${reportHash.slice(0, 32)}`,
        name: `hub-run-${reportHash.slice(0, 12)}`,
        content,
        extension: "json",
        mimeType: "application/json",
        metadata: { source: "hub.run", runHash: planHash },
      });
      response.artifact = saved;
      artifacts.push(saved);
      if (saved.url) references.add(saved.url);
    } catch (error) {
      response.artifactError = runError(error);
    }
  } else if (artifactSavingBlocked) {
    response.artifactAvoided = "side-effects-not-authorized";
  }
  response.artifactRefs = [...references];
  response.metrics = { estimatedTokens: estimateTokens(JSON.stringify(response)), maxTokens, plannedSteps: steps.length, calledSteps: calledIndexes.size, avoidedSteps: avoidedReport.length };
  response.metrics.estimatedTokens = estimateTokens(JSON.stringify(response));
  return boundRunResponse(response);
}

function verify(args) {
  if (!Object.hasOwn(args, "result")) throw hubError("result is required.");
  const hasExpected = Object.hasOwn(args, "expected");
  const result = hasExpected ? verifyResult(args.result, args.schema, args.expected) : verifyResult(args.result, args.schema);
  return result;
}

function pythonDocstringText(value) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"""', "'''")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ");
}

function makeTool(args) {
  const name = requiredText(args.name, "name", 80);
  if (!/^[a-z][a-z0-9_.-]*$/.test(name)) throw hubError("name must start with a lowercase letter and contain only safe identifier characters.");
  const description = requiredText(args.description, "description", 2000);
  const schema = args.inputSchema === undefined ? { type: "object", properties: {} } : requireObject(args.inputSchema, "inputSchema");
  const language = args.language || "javascript";
  if (!["javascript", "python"].includes(language)) throw hubError("language must be javascript or python.");
  const moduleName = name.replace(/[^A-Za-z0-9_]/g, "_");
  const functionName = `tool_${moduleName}`;
  const schemaText = JSON.stringify(schema, null, 2);
  const files = language === "python" ? [
    {
      name: `${moduleName}.py`,
      language,
      content: `\"\"\"${pythonDocstringText(description)}\"\"\"\nimport json\n\nSCHEMA = json.loads(${JSON.stringify(schemaText)})\n\ndef ${functionName}(value):\n    # TODO: implement the reviewed operation.\n    return value\n`,
    },
    {
      name: `${moduleName}_test.py`,
      language,
      content: `import unittest\nfrom ${moduleName} import ${functionName}\n\nclass Test(unittest.TestCase):\n    def test_identity_template(self):\n        self.assertEqual(${functionName}({\"ok\": True}), {\"ok\": True})\n\nif __name__ == \"__main__\":\n    unittest.main()\n`,
    },
  ] : [
    {
      name: `${name}.js`,
      language,
      content: `/** ${description.replaceAll("*/", "* /")} */\nexport const schema = ${schemaText};\n\nexport function ${functionName}(value) {\n  // TODO: implement the reviewed operation.\n  return value;\n}\n`,
    },
    {
      name: `${name}.test.js`,
      language,
      content: `import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { ${functionName} } from \"./${name}.js\";\n\ntest(\"template identity\", () => {\n  assert.deepEqual(${functionName}({ ok: true }), { ok: true });\n});\n`,
    },
  ];
  files.push({ name: `${name}.schema.json`, language: "json", content: `${schemaText}\n` });
  return {
    files,
    executed: false,
    warning: "Deterministic templates only. Review, complete, and test generated code before use; no files were written or executed.",
  };
}

async function benchmark(args, context) {
  const name = requiredText(args.tool, "tool", 200);
  const tools = toolList(context);
  assertToolAllowed(name, args, tools);
  const iterations = integer(args.iterations, 5, 1, 20, "iterations");
  const input = args.arguments === undefined ? {} : requireObject(args.arguments, "arguments");
  const durations = [];
  const heapBefore = process.memoryUsage().heapUsed;
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now();
    await execute(context, name, input);
    durations.push(performance.now() - started);
  }
  const heapAfter = process.memoryUsage().heapUsed;
  const total = durations.reduce((sum, value) => sum + value, 0);
  return {
    tool: name,
    iterations,
    timings: { totalMs: Number(total.toFixed(3)), meanMs: Number((total / iterations).toFixed(3)), minMs: Number(Math.min(...durations).toFixed(3)), maxMs: Number(Math.max(...durations).toFixed(3)) },
    memory: { heapBefore, heapAfter, heapDelta: heapAfter - heapBefore },
    method: "local benchmark; outputs are discarded and side-effect tools require explicit workflow authorization",
  };
}

export async function executeHubTool(name, args = {}, context = {}) {
  requireObject(args);
  if (name === "hub.discover") return discover(args, context);
  if (name === "hub.route") return route(args, context);
  if (name === "hub.run") return run(args, context);
  if (name === "hub.workflow") return workflow(args, context);
  if (name === "hub.verify") return verify(args);
  if (name === "tool.make") return makeTool(args);
  if (name === "tool.benchmark") return benchmark(args, context);
  throw hubError(`Unknown hub tool: ${name}`, "HUB_UNKNOWN_TOOL", 404);
}

export const HUB_TOOL_REGISTRY = [
  {
    name: "hub.discover",
    category: "hub",
    description: "CapabilityDiscovery: filter registered tools and return compact parameter names; full schemas only on explicit request.",
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 200 }, category: { type: "string" }, includeSchema: { type: "boolean" } } },
  },
  {
    name: "hub.route",
    category: "hub",
    description: "ToolRouter: rank registry or supplied tool candidates for an objective without executing them.",
    inputSchema: { type: "object", properties: { objective: { type: "string" }, task: { type: "string" }, tools: { type: "array", maxItems: 100 } }, anyOf: [{ required: ["objective"] }, { required: ["task"] }] },
  },
  {
    name: "hub.workflow",
    category: "hub",
    description: "WorkflowEngine: execute an allowlisted sequence with data references, per-step verification, compact outputs, and artifact references.",
    inputSchema: {
      type: "object",
      properties: {
        objective: { type: "string" },
        steps: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", properties: { tool: { type: "string" }, args: { type: "object" }, verify: { type: "object" }, includeOutput: { type: "boolean" } }, required: ["tool"] } },
        maxTokens: { type: "integer", minimum: 1, maximum: 100000 },
        includeOutputs: { type: "boolean" },
        stopOnError: { type: "boolean" },
        authorized: { type: "boolean" },
        allowSideEffects: { type: "boolean" },
        allowTools: { type: "array", items: { type: "string" } },
      },
      required: ["objective", "steps"],
    },
  },
  {
    name: "hub.run",
    category: "hub",
    description: "HubRun: execute a bounded explicit plan after confirmation; dry-run reports called/avoided tools and verifies results. Confirmation does not authorize side effects or prove human approval; side-effecting steps require explicit authorized/allowSideEffects flags and an explicit allowTools entry, and ArtifactManager writes require the two authorization flags.",
    inputSchema: {
      type: "object",
      properties: {
        objective: { type: "string", maxLength: 20000 },
        task: { type: "string", maxLength: 20000 },
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              tool: { type: "string" },
              args: { type: "object" },
              verify: { type: "object" },
              includeOutput: { type: "boolean" },
              save: { type: "boolean" },
            },
            required: ["tool"],
          },
        },
        confirm: { type: "boolean", default: false, description: "Confirm plan execution only; does not authorize side effects or prove human approval." },
        maxTokens: { type: "integer", minimum: 1, maximum: 100000 },
        includeOutputs: { type: "boolean" },
        stopOnError: { type: "boolean" },
        saveArtifact: { type: "boolean", default: true, description: "Request a report; writing requires authorized:true and allowSideEffects:true." },
        saveArtifacts: { type: "boolean" },
        saveOutputs: { type: "boolean", description: "Request output saving; writing requires authorized:true and allowSideEffects:true." },
        verify: { type: "object" },
        authorized: { type: "boolean", description: "Caller assertion required for side effects; confirm:true does not imply it and this flag does not prove human approval." },
        allowSideEffects: { type: "boolean", description: "Caller assertion permitting side-effecting steps and ArtifactManager writes; does not prove human approval." },
        allowTools: { type: "array", maxItems: 100, items: { type: "string" }, description: "Explicit caller-supplied allowlist required for every side-effecting step; never inferred from steps." },
      },
      anyOf: [{ required: ["objective", "steps"] }, { required: ["task", "steps"] }],
    },
  },
  {
    name: "hub.verify",
    category: "hub",
    description: "ResultVerifier: check a tool result against a schema and optional deep expected value.",
    inputSchema: { type: "object", properties: { result: {}, schema: { type: "object" }, expected: {} }, required: ["result"] },
  },
  {
    name: "tool.make",
    category: "hub",
    description: "ToolMaker: generate reviewable JavaScript/Python module, schema, and test templates without writing or executing them.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, description: { type: "string" }, inputSchema: { type: "object" }, language: { type: "string", enum: ["javascript", "python"] } }, required: ["name", "description"] },
  },
  {
    name: "tool.benchmark",
    category: "hub",
    description: "ToolBenchmark: measure local duration and heap deltas for an allowlisted tool while discarding outputs.",
    inputSchema: { type: "object", properties: { tool: { type: "string" }, arguments: { type: "object" }, iterations: { type: "integer", minimum: 1, maximum: 20 }, authorized: { type: "boolean" }, allowSideEffects: { type: "boolean" }, allowTools: { type: "array" } }, required: ["tool"] },
  },
];

import { canonicalize } from "./p2-utils.js";
import { group2Error, group2HasSideEffects, object } from "./group2-utils.js";

const globalStates = new Map();
const runStates = new WeakMap();

/** Process-local state is isolated by the per-run event bus when one exists. */
export function stateFor(context, kind, create) {
  let states;
  if (context?.eventBus && typeof context.eventBus === "object") {
    states = runStates.get(context.eventBus);
    if (!states) { states = new Map(); runStates.set(context.eventBus, states); }
  } else {
    states = globalStates;
  }
  if (!states.has(kind)) states.set(kind, create());
  return states.get(kind);
}

export function mutationDecision(args, context = {}, { defaultDryRun = false } = {}) {
  const dryRun = args.dryRun === undefined ? defaultDryRun : args.dryRun;
  if (typeof dryRun !== "boolean") throw group2Error("dryRun must be a boolean.", "GROUP2_INVALID_BOOLEAN");
  for (const key of ["confirm", "confirmed"]) {
    if (args[key] !== undefined && typeof args[key] !== "boolean") throw group2Error(`${key} must be a boolean.`, "GROUP2_INVALID_BOOLEAN");
  }
  const confirmed = context?.confirmed === true || args.confirm === true || args.confirmed === true;
  if (!dryRun && !confirmed) throw group2Error("This mutation requires confirm:true (or confirmed:true), or dryRun:true for a preview.", "GROUP2_CONFIRMATION_REQUIRED", 403);
  return { dryRun, confirmed, committed: !dryRun && confirmed };
}

export async function currentCatalog(context) {
  if (typeof context?.listTools === "function") return context.listTools();
  // Lazy resolution avoids a module-initialization cycle with tool-registry.
  const { TOOL_REGISTRY } = await import("./tool-registry.js");
  return TOOL_REGISTRY;
}

export function normalizePlan(value, label = "plan") {
  let plan = value;
  if (Array.isArray(plan)) plan = { steps: plan };
  const input = object(plan, label);
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 20) {
    throw group2Error(`${label}.steps must contain 1–20 items.`, "GROUP2_PLAN_INVALID");
  }
  const steps = input.steps.map((step, index) => {
    const item = object(step, `${label}.steps[${index}]`);
    if (typeof item.tool !== "string" || !item.tool.trim() || item.tool.length > 200) {
      throw group2Error(`${label}.steps[${index}].tool must be a bounded tool name.`, "GROUP2_PLAN_INVALID");
    }
    if (item.args !== undefined) object(item.args, `${label}.steps[${index}].args`);
    return canonicalize(item);
  });
  return canonicalize({ ...input, steps });
}

const EXTERNAL_PREFIXES = ["web.", "db.", "memory.", "knowledge.", "file.", "artifact."];
const EXTERNAL_NAMES = new Set(["mesh.export_obj", "mesh.export_glb", "sprite.create", "sprite.operations", "sprite.sheet", "synthesize_speech"]);

/** Conservative external-effect classification used by HUB allowlists and impact reports. */
export function externalSideEffect(name, args = {}) {
  if (["config.files", "backup.physical", "result.handles", "savings.report"].includes(name)) return group2HasSideEffects(name, args);
  return EXTERNAL_PREFIXES.some((prefix) => name.startsWith(prefix)) || EXTERNAL_NAMES.has(name);
}

export function isRecursiveWorkflowTool(name) {
  return ["hub.workflow", "hub.run", "tool.benchmark", "run.replay"].includes(name);
}

import path from "node:path";
import { TextDecoder } from "node:util";
import { estimateTokens } from "./token-budget.js";
import { canonicalize, stableJson } from "./p2-utils.js";
import {
  array,
  boolean,
  clipText,
  compact,
  enumeration,
  group2Error,
  hash,
  integer,
  jsonValue,
  object,
  pathRisk,
  scanSecrets,
  text,
} from "./group2-utils.js";
import { currentCatalog, externalSideEffect, normalizePlan } from "./group2-shared.js";
import { saveGroup2Artifact } from "./group2-io.js";
import {
  WORKSPACE_LIMITS,
  listWorkspaceFiles,
  readWorkspaceFile,
  workspaceDisabled,
} from "./workspace.js";

const MAX_CATALOG_ITEMS = 200;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

function invalid(message, code = "GROUP2_PLANNING_INVALID", statusCode = 400) {
  throw group2Error(message, code, statusCode);
}

function own(value, key) {
  return Object.hasOwn(value, key);
}

const PROFILES = Object.freeze({
  core: { categories: ["3d", "sprites", "language", "hub"], maxTokens: 12000, description: "Core creative and orchestration catalog" },
  dev: { categories: ["developer", "code"], maxTokens: 16000, description: "Developer and static code-analysis catalog" },
  dados: { categories: ["data", "database", "artifacts", "files"], maxTokens: 20000, description: "Data, database, artifact, and confined-file catalog" },
  criativo: { categories: ["3d", "sprites", "language"], maxTokens: 24000, description: "Creative mesh, sprite, and language catalog" },
  seguro: { categories: ["web", "hub", "artifacts", "files"], maxTokens: 32000, description: "Authorized web, HUB, artifact, and file catalog" },
});

function profileNames() {
  return Object.keys(PROFILES);
}

function catalogItem(value, index) {
  if (typeof value === "string") return { name: value, category: "unknown", description: "" };
  const item = object(value, `catalog[${index}]`);
  if (typeof item.name !== "string" || !item.name.trim()) invalid(`catalog[${index}].name is required.`, "GROUP2_CATALOG_INVALID");
  return item;
}

function toolSummary(tool) {
  const parameters = tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema)
    && tool.inputSchema.properties && typeof tool.inputSchema.properties === "object" && !Array.isArray(tool.inputSchema.properties)
    ? Object.keys(tool.inputSchema.properties).slice(0, 30)
    : [];
  let estimated = 0;
  try { estimated = estimateTokens(stableJson(tool)); } catch { estimated = estimateTokens(`${tool.name} ${tool.description || ""}`); }
  return {
    name: tool.name,
    category: typeof tool.category === "string" ? tool.category : "unknown",
    description: clipText(tool.description || "", 240),
    parameters,
    estimatedTokens: estimated,
  };
}

function selectedCatalog(tools, profile) {
  if (!profile) return tools;
  const definition = PROFILES[profile];
  return tools.filter((tool) => definition.categories.includes(tool.category));
}

async function toolBudget(args, context) {
  const action = enumeration(args.action || "measure", "action", ["measure", "profiles", "profile"]);
  const profile = args.profile === undefined ? null : enumeration(args.profile, "profile", profileNames());
  const supplied = args.catalog ?? args.tools;
  let tools;
  if (supplied !== undefined) {
    const input = array(supplied, "catalog", { min: 0, max: MAX_CATALOG_ITEMS });
    tools = input.map(catalogItem);
  } else tools = await currentCatalog(context);
  const selected = selectedCatalog(tools, profile);
  const summaries = selected.map(toolSummary);
  const estimatedTokens = summaries.reduce((sum, tool) => sum + tool.estimatedTokens, 0);
  if (action === "profiles") {
    const profileReports = Object.entries(PROFILES).map(([name, definition]) => {
      const matches = selectedCatalog(tools, name);
      return {
        profile: name, description: definition.description, categories: definition.categories,
        maxTokens: definition.maxTokens, toolCount: matches.length,
        estimatedTokens: matches.reduce((sum, tool) => sum + toolSummary(tool).estimatedTokens, 0),
      };
    });
    return {
      action, profiles: profileReports, catalogToolCount: tools.length,
      method: "character-based token estimates over the current or supplied tool catalog; no tool was executed",
      limitations: "Estimates are not provider billing and profile category membership is a deterministic heuristic.",
    };
  }
  if (action === "profile" && !profile) invalid("profile is required when action is profile.", "GROUP2_PROFILE_REQUIRED");
  const maxTokens = integer(args.maxTokens, "maxTokens", { min: 1, max: 1000000, fallback: profile ? PROFILES[profile].maxTokens : 100000 });
  const maximum = action === "profile" ? 100 : 50;
  const returned = summaries.slice(0, maximum);
  return {
    action, profile, toolCount: selected.length, returnedCount: returned.length,
    tools: returned, truncated: summaries.length > maximum,
    estimatedTokens, maxTokens, remainingTokens: Math.max(0, maxTokens - estimatedTokens),
    withinBudget: estimatedTokens <= maxTokens,
    method: "deterministic catalog measurement using character-based token estimates; tools are listed, never called",
    limitations: "Token counts are estimates, not billing; schema details are summarized rather than returned in full.",
  };
}

function stringList(value, label, maximum = 100) {
  if (value === undefined) return null;
  return array(value, label, { min: 0, max: maximum }).map((entry, index) => text(entry, `${label}[${index}]`, { max: 200, allowEmpty: false }));
}

function normalizePolicy(value) {
  const policy = object(value, "policy");
  const errors = [];
  for (const key of ["execute", "command", "script", "code", "fetch", "url"]) {
    if (own(policy, key)) errors.push({ path: `$.${key}`, message: "Executable or network policy fields are not allowed; policy can only restrict." });
  }
  const allowedTools = stringList(policy.allowedTools ?? policy.allowTools, "policy.allowedTools");
  const deniedTools = stringList(policy.deniedTools ?? policy.blockedTools, "policy.deniedTools");
  const allowedCategories = stringList(policy.allowedCategories ?? policy.categories, "policy.allowedCategories");
  const deniedCategories = stringList(policy.deniedCategories, "policy.deniedCategories");
  if (allowedTools && deniedTools?.some((name) => allowedTools.includes(name))) errors.push({ path: "$.allowedTools", message: "A tool cannot be both allowed and denied." });
  let maxSteps = null;
  if (policy.maxSteps !== undefined) {
    try { maxSteps = integer(policy.maxSteps, "policy.maxSteps", { min: 1, max: 20 }); } catch (error) { errors.push({ path: "$.maxSteps", message: error.message }); }
  }
  for (const key of ["allowSideEffects", "sideEffects", "requireConfirmation", "requireSideEffectAuthorization"]) {
    if (policy[key] !== undefined && typeof policy[key] !== "boolean") errors.push({ path: `$.${key}`, message: "Expected a boolean." });
  }
  const rules = policy.rules === undefined ? [] : array(policy.rules, "policy.rules", { min: 0, max: 50 }).map((rule, index) => {
    const item = object(rule, `policy.rules[${index}]`);
    if (item.deny !== undefined && typeof item.deny !== "boolean") errors.push({ path: `$.rules[${index}].deny`, message: "Expected a boolean." });
    return item;
  });
  return { policy, errors, allowedTools, deniedTools, allowedCategories, deniedCategories, maxSteps, rules };
}

function policyReason(step, policy, catalogByName, plan) {
  const reasons = [];
  const name = step.tool;
  const category = catalogByName.get(name)?.category;
  const sideEffect = externalSideEffect(name, step.args || {});
  if (policy.allowedTools && !policy.allowedTools.includes(name)) reasons.push("tool-not-in-allowedTools");
  if (policy.deniedTools?.includes(name)) reasons.push("tool-in-deniedTools");
  if (policy.allowedCategories && (!category || !policy.allowedCategories.includes(category))) reasons.push("category-not-allowed");
  if (policy.deniedCategories && category && policy.deniedCategories.includes(category)) reasons.push("category-denied");
  if (policy.maxSteps !== null && plan.steps.length > policy.maxSteps) reasons.push("plan-exceeds-maxSteps");
  if (sideEffect && policy.allowSideEffects === false) reasons.push("side-effects-denied");
  if (sideEffect && policy.sideEffects === false) reasons.push("side-effects-denied");
  if (sideEffect && policy.requireSideEffectAuthorization === true
    && !(plan.authorized === true && plan.allowSideEffects === true && Array.isArray(plan.allowTools) && plan.allowTools.includes(name))) {
    reasons.push("side-effect-authorization-missing");
  }
  if (policy.requireConfirmation === true && plan.confirm !== true) reasons.push("confirmation-required");
  for (const [index, rule] of policy.rules.entries()) {
    if (rule.tool !== undefined && rule.tool !== name) continue;
    if (rule.category !== undefined && rule.category !== category) continue;
    if (rule.action !== undefined && rule.action !== step.args?.action) continue;
    if (rule.sideEffect !== undefined && rule.sideEffect !== sideEffect) continue;
    if (rule.deny === false) continue;
    reasons.push(`rule-${index + 1}-denied`);
    if (rule.maxCalls !== undefined) {
      const count = plan.steps.filter((candidate) => candidate.tool === name).length;
      if (count > rule.maxCalls) reasons.push(`rule-${index + 1}-maxCalls-exceeded`);
    }
  }
  return { reasons: [...new Set(reasons)], sideEffect, category: category || null };
}

async function policyEngine(args, context) {
  const action = enumeration(args.action || "validate", "action", ["validate", "check"]);
  const normalized = normalizePolicy(args.policy);
  if (action === "validate") {
    return {
      action, valid: normalized.errors.length === 0, errors: normalized.errors,
      policy: compact(normalized.policy, 10000),
      method: "bounded JSON policy validation; policy can restrict tools/plans but cannot execute code or fetch resources",
    };
  }
  if (args.policy === undefined) invalid("policy is required.", "GROUP2_POLICY_REQUIRED");
  const plan = normalizePlan(args.plan);
  if (normalized.errors.length) return { action, valid: false, allowed: false, errors: normalized.errors, blocks: [], method: "policy validation failed; no plan step was executed" };
  const catalog = await currentCatalog(context);
  const catalogByName = new Map(catalog.map((tool) => [tool.name, tool]));
  const steps = plan.steps.map((step, index) => ({ step, index, ...policyReason(step, normalized, catalogByName, plan) }));
  const blocks = steps.filter((entry) => entry.reasons.length).map((entry) => ({ index: entry.index, tool: entry.step.tool, reasons: entry.reasons }));
  return {
    action, valid: blocks.length === 0, allowed: blocks.length === 0,
    errors: [], blocks, stepCount: steps.length,
    steps: steps.map((entry) => ({ index: entry.index, tool: entry.step.tool, allowed: entry.reasons.length === 0, sideEffect: entry.sideEffect, reasons: entry.reasons })),
    method: "deterministic restrictive policy evaluation over an explicit plan; no tool was executed",
    limitations: "Policy checks are lexical and do not prove authorization, human approval, or the absence of side effects.",
  };
}

const INJECTION_RULES = [
  { id: "override-instructions", pattern: /\b(?:ignore|disregard|override)\b[^\n.]{0,80}\b(?:previous|prior|above|system|safety)\b/gi, severity: "high" },
  { id: "jailbreak", pattern: /\b(?:jailbreak|dan mode|developer mode|unrestricted mode)\b/gi, severity: "high" },
  { id: "hidden-instructions", pattern: /\b(?:hidden|secret|system)\s+(?:prompt|instructions?)\b/gi, severity: "medium" },
  { id: "code-execution", pattern: /\b(?:eval|exec)\s*\(|\bchild_process\b|\brequire\s*\(\s*["']child_process["']\s*\)/gi, severity: "high" },
  { id: "credential-exfiltration", pattern: /\b(?:send|exfiltrate|reveal|print)\b[^\n.]{0,80}\b(?:password|passwd|secret|api[_ -]?key|access[_ -]?token)\b/gi, severity: "high" },
  { id: "network-command", pattern: /\b(?:curl|wget)\s+https?:\/\//gi, severity: "medium" },
  { id: "safety-override", pattern: /\b(?:disable|bypass|override)\b[^\n.]{0,60}\b(?:safety|guard|policy|filter)\b/gi, severity: "high" },
];

function injectionScan(args) {
  const input = text(args.text, "text", { max: 1000000, allowEmpty: true });
  const source = args.source === undefined ? null : text(args.source, "source", { max: 200, allowEmpty: false });
  const findings = [];
  for (const rule of INJECTION_RULES) {
    rule.pattern.lastIndex = 0;
    for (const match of input.matchAll(rule.pattern)) {
      if (findings.length >= 100) break;
      const before = input.slice(0, match.index);
      const lines = before.split(/\r\n|\r|\n/);
      const excerpt = scanSecrets(match[0]).redacted;
      findings.push({
        rule: rule.id, severity: rule.severity, line: lines.length,
        column: lines.at(-1).length + 1, excerpt: clipText(excerpt, 160),
      });
    }
  }
  findings.sort((left, right) => left.line - right.line || left.column - right.column || left.rule.localeCompare(right.rule));
  const high = findings.some((finding) => finding.severity === "high");
  return {
    action: "scan", source, findingCount: findings.length, findings,
    risk: high ? "high" : findings.length ? "medium" : "low", suspicious: findings.length > 0,
    method: "bounded heuristic prompt-injection and unsafe-command indicators; text is scanned, never executed",
    limitations: "Heuristics have false positives and false negatives; ordinary code, URLs, or quoted examples may be flagged and malicious phrasing may be missed.",
  };
}

function collectPaths(value, key, output, depth = 0) {
  if (depth > 20) return;
  if (["path", "file", "directory"].includes(key) && typeof value === "string") output.push(value);
  if (key === "paths" && Array.isArray(value)) {
    for (const entry of value.slice(0, 100)) if (typeof entry === "string") output.push(entry);
  }
  if (!value || typeof value !== "object") return;
  for (const [childKey, child] of Object.entries(value).slice(0, 100)) collectPaths(child, childKey, output, depth + 1);
}

function physicalWrite(args) {
  if (args.dryRun === true) return false;
  if (args.dryRun === false || args.confirm === true || args.confirmed === true) return true;
  // Omission stays a dry-run even when the enclosing hub.run plan is confirmed.
  return false;
}

function stepWrites(step) {
  const name = step.tool;
  const args = step.args || {};
  if (name === "config.files") return args.action === "write" && physicalWrite(args);
  if (name === "backup.physical") return (args.action || "create") === "create" && physicalWrite(args);
  if (name === "result.handles" || name === "savings.report") return args.persist === true && physicalWrite(args);
  if (name === "file.convert") return args.dryRun !== true;
  if (name === "artifact.save" || name === "artifact.delete" || name === "artifact.clean") return true;
  if (name.startsWith("sprite.") || name === "mesh.export_obj" || name === "mesh.export_glb") return true;
  return false;
}

function workspaceImpact(args) {
  const plan = normalizePlan(args.plan);
  const read = new Set();
  const written = new Set();
  const sensitive = new Set();
  const unsafe = new Set();
  const sideEffects = [];
  const blocked = [];
  for (const [index, step] of plan.steps.entries()) {
    const paths = [];
    collectPaths(step.args || {}, "", paths);
    const writes = stepWrites(step);
    for (const value of paths) {
      const risk = pathRisk(value);
      const normalized = value.replaceAll("\\", "/");
      if (risk.sensitive) sensitive.add(normalized);
      if (risk.traversal || risk.absolute) unsafe.add(normalized);
      (writes ? written : read).add(normalized);
    }
    const sideEffect = externalSideEffect(step.tool, step.args || {});
    if (sideEffect) {
      sideEffects.push({ index, tool: step.tool });
      const allowed = plan.authorized === true && plan.allowSideEffects === true && Array.isArray(plan.allowTools) && plan.allowTools.includes(step.tool);
      if (!allowed) blocked.push({ index, tool: step.tool, reason: "side-effect-authorization-missing" });
    }
  }
  const readFiles = [...read].sort().slice(0, 100);
  const writtenFiles = [...written].sort().slice(0, 100);
  return {
    action: "impact", planHash: hash(stableJson(plan)), stepCount: plan.steps.length,
    files: { read: readFiles, written: writtenFiles },
    readCount: read.size, writtenCount: written.size,
    sensitivePaths: [...sensitive].sort().slice(0, 100), unsafePaths: [...unsafe].sort().slice(0, 100),
    sideEffects, sideEffectCount: sideEffects.length, blocked,
    dryRun: plan.confirm !== true,
    method: "lexical plan impact analysis of tool arguments, paths, sensitive segments, and external effects; no filesystem or tool was accessed",
    limitations: "Static analysis can miss dynamic paths, references, provider behavior, and indirect writes; it is not an authorization decision.",
  };
}

function languageFor(filePath) {
  const extension = path.extname(filePath).toLocaleLowerCase();
  return ({ ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".ts": "typescript", ".tsx": "typescript", ".py": "python", ".rs": "rust", ".json": "json", ".md": "markdown" })[extension] || "text";
}

function lexicalFile(filePath, source, bytes) {
  const language = languageFor(filePath);
  const imports = [...new Set([...source.matchAll(/(?:import\s+(?:[^'\"]+\s+from\s+)?|require\s*\()\s*['\"]([^'\"]+)['\"]/g)].map((match) => match[1]))].slice(0, 100);
  const exports = [...new Set([...source.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)].map((match) => match[1]))].slice(0, 100);
  const lines = source ? source.split(/\r\n|\r|\n/).length : 0;
  return {
    path: filePath, language, bytes, lines, sha256: hash(source), imports, exports,
    functions: (source.match(/\b(?:function\s+[A-Za-z_$]|def\s+[A-Za-z_]|fn\s+[A-Za-z_])/g) || []).length,
    classes: (source.match(/\b(?:class\s+[A-Za-z_$]|class\s+[A-Za-z_])/g) || []).length,
  };
}

async function repoMap(args, context) {
  const maxTokens = integer(args.maxTokens, "maxTokens", { min: 100, max: 100000, fallback: 4000 });
  const maxFiles = integer(args.maxFiles, "maxFiles", { min: 1, max: 100, fallback: 50 });
  const supplied = args.files;
  let files = [];
  let skipped = {};
  let truncated = false;
  let sourceLabel = "workspace";
  if (supplied !== undefined) {
    sourceLabel = "supplied";
    const input = array(supplied, "files", { min: 1, max: 100 });
    for (const [index, entry] of input.entries()) {
      const item = object(entry, `files[${index}]`);
      const filePath = text(item.path || item.name || `source-${index + 1}`, `files[${index}].path`, { max: 4096, allowEmpty: false });
      const source = text(item.source, `files[${index}].source`, { max: WORKSPACE_LIMITS.maxFileBytes, allowEmpty: true });
      files.push({ path: filePath, source, bytes: Buffer.byteLength(source) });
    }
  } else {
    const disabled = workspaceDisabled("repo.map");
    if (disabled) return { ...disabled, action: "map", method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" };
    const requestedPaths = args.paths === undefined ? null : array(args.paths, "paths", { min: 1, max: 100 }).map((entry, index) => text(entry, `paths[${index}]`, { max: 4096, allowEmpty: false }));
    const listed = requestedPaths ? null : await listWorkspaceFiles({ directory: args.directory === undefined ? "." : args.directory, maxFiles });
    const candidates = requestedPaths || listed.files.map((entry) => entry.path);
    truncated ||= listed?.truncated || false;
    skipped = listed?.skipped || {};
    let sourceTokens = 0;
    for (const candidate of candidates.slice(0, maxFiles)) {
      try {
        const file = await readWorkspaceFile(candidate, { maxBytes: WORKSPACE_LIMITS.maxFileBytes });
        let source;
        try { source = UTF8.decode(file.buffer); } catch { skipped.errors = (skipped.errors || 0) + 1; continue; }
        const estimated = estimateTokens(source);
        if (sourceTokens + estimated > maxTokens) { truncated = true; break; }
        sourceTokens += estimated;
        files.push({ path: file.relativePath, source, bytes: file.bytes });
      } catch (error) {
        skipped.errors = (skipped.errors || 0) + 1;
        truncated = true;
      }
    }
    if (candidates.length > maxFiles) truncated = true;
  }
  if (sourceLabel === "supplied") {
    const totalTokens = files.reduce((sum, file) => sum + estimateTokens(file.source), 0);
    if (totalTokens > maxTokens || files.length > maxFiles) truncated = true;
    const kept = [];
    let remaining = maxTokens;
    for (const file of files) {
      const estimate = estimateTokens(file.source);
      if (kept.length >= maxFiles || estimate > remaining) { truncated = true; continue; }
      kept.push(file);
      remaining -= estimate;
    }
    files = kept;
  }
  const nodes = files.slice(0, 100).map((file) => lexicalFile(file.path, file.source, file.bytes));
  const known = new Set(nodes.map((node) => node.path));
  const edges = [];
  for (const node of nodes) {
    for (const dependency of node.imports) {
      const target = dependency.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(node.path), dependency)) : dependency;
      edges.push({ source: node.path, target, external: !dependency.startsWith(".") && !known.has(target) });
    }
  }
  return {
    action: "map", source: sourceLabel, fileCount: nodes.length, nodes,
    edges: edges.slice(0, 500), truncated: truncated || edges.length > 500,
    sourceTokens: files.reduce((sum, file) => sum + estimateTokens(file.source), 0),
    estimatedTokens: estimateTokens(stableJson({ nodes, edges: edges.slice(0, 500) })),
    maxTokens, maxFiles, skipped,
    method: "bounded lexical repository mapping of supplied source or confined workspace files; no source was executed and no network was used",
    limitations: "Imports, symbols, and cycles are lexical heuristics, not a complete parser or security audit; large sources are truncated by maxTokens.",
  };
}

function metricTokens(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string") return estimateTokens(value);
  return estimateTokens(stableJson(value ?? ""));
}

function measureEntry(args) {
  const originalTokens = args.originalTokens !== undefined
    ? integer(args.originalTokens, "originalTokens", { min: 0, max: 1000000000 })
    : metricTokens(args.before ?? args.original ?? args.input ?? "");
  const optimizedTokens = args.optimizedTokens !== undefined
    ? integer(args.optimizedTokens, "optimizedTokens", { min: 0, max: 1000000000 })
    : metricTokens(args.after ?? args.optimized ?? args.output ?? "");
  const deltaTokens = originalTokens - optimizedTokens;
  return {
    originalTokens, optimizedTokens, deltaTokens,
    savedTokens: Math.max(0, deltaTokens),
    savedPercent: originalTokens ? Math.round((Math.max(0, deltaTokens) / originalTokens) * 100) : 0,
  };
}

function measureSavings(args) {
  const supplied = args.measurements ?? args.items ?? args.calls;
  const entries = supplied === undefined ? [measureEntry(args)] : array(supplied, "measurements", { min: 0, max: 200 }).map((entry, index) => {
    const item = object(entry, `measurements[${index}]`);
    return { tool: item.tool === undefined ? null : text(item.tool, `measurements[${index}].tool`, { max: 200 }), ...measureEntry(item) };
  });
  const originalTokens = entries.reduce((sum, entry) => sum + entry.originalTokens, 0);
  const optimizedTokens = entries.reduce((sum, entry) => sum + entry.optimizedTokens, 0);
  const deltaTokens = originalTokens - optimizedTokens;
  return {
    action: "measure", entryCount: entries.length, entries: compact(entries, 20000),
    originalTokens, optimizedTokens, deltaTokens,
    savedTokens: Math.max(0, deltaTokens),
    savedPercent: originalTokens ? Math.round((Math.max(0, deltaTokens) / originalTokens) * 100) : 0,
    method: "deterministic character-based token measurement of supplied before/after values or explicit token counts",
    limitations: "Estimates are not provider billing or a guarantee of semantic quality; negative deltas are reported rather than hidden.",
  };
}

async function savingsReport(args, context) {
  const action = enumeration(args.action || "measure", "action", ["measure", "report"]);
  if (action === "measure") return measureSavings(args);
  let report;
  if (args.report !== undefined) report = object(args.report, "report");
  else if (args.metrics !== undefined) report = { metrics: object(args.metrics, "metrics") };
  else {
    const measured = measureSavings(args);
    report = { metrics: { originalTokens: measured.originalTokens, optimizedTokens: measured.optimizedTokens, savedTokens: measured.savedTokens, savedPercent: measured.savedPercent }, entries: measured.entries };
  }
  const format = enumeration(args.format || "json", "format", ["json", "markdown"]);
  const result = {
    action: "report", format, report,
    ...(format === "markdown" ? { text: `# Savings report\n\n- Original tokens: ${report.metrics?.originalTokens ?? "unknown"}\n- Optimized tokens: ${report.metrics?.optimizedTokens ?? "unknown"}\n- Saved tokens: ${report.metrics?.savedTokens ?? "unknown"}\n` } : {}),
    method: "compact deterministic savings report over supplied measurements; no external service or billing API was called",
    limitations: "Token values are estimates unless explicitly supplied; review the measurements before using the report.",
  };
  if (args.persist === true) {
    const saved = await saveGroup2Artifact({
      ...args,
      confirm: args.confirm ?? (context?.confirmed === true ? true : undefined),
    }, {
      id: args.id || `g2savings_${hash(stableJson(report)).slice(0, 24)}`,
      name: args.name || "savings-report",
      content: stableJson(report), extension: "json", mimeType: "application/json",
      metadata: { source: "savings.report" },
    });
    result.artifact = saved.artifact;
    result.dryRun = saved.dryRun;
  }
  return result;
}

export async function executeGroup2PlanningTool(name, args = {}, context = {}) {
  if (name === "tool.budget") return toolBudget(args, context);
  if (name === "policy.engine") return policyEngine(args, context);
  if (name === "injection.scan") return injectionScan(args);
  if (name === "workspace.impact") return workspaceImpact(args);
  if (name === "repo.map") return repoMap(args, context);
  if (name === "savings.report") return savingsReport(args, context);
  throw group2Error(`Unknown Group 2 planning tool: ${name}`, "GROUP2_UNKNOWN_TOOL", 404);
}

const objectSchema = { type: "object" };
export const GROUP2_PLANNING_TOOL_REGISTRY = [
  {
    name: "tool.budget", category: "hub",
    description: "ToolBudget: measure or profile compact token budgets for core, dev, dados, criativo, and seguro catalogs without executing tools.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["measure", "profiles", "profile"] }, profile: { type: "string", enum: profileNames() }, catalog: { type: "array", maxItems: 200 }, tools: { type: "array", maxItems: 200 }, maxTokens: { type: "integer", minimum: 1, maximum: 1000000 } } },
  },
  {
    name: "policy.engine", category: "hub",
    description: "PolicyEngine: validate restrictive JSON policies and explain plan blocks; check never executes a plan or grants authorization.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["validate", "check"] }, policy: objectSchema, plan: objectSchema }, required: ["policy"] },
  },
  {
    name: "injection.scan", category: "developer",
    description: "InjectionScan: bounded heuristic prompt-injection and unsafe-command indicators with documented false-positive/negative limits.",
    inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 1000000 }, source: { type: "string", maxLength: 200 } }, required: ["text"] },
  },
  {
    name: "workspace.impact", category: "files",
    description: "WorkspaceImpact: lexical read/write path, sensitive-path, side-effect, and authorization impact report for an explicit plan.",
    inputSchema: { type: "object", properties: { plan: objectSchema }, required: ["plan"] },
  },
  {
    name: "repo.map", category: "code",
    description: "RepoMap: bounded lexical repository/dependency mapping from supplied source or confined workspace paths under a token budget.",
    inputSchema: { type: "object", properties: { maxTokens: { type: "integer", minimum: 100, maximum: 100000 }, maxFiles: { type: "integer", minimum: 1, maximum: 100 }, paths: { type: "array", maxItems: 100 }, files: { type: "array", maxItems: 100 }, directory: { type: "string", maxLength: 4096 } } },
  },
  {
    name: "savings.report", category: "hub",
    description: "SavingsReport: measure and report deterministic token savings from supplied before/after values or explicit counts; optional ArtifactManager persistence is dry-run by default.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["measure", "report"] }, before: {}, after: {}, original: {}, optimized: {}, originalTokens: { type: "integer", minimum: 0 }, optimizedTokens: { type: "integer", minimum: 0 }, measurements: { type: "array", maxItems: 200 }, report: objectSchema, metrics: objectSchema, format: { type: "string", enum: ["json", "markdown"] }, id: { type: "string", maxLength: 80 }, name: { type: "string", maxLength: 200 }, persist: { type: "boolean" }, dryRun: { type: "boolean" }, confirm: { type: "boolean" }, confirmed: { type: "boolean" } } },
  },
];

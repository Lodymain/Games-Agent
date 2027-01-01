import {
  assertSafeKeys,
  canonicalize,
  compactList,
  p2Error,
  requireArray,
  requireBoolean,
  requireEnum,
  requireNumber,
  requireObject,
  requireText,
  sha256,
  stableJson,
} from "./p2-utils.js";
import { runWorkspaceGit } from "./workspace-git.js";
import {
  WORKSPACE_LIMITS,
  listWorkspaceFiles,
  readWorkspaceData,
  workspaceDisabled,
  workspaceError,
} from "./workspace.js";

function object(value, label) {
  return assertSafeKeys(canonicalize(requireObject(value, label)), label);
}

function id(value, label) {
  const text = requireText(value, label, { max: 200 });
  if (!/^[A-Za-z0-9_.-]+$/.test(text)) throw p2Error(`${label} may contain only letters, numbers, dot, underscore, and hyphen.`);
  return text;
}

function taskDecomposer(args) {
  const input = requireArray(args.tasks, "tasks", { min: 1, max: 100 });
  const tasks = new Map();
  for (const [index, task] of input.entries()) {
    requireObject(task, `tasks[${index}]`);
    const taskId = id(task.id, `tasks[${index}].id`);
    if (tasks.has(taskId)) throw p2Error(`Duplicate task id: ${taskId}.`);
    const dependsOn = task.dependsOn === undefined ? [] : requireArray(task.dependsOn, `tasks[${index}].dependsOn`, { min: 0, max: 100 }).map((dependency) => id(dependency, `tasks[${index}].dependsOn[]`));
    tasks.set(taskId, { id: taskId, title: task.title === undefined ? taskId : requireText(task.title, `tasks[${index}].title`, { max: 300 }), dependsOn: [...new Set(dependsOn)] });
  }
  for (const task of tasks.values()) {
    for (const dependency of task.dependsOn) if (!tasks.has(dependency)) throw p2Error(`Task ${task.id} depends on unknown task ${dependency}.`);
    if (task.dependsOn.includes(task.id)) throw p2Error(`Task ${task.id} cannot depend on itself.`);
  }
  const completed = new Set();
  const levels = [];
  while (completed.size < tasks.size) {
    const ready = [...tasks.values()].filter((task) => !completed.has(task.id) && task.dependsOn.every((dependency) => completed.has(dependency))).map((task) => task.id).sort();
    if (!ready.length) throw p2Error("The supplied task dependencies contain a cycle.", "P2_DEPENDENCY_CYCLE");
    levels.push({ level: levels.length + 1, tasks: ready });
    for (const taskId of ready) completed.add(taskId);
  }
  const roots = [...tasks.values()].filter((task) => task.dependsOn.length === 0).map((task) => task.id).sort();
  return { levels, roots, taskCount: tasks.size, maxDepth: levels.length, executed: false, method: "deterministic topological decomposition only; no task was executed" };
}

function pathValue(value, path) {
  let current = value;
  for (const part of path.split(".")) {
    if (!part || current === null || current === undefined || !Object.hasOwn(Object(current), part)) return undefined;
    current = current[part];
  }
  return current;
}

function comparable(value) {
  return value === undefined ? "<missing>" : stableJson(value);
}

function setPath(value, path, next) {
  const parts = path.split(".");
  if (parts.some((part) => !part || ["__proto__", "prototype", "constructor"].includes(part))) throw p2Error("map field contains an unsafe path.");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw p2Error("map requires object items.");
  let current = value;
  for (const part of parts.slice(0, -1)) {
    if (!current[part] || typeof current[part] !== "object" || Array.isArray(current[part])) current[part] = {};
    current = current[part];
  }
  current[parts.at(-1)] = canonicalize(next);
}

async function batchProcessor(args) {
  const hasWorkspaceInput = args.files !== undefined || args.paths !== undefined || args.directory !== undefined;
  if (args.files !== undefined && args.paths !== undefined) throw p2Error("Provide only one of files or paths.");
  if (!hasWorkspaceInput && args.items === undefined) throw p2Error("items is required when no workspace files are supplied.");
  const disabled = hasWorkspaceInput ? workspaceDisabled("batch.processor") : null;
  if (disabled) return { ...disabled, items: [], inputCount: 0, outputCount: 0, fileCount: 0, filesRead: [], truncated: false };
  let items = args.items === undefined ? [] : requireArray(args.items, "items", { min: 0, max: 1000 }).map((item) => canonicalize(item));
  const filesRead = [];
  let workspaceTruncated = false;
  if (hasWorkspaceInput) {
    const maxFiles = args.maxFiles === undefined ? WORKSPACE_LIMITS.maxBatchFiles : Number(args.maxFiles);
    const invalidMaxFilesType = args.maxFiles !== undefined && (typeof args.maxFiles === "boolean" || args.maxFiles === null || typeof args.maxFiles === "object" || (typeof args.maxFiles === "string" && !args.maxFiles.trim()));
    if (invalidMaxFilesType || !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > WORKSPACE_LIMITS.maxBatchFiles) throw workspaceError("maxFiles must be an integer from 1 to 50.");
    const explicit = args.files === undefined ? (args.paths === undefined ? [] : args.paths) : args.files;
    if (!Array.isArray(explicit) || explicit.length > maxFiles) throw workspaceError(`files/paths must contain at most ${maxFiles} workspace paths.`);
    const paths = [];
    for (const [index, entry] of explicit.entries()) {
      const value = typeof entry === "string" ? entry : entry?.path;
      if (typeof value !== "string") throw workspaceError(`files[${index}] must be a path string or an object with path.`);
      paths.push(value);
    }
    if (args.directory !== undefined) {
      if (typeof args.directory !== "string") throw workspaceError("directory must be a workspace path string.");
      const remaining = maxFiles - paths.length;
      if (remaining < 1) throw workspaceError("files/paths and directory exceed the fixed file limit.");
      const listed = await listWorkspaceFiles({ directory: args.directory, maxFiles: remaining });
      paths.push(...listed.files.map((file) => file.path));
      workspaceTruncated ||= listed.truncated;
    }
    const uniquePaths = [...new Set(paths)];
    if (uniquePaths.length > maxFiles) throw workspaceError(`Batch exceeds the fixed ${maxFiles}-file limit.`);
    let totalBytes = 0;
    for (const filePath of uniquePaths) {
      const file = await readWorkspaceData(filePath);
      totalBytes += file.bytes;
      if (totalBytes > WORKSPACE_LIMITS.maxTotalBytes) throw workspaceError("Workspace batch exceeds the 16 MiB total byte limit.", "WORKSPACE_BATCH_TOO_LARGE", 413);
      let additions;
      if (Array.isArray(file.value)) additions = file.value;
      else if (typeof file.value === "string" && ["text", "txt", "md"].includes(file.format)) {
        const lines = file.value.split(/\r\n|\r|\n/);
        if (lines.at(-1) === "") lines.pop();
        additions = lines.filter((line) => line.length > 0);
      } else additions = [file.value];
      if (items.length + additions.length > 1000) throw workspaceError("Workspace batch exceeds the fixed 1000-item limit.", "WORKSPACE_BATCH_TOO_LARGE", 413);
      items.push(...additions.map((item) => canonicalize(item)));
      filesRead.push({ path: file.relativePath, format: file.format, bytes: file.bytes, items: additions.length });
    }
  }
  const inputCount = items.length;
  const operations = args.operations === undefined ? [] : requireArray(args.operations, "operations", { min: 0, max: 20 });
  const warnings = [];
  for (const [index, operationValue] of operations.entries()) {
    requireObject(operationValue, `operations[${index}]`);
    const operation = object(operationValue, `operations[${index}]`);
    const type = requireEnum(operation.type, `operations[${index}].type`, ["trim", "lowercase", "uppercase", "deduplicate", "sort", "filter", "take", "map"]);
    if (["trim", "lowercase", "uppercase"].includes(type)) {
      items = items.map((item) => {
        if (typeof item !== "string") { warnings.push(`Skipped non-string item during ${type}.`); return item; }
        return type === "trim" ? item.trim() : type === "lowercase" ? item.toLocaleLowerCase() : item.toLocaleUpperCase();
      });
    } else if (type === "deduplicate") {
      const seen = new Set();
      items = items.filter((item) => { const key = stableJson(item); if (seen.has(key)) return false; seen.add(key); return true; });
    } else if (type === "sort") {
      const key = operation.key === undefined ? null : requireText(operation.key, "operations.key", { max: 200 });
      const direction = requireEnum(operation.direction || "asc", "operations.direction", ["asc", "desc"]);
      items = items.map((item, index) => ({ item, index, key: key ? pathValue(item, key) : item })).sort((left, right) => {
        const a = comparable(left.key); const b = comparable(right.key);
        const comparison = a < b ? -1 : a > b ? 1 : 0;
        return comparison === 0 ? left.index - right.index : comparison * (direction === "asc" ? 1 : -1);
      }).map((entry) => entry.item);
    } else if (type === "filter") {
      const field = requireText(operation.field, "operations.field", { max: 200 });
      const exists = requireBoolean(operation.exists, "operations.exists", false);
      const hasEquals = Object.hasOwn(operation, "equals");
      const hasNotEquals = Object.hasOwn(operation, "notEquals");
      if (hasEquals && hasNotEquals) throw p2Error("filter cannot combine equals and notEquals.");
      if (!exists && !hasEquals && !hasNotEquals) throw p2Error("filter requires exists, equals, or notEquals.");
      items = items.filter((item) => {
        const value = pathValue(item, field);
        if (exists) return value !== undefined;
        if (hasEquals) return comparable(value) === comparable(operation.equals);
        return comparable(value) !== comparable(operation.notEquals);
      });
    } else if (type === "take") {
      const count = requireNumber(operation.count, "operations.count", { min: 0, max: 1000, integer: true });
      items = items.slice(0, count);
    } else if (type === "map") {
      const field = requireText(operation.field, "operations.field", { max: 200 });
      if (!Object.hasOwn(operation, "value")) throw p2Error("map requires a value.");
      items = items.map((item) => { const copy = canonicalize(item); setPath(copy, field, operation.value); return copy; });
    }
  }
  const bounded = compactList(items, 100);
  return {
    inputCount,
    outputCount: items.length,
    items: bounded.values,
    truncated: bounded.truncated || workspaceTruncated,
    warnings: compactList(warnings, 20).values,
    ...(hasWorkspaceInput ? { fileCount: filesRead.length, filesRead, workspace: true } : {}),
    method: hasWorkspaceInput
      ? "fixed in-memory batch operations over bounded safe workspace files; no functions, network, or code execution"
      : "fixed in-memory batch operations only; no functions or code were supplied for execution",
  };
}

function backupEntries(entries) {
  return requireArray(entries, "entries", { min: 0, max: 500 }).map((entry, index) => {
    requireObject(entry, `entries[${index}]`);
    const entryId = id(entry.id, `entries[${index}].id`);
    if (!Object.hasOwn(entry, "content")) throw p2Error(`entries[${index}].content is required.`);
    const content = canonicalize(entry.content);
    const serialized = typeof content === "string" ? content : stableJson(content);
    const result = { id: entryId, sha256: sha256(serialized), bytes: Buffer.byteLength(serialized) };
    if (entry.metadata !== undefined) result.metadata = object(entry.metadata, `entries[${index}].metadata`);
    return result;
  });
}

function backupEngine(args) {
  const action = requireEnum(args.action || "create", "action", ["create", "verify"]);
  if (action === "create") {
    const entries = backupEntries(args.entries);
    if (new Set(entries.map((entry) => entry.id)).size !== entries.length) throw p2Error("Backup entries must have unique ids.");
    const manifest = { version: 1, algorithm: "sha256", entries: entries.map(({ id: entryId, sha256: hash, bytes }) => ({ id: entryId, sha256: hash, bytes })) };
    return { action, valid: true, manifest, entryCount: entries.length, totalBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0), method: "deterministic in-memory backup manifest; no files were read or written" };
  }
  const expected = object(args.manifest || args.expected, "manifest");
  if (expected.version !== 1 || expected.algorithm !== "sha256") throw p2Error("Only version 1 sha256 manifests are supported.");
  const actual = backupEntries(args.entries || []);
  if (new Set(actual.map((entry) => entry.id)).size !== actual.length) throw p2Error("Backup entries must have unique ids.");
  const expectedEntries = expected.entries === undefined ? [] : requireArray(expected.entries, "manifest.entries", { min: 0, max: 500 }).map((entry, index) => {
    requireObject(entry, `manifest.entries[${index}]`);
    const entryId = id(entry.id, `manifest.entries[${index}].id`);
    const hash = requireText(entry.sha256, `manifest.entries[${index}].sha256`, { max: 64 });
    if (!/^[0-9a-f]{64}$/.test(hash)) throw p2Error("manifest entry sha256 must be 64 lowercase hex characters.");
    const bytes = requireNumber(entry.bytes, `manifest.entries[${index}].bytes`, { min: 0, integer: true });
    return { id: entryId, sha256: hash, bytes };
  });
  const expectedById = new Map(expectedEntries.map((entry) => [entry.id, entry]));
  if (expectedById.size !== expectedEntries.length) throw p2Error("manifest entries must have unique ids.");
  const actualById = new Map(actual.map((entry) => [entry.id, entry]));
  const mismatches = [];
  for (const [entryId, entry] of expectedById) {
    const current = actualById.get(entryId);
    if (!current) mismatches.push({ id: entryId, issue: "missing" });
    else if (current.sha256 !== entry.sha256 || current.bytes !== entry.bytes) mismatches.push({ id: entryId, issue: "changed" });
  }
  for (const entry of actual) if (!expectedById.has(entry.id)) mismatches.push({ id: entry.id, issue: "unexpected" });
  return { action, valid: mismatches.length === 0, mismatches, expectedCount: expectedEntries.length, actualCount: actual.length, method: "verification of supplied content and manifest hashes; no filesystem access" };
}

function clipboard(args) {
  const input = args.entries === undefined ? args.history : args.entries;
  const entries = requireArray(input, "entries", { min: 0, max: 1000 }).map((entry, index) => {
    if (typeof entry === "string") return { id: String(index + 1), text: requireText(entry, `entries[${index}]`, { max: 10000, allowEmpty: true }), metadata: undefined };
    requireObject(entry, `entries[${index}]`);
    return { id: entry.id === undefined ? String(index + 1) : requireText(entry.id, `entries[${index}].id`, { max: 100 }), text: requireText(entry.text, `entries[${index}].text`, { max: 10000, allowEmpty: true }), metadata: entry.metadata === undefined ? undefined : object(entry.metadata, `entries[${index}].metadata`) };
  });
  const query = args.query === undefined ? "" : requireText(args.query, "query", { max: 500, allowEmpty: true });
  const deduplicate = requireBoolean(args.deduplicate, "deduplicate", true);
  const seen = new Set();
  const normalized = [];
  for (const entry of entries) {
    const key = entry.text.trim();
    if (deduplicate && seen.has(key)) continue;
    seen.add(key);
    normalized.push(entry);
  }
  const lowerQuery = query.toLocaleLowerCase();
  const matches = lowerQuery ? normalized.filter((entry) => entry.text.toLocaleLowerCase().includes(lowerQuery)) : normalized;
  const bounded = compactList(matches, 100);
  return { entryCount: normalized.length, matchCount: matches.length, entries: bounded.values.map((entry) => ({ id: entry.id, text: entry.text.slice(0, 1000), ...(entry.metadata ? { metadata: entry.metadata } : {}) })), truncated: bounded.truncated, query, method: "stateless search/deduplication of supplied clipboard entries; no OS clipboard or persistence", reviewRequired: false };
}

function words(value) {
  return value.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
}

function localSearch(args) {
  const query = requireText(args.query, "query", { max: 500 });
  const limit = requireNumber(args.limit === undefined ? 10 : args.limit, "limit", { min: 1, max: 50, integer: true });
  const input = requireArray(args.documents, "documents", { min: 1, max: 500 });
  const queryWords = [...new Set(words(query))];
  const phrase = query.toLocaleLowerCase();
  const results = input.map((document, index) => {
    const value = typeof document === "string" ? { id: String(index + 1), text: requireText(document, `documents[${index}]`, { max: 100000 }) } : object(document, `documents[${index}]`);
    const text = requireText(value.text, `documents[${index}].text`, { max: 100000 });
    const lower = text.toLocaleLowerCase();
    const documentWords = words(text);
    let score = 0;
    for (const term of queryWords) {
      const count = documentWords.filter((word) => word === term).length;
      score += count * 2 + (lower.includes(term) ? 1 : 0);
    }
    if (phrase && lower.includes(phrase)) score += 5;
    const position = lower.search(new RegExp(queryWords.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") || "\\b\\b", "i"));
    const start = position < 0 ? 0 : Math.max(0, position - 60);
    return { id: String(value.id === undefined ? index + 1 : value.id).slice(0, 100), score, snippet: text.slice(start, start + 240), metadata: value.metadata === undefined ? undefined : value.metadata };
  }).filter((result) => result.score > 0).sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
  return { query, searchedCount: input.length, matchCount: results.length, results: results.slice(0, limit).map((result) => ({ id: result.id, score: result.score, snippet: result.snippet, ...(result.metadata ? { metadata: result.metadata } : {}) })), truncated: results.length > limit, method: "lexical search over caller-supplied documents only; no index or filesystem was accessed" };
}

function factChecker(args) {
  const claims = requireArray(args.claims, "claims", { min: 1, max: 100 }).map((claim, index) => {
    if (typeof claim === "string") return { id: String(index + 1), text: requireText(claim, `claims[${index}]`, { max: 10000 }) };
    requireObject(claim, `claims[${index}]`);
    return { id: requireText(claim.id === undefined ? String(index + 1) : claim.id, `claims[${index}].id`, { max: 100 }), text: requireText(claim.text, `claims[${index}].text`, { max: 10000 }) };
  });
  const evidence = args.evidence === undefined ? [] : requireArray(args.evidence, "evidence", { min: 0, max: 200 }).map((item, index) => {
    if (typeof item === "string") return { id: String(index + 1), text: requireText(item, `evidence[${index}]`, { max: 10000 }), support: "neutral" };
    requireObject(item, `evidence[${index}]`);
    return { id: requireText(item.id === undefined ? String(index + 1) : item.id, `evidence[${index}].id`, { max: 100 }), text: requireText(item.text, `evidence[${index}].text`, { max: 10000 }), support: requireEnum(item.support || "neutral", `evidence[${index}].support`, ["supports", "contradicts", "neutral"]), claim: item.claim === undefined ? null : requireText(item.claim, `evidence[${index}].claim`, { max: 100 }) };
  });
  const assessed = claims.map((claim) => {
    const claimWords = new Set(words(claim.text));
    let score = 0;
    const supporting = [];
    const contradicting = [];
    for (const item of evidence) {
      if (item.claim && item.claim !== claim.id) continue;
      const overlap = words(item.text).filter((word) => claimWords.has(word)).length;
      score = Math.max(score, overlap / Math.max(1, claimWords.size));
      if (item.support === "supports") supporting.push(item.id);
      if (item.support === "contradicts") contradicting.push(item.id);
    }
    return { id: claim.id, claim: claim.text.slice(0, 500), lexicalSupport: Number(score.toFixed(3)), supportingEvidence: supporting.slice(0, 20), contradictingEvidence: contradicting.slice(0, 20), status: contradicting.length ? "contradicted-by-supplied-evidence" : supporting.length ? "supported-by-supplied-evidence" : "unverified", reviewRequired: true };
  });
  return { claimCount: assessed.length, evidenceCount: evidence.length, claims: assessed, method: "deterministic lexical and caller-labelled evidence comparison; no web check or semantic verification", reviewRequired: true };
}

async function gitPilot(args) {
  const workspaceMode = args.action !== undefined || args.workspace === true || args.repository === true || args.paths !== undefined;
  if (workspaceMode) {
    if (args.diff !== undefined || args.log !== undefined) throw p2Error("Choose either supplied diff/log text or workspace Git mode, not both.");
    return runWorkspaceGit({ ...args, action: args.action || "diff" });
  }
  const diff = args.diff === undefined ? "" : requireText(args.diff, "diff", { max: 500000, allowEmpty: true });
  const log = args.log === undefined ? "" : requireText(args.log, "log", { max: 500000, allowEmpty: true });
  if (!diff && !log) throw p2Error("Provide diff or log text.");
  const files = new Set();
  let additions = 0;
  let deletions = 0;
  let hunks = 0;
  for (const line of diff.split(/\r\n|\r|\n/)) {
    const header = line.match(/^diff --git a\/(.*?) b\/(.*)$/);
    if (header) { files.add(header[2].slice(0, 300)); continue; }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
    else if (line.startsWith("@@")) hunks += 1;
  }
  const commits = [...log.matchAll(/^commit\s+([0-9a-f]{7,40})\b/gim)].map((match) => match[1]).slice(0, 100);
  return { files: [...files].slice(0, 100), fileCount: files.size, additions, deletions, hunks, commits, commitCount: commits.length, method: "static analysis of supplied diff/log text; no git command or repository read", reviewRequired: true };
}

function codeArchitect(args) {
  const input = args.modules === undefined ? [{ name: "source", source: args.source }] : args.modules;
  const modules = requireArray(input, "modules", { min: 1, max: 100 }).map((module, index) => {
    if (typeof module === "string") module = { name: `module-${index + 1}`, source: module };
    requireObject(module, `modules[${index}]`);
    const name = requireText(module.name === undefined ? `module-${index + 1}` : module.name, `modules[${index}].name`, { max: 200 });
    const source = requireText(module.source, `modules[${index}].source`, { max: 200000 });
    const imports = [...new Set([...source.matchAll(/(?:import\s+(?:[^'\"]+\s+from\s+)?|require\s*\()\s*['\"]([^'\"]+)['\"]/g)].map((match) => match[1]))].slice(0, 100);
    const exports = [...new Set([...source.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)].map((match) => match[1]))].slice(0, 100);
    return { name, source, imports, exports, functionCount: (source.match(/\bfunction\s+[A-Za-z_$]/g) || []).length, classCount: (source.match(/\bclass\s+[A-Za-z_$]/g) || []).length, lines: source.split(/\r\n|\r|\n/).length };
  });
  const names = new Set(modules.map((module) => module.name));
  if (names.size !== modules.length) throw p2Error("Module names must be unique.");
  const edges = [];
  for (const module of modules) for (const dependency of module.imports) {
    const target = [...names].find((name) => name === dependency || name.endsWith(`/${dependency}`) || dependency.endsWith(`/${name}`));
    if (target) edges.push({ from: module.name, to: target });
  }
  const adjacency = new Map(modules.map((module) => [module.name, edges.filter((edge) => edge.from === module.name).map((edge) => edge.to)]));
  const visiting = new Set(); const visited = new Set(); const cycles = [];
  function visit(name, stack) {
    if (visiting.has(name)) { cycles.push([...stack.slice(stack.indexOf(name)), name]); return; }
    if (visited.has(name)) return;
    visiting.add(name); stack.push(name);
    for (const next of adjacency.get(name) || []) visit(next, stack);
    stack.pop(); visiting.delete(name); visited.add(name);
  }
  for (const name of [...names].sort()) visit(name, []);
  return { modules: modules.map(({ source, ...module }) => ({ ...module, imports: module.imports.slice(0, 50), exports: module.exports.slice(0, 50) })).slice(0, 100), edges: edges.slice(0, 200), cycles: cycles.slice(0, 20), method: "lexical static module graph from supplied source; no source was executed or read from disk" };
}

export async function executeP2WorkflowTool(name, args = {}) {
  if (name === "task.decomposer") return taskDecomposer(args);
  if (name === "batch.processor") return batchProcessor(args);
  if (name === "backup.engine") return backupEngine(args);
  if (name === "universal.clipboard") return clipboard(args);
  if (name === "local.search") return localSearch(args);
  if (name === "fact.checker") return factChecker(args);
  if (name === "git.pilot") return gitPilot(args);
  if (name === "code.architect") return codeArchitect(args);
  throw p2Error(`Unknown workflow tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
}

const objectSchema = { type: "object" };
export const P2_WORKFLOW_TOOL_REGISTRY = [
  { name: "task.decomposer", category: "hub", description: "TaskDecomposer: topologically decompose supplied tasks without executing them.", inputSchema: { type: "object", properties: { tasks: { type: "array", maxItems: 100 } }, required: ["tasks"] } },
  { name: "batch.processor", category: "data", description: "BatchProcessor: apply fixed deterministic operations to supplied JSON batches or bounded safe workspace files.", inputSchema: { type: "object", properties: { items: { type: "array", maxItems: 1000 }, files: { type: "array", maxItems: 50 }, paths: { type: "array", maxItems: 50 }, directory: { type: "string", maxLength: 4096 }, maxFiles: { type: "integer", minimum: 1, maximum: 50 }, operations: { type: "array", maxItems: 20 } }, anyOf: [{ required: ["items"] }, { required: ["files"] }, { required: ["paths"] }, { required: ["directory"] }] } },
  { name: "backup.engine", category: "artifacts", description: "BackupEngine: create or verify SHA-256 manifests for supplied content without file I/O.", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["create", "verify"] }, entries: { type: "array", maxItems: 500 }, manifest: objectSchema, expected: objectSchema }, anyOf: [{ required: ["entries"] }, { required: ["manifest"] }, { required: ["expected"] }] } },
  { name: "universal.clipboard", category: "data", description: "UniversalClipboard: search and deduplicate supplied clipboard entries without OS or persistent storage.", inputSchema: { type: "object", properties: { entries: { type: "array", maxItems: 1000 }, history: { type: "array" }, query: { type: "string" }, deduplicate: { type: "boolean" } }, anyOf: [{ required: ["entries"] }, { required: ["history"] }] } },
  { name: "local.search", category: "data", description: "LocalSearch: rank lexical matches in caller-supplied documents without filesystem or network access.", inputSchema: { type: "object", properties: { documents: { type: "array", maxItems: 500 }, query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["documents", "query"] } },
  { name: "fact.checker", category: "developer", description: "FactChecker: compare supplied claims with labelled evidence heuristically, without web verification.", inputSchema: { type: "object", properties: { claims: { type: "array", maxItems: 100 }, evidence: { type: "array", maxItems: 200 } }, required: ["claims"] } },
  { name: "git.pilot", category: "developer", description: "GitPilot: summarize supplied diff/log text, or run only read-only git log/diff inside the configured workspace repository.", inputSchema: { type: "object", properties: { diff: { type: "string" }, log: { type: "string" }, action: { type: "string", enum: ["log", "diff"] }, workspace: { type: "boolean" }, repository: { type: "boolean" }, paths: { type: "array", maxItems: 20 }, maxCount: { type: "integer", minimum: 1, maximum: 50 }, includeDiff: { type: "boolean" }, staged: { type: "boolean" } }, anyOf: [{ required: ["diff"] }, { required: ["log"] }, { required: ["action"] }, { required: ["workspace"] }, { required: ["repository"] }, { required: ["paths"] }] } },
  { name: "code.architect", category: "code", description: "CodeArchitect: build a lexical dependency graph from supplied source modules without execution.", inputSchema: { type: "object", properties: { modules: { type: "array", maxItems: 100 }, source: { type: "string" } }, anyOf: [{ required: ["modules"] }, { required: ["source"] }] } },
];

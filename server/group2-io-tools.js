import path from "node:path";
import { TextDecoder } from "node:util";
import { executeArtifactTool } from "./artifact-manager.js";
import {
  array,
  boolean,
  compact,
  enumeration,
  group2Error,
  hash,
  integer,
  jsonValue,
  object,
  safeRelativePath,
  scanSecrets,
  text,
} from "./group2-utils.js";
import { canonicalize, stableJson } from "./p2-utils.js";
import { validateSchema } from "./validation.js";
import {
  WORKSPACE_LIMITS,
  listWorkspaceFiles,
  readWorkspaceFile,
  workspaceError,
} from "./workspace.js";
import {
  disabledGroup2Workspace,
  writeConfinedWorkspaceFile,
  writeDecision,
  artifactSummary,
} from "./group2-io.js";

const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_BACKUP_FILES = 20;
const MAX_BACKUP_BYTES = 4 * 1024 * 1024;
const MAX_BACKUP_FILE_BYTES = 1024 * 1024;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

function invalid(message, code = "GROUP2_IO_INVALID", statusCode = 400) {
  throw group2Error(message, code, statusCode);
}

function own(value, key) {
  return Object.hasOwn(value, key);
}

function disabled() {
  return disabledGroup2Workspace("config.files");
}

function decodeFile(file) {
  if (file.buffer.includes(0)) invalid(`Workspace file ${file.relativePath} appears to be binary.`, "GROUP2_CONFIG_BINARY");
  try { return UTF8.decode(file.buffer); } catch { invalid(`Workspace file ${file.relativePath} is not valid UTF-8.`, "GROUP2_CONFIG_TEXT"); }
}

async function readConfig(pathValue) {
  const unavailable = disabled();
  if (unavailable) return { unavailable };
  const safePath = safeRelativePath(pathValue, "path");
  const file = await readWorkspaceFile(safePath, { maxBytes: MAX_CONFIG_BYTES });
  const content = decodeFile(file);
  const scanned = scanSecrets(content);
  return { file, content, scanned };
}

function parseConfigText(content, label = "config") {
  try { return jsonValue(content, label, MAX_CONFIG_BYTES); } catch (error) {
    if (error.code === "GROUP2_JSON_INVALID") invalid(`${label} must contain valid JSON.`, "GROUP2_CONFIG_JSON_INVALID");
    throw error;
  }
}

function mergeValues(base, override) {
  if (!base || !override || typeof base !== "object" || typeof override !== "object" || Array.isArray(base) || Array.isArray(override)) return canonicalize(override);
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) invalid(`Configuration contains forbidden key ${key}.`, "GROUP2_UNSAFE_KEY", 403);
    result[key] = own(result, key) ? mergeValues(result[key], value) : canonicalize(value);
  }
  return result;
}

function flattenValues(value, prefix = "", output = []) {
  if (output.length >= 500) return output;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) flattenValues(child, prefix ? `${prefix}.${key}` : key, output);
  } else output.push({ path: prefix || "$", value });
  return output;
}

function diffValues(left, right, prefix = "", output = []) {
  if (output.length >= 500) return output;
  const leftObject = left && typeof left === "object" && !Array.isArray(left);
  const rightObject = right && typeof right === "object" && !Array.isArray(right);
  if (leftObject && rightObject) {
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (["__proto__", "prototype", "constructor"].includes(key)) invalid(`Configuration contains forbidden key ${key}.`, "GROUP2_UNSAFE_KEY", 403);
      const childPath = prefix ? `${prefix}.${key}` : key;
      if (!own(left, key)) output.push({ path: childPath, change: "added", value: right[key] });
      else if (!own(right, key)) output.push({ path: childPath, change: "removed", previous: left[key] });
      else diffValues(left[key], right[key], childPath, output);
    }
  } else if (JSON.stringify(left) !== JSON.stringify(right)) output.push({ path: prefix || "$", change: "changed", previous: left, value: right });
  return output;
}

function suppliedConfig(value, label) {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    // Strings in config/merge/diff fields are JSON documents, never paths.
    return parseConfigText(value, label);
  }
  return object(value, label);
}

function validationResult(value, schema) {
  const entries = flattenValues(value);
  const result = { valid: true, pathCount: entries.length, propertyCount: value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).length : 0 };
  if (schema !== undefined) {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) invalid("schema must be an object.", "GROUP2_SCHEMA_INVALID");
    const validation = validateSchema(value, schema);
    result.valid = validation.valid;
    result.errors = validation.errors;
  }
  return result;
}

async function configFiles(args, context = {}) {
  const action = enumeration(args.action || "validate", "action", ["read", "validate", "merge", "diff", "write"]);
  if (action === "read") {
    if (args.path === undefined) invalid("path is required for config.files read.", "GROUP2_PATH_REQUIRED");
    const read = await readConfig(args.path);
    if (read.unavailable) return { ...read.unavailable, action, method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" };
    let value;
    try { value = parseConfigText(read.scanned.redacted, "config"); } catch { value = undefined; }
    return {
      action, enabled: true, path: read.file.relativePath, bytes: read.file.bytes, sha256: hash(read.file.buffer),
      content: read.scanned.redacted.length > 100000 ? `${read.scanned.redacted.slice(0, 100000)}…` : read.scanned.redacted,
      ...(value !== undefined ? { value: compact(value, 50000) } : {}),
      secretFindings: read.scanned.findingCount,
      method: "bounded UTF-8 workspace read with secret redaction; no path outside XZARVON_WORKSPACE_DIR is accessed",
    };
  }
  if (action === "validate") {
    let value = suppliedConfig(args.config ?? args.value, "config");
    let configPath = null;
    if (args.path !== undefined) {
      const read = await readConfig(args.path);
      if (read.unavailable) return { ...read.unavailable, action, method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" };
      value = parseConfigText(read.content, "config");
      configPath = read.file.relativePath;
    }
    if (value === undefined) invalid("Provide config/value or path for config.files validate.", "GROUP2_CONFIG_REQUIRED");
    const result = validationResult(value, args.schema);
    return { action, ...result, ...(configPath ? { path: configPath } : {}), method: "bounded in-memory/workspace JSON validation; no configuration file was written" };
  }
  if (action === "merge") {
    const base = suppliedConfig(args.base ?? args.config, "base");
    const overrides = suppliedConfig(args.overrides, "overrides");
    if (base === undefined || overrides === undefined) invalid("merge requires base/config and overrides JSON objects.", "GROUP2_CONFIG_REQUIRED");
    const merged = object(mergeValues(base, overrides), "merged");
    return { action, valid: true, config: compact(merged, 50000), method: "recursive in-memory configuration merge; arrays are replaced and unsafe keys are rejected" };
  }
  if (action === "diff") {
    let left = suppliedConfig(args.left ?? args.base ?? args.config, "left");
    let right = suppliedConfig(args.right ?? args.overrides, "right");
    if (args.path !== undefined && left === undefined) {
      const read = await readConfig(args.path);
      if (read.unavailable) return { ...read.unavailable, action, method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" };
      left = parseConfigText(read.scanned.redacted, "config");
    }
    if (left === undefined || right === undefined) invalid("diff requires left/base/config and right/overrides JSON objects or a workspace path.", "GROUP2_CONFIG_REQUIRED");
    const changes = diffValues(left, right);
    const bounded = compactListLocal(changes, 100);
    return { action, valid: true, changeCount: changes.length, changes: bounded.values, truncated: bounded.truncated, method: "deterministic recursive JSON configuration diff; no files were written" };
  }

  if (args.path === undefined) invalid("path is required for config.files write.", "GROUP2_PATH_REQUIRED");
  const unavailable = disabled();
  if (unavailable) return { ...unavailable, action, method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" };
  let content;
  if (own(args, "content")) content = text(args.content, "content", { max: MAX_CONFIG_BYTES, allowEmpty: true });
  else if (own(args, "value")) content = stableJson(jsonValue(args.value, "value", MAX_CONFIG_BYTES));
  else if (own(args, "config")) content = stableJson(suppliedConfig(args.config, "config"));
  else invalid("write requires content, value, or config.", "GROUP2_CONFIG_REQUIRED");
  const implicitDryRun = args.dryRun === undefined && args.confirm === undefined && args.confirmed === undefined;
  const decision = writeDecision(implicitDryRun ? { ...args, dryRun: true } : args, { confirmed: context.confirmed === true });
  const serialized = typeof content === "string" ? content : stableJson(content);
  if (Buffer.byteLength(serialized) > MAX_CONFIG_BYTES) invalid(`Configuration content exceeds ${MAX_CONFIG_BYTES} bytes.`, "GROUP2_INPUT_TOO_LARGE", 413);
  if (decision.dryRun) {
    return {
      action, dryRun: true, confirmed: decision.confirmed, path: safeRelativePath(args.path, "path"),
      planned: { bytes: Buffer.byteLength(serialized), sha256: hash(serialized) }, artifact: null,
      method: "dry-run configuration write plan; no workspace file was created or changed",
    };
  }
  const written = await writeConfinedWorkspaceFile(args.path, serialized, { maxBytes: MAX_CONFIG_BYTES });
  return { action, ...written, dryRun: false, confirmed: true, method: "confirmed confined workspace configuration write; no arbitrary path or ArtifactManager bypass" };
}

function compactListLocal(values, maximum) {
  return { values: values.slice(0, maximum), truncated: values.length > maximum, total: values.length };
}

function backupDisabled() {
  return disabledGroup2Workspace("backup.physical");
}

function backupExtension(filePath) {
  const extension = path.extname(filePath).slice(1).toLocaleLowerCase();
  return /^[a-z0-9]{1,10}$/.test(extension) ? extension : "bin";
}

function backupMime(filePath) {
  const extension = backupExtension(filePath);
  return ({ json: "application/json", txt: "text/plain", md: "text/markdown", csv: "text/csv", xml: "application/xml", yaml: "application/yaml", yml: "application/yaml" })[extension] || "application/octet-stream";
}

async function collectBackup(args) {
  const unavailable = backupDisabled();
  if (unavailable) return { unavailable };
  const maxFiles = integer(args.maxFiles, "maxFiles", { min: 1, max: MAX_BACKUP_FILES, fallback: MAX_BACKUP_FILES });
  const listed = await listWorkspaceFiles({ directory: args.directory === undefined ? "." : args.directory, maxFiles });
  const selected = listed.files.slice(0, maxFiles);
  const entries = [];
  const skipped = [];
  let totalBytes = 0;
  let truncated = listed.truncated || listed.files.length > selected.length;
  for (const metadata of selected) {
    if (totalBytes + metadata.size > MAX_BACKUP_BYTES || metadata.size > MAX_BACKUP_FILE_BYTES) {
      skipped.push({ path: metadata.path, reason: metadata.size > MAX_BACKUP_FILE_BYTES ? "file-too-large" : "total-too-large" });
      truncated = true;
      continue;
    }
    try {
      const file = await readWorkspaceFile(metadata.path, { maxBytes: MAX_BACKUP_FILE_BYTES });
      totalBytes += file.bytes;
      entries.push({ path: file.relativePath, bytes: file.bytes, sha256: hash(file.buffer), buffer: file.buffer });
    } catch (error) {
      skipped.push({ path: metadata.path, reason: error.code || "read-error" });
      truncated = true;
    }
  }
  const manifestFiles = entries.map(({ buffer, ...entry }) => entry);
  const backupId = hash(stableJson({ version: 1, files: manifestFiles })).slice(0, 32);
  return {
    entries, manifest: { version: 1, algorithm: "sha256", backupId, files: manifestFiles },
    backupId, totalBytes, truncated, skipped, listedSkipped: listed.skipped,
  };
}

function publicBackupEntry(entry, backupId, index) {
  return {
    path: entry.path, bytes: entry.bytes, sha256: entry.sha256,
    artifactId: `g2backup_${backupId}_${index}`,
  };
}

async function createBackup(args, context = {}) {
  const collected = await collectBackup(args);
  if (collected.unavailable) return { ...collected.unavailable, action: "create", method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" };
  const implicitDryRun = args.dryRun === undefined && args.confirm === undefined && args.confirmed === undefined;
  const decision = writeDecision(implicitDryRun ? { ...args, dryRun: true } : args, { confirmed: context.confirmed === true });
  const planned = collected.entries.map((entry, index) => publicBackupEntry(entry, collected.backupId, index));
  const manifest = { ...collected.manifest, files: planned };
  const base = {
    action: "create", backupId: collected.backupId, entryCount: collected.entries.length,
    totalBytes: collected.totalBytes, manifest, skipped: collected.skipped,
    truncated: collected.truncated, dryRun: decision.dryRun, confirmed: decision.confirmed,
  };
  if (decision.dryRun) {
    return { ...base, artifact: null, artifacts: [], planned, method: "dry-run physical backup plan with workspace SHA-256 hashes; no ArtifactManager write occurred" };
  }
  const artifacts = [];
  for (const [index, entry] of collected.entries.entries()) {
    const saved = await executeArtifactTool("artifact.save", {
      id: planned[index].artifactId,
      name: `backup/${entry.path}`,
      dataBase64: entry.buffer.toString("base64"),
      extension: backupExtension(entry.path),
      mimeType: backupMime(entry.path),
      metadata: { source: "backup.physical", backupId: collected.backupId, path: entry.path, sha256: entry.sha256 },
    });
    artifacts.push(artifactSummary(saved));
  }
  const manifestContent = stableJson(manifest);
  if (Buffer.byteLength(manifestContent) > MAX_BACKUP_FILE_BYTES) invalid("Backup manifest exceeds the ArtifactManager 1 MiB limit.", "GROUP2_BACKUP_MANIFEST_TOO_LARGE", 413);
  const manifestSaved = await executeArtifactTool("artifact.save", {
    id: `g2backup_${collected.backupId}_manifest`,
    name: `backup/${collected.backupId}/manifest.json`,
    content: manifestContent,
    extension: "json",
    mimeType: "application/json",
    metadata: { source: "backup.physical", backupId: collected.backupId },
  });
  const manifestArtifact = artifactSummary(manifestSaved);
  artifacts.push(manifestArtifact);
  return {
    ...base, artifact: manifestArtifact, artifacts,
    method: "confirmed workspace-to-ArtifactManager backup with per-file and manifest SHA-256 hashes; output/ or XZARVON_ARTIFACT_DIR only",
  };
}

function manifestEntries(value) {
  const manifest = typeof value === "string" ? jsonValue(value, "manifest", MAX_CONFIG_BYTES) : object(value, "manifest");
  if (manifest.version !== 1 || manifest.algorithm !== "sha256" || !Array.isArray(manifest.files) || manifest.files.length > MAX_BACKUP_FILES) {
    invalid("Only version 1 sha256 backup manifests with at most 20 files are supported.", "GROUP2_BACKUP_MANIFEST_INVALID");
  }
  const seen = new Set();
  return manifest.files.map((entry, index) => {
    const item = object(entry, `manifest.files[${index}]`);
    const filePath = safeRelativePath(item.path, `manifest.files[${index}].path`);
    if (seen.has(filePath)) invalid("Backup manifest paths must be unique.", "GROUP2_BACKUP_MANIFEST_INVALID");
    seen.add(filePath);
    const sha256 = text(item.sha256, `manifest.files[${index}].sha256`, { max: 64, allowEmpty: false });
    if (!/^[0-9a-f]{64}$/.test(sha256)) invalid("Backup manifest hashes must be lowercase SHA-256 hex.", "GROUP2_BACKUP_MANIFEST_INVALID");
    return { path: filePath, sha256, bytes: integer(item.bytes, `manifest.files[${index}].bytes`, { min: 0, max: MAX_BACKUP_FILE_BYTES }) };
  });
}

async function verifyBackup(args) {
  if (args.manifest === undefined) invalid("manifest is required for backup.physical verify.", "GROUP2_MANIFEST_REQUIRED");
  const expected = manifestEntries(args.manifest);
  const unavailable = backupDisabled();
  if (unavailable) return { ...unavailable, action: "verify", method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" };
  const current = await collectBackup({ ...args, maxFiles: MAX_BACKUP_FILES });
  if (current.unavailable) return { ...current.unavailable, action: "verify", method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" };
  const actual = new Map(current.entries.map((entry) => [entry.path, entry]));
  const expectedByPath = new Map(expected.map((entry) => [entry.path, entry]));
  const mismatches = [];
  for (const entry of expected) {
    const actualEntry = actual.get(entry.path);
    if (!actualEntry) mismatches.push({ path: entry.path, issue: "missing" });
    else if (actualEntry.sha256 !== entry.sha256 || actualEntry.bytes !== entry.bytes) mismatches.push({ path: entry.path, issue: "changed" });
  }
  for (const entry of current.entries) if (!expectedByPath.has(entry.path)) mismatches.push({ path: entry.path, issue: "unexpected" });
  return {
    action: "verify", valid: mismatches.length === 0 && !current.truncated, expectedCount: expected.length,
    actualCount: current.entries.length, mismatches: mismatches.slice(0, 100),
    truncated: current.truncated || mismatches.length > 100, skipped: current.skipped,
    method: "read-only verification of confined workspace files against a supplied SHA-256 backup manifest; no writes",
  };
}

export async function executeGroup2IoTool(name, args = {}, context = {}) {
  if (name === "config.files") return configFiles(args, context);
  if (name === "backup.physical") {
    const action = enumeration(args.action || "create", "action", ["create", "verify"]);
    return action === "create" ? createBackup(args, context) : verifyBackup(args);
  }
  throw group2Error(`Unknown Group 2 I/O tool: ${name}`, "GROUP2_UNKNOWN_TOOL", 404);
}

export const GROUP2_IO_TOOL_REGISTRY = [
  {
    name: "config.files", category: "files",
    description: "ConfigFiles: bounded confined workspace JSON read/validate/merge/diff and dry-run-by-default confirmed writes; sensitive paths and traversal are blocked.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["read", "validate", "merge", "diff", "write"] }, path: { type: "string", maxLength: 4096 }, config: {}, value: {}, content: { type: "string" }, base: {}, overrides: {}, left: {}, right: {}, schema: { type: "object" }, dryRun: { type: "boolean", default: true }, confirm: { type: "boolean" }, confirmed: { type: "boolean" } }, required: ["action"] },
  },
  {
    name: "backup.physical", category: "artifacts",
    description: "BackupPhysical: dry-run-by-default confined workspace backup to ArtifactManager with per-file and manifest SHA-256 manifests; verify is read-only.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["create", "verify"] }, manifest: {}, directory: { type: "string", maxLength: 4096 }, maxFiles: { type: "integer", minimum: 1, maximum: 20 }, dryRun: { type: "boolean", default: true }, confirm: { type: "boolean" }, confirmed: { type: "boolean" } }, required: ["action"] },
  },
];

import path from "node:path";
import { createHash } from "node:crypto";
import { open, lstat, readdir, realpath, stat } from "node:fs/promises";
import { TextDecoder } from "node:util";
import { detectFormat, parseData, serializeData } from "./data-tools.js";
import { executeArtifactTool } from "./artifact-manager.js";
import {
  assertSafeKeys,
  canonicalize,
  requireArray,
  requireBoolean,
  requireEnum,
  requireNumber,
  requireObject,
  requireText,
  sha256,
  stableJson,
} from "./p2-utils.js";

export const WORKSPACE_LIMITS = Object.freeze({
  maxFileBytes: 2 * 1024 * 1024,
  maxTotalBytes: 16 * 1024 * 1024,
  maxFiles: 200,
  maxSnapshotFiles: 500,
  maxResults: 100,
  maxBatchFiles: 50,
  maxOutputCharacters: 100000,
});

const WORKSPACE_ENV_NAMES = ["XZARVON_WORKSPACE_DIR", "XZARZON_WORKSPACE_DIR"];
const MAX_INPUT_JSON = 1000000;
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const MIME_TYPES = {
  json: "application/json", jsonl: "application/x-ndjson", ndjson: "application/x-ndjson",
  csv: "text/csv", tsv: "text/tab-separated-values", xml: "application/xml",
  yaml: "application/yaml", yml: "application/yaml", text: "text/plain", txt: "text/plain", md: "text/markdown",
};
const EXTENSIONS = { json: "json", jsonl: "jsonl", ndjson: "ndjson", csv: "csv", tsv: "tsv", xml: "xml", yaml: "yaml", yml: "yaml", text: "txt", txt: "txt", md: "md" };
const TOOL_NAMES = new Set(["file.search", "local.index", "file.reader", "file.preview", "file.watcher", "file.convert"]);

export function workspaceError(message, code = "WORKSPACE_INVALID_REQUEST", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

export function getWorkspaceRoot() {
  const configured = WORKSPACE_ENV_NAMES
    .map((name) => process.env[name])
    .filter((value) => typeof value === "string" && value.trim());
  if (!configured.length) return null;
  const roots = configured.map((value) => path.resolve(value));
  if (new Set(roots).size !== 1) {
    throw workspaceError("XZARVON_WORKSPACE_DIR and XZARZON_WORKSPACE_DIR must identify the same directory when both are set.", "WORKSPACE_ENV_AMBIGUOUS", 500);
  }
  return roots[0];
}

export function workspaceDisabled(tool) {
  if (getWorkspaceRoot()) return null;
  return {
    enabled: false,
    disabled: true,
    tool,
    method: "workspace tools are disabled until a trusted workspace directory is configured",
    message: "XZARVON_WORKSPACE_DIR is not set (XZARZON_WORKSPACE_DIR is also accepted); workspace file tools are disabled. Set one to a trusted local directory to enable them.",
  };
}

export function requireWorkspaceRoot() {
  const root = getWorkspaceRoot();
  if (!root) throw workspaceError(workspaceDisabled("workspace").message, "WORKSPACE_NOT_CONFIGURED", 503);
  return root;
}

function pathInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function inside(root, candidate) {
  if (!pathInside(root, candidate)) {
    throw workspaceError("Path escapes the configured workspace/artifact directory.", "WORKSPACE_PATH_ESCAPE", 403);
  }
  return path.relative(root, candidate);
}

function assertSensitive(relativePath) {
  const segments = String(relativePath).split(/[\\/]/).filter((segment) => segment && segment !== ".");
  for (const segment of segments) {
    const lower = segment.toLocaleLowerCase();
    if (segment.startsWith(".") || /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials?|secrets?)(?:\.|$)/i.test(segment)
      || /\.(?:pem|key|p12|pfx)$/i.test(segment) || /^(?:\.env|\.git|\.ssh|\.aws|\.npmrc|\.pnpmrc|\.netrc)$/i.test(segment)) {
      throw workspaceError(`Sensitive hidden file or key path is blocked: ${segment}.`, "WORKSPACE_SENSITIVE_PATH", 403);
    }
    if (lower === ".env" || lower === ".git") throw workspaceError(`Sensitive path is blocked: ${segment}.`, "WORKSPACE_SENSITIVE_PATH", 403);
  }
}

function validatePathInput(value) {
  const input = requireText(value, "path", { max: 4096 });
  if (input.includes("\0")) throw workspaceError("Path contains a null byte.", "WORKSPACE_INVALID_PATH");
  if (input.split(/[\\/]/).includes("..")) throw workspaceError("Path traversal segments are not allowed.", "WORKSPACE_PATH_TRAVERSAL", 403);
  return input;
}

/** Lexical validation for Git pathspecs. Existing paths are checked again by resolveWorkspacePath. */
export function workspaceRelativePath(value) {
  const input = validatePathInput(value);
  const root = requireWorkspaceRoot();
  const candidate = path.resolve(path.isAbsolute(input) ? input : path.join(root, input));
  const relative = inside(root, candidate) || ".";
  assertSensitive(relative);
  return relative.split(path.sep).join("/");
}

async function realRoot(root, label) {
  try { return await realpath(root); } catch (error) {
    if (error.code === "ENOENT") throw workspaceError(`${label} does not exist: ${root}.`, "WORKSPACE_NOT_FOUND", 404);
    throw workspaceError(`Could not resolve ${label}: ${root}.`, "WORKSPACE_UNAVAILABLE", 503);
  }
}

async function missingWorkspacePath(candidate, root, relative, input) {
  // Walk every existing component with lstat. realpath alone is insufficient:
  // a dangling symlink also reports ENOENT and could otherwise hide an escape.
  const segments = relative === "." ? [] : relative.split(path.sep);
  let current = root;
  let currentReal = root;
  for (let index = 0; index < segments.length; index += 1) {
    const next = path.join(current, segments[index]);
    let metadata;
    try { metadata = await lstat(next); } catch (error) {
      if (error.code === "ENOENT") {
        return {
          absolutePath: candidate,
          realPath: path.join(currentReal, ...segments.slice(index)),
          relativePath: relative.split(path.sep).join("/"),
          root,
          missing: true,
        };
      }
      if (error.code === "ENOTDIR") throw workspaceError(`Path component is not a directory: ${input}.`, "WORKSPACE_INVALID_PATH", 400);
      throw workspaceError(`Could not access path: ${input}.`, "WORKSPACE_UNAVAILABLE", 503);
    }
    let realNext;
    try { realNext = await realpath(next); } catch {
      throw workspaceError(`Symbolic link or path component cannot be resolved safely: ${input}.`, "WORKSPACE_PATH_ESCAPE", 403);
    }
    if (!pathInside(root, realNext)) throw workspaceError("Path escapes the configured workspace through a symbolic link.", "WORKSPACE_PATH_ESCAPE", 403);
    assertSensitive(path.relative(root, realNext));
    if (metadata.isSymbolicLink()) {
      const target = await stat(realNext);
      if (index < segments.length - 1 && !target.isDirectory()) throw workspaceError(`Path component is not a directory: ${input}.`, "WORKSPACE_INVALID_PATH", 400);
    } else if (metadata.isDirectory()) {
      // The realpath containment check above also covers symlinked parents.
    } else if (metadata.isFile()) {
      if (index < segments.length - 1) throw workspaceError(`Path component is not a directory: ${input}.`, "WORKSPACE_INVALID_PATH", 400);
    } else throw workspaceError(`Path is not a regular file or directory: ${input}.`, "WORKSPACE_INVALID_PATH", 400);
    current = next;
    currentReal = realNext;
  }
  throw workspaceError(`File not found: ${input}.`, "WORKSPACE_FILE_NOT_FOUND", 404);
}

export async function resolveWorkspacePath(value, { allowMissing = false } = {}) {
  const input = validatePathInput(value);
  const configuredRoot = requireWorkspaceRoot();
  const root = await realRoot(configuredRoot, "XZARVON_WORKSPACE_DIR");
  let candidate;
  if (path.isAbsolute(input)) {
    const absolute = path.resolve(input);
    // Accept absolute paths written through either a symlinked configured root
    // or its real path, without ever weakening the realpath containment check.
    candidate = pathInside(configuredRoot, absolute)
      ? path.join(root, path.relative(configuredRoot, absolute))
      : absolute;
  } else {
    candidate = path.resolve(root, input);
  }
  const relative = inside(root, candidate) || ".";
  assertSensitive(relative);
  let realCandidate;
  try { realCandidate = await realpath(candidate); } catch (error) {
    if ((error.code === "ENOENT" || error.code === "ENOTDIR") && allowMissing) {
      return missingWorkspacePath(candidate, root, relative, input);
    }
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw workspaceError(`File not found: ${input}.`, "WORKSPACE_FILE_NOT_FOUND", 404);
    throw workspaceError(`Could not access file: ${input}.`, "WORKSPACE_UNAVAILABLE", 503);
  }
  const realRelative = inside(root, realCandidate) || ".";
  assertSensitive(realRelative);
  return { absolutePath: candidate, realPath: realCandidate, relativePath: relative.split(path.sep).join("/"), root };
}

export async function readWorkspaceFile(value, { maxBytes = WORKSPACE_LIMITS.maxFileBytes } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw workspaceError("maxBytes must be a positive integer.");
  const limit = Math.min(maxBytes, WORKSPACE_LIMITS.maxFileBytes);
  const resolved = await resolveWorkspacePath(value);
  let handle;
  try {
    handle = await open(resolved.realPath, "r");
    const metadata = await handle.stat();
    if (!metadata.isFile()) throw workspaceError(`Not a regular file: ${value}.`, "WORKSPACE_NOT_FILE");
    if (metadata.size > limit) throw workspaceError(`File exceeds the ${limit}-byte workspace limit.`, "WORKSPACE_FILE_TOO_LARGE", 413);
    const chunks = [];
    let total = 0;
    const chunk = Buffer.alloc(Math.min(65536, limit + 1));
    while (total <= limit) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, limit + 1 - total), total);
      if (!bytesRead) break;
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
      total += bytesRead;
      if (total > limit) throw workspaceError(`File exceeds the ${limit}-byte workspace limit.`, "WORKSPACE_FILE_TOO_LARGE", 413);
    }
    return { ...resolved, buffer: Buffer.concat(chunks, total), bytes: total, size: metadata.size, mtimeMs: metadata.mtimeMs };
  } finally {
    if (handle) await handle.close();
  }
}

function decodeText(buffer, label = "file") {
  if (buffer.includes(0)) throw workspaceError(`${label} appears to be binary; text reading is not supported.`, "WORKSPACE_BINARY_FILE");
  try { return TEXT_DECODER.decode(buffer); } catch { throw workspaceError(`${label} is not valid UTF-8 text.`, "WORKSPACE_INVALID_TEXT"); }
}

function sensitiveName(name) {
  try { assertSensitive(name); return false; } catch { return true; }
}

function integer(value, fallback, minimum, maximum, label) {
  if (value === undefined) return fallback;
  if (value === null || value === "" || typeof value === "boolean") throw workspaceError(`${label} must be an integer from ${minimum} to ${maximum}.`);
  const resolved = Number(value);
  if (!Number.isSafeInteger(resolved) || resolved < minimum || resolved > maximum) throw workspaceError(`${label} must be an integer from ${minimum} to ${maximum}.`);
  return resolved;
}

async function walkDirectory(root, current, logicalDirectory, output, skipped, state) {
  if (state.files.length >= state.maxFiles || state.totalBytes >= WORKSPACE_LIMITS.maxTotalBytes) {
    state.truncated = true;
    return;
  }
  let entries;
  try { entries = await readdir(current, { withFileTypes: true }); } catch { skipped.errors += 1; return; }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (state.files.length >= state.maxFiles || state.totalBytes >= WORKSPACE_LIMITS.maxTotalBytes) { state.truncated = true; break; }
    const logicalPath = logicalDirectory ? path.join(logicalDirectory, entry.name) : entry.name;
    if (sensitiveName(logicalPath)) { skipped.sensitive += 1; continue; }
    const absolute = path.join(current, entry.name);
    let metadata;
    try { metadata = await lstat(absolute); } catch { skipped.errors += 1; continue; }
    let realPath = absolute;
    if (metadata.isSymbolicLink()) {
      try { realPath = await realpath(absolute); } catch { skipped.symlinks += 1; continue; }
      if (!pathInside(root, realPath)) { skipped.symlinks += 1; continue; }
      let target;
      try { target = await stat(realPath); } catch { skipped.symlinks += 1; continue; }
      // Do not follow directory symlinks: this avoids cycles and makes the
      // snapshot boundary explicit. File symlinks are allowed only in-root.
      if (target.isDirectory()) { skipped.symlinks += 1; continue; }
      metadata = target;
    } else if (metadata.isDirectory()) {
      try {
        const realDirectory = await realpath(absolute);
        if (!pathInside(root, realDirectory)) { skipped.symlinks += 1; continue; }
        await walkDirectory(root, realDirectory, logicalPath, output, skipped, state);
      } catch { skipped.errors += 1; }
      continue;
    } else if (!metadata.isFile()) {
      skipped.errors += 1;
      continue;
    }
    try { assertSensitive(path.relative(root, realPath)); } catch { skipped.sensitive += 1; continue; }
    if (metadata.size > WORKSPACE_LIMITS.maxFileBytes) { skipped.large += 1; continue; }
    if (state.totalBytes + metadata.size > WORKSPACE_LIMITS.maxTotalBytes) { state.truncated = true; skipped.totalTooLarge += 1; break; }
    state.totalBytes += metadata.size;
    output.push({ path: logicalPath.split(path.sep).join("/"), absolutePath: absolute, realPath, size: metadata.size, mtimeMs: metadata.mtimeMs });
  }
}

export async function listWorkspaceFiles({ directory = ".", maxFiles = WORKSPACE_LIMITS.maxFiles } = {}) {
  const limit = integer(maxFiles, WORKSPACE_LIMITS.maxFiles, 1, WORKSPACE_LIMITS.maxSnapshotFiles, "maxFiles");
  const root = await realRoot(requireWorkspaceRoot(), "XZARVON_WORKSPACE_DIR");
  const resolvedDirectory = await resolveWorkspacePath(directory);
  const metadata = await stat(resolvedDirectory.realPath);
  const output = [];
  const skipped = { sensitive: 0, large: 0, symlinks: 0, errors: 0, totalTooLarge: 0 };
  const state = { files: output, maxFiles: limit, totalBytes: 0, truncated: false };
  if (metadata.isFile()) {
    if (metadata.size > WORKSPACE_LIMITS.maxFileBytes) skipped.large += 1;
    else {
      state.totalBytes += metadata.size;
      output.push({ path: resolvedDirectory.relativePath, absolutePath: resolvedDirectory.absolutePath, realPath: resolvedDirectory.realPath, size: metadata.size, mtimeMs: metadata.mtimeMs });
    }
  } else if (metadata.isDirectory()) {
    await walkDirectory(root, resolvedDirectory.realPath, resolvedDirectory.relativePath === "." ? "" : resolvedDirectory.relativePath, output, skipped, state);
  } else throw workspaceError("Workspace directory is not a directory.", "WORKSPACE_NOT_DIRECTORY");
  return {
    files: output.map(({ path: filePath, size, mtimeMs }) => ({ path: filePath, size, mtimeMs })),
    skipped,
    truncated: state.truncated,
  };
}

function boundedJson(value, maximum = 50000) {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return null;
  if (serialized.length <= maximum) return value;
  return { truncated: true, preview: serialized.slice(0, maximum), originalCharacters: serialized.length };
}

function formatForFile(buffer, filename) {
  const extension = path.extname(filename).slice(1).toLocaleLowerCase();
  const extensionFormat = extension === "tsv" ? "tsv" : extension === "yml" ? "yaml" : detectFormat("", filename);
  const text = decodeText(buffer, filename);
  const contentFormat = detectFormat(text, "");
  const structured = ["json", "jsonl", "ndjson", "csv", "tsv", "xml", "yaml"].includes(extensionFormat)
    && /\.(?:json|jsonl|ndjson|csv|tsv|xml|ya?ml)$/i.test(filename);
  const compatible = contentFormat === "text" || contentFormat === extensionFormat
    || (["jsonl", "ndjson"].includes(extensionFormat) && contentFormat === "json")
    || (["csv", "tsv"].includes(extensionFormat) && contentFormat === "csv");
  const format = structured && compatible ? extensionFormat : contentFormat;
  return { format, text };
}

function mimeType(format) {
  return MIME_TYPES[format] || "text/plain";
}

async function saveTextArtifact(text, { name, extension, mimeType: type, kind = "workspace" }) {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length > 1024 * 1024) throw workspaceError("Converted artifact exceeds the ArtifactManager 1 MiB limit.", "WORKSPACE_ARTIFACT_TOO_LARGE", 413);
  const digest = createHash("sha256").update(buffer).digest("hex");
  const id = `${kind}_${digest.slice(0, 24)}`;
  const saved = await executeArtifactTool("artifact.save", {
    id, name: String(name || "workspace-artifact").slice(0, 200), content: text,
    extension: extension || EXTENSIONS[kind] || "txt", mimeType: type || "text/plain",
    metadata: { source: "workspace" },
  });
  const version = saved.versions.at(-1);
  return { id: saved.id, version: saved.version, filename: saved.filename, url: saved.url, sha256: version.sha256, bytes: version.bytes };
}

async function fileSearch(args) {
  const query = requireText(args.query, "query", { max: 500 });
  const limit = integer(args.limit, 50, 1, WORKSPACE_LIMITS.maxResults, "limit");
  const maxFiles = integer(args.maxFiles, 100, 1, WORKSPACE_LIMITS.maxFiles, "maxFiles");
  const caseSensitive = requireBoolean(args.caseSensitive, "caseSensitive");
  const extensions = args.extensions === undefined ? null : requireArray(args.extensions, "extensions", { min: 1, max: 20 }).map((extension) => {
    const normalized = requireText(extension, "extension", { max: 20 }).replace(/^\./, "").toLocaleLowerCase();
    if (!/^[a-z0-9]+$/.test(normalized)) throw workspaceError("extensions must contain simple extension names.");
    return normalized;
  });
  const directory = args.directory === undefined ? "." : requireText(args.directory, "directory", { max: 4096 });
  const listed = await listWorkspaceFiles({ directory, maxFiles });
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  const results = [];
  let filesSearched = 0;
  let truncated = listed.truncated;
  outer: for (const file of listed.files) {
    if (extensions && !extensions.includes(path.extname(file.path).slice(1).toLocaleLowerCase())) continue;
    let text;
    try { text = decodeText((await readWorkspaceFile(file.path)).buffer, file.path); } catch { listed.skipped.errors += 1; continue; }
    filesSearched += 1;
    const lines = text.split(/\r\n|\r|\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const haystack = caseSensitive ? line : line.toLocaleLowerCase();
      if (!haystack.includes(needle)) continue;
      results.push({ path: file.path, line: index + 1, text: line.slice(0, 300) });
      if (results.length >= limit) { truncated = true; break outer; }
    }
  }
  return { enabled: true, query, filesSearched, matchCount: results.length, results, truncated, skipped: listed.skipped, method: "literal bounded text search over workspace files; no network or arbitrary paths" };
}

const indexCache = new Map();
function tokenize(text) { return text.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) || []; }

async function buildIndex() {
  const root = await realRoot(requireWorkspaceRoot(), "XZARVON_WORKSPACE_DIR");
  const listed = await listWorkspaceFiles({ maxFiles: WORKSPACE_LIMITS.maxFiles });
  const signature = stableJson({ files: listed.files, skipped: listed.skipped, truncated: listed.truncated });
  const cached = indexCache.get(root);
  if (cached?.signature === signature) return { index: cached, listed };
  const entries = [];
  let tokenBudget = 500000;
  let indexTruncated = listed.truncated;
  for (const file of listed.files) {
    try {
      const text = decodeText((await readWorkspaceFile(file.path)).buffer, file.path);
      const allTokens = tokenize(text);
      const tokens = allTokens.slice(0, Math.min(100000, tokenBudget));
      tokenBudget -= tokens.length;
      if (allTokens.length > tokens.length) indexTruncated = true;
      entries.push({ path: file.path, sha256: sha256(text), size: file.size, tokens, text });
      if (!tokenBudget) {
        indexTruncated = true;
        break;
      }
    } catch { listed.skipped.errors += 1; }
  }
  const publicEntries = entries.map(({ text, tokens, ...entry }) => ({ ...entry, tokenCount: tokens.length }));
  const indexHash = sha256(stableJson(publicEntries));
  const index = { root, entries, indexHash, signature, truncated: indexTruncated };
  indexCache.set(root, index);
  if (indexCache.size > 4) indexCache.delete(indexCache.keys().next().value);
  return { index, listed };
}

async function localIndex(args) {
  const action = requireEnum(args.action || (args.query === undefined ? "build" : "search"), "action", ["build", "search", "clear"]);
  if (action === "clear") {
    indexCache.clear();
    return { enabled: true, action, cleared: true, method: "cleared the process-local workspace index; no files were changed" };
  }
  const { index, listed } = await buildIndex();
  if (action === "build") return { enabled: true, action, fileCount: index.entries.length, tokenCount: index.entries.reduce((sum, entry) => sum + entry.tokens.length, 0), indexHash: index.indexHash, truncated: index.truncated, skipped: listed.skipped, method: "simple process-local in-memory workspace index; no SQLite file or daemon" };
  const query = requireText(args.query, "query", { max: 500 });
  const limit = integer(args.limit, 50, 1, WORKSPACE_LIMITS.maxResults, "limit");
  const terms = [...new Set(tokenize(query))];
  const phrase = query.toLocaleLowerCase();
  const results = index.entries.map((entry) => {
    let score = 0;
    for (const term of terms) score += entry.tokens.filter((token) => token === term).length * 2;
    if (phrase && entry.text.toLocaleLowerCase().includes(phrase)) score += 5;
    const position = entry.text.toLocaleLowerCase().indexOf(terms[0] || phrase);
    const start = Math.max(0, position - 60);
    return { path: entry.path, score, snippet: entry.text.slice(start, start + 240) };
  }).filter((entry) => entry.score > 0).sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
  return { enabled: true, action, query, indexHash: index.indexHash, fileCount: index.entries.length, matchCount: results.length, results: results.slice(0, limit), truncated: results.length > limit || index.truncated, method: "lexical search over a fresh process-local workspace index; no network or persistent index" };
}

function pathArgument(args) {
  if (args.path !== undefined && args.file !== undefined) throw workspaceError("Provide only one of path or file.");
  const input = args.path === undefined ? args.file : args.path;
  if (input === undefined) throw workspaceError("path is required.");
  return input;
}

export async function readWorkspaceData(value) {
  const file = await readWorkspaceFile(value);
  const { format, text } = formatForFile(file.buffer, path.basename(file.relativePath));
  const parsed = parseData(text, format);
  assertSafeKeys(parsed, "workspace data");
  return { ...file, format, text, value: parsed };
}

async function fileReader(args) {
  const file = await readWorkspaceData(pathArgument(args));
  const value = file.value;
  const lines = file.text.split(/\r\n|\r|\n/).length;
  const result = {
    enabled: true, path: file.relativePath, format: file.format, mimeType: mimeType(file.format), bytes: file.bytes, lines,
    ...(Array.isArray(value) ? { rows: value.length } : {}),
    ...(typeof value === "string"
      ? { text: value.slice(0, 10000), truncated: value.length > 10000 }
      : { value: boundedJson(value) }),
    method: "extension/content format detection and bounded DataForge parsing of a workspace file",
  };
  return result;
}

async function filePreview(args) {
  const file = await readWorkspaceFile(pathArgument(args));
  const maximum = integer(args.maxCharacters, 1000, 100, 4000, "maxCharacters");
  let text = null;
  let format = "binary";
  try { ({ format, text } = formatForFile(file.buffer, path.basename(file.relativePath))); } catch { /* binary preview remains metadata-only */ }
  return {
    enabled: true, path: file.relativePath, format, mimeType: format === "binary" ? "application/octet-stream" : mimeType(format),
    bytes: file.bytes, size: file.size, mtimeMs: file.mtimeMs,
    ...(text === null ? { binary: true, preview: null } : {
      preview: text.slice(0, maximum), characters: text.length, lines: text.split(/\r\n|\r|\n/).length,
      words: tokenize(text).length, truncated: text.length > maximum,
    }),
    method: "compact metadata and bounded text preview; no full file contents for large previews",
  };
}

async function snapshotWorkspace() {
  const listed = await listWorkspaceFiles({ maxFiles: WORKSPACE_LIMITS.maxSnapshotFiles });
  const files = [];
  for (const file of listed.files) {
    try {
      const current = await readWorkspaceFile(file.path);
      files.push({ path: file.path, sha256: createHash("sha256").update(current.buffer).digest("hex"), size: current.bytes, mtimeMs: current.mtimeMs });
    } catch { listed.skipped.errors += 1; }
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  const hash = sha256(stableJson(files));
  return { snapshot: { hash, files }, skipped: listed.skipped, truncated: listed.truncated };
}

function previousSnapshot(value) {
  requireObject(value, "previous");
  if (!Array.isArray(value.files) || value.files.length > WORKSPACE_LIMITS.maxSnapshotFiles) throw workspaceError("previous.files must be an array of at most 500 entries.");
  const seen = new Set();
  const entries = value.files.map((entry, index) => {
    requireObject(entry, `previous.files[${index}]`);
    const filePath = workspaceRelativePath(entry.path);
    if (filePath === "." || seen.has(filePath)) throw workspaceError("previous snapshot paths must be unique files.");
    seen.add(filePath);
    const hash = requireText(entry.sha256, `previous.files[${index}].sha256`, { max: 64 });
    if (!/^[0-9a-f]{64}$/.test(hash)) throw workspaceError("previous snapshot hashes must be SHA-256 hex.");
    const size = requireNumber(entry.size, `previous.files[${index}].size`, { min: 0, integer: true });
    return { path: filePath, sha256: hash, size, mtimeMs: entry.mtimeMs === undefined || entry.mtimeMs === null ? null : requireNumber(entry.mtimeMs, `previous.files[${index}].mtimeMs`, { min: 0 }) };
  });
  if (value.hash !== undefined && !/^[0-9a-f]{64}$/.test(value.hash)) throw workspaceError("previous snapshot hash must be SHA-256 hex.");
  return { hash: value.hash || sha256(stableJson(entries)), files: entries };
}

async function fileWatcher(args) {
  const hasPrevious = args.previous !== undefined;
  const action = requireEnum(args.action || (hasPrevious ? "diff" : "snapshot"), "action", ["snapshot", "diff"]);
  if (action === "diff" && !hasPrevious) throw workspaceError("previous snapshot is required for diff.");
  const current = await snapshotWorkspace();
  if (action === "snapshot") return { enabled: true, action, ...current, method: "one-shot workspace snapshot; no watcher process or daemon" };
  const previous = previousSnapshot(args.previous);
  const before = new Map(previous.files.map((entry) => [entry.path, entry]));
  const after = new Map(current.snapshot.files.map((entry) => [entry.path, entry]));
  const added = []; const removed = []; const modified = [];
  for (const entry of current.snapshot.files) if (!before.has(entry.path)) added.push(entry);
  for (const entry of previous.files) if (!after.has(entry.path)) removed.push({ path: entry.path });
  for (const entry of current.snapshot.files) {
    const old = before.get(entry.path);
    if (old && (old.sha256 !== entry.sha256 || old.size !== entry.size || old.mtimeMs !== entry.mtimeMs)) {
      modified.push({ path: entry.path, reason: old.sha256 === entry.sha256 ? "metadata" : "content", previous: old, current: entry });
    }
  }
  return {
    enabled: true, action, snapshot: current.snapshot, skipped: current.skipped,
    changes: { added: added.slice(0, 50), removed: removed.slice(0, 50), modified: modified.slice(0, 50) },
    counts: { added: added.length, removed: removed.length, modified: modified.length },
    truncated: added.length > 50 || removed.length > 50 || modified.length > 50 || current.truncated,
    method: "one-shot hash/size/mtime snapshot comparison; no background process",
  };
}

async function fileConvert(args) {
  const input = pathArgument(args);
  const to = requireEnum(args.to, "to", Object.keys(MIME_TYPES));
  const dryRun = requireBoolean(args.dryRun, "dryRun");
  const file = await readWorkspaceData(input);
  const from = args.from === undefined ? file.format : requireEnum(args.from, "from", Object.keys(MIME_TYPES));
  const value = from === file.format ? file.value : parseData(file.text, from);
  assertSafeKeys(value, "workspace conversion data");
  const text = serializeData(value, to);
  const result = {
    enabled: true, dryRun, path: file.relativePath, sourceFormat: from, format: to, bytes: Buffer.byteLength(text),
    ...(args.includeText === true ? { text: text.slice(0, 50000), truncated: text.length > 50000 } : {}),
    method: "DataForge conversion from a safe workspace file; writes only through ArtifactManager unless dryRun:true",
  };
  if (dryRun) return { ...result, artifact: null };
  result.artifact = await saveTextArtifact(text, { name: `${path.basename(file.relativePath)}.${EXTENSIONS[to] || "txt"}`, extension: EXTENSIONS[to], mimeType: mimeType(to), kind: "convert" });
  return result;
}

export async function executeWorkspaceTool(name, args = {}) {
  if (!TOOL_NAMES.has(name)) throw workspaceError(`Unknown workspace tool: ${name}`, "WORKSPACE_UNKNOWN_TOOL", 404);
  const input = canonicalize(requireObject(args));
  assertSafeKeys(input, "workspace arguments");
  if (JSON.stringify(input).length > MAX_INPUT_JSON) throw workspaceError("Workspace arguments exceed 1000000 JSON characters.", "WORKSPACE_INPUT_TOO_LARGE", 413);
  const disabled = workspaceDisabled(name);
  if (disabled) return disabled;
  let result;
  if (name === "file.search") result = await fileSearch(input);
  else if (name === "local.index") result = await localIndex(input);
  else if (name === "file.reader") result = await fileReader(input);
  else if (name === "file.preview") result = await filePreview(input);
  else if (name === "file.watcher") result = await fileWatcher(input);
  else result = await fileConvert(input);
  const output = canonicalize(result);
  if (JSON.stringify(output).length > WORKSPACE_LIMITS.maxOutputCharacters) throw workspaceError("Workspace result exceeds 100000 JSON characters; request a smaller bounded result.", "WORKSPACE_OUTPUT_TOO_LARGE", 413);
  return output;
}

const pathSchema = { type: "string", maxLength: 4096 };
const objectSchema = { type: "object" };
export const WORKSPACE_TOOL_REGISTRY = [
  { name: "file.search", category: "files", description: "FileSearch: bounded literal text search across safe workspace files; requires XZARVON_WORKSPACE_DIR.", inputSchema: { type: "object", properties: { query: { type: "string", maxLength: 500 }, directory: pathSchema, extensions: { type: "array", maxItems: 20 }, caseSensitive: { type: "boolean" }, limit: { type: "integer", minimum: 1, maximum: 100 }, maxFiles: { type: "integer", minimum: 1, maximum: 200 } }, required: ["query"] } },
  { name: "local.index", category: "files", description: "LocalSearch: build/search a process-local in-memory index of safe workspace text files.", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["build", "search", "clear"] }, query: { type: "string", maxLength: 500 }, limit: { type: "integer", minimum: 1, maximum: 100 } } } },
  { name: "file.reader", category: "files", description: "MultiFormatReader: detect and read bounded text/JSON/CSV/XML/YAML workspace files with DataForge.", inputSchema: { type: "object", properties: { path: pathSchema, file: pathSchema }, anyOf: [{ required: ["path"] }, { required: ["file"] }] } },
  { name: "file.preview", category: "files", description: "UniversalPreview: compact workspace file metadata, counts, and bounded text previews.", inputSchema: { type: "object", properties: { path: pathSchema, file: pathSchema, maxCharacters: { type: "integer", minimum: 100, maximum: 4000 } }, anyOf: [{ required: ["path"] }, { required: ["file"] }] } },
  { name: "file.watcher", category: "files", description: "FileWatcher: one-shot workspace hash/size/mtime snapshots and diffs; no background process.", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["snapshot", "diff"] }, previous: objectSchema } } },
  { name: "file.convert", category: "files", description: "UniversalConverter: convert safe workspace data through DataForge into ArtifactManager storage; dryRun:true prevents writing.", inputSchema: { type: "object", properties: { path: pathSchema, file: pathSchema, from: { type: "string" }, to: { type: "string", enum: Object.keys(MIME_TYPES) }, includeText: { type: "boolean" }, dryRun: { type: "boolean" } }, required: ["to"], anyOf: [{ required: ["path"] }, { required: ["file"] }] } },
];

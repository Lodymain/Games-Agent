import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DIRECTORY = path.join(ROOT, "output");
const REGISTRY_FILENAME = ".artifact-registry.json";
const MAX_CONTENT_BYTES = 1024 * 1024;
const MAX_METADATA_CHARACTERS = 20000;
let operationQueue = Promise.resolve();

function artifactError(message, code = "ARTIFACT_INVALID_REQUEST", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

export function getArtifactDirectory() {
  return path.resolve(process.env.XZARVON_ARTIFACT_DIR || DEFAULT_DIRECTORY);
}

function registryPath() {
  return path.join(getArtifactDirectory(), REGISTRY_FILENAME);
}

function withLock(callback) {
  const result = operationQueue.then(callback, callback);
  operationQueue = result.then(() => undefined, () => undefined);
  return result;
}

function cleanId(value) {
  if (value === undefined) return `art_${randomUUID().replaceAll("-", "")}`;
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(value) || !value.replace(/^art_/, "")) throw artifactError("Artifact id must contain only letters, numbers, underscores, and hyphens, and must not be empty after the art_ prefix.");
  return value;
}

function requiredId(value) {
  if (typeof value !== "string" || !value) throw artifactError("Artifact id is required.");
  return cleanId(value);
}

function cleanMimeType(value) {
  const mimeType = String(value || "application/octet-stream");
  if (mimeType.length > 100 || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mimeType)) throw artifactError("mimeType must be a simple MIME type without parameters.");
  return mimeType;
}

function cleanExtension(value, mimeType) {
  const mimeExtension = { "image/png": "png", "image/jpeg": "jpg", "application/json": "json", "text/plain": "txt", "text/csv": "csv", "application/xml": "xml", "application/yaml": "yaml" }[mimeType];
  const inferred = String(value || mimeExtension || "txt").toLowerCase().replace(/^\./, "");
  if (!/^[a-z0-9]{1,10}$/.test(inferred)) throw artifactError("Artifact extension is invalid.");
  return inferred;
}

function cleanMetadata(value) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw artifactError("metadata must be an object.");
  const sensitive = /^(?:password|passwd|secret|api_?key|connection_?string)$/i;
  function inspect(item, depth) {
    if (depth > 10) throw artifactError("metadata nesting is too deep.");
    if (item === null || ["string", "boolean"].includes(typeof item)) return;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw artifactError("metadata numbers must be finite.");
      return;
    }
    if (Array.isArray(item)) {
      if (item.length > 1000) throw artifactError("metadata arrays are too large.");
      for (const entry of item) inspect(entry, depth + 1);
      return;
    }
    if (typeof item !== "object") throw artifactError("metadata must contain JSON values.");
    const entries = Object.entries(item);
    if (entries.length > 500) throw artifactError("metadata objects are too large.");
    for (const [key, entry] of entries) {
      if (sensitive.test(key)) throw artifactError("Credentials are not allowed in artifact metadata.");
      inspect(entry, depth + 1);
    }
  }
  inspect(value, 0);
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw artifactError("metadata must contain JSON values."); }
  if (typeof encoded !== "string") throw artifactError("metadata must contain JSON values.");
  if (encoded.length > MAX_METADATA_CHARACTERS) throw artifactError("metadata is too large.");
  return value;
}

function contentBuffer(args) {
  const hasText = Object.hasOwn(args, "content");
  const hasBase64 = Object.hasOwn(args, "dataBase64");
  if (hasText === hasBase64) throw artifactError("Provide exactly one of content or dataBase64.");
  if (hasText) {
    if (typeof args.content !== "string") throw artifactError("content must be a string.");
    const buffer = Buffer.from(args.content, "utf8");
    if (buffer.length > MAX_CONTENT_BYTES) throw artifactError("Artifact content exceeds 1 MB.", "ARTIFACT_TOO_LARGE", 413);
    return buffer;
  }
  if (typeof args.dataBase64 !== "string") throw artifactError("dataBase64 must be a string.");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(args.dataBase64) || args.dataBase64.length % 4 !== 0) throw artifactError("dataBase64 must be valid base64.");
  const buffer = Buffer.from(args.dataBase64, "base64");
  if (buffer.length > MAX_CONTENT_BYTES) throw artifactError("Artifact content exceeds 1 MB.", "ARTIFACT_TOO_LARGE", 413);
  return buffer;
}

async function readRegistry() {
  try {
    const value = JSON.parse(await readFile(registryPath(), "utf8"));
    if (!value || !Array.isArray(value.artifacts)) throw new Error("invalid registry");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return { artifacts: [] };
    throw artifactError("The artifact registry could not be read.", "ARTIFACT_REGISTRY_UNAVAILABLE", 503);
  }
}

async function writeRegistry(registry) {
  const directory = getArtifactDirectory();
  await mkdir(directory, { recursive: true });
  const temporary = `${registryPath()}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(registry)}\n`, "utf8");
  await rename(temporary, registryPath());
}

function publicVersion(record, version) {
  return {
    version: version.version,
    filename: version.filename,
    bytes: version.bytes,
    sha256: version.sha256,
    createdAt: version.createdAt,
    url: `/api/artifacts/${version.filename}`,
  };
}

function publicRecord(record, includeVersions = true) {
  const latest = record.versions.at(-1);
  return {
    id: record.id,
    name: record.name,
    version: latest.version,
    updatedAt: record.updatedAt,
    metadata: record.metadata,
    mimeType: latest.mimeType,
    ...(includeVersions ? { versions: record.versions.map((version) => publicVersion(record, version)) } : { versionCount: record.versions.length }),
    ...(includeVersions ? { url: latest ? `/api/artifacts/${latest.filename}` : undefined } : {}),
  };
}

function findRecord(registry, id) {
  const record = registry.artifacts.find((entry) => entry.id === id);
  if (!record) throw artifactError("Artifact not found.", "ARTIFACT_NOT_FOUND", 404);
  return record;
}

function artifactFilePath(version) {
  if (!version || typeof version.filename !== "string" || !/^artifact-[A-Za-z0-9_-]+-\d+-[a-f0-9]{12}\.[a-z0-9]{1,10}$/.test(version.filename)) {
    throw artifactError("The artifact registry contains an invalid filename.", "ARTIFACT_REGISTRY_INVALID", 503);
  }
  return path.join(getArtifactDirectory(), version.filename);
}

async function save(args) {
  return withLock(async () => {
    const buffer = contentBuffer(args);
    const metadata = cleanMetadata(args.metadata);
    const id = cleanId(args.id);
    const registry = await readRegistry();
    let record = registry.artifacts.find((entry) => entry.id === id);
    const version = record ? Math.max(...record.versions.map((entry) => entry.version), 0) + 1 : 1;
    const mimeType = cleanMimeType(args.mimeType);
    const extension = cleanExtension(args.extension, mimeType);
    const sha256 = createHash("sha256").update(buffer).digest("hex");
    const filename = `artifact-${id.replace(/^art_/, "")}-${version}-${sha256.slice(0, 12)}.${extension}`;
    const filePath = path.join(getArtifactDirectory(), filename);
    await mkdir(getArtifactDirectory(), { recursive: true });
    await writeFile(filePath, buffer);
    const versionRecord = {
      version,
      filename,
      bytes: buffer.length,
      sha256,
      mimeType,
      createdAt: new Date().toISOString(),
    };
    if (record) {
      record.versions = [...record.versions.filter((entry) => entry.version !== version), versionRecord];
      record.metadata = { ...record.metadata, ...metadata };
      record.name = String(args.name || record.name).slice(0, 200);
      record.updatedAt = versionRecord.createdAt;
    } else {
      record = {
        id,
        name: String(args.name || "artifact").slice(0, 200),
        metadata,
        versions: [versionRecord],
        updatedAt: versionRecord.createdAt,
      };
      registry.artifacts.push(record);
    }
    await writeRegistry(registry);
    return { ...publicRecord(record), filename };
  });
}

async function list(args) {
  return withLock(async () => {
    const registry = await readRegistry();
    const limit = args.limit === undefined ? 50 : Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw artifactError("limit must be an integer from 1 to 100.");
    const records = registry.artifacts
      .filter((record) => !args.name || record.name === args.name)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, limit)
      .map((record) => publicRecord(record, false));
    return { artifacts: records, count: records.length };
  });
}

async function get(args) {
  return withLock(async () => {
    const registry = await readRegistry();
    const record = findRecord(registry, requiredId(args.id));
    const version = args.version === undefined ? record.versions.at(-1) : record.versions.find((entry) => entry.version === Number(args.version));
    if (!version) throw artifactError("Artifact version not found.", "ARTIFACT_NOT_FOUND", 404);
    const result = { ...publicRecord(record), version: version.version, selectedVersion: version.version };
    if (args.includeContent === true) {
      const content = await readFile(artifactFilePath(version));
      if (/^text\/|application\/(?:json|xml|yaml)|\+json/i.test(version.mimeType) || ["txt", "md", "json", "csv", "xml", "yaml", "yml", "js", "ts", "py"].includes(path.extname(version.filename).slice(1))) {
        result.content = content.toString("utf8");
        result.encoding = "utf8";
      } else {
        result.dataBase64 = content.toString("base64");
        result.encoding = "base64";
      }
    }
    return result;
  });
}

async function remove(args) {
  return withLock(async () => {
    if (args.confirmed !== true) throw artifactError("Deletion requires confirmed:true.", "ARTIFACT_CONFIRMATION_REQUIRED");
    const registry = await readRegistry();
    const record = findRecord(registry, requiredId(args.id));
    const version = args.version === undefined ? null : record.versions.find((entry) => entry.version === Number(args.version));
    if (args.version !== undefined && !version) throw artifactError("Artifact version not found.", "ARTIFACT_NOT_FOUND", 404);
    const removed = version ? [version] : record.versions;
    for (const entry of removed) await rm(artifactFilePath(entry), { force: true });
    if (version) {
      record.versions = record.versions.filter((entry) => entry.version !== version.version);
      if (!record.versions.length) registry.artifacts = registry.artifacts.filter((entry) => entry.id !== record.id);
      else record.updatedAt = new Date().toISOString();
    } else {
      record.versions = [];
      registry.artifacts = registry.artifacts.filter((entry) => entry.id !== record.id);
    }
    await writeRegistry(registry);
    return { id: record.id, deleted: removed.length, remainingVersions: record.versions.length };
  });
}

async function clean(args) {
  return withLock(async () => {
    const maxAgeDays = args.maxAgeDays === undefined ? 30 : Number(args.maxAgeDays);
    if (!Number.isFinite(maxAgeDays) || maxAgeDays < 0) throw artifactError("maxAgeDays must be a non-negative number.");
    const registry = await readRegistry();
    const cutoff = Date.now() - maxAgeDays * 86400000;
    const candidates = registry.artifacts.filter((record) => Date.parse(record.updatedAt) <= cutoff).slice(0, 100);
    if (args.apply === true && args.confirmed !== true) throw artifactError("Cleanup requires confirmed:true when apply:true.", "ARTIFACT_CONFIRMATION_REQUIRED");
    const apply = args.apply === true && args.confirmed === true;
    let removed = 0;
    if (apply) {
      for (const record of candidates) {
        for (const version of record.versions) await rm(artifactFilePath(version), { force: true });
        removed += record.versions.length;
      }
      registry.artifacts = registry.artifacts.filter((record) => !candidates.includes(record));
      await writeRegistry(registry);
    }
    return { candidates: candidates.map((record) => ({ id: record.id, updatedAt: record.updatedAt })), candidateCount: candidates.length, removedCount: removed, dryRun: !apply };
  });
}

export async function resolveArtifactDownload(filename) {
  if (typeof filename !== "string" || !/^artifact-[A-Za-z0-9_-]+-\d+-[a-f0-9]{12}\.[a-z0-9]{1,10}$/.test(filename)) return null;
  return withLock(async () => {
    const registry = await readRegistry();
    for (const record of registry.artifacts) {
      const version = record.versions.find((entry) => entry.filename === filename);
      if (version) return { filePath: artifactFilePath(version), filename, mimeType: version.mimeType };
    }
    return null;
  });
}

export async function executeArtifactTool(name, args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw artifactError("arguments must be an object.");
  if (name === "artifact.save") return save(args);
  if (name === "artifact.list") return list(args);
  if (name === "artifact.get") return get(args);
  if (name === "artifact.delete") return remove(args);
  if (name === "artifact.clean") return clean(args);
  throw artifactError(`Unknown artifact tool: ${name}`, "ARTIFACT_UNKNOWN_TOOL", 404);
}

export const ARTIFACT_TOOL_REGISTRY = [
  {
    name: "artifact.save",
    category: "artifacts",
    description: "ArtifactManager: save text/base64 content with a stable id, version history, metadata, and a compact download URL.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, content: { type: "string" }, dataBase64: { type: "string" }, extension: { type: "string" }, mimeType: { type: "string" }, metadata: { type: "object" } } },
  },
  {
    name: "artifact.list",
    category: "artifacts",
    description: "List artifact ids, latest versions, metadata, and download links without content.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } } },
  },
  {
    name: "artifact.get",
    category: "artifacts",
    description: "Get artifact metadata/history; includeContent:true is required to return content.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, version: { type: "integer", minimum: 1 }, includeContent: { type: "boolean" } }, required: ["id"] },
  },
  {
    name: "artifact.delete",
    category: "artifacts",
    description: "Delete an artifact or one version; confirmed:true is required.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, version: { type: "integer", minimum: 1 }, confirmed: { type: "boolean" } }, required: ["id", "confirmed"] },
  },
  {
    name: "artifact.clean",
    category: "artifacts",
    description: "Find old artifact versions for cleanup; apply:true and confirmed:true are required for deletion.",
    inputSchema: { type: "object", properties: { maxAgeDays: { type: "number", minimum: 0 }, apply: { type: "boolean" }, confirmed: { type: "boolean" } } },
  },
];

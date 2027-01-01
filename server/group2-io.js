import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { executeArtifactTool } from "./artifact-manager.js";
import { safeRelativePath, group2Error, boolean, hash } from "./group2-utils.js";
import {
  requireWorkspaceRoot,
  resolveWorkspacePath,
  workspaceDisabled,
  workspaceError,
} from "./workspace.js";

export function writeDecision(args, { confirmed: contextConfirmed = false } = {}) {
  const dryRunValue = args.dryRun;
  if (dryRunValue !== undefined && typeof dryRunValue !== "boolean") {
    throw group2Error("dryRun must be a boolean.", "GROUP2_INVALID_BOOLEAN");
  }
  const confirmed = contextConfirmed || args.confirm === true || args.confirmed === true;
  if (args.confirm !== undefined && typeof args.confirm !== "boolean") throw group2Error("confirm must be a boolean.", "GROUP2_INVALID_BOOLEAN");
  if (args.confirmed !== undefined && typeof args.confirmed !== "boolean") throw group2Error("confirmed must be a boolean.", "GROUP2_INVALID_BOOLEAN");
  const dryRun = dryRunValue === undefined ? !confirmed : dryRunValue;
  if (!dryRun && !confirmed) {
    throw group2Error("A physical write requires confirm:true (or confirmed:true); dry-run is the default.", "GROUP2_CONFIRMATION_REQUIRED", 403);
  }
  return { dryRun, confirmed };
}

export function disabledGroup2Workspace(tool) {
  const disabled = workspaceDisabled(tool);
  return disabled ? { ...disabled, method: "workspace access is disabled until XZARVON_WORKSPACE_DIR is configured" } : null;
}

async function ensureParentDirectories(root, relativeParent) {
  if (!relativeParent || relativeParent === ".") return;
  const segments = relativeParent.split("/").filter(Boolean);
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    let resolved;
    try {
      resolved = await resolveWorkspacePath(path.relative(root, current), { allowMissing: true });
    } catch (error) {
      if (error.code?.startsWith("WORKSPACE_")) throw error;
      throw workspaceError("Could not resolve a workspace parent directory.", "WORKSPACE_PATH_ESCAPE", 403);
    }
    if (!resolved.missing) continue;
    // resolveWorkspacePath has already checked every existing component and
    // rejected escaping/dangling symlinks. Create only the missing directory.
    await mkdir(resolved.absolutePath, { recursive: false });
    const check = await resolveWorkspacePath(path.relative(root, current));
    if (check.missing) throw workspaceError("A workspace parent directory could not be created safely.", "WORKSPACE_PATH_ESCAPE", 403);
  }
}

/** Write a regular file below the configured workspace, never an arbitrary path. */
export async function writeConfinedWorkspaceFile(value, content, { maxBytes = 1024 * 1024 } = {}) {
  const relative = safeRelativePath(value);
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
  if (buffer.length > maxBytes) throw group2Error(`Workspace content exceeds ${maxBytes} bytes.`, "GROUP2_INPUT_TOO_LARGE", 413);
  requireWorkspaceRoot();
  const initial = await resolveWorkspacePath(relative, { allowMissing: true });
  const parent = path.dirname(relative).split(path.sep).join("/");
  await ensureParentDirectories(initial.root, parent);
  const resolved = await resolveWorkspacePath(relative, { allowMissing: true });
  if (resolved.missing) {
    // The final component may be new, but its parent must now be real and safe.
    const parentResolved = await resolveWorkspacePath(path.dirname(relative), { allowMissing: false });
    if (parentResolved.missing || !parentResolved.realPath) throw workspaceError("The workspace parent is not a directory.", "WORKSPACE_INVALID_PATH");
  }
  const target = resolved.realPath || resolved.absolutePath;
  const relativeTarget = path.relative(initial.root, target);
  if (relativeTarget.startsWith("..") || path.isAbsolute(relativeTarget)) {
    throw workspaceError("Path escapes the configured workspace.", "WORKSPACE_PATH_ESCAPE", 403);
  }
  await writeFile(target, buffer, { flag: "w" });
  return { path: resolved.relativePath || relative, bytes: buffer.length, sha256: hash(buffer) };
}

export function artifactSummary(saved) {
  const version = saved.versions?.at(-1) || saved;
  return {
    id: saved.id,
    version: saved.version ?? version.version,
    filename: saved.filename || version.filename,
    url: saved.url || version.url,
    sha256: version.sha256,
    bytes: version.bytes,
  };
}

/** Persist through ArtifactManager only after the caller's explicit write decision. */
export async function saveGroup2Artifact(args, { id, name, content, extension = "json", mimeType = "application/json", metadata = {} }) {
  const decision = writeDecision(args);
  const buffer = Buffer.from(content, "utf8");
  if (buffer.length > 1024 * 1024) throw group2Error("Artifact content exceeds the ArtifactManager 1 MiB limit.", "GROUP2_ARTIFACT_TOO_LARGE", 413);
  const artifactId = id || `g2_${hash(content).slice(0, 32)}`;
  if (typeof artifactId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(artifactId) || !artifactId.replace(/^art_/, "")) {
    throw group2Error("Artifact id must contain only letters, numbers, underscores, and hyphens, and must not be empty after the art_ prefix.", "GROUP2_ARTIFACT_ID_INVALID");
  }
  if (decision.dryRun) {
    return { dryRun: true, confirmed: decision.confirmed, artifact: null, planned: { id: artifactId, name, bytes: buffer.length, sha256: hash(buffer) } };
  }
  const saved = await executeArtifactTool("artifact.save", {
    id: artifactId,
    name,
    content,
    extension,
    mimeType,
    metadata: { ...metadata, source: metadata.source || "group2" },
  });
  return { dryRun: false, confirmed: true, artifact: artifactSummary(saved), planned: null };
}

export function requireGroup2Boolean(value, label, fallback = false) {
  return boolean(value, label, fallback);
}

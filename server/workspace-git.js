import path from "node:path";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { copyFile, lstat, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { requireArray, requireBoolean, requireEnum, requireText } from "./p2-utils.js";
import {
  isSensitiveWorkspacePath,
  requireWorkspaceRoot,
  resolveWorkspacePath,
  workspaceDisabled,
  workspaceError,
} from "./workspace.js";

const execFileAsync = promisify(execFile);
const MAX_GIT_OUTPUT = 1024 * 1024;
const MAX_RETURNED_TEXT = 50000;
const MAX_GIT_METADATA_ENTRIES = 5000;
const MAX_GIT_SENSITIVE_EXCLUDES = 500;

function integer(value, fallback, minimum, maximum, label) {
  if (value === undefined) return fallback;
  if (value === null || value === "" || typeof value === "boolean") throw workspaceError(`${label} must be an integer from ${minimum} to ${maximum}.`);
  const resolved = Number(value);
  if (!Number.isSafeInteger(resolved) || resolved < minimum || resolved > maximum) throw workspaceError(`${label} must be an integer from ${minimum} to ${maximum}.`);
  return resolved;
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function assertMetadataTree(current, gitPath, state, depth = 0) {
  if (depth > 40 || state.count >= MAX_GIT_METADATA_ENTRIES) {
    throw workspaceError("The workspace Git metadata tree exceeds its safety bound.", "WORKSPACE_GIT_DIR_UNSAFE", 403);
  }
  let entries;
  try { entries = await readdir(current, { withFileTypes: true }); } catch {
    throw workspaceError("The workspace Git metadata cannot be read.", "WORKSPACE_GIT_DIR_UNSAFE", 403);
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    state.count += 1;
    if (state.count > MAX_GIT_METADATA_ENTRIES) {
      throw workspaceError("The workspace Git metadata tree exceeds its safety bound.", "WORKSPACE_GIT_DIR_UNSAFE", 403);
    }
    const candidate = path.join(current, entry.name);
    let metadata;
    try { metadata = await lstat(candidate); } catch {
      throw workspaceError("The workspace Git metadata changed while being inspected.", "WORKSPACE_GIT_DIR_UNSAFE", 403);
    }
    if (metadata.isSymbolicLink()) {
      throw workspaceError(`Symbolic links in Git metadata are not allowed: ${entry.name}.`, "WORKSPACE_GIT_DIR_UNSAFE", 403);
    }
    let realCandidate;
    try { realCandidate = await realpath(candidate); } catch {
      throw workspaceError("The workspace Git metadata cannot be resolved.", "WORKSPACE_GIT_DIR_UNSAFE", 403);
    }
    if (!inside(gitPath, realCandidate)) throw workspaceError("Git metadata escapes the workspace Git directory.", "WORKSPACE_PATH_ESCAPE", 403);
    if (metadata.isDirectory()) await assertMetadataTree(candidate, gitPath, state, depth + 1);
  }
}

async function repositoryRoot() {
  const configuredRoot = requireWorkspaceRoot();
  let root;
  try { root = await realpath(configuredRoot); } catch {
    throw workspaceError("XZARVON_WORKSPACE_DIR does not exist or cannot be resolved.", "WORKSPACE_UNAVAILABLE", 503);
  }
  const gitPath = path.join(root, ".git");
  let metadata;
  try { metadata = await lstat(gitPath); } catch {
    throw workspaceError("The workspace root must be a Git repository root containing .git; parent repositories are not searched.", "WORKSPACE_NOT_GIT_REPOSITORY", 400);
  }
  // Worktree .git files and symlinked gitdirs can point outside the workspace.
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw workspaceError("Only a conventional in-workspace .git directory is supported; worktrees and external gitdirs are blocked.", "WORKSPACE_GIT_DIR_UNSAFE", 403);
  }
  let realGit;
  try { realGit = await realpath(gitPath); } catch {
    throw workspaceError("The workspace .git directory cannot be resolved.", "WORKSPACE_GIT_DIR_UNSAFE", 403);
  }
  if (!inside(root, realGit) || realGit !== gitPath) throw workspaceError("The Git directory escapes the workspace.", "WORKSPACE_PATH_ESCAPE", 403);
  for (const [name, kind] of [["HEAD", "file"], ["config", "file"], ["objects", "directory"], ["refs", "directory"]]) {
    const candidate = path.join(gitPath, name);
    let entry;
    try { entry = await lstat(candidate); } catch {
      throw workspaceError(`The workspace Git directory is incomplete: missing ${name}.`, "WORKSPACE_NOT_GIT_REPOSITORY", 400);
    }
    if (entry.isSymbolicLink() || (kind === "file" ? !entry.isFile() : !entry.isDirectory())) {
      throw workspaceError(`The workspace Git ${name} must be a non-symlink ${kind}.`, "WORKSPACE_GIT_DIR_UNSAFE", 403);
    }
  }
  for (const name of ["commondir", "gitdir", "objects/info/alternates", "objects/info/http-alternates"]) {
    try {
      await lstat(path.join(gitPath, name));
      throw workspaceError(`Linked or external Git metadata is not allowed: ${name}.`, "WORKSPACE_GIT_DIR_UNSAFE", 403);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  await assertMetadataTree(gitPath, gitPath, { count: 0 });
  return { root, gitPath };
}

async function copyRegularFile(source, target, label) {
  let metadata;
  try { metadata = await lstat(source); } catch (error) {
    if (error.code === "ENOENT") return false;
    throw workspaceError(`The workspace Git ${label} cannot be inspected.`, "WORKSPACE_GIT_DIR_UNSAFE", 403);
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw workspaceError(`The workspace Git ${label} must be a regular non-symlink file.`, "WORKSPACE_GIT_DIR_UNSAFE", 403);
  }
  await copyFile(source, target);
  return true;
}

async function isolatedGitDirectory(repository) {
  const directory = await mkdtemp(path.join(tmpdir(), "xzarvon-git-"));
  try {
    // Do not copy .git/config. Besides preventing diff drivers, this prevents
    // filter.*.clean/smudge commands from running while Git compares worktrees.
    const config = [
      "[core]",
      "\trepositoryformatversion = 0",
      "\tbare = false",
      "\tfsmonitor = false",
      "\tuntrackedCache = false",
      "\tcheckStat = minimal",
      "\tpager = cat",
      "[diff]",
      "\texternal =",
      "",
    ].join("\n");
    await writeFile(path.join(directory, "config"), config, { encoding: "utf8", mode: 0o600 });
    if (!await copyRegularFile(path.join(repository.gitPath, "HEAD"), path.join(directory, "HEAD"), "HEAD")) {
      throw workspaceError("The workspace Git HEAD is missing.", "WORKSPACE_NOT_GIT_REPOSITORY", 400);
    }
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(path.join(repository.gitPath, "objects"), path.join(directory, "objects"), linkType);
    await symlink(path.join(repository.gitPath, "refs"), path.join(directory, "refs"), linkType);
    // Copy the index so even an accidental refresh cannot modify the real one.
    await copyRegularFile(path.join(repository.gitPath, "index"), path.join(directory, "index"), "index");
    await copyRegularFile(path.join(repository.gitPath, "packed-refs"), path.join(directory, "packed-refs"), "packed-refs");
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    if (typeof error?.code === "string" && error.code.startsWith("WORKSPACE_")) throw error;
    throw workspaceError(`Could not isolate the workspace Git metadata: ${String(error?.message || error).slice(0, 300)}`, "WORKSPACE_GIT_DIR_UNSAFE", 403);
  }
}

async function git(args, repository) {
  const { root } = repository;
  const isolatedGit = await isolatedGitDirectory(repository);
  // The isolated gitdir has a minimal config. Global/system config and parent
  // repository discovery are disabled; pathspecs are constructed explicitly below.
  const globalArgs = [
    `--git-dir=${isolatedGit}`,
    `--work-tree=${root}`,
    "--no-pager",
    "--no-replace-objects",
    "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false",
    "-c", "core.checkStat=minimal",
    "-c", "core.pager=cat",
    "-c", "diff.external=",
    ...args,
  ];
  try {
    return await execFileAsync("git", globalArgs, {
      cwd: root,
      timeout: 5000,
      maxBuffer: MAX_GIT_OUTPUT,
      env: {
        PATH: process.env.PATH || "",
        HOME: process.env.HOME || "",
        LANG: "C",
        LC_ALL: "C",
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_CONFIG_SYSTEM: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_ATTR_NOSYSTEM: "1",
        GIT_PAGER: "cat",
        PAGER: "cat",
        GIT_NO_LAZY_FETCH: "1",
      },
    });
  } catch (error) {
    const detail = String(error.stderr || error.message || "git failed").slice(0, 500);
    const tooLarge = error.code === "ENOBUFS";
    throw workspaceError(`Read-only git command failed: ${detail}`, tooLarge ? "WORKSPACE_GIT_OUTPUT_TOO_LARGE" : "GIT_READ_ONLY_FAILED", tooLarge ? 413 : 400);
  } finally {
    await rm(isolatedGit, { recursive: true, force: true });
  }
}

function summarizeDiff(text) {
  const files = new Set();
  let additions = 0;
  let deletions = 0;
  let hunks = 0;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const header = line.match(/^diff --git a\/(.*?) b\/(.*)$/);
    if (header) { files.add(header[2].slice(0, 300)); continue; }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
    else if (line.startsWith("@@")) hunks += 1;
  }
  return { files: [...files].slice(0, 100), fileCount: files.size, additions, deletions, hunks };
}

async function pathsForGit(value) {
  if (value === undefined) return [];
  const entries = requireArray(value, "paths", { min: 1, max: 20 });
  const paths = [];
  for (const entry of entries) {
    const text = requireText(entry, "path", { max: 4096 });
    // Plain workspace paths only. Every accepted path is wrapped in an explicit
    // literal pathspec below, so wildcards and Git pathspec magic cannot broaden scope.
    if (text.startsWith(":") || text.includes(":(") || /[*?[\]]/.test(text)) {
      throw workspaceError("Git pathspec magic and wildcards are not allowed; supply a plain workspace path.", "WORKSPACE_INVALID_PATH", 403);
    }
    const resolved = await resolveWorkspacePath(text, { allowMissing: true });
    paths.push(resolved.relativePath);
  }
  return paths;
}

function includePathspecs(paths) {
  // A literal dot is not a recursive pathspec. An omitted include pathspec
  // means the whole worktree, which is the intended meaning of paths:["."].
  if (paths.includes(".")) return [];
  return paths.map((entry) => `:(top,literal)${entry}`);
}

function excludePathspec(entry) {
  return `:(top,exclude,literal)${entry}`;
}

export async function runWorkspaceGit(args = {}) {
  const disabled = workspaceDisabled("git.pilot");
  if (disabled) return disabled;
  const action = requireEnum(args.action || "diff", "action", ["log", "diff"]);
  const repository = await repositoryRoot();
  const paths = await pathsForGit(args.paths);
  const includePaths = includePathspecs(paths);
  if (action === "log") {
    const maxCount = integer(args.maxCount, 10, 1, 50, "maxCount");
    const result = await git([
      "log", "--no-color", "--no-decorate", "--no-show-signature", "--no-patch",
      `--max-count=${maxCount}`, "--date=iso-strict", "--format=%H%x09%h%x09%ad%x09%s", "--", ...includePaths,
    ], repository);
    const commits = result.stdout.split(/\r\n|\r|\n/).filter(Boolean).slice(0, maxCount).map((line) => {
      const [hash, shortHash, date, ...subject] = line.split("\t");
      return { hash: hash?.slice(0, 40) || "", shortHash: shortHash?.slice(0, 12) || "", date: date || "", subject: subject.join("\t").slice(0, 500) };
    });
    return { enabled: true, action, repository: true, commits, commitCount: commits.length, method: "read-only git log inside XZARVON_WORKSPACE_DIR; no other git commands", reviewRequired: true };
  }
  const includeDiff = requireBoolean(args.includeDiff, "includeDiff", true);
  const staged = requireBoolean(args.staged, "staged");
  const stagedArgs = staged ? ["--cached"] : [];
  // First identify changed paths without returning their contents. The final
  // diff uses literal include pathspecs plus literal excludes for sensitive
  // paths, so sensitive contents never enter the returned diff or summary.
  const changed = await git([
    "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv",
    ...stagedArgs, "--", ...includePaths,
  ], repository);
  const sensitivePaths = changed.stdout.split("\0").filter((entry) => entry && isSensitiveWorkspacePath(entry));
  if (sensitivePaths.length > MAX_GIT_SENSITIVE_EXCLUDES) {
    throw workspaceError("Too many sensitive paths to exclude safely.", "WORKSPACE_GIT_OUTPUT_TOO_LARGE", 413);
  }
  const result = await git([
    "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames",
    ...stagedArgs, "--", ...includePaths, ...sensitivePaths.map(excludePathspec),
  ], repository);
  const summary = summarizeDiff(result.stdout);
  return {
    enabled: true, action, repository: true, ...summary,
    sensitiveExcluded: sensitivePaths.length,
    ...(includeDiff ? { diff: { text: result.stdout.slice(0, MAX_RETURNED_TEXT), truncated: result.stdout.length > MAX_RETURNED_TEXT } } : {}),
    method: "read-only git diff inside XZARVON_WORKSPACE_DIR with sensitive paths excluded, isolated config, and external diff/textconv/filter commands disabled; no other git commands",
    reviewRequired: true,
  };
}

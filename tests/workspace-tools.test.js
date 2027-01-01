import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { access, chmod, mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { executeAgentTool } from "../server/agent-tools.js";
import { handleMcpMessage } from "../mcp/server.js";
import { createVoiceForgeServer } from "../server/index.js";
import { TOOL_REGISTRY } from "../server/tool-registry.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_NAMES = ["XZARVON_WORKSPACE_DIR", "XZARZON_WORKSPACE_DIR", "XZARVON_ARTIFACT_DIR"];

async function call(name, args = {}) {
  return (await executeAgentTool(name, args)).payload;
}

async function temporaryDirectory(context, prefix) {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function preserveEnvironment(context) {
  const previous = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));
  context.after(() => {
    for (const name of ENV_NAMES) {
      if (previous.get(name) === undefined) delete process.env[name];
      else process.env[name] = previous.get(name);
    }
  });
}

function useWorkspace(context, root, artifactDirectory) {
  preserveEnvironment(context);
  delete process.env.XZARZON_WORKSPACE_DIR;
  process.env.XZARVON_WORKSPACE_DIR = root;
  if (artifactDirectory) process.env.XZARVON_ARTIFACT_DIR = artifactDirectory;
  else delete process.env.XZARVON_ARTIFACT_DIR;
}

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    return true;
  });
}

test("workspace files are bounded, confined, and disabled without a trusted root", async (context) => {
  preserveEnvironment(context);
  delete process.env.XZARVON_WORKSPACE_DIR;
  delete process.env.XZARZON_WORKSPACE_DIR;
  const disabled = await call("file.preview", { path: "notes.txt" });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.disabled, true);
  assert.match(disabled.message, /XZARVON_WORKSPACE_DIR/);

  const base = await temporaryDirectory(context, "xzarvon-workspace-");
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  const artifacts = path.join(base, "artifacts");
  await mkdir(root);
  await mkdir(outside);
  await writeFile(path.join(root, "notes.txt"), "needle in a bounded file\n");
  await writeFile(path.join(root, "data.json"), JSON.stringify([{ name: "One", note: "a" }]));
  await writeFile(path.join(root, ".env"), "not readable");
  await writeFile(path.join(outside, "outside.txt"), "outside");
  await writeFile(path.join(outside, "secret.txt"), "secret");
  await symlink(outside, path.join(root, "escape"));
  await symlink(path.join(base, "missing-target"), path.join(root, "dangling"));

  // The removed alias must not enable workspace access or override the primary variable.
  process.env.XZARZON_WORKSPACE_DIR = root;
  const aliasOnly = await call("file.preview", { path: "notes.txt" });
  assert.equal(aliasOnly.disabled, true);
  process.env.XZARVON_WORKSPACE_DIR = root;
  process.env.XZARZON_WORKSPACE_DIR = outside;
  process.env.XZARVON_ARTIFACT_DIR = artifacts;

  const preview = await call("file.preview", { path: "notes.txt", maxCharacters: 100 });
  assert.equal(preview.enabled, true);
  assert.match(preview.preview, /needle/);
  const reader = await call("file.reader", { path: "data.json" });
  assert.deepEqual(reader.value, [{ name: "One", note: "a" }]);
  const search = await call("file.search", { query: "needle" });
  assert.equal(search.matchCount, 1);
  assert.equal(search.results[0].path, "notes.txt");
  await call("local.index", { action: "build" });
  const indexed = await call("local.index", { action: "search", query: "needle" });
  assert.ok(indexed.results.some((entry) => entry.path === "notes.txt"));

  const snapshot = await call("file.watcher", { action: "snapshot" });
  await writeFile(path.join(root, "notes.txt"), "needle changed\n");
  const watched = await call("file.watcher", { action: "diff", previous: snapshot.snapshot });
  assert.equal(watched.counts.modified, 1);

  const dryConversion = await call("file.convert", { path: "data.json", to: "csv", dryRun: true });
  assert.equal(dryConversion.dryRun, true);
  assert.equal(dryConversion.artifact, null);
  const conversion = await call("file.convert", { path: "data.json", to: "csv", dryRun: false });
  assert.ok(conversion.artifact.id);
  const converted = await call("artifact.get", { id: conversion.artifact.id, includeContent: true });
  assert.match(converted.content, /name/);

  const batch = await call("batch.processor", { files: ["data.json"], operations: [{ type: "take", count: 1 }] });
  assert.equal(batch.fileCount, 1);
  assert.equal(batch.outputCount, 1);
  await assert.rejects(call("batch.processor", { files: ["data.json"], paths: ["notes.txt"] }), /only one/);
  await assert.rejects(call("batch.processor", { files: ["data.json"], maxFiles: true }), /maxFiles/);
  await assert.rejects(call("batch.processor", { files: ["data.json"], maxFiles: [1] }), /maxFiles/);
  await assert.rejects(call("batch.processor", {}), /items is required/);

  await expectCode(call("file.reader", { path: "missing.txt" }), "WORKSPACE_FILE_NOT_FOUND");
  await expectCode(call("file.reader", { path: "../outside/outside.txt" }), "WORKSPACE_PATH_TRAVERSAL");
  await expectCode(call("file.reader", { path: path.join(outside, "outside.txt") }), "WORKSPACE_PATH_ESCAPE");
  await expectCode(call("file.reader", { path: "escape/outside.txt" }), "WORKSPACE_PATH_ESCAPE");
  await expectCode(call("file.reader", { path: "escape/secret.txt" }), "WORKSPACE_SENSITIVE_PATH");
  await expectCode(call("file.reader", { path: ".env" }), "WORKSPACE_SENSITIVE_PATH");
});

test("workspace Git supports only confined read-only log and diff, including deleted paths", async (context) => {
  const root = await temporaryDirectory(context, "xzarvon-git-");
  git(root, "init", "-q");
  git(root, "config", "user.name", "Workspace Test");
  git(root, "config", "user.email", "workspace@example.invalid");
  await writeFile(path.join(root, "a.txt"), "one\n");
  await writeFile(path.join(root, "gone.txt"), "gone\n");
  await writeFile(path.join(root, ".env"), "initial-secret\n");
  await writeFile(path.join(root, "credentials.txt"), "initial-credentials\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "initial");
  await writeFile(path.join(root, "a.txt"), "two\n");
  await writeFile(path.join(root, ".env"), "changed-secret\n");
  await writeFile(path.join(root, "credentials.txt"), "changed-credentials\n");
  await rm(path.join(root, "gone.txt"));
  await symlink(path.join(root, "missing-target"), path.join(root, "dangling"));
  useWorkspace(context, root);

  const all = await call("git.pilot", { action: "diff" });
  assert.equal(all.enabled, true);
  assert.equal(all.fileCount, 2);
  assert.equal(all.sensitiveExcluded, 2);
  assert.match(all.diff.text, /gone\.txt/);
  assert.doesNotMatch(all.diff.text, /\.env|credentials\.txt|changed-secret|changed-credentials/);
  const deleted = await call("git.pilot", { action: "diff", paths: ["gone.txt"] });
  assert.equal(deleted.fileCount, 1);
  assert.match(deleted.diff.text, /deleted file/);
  const missing = await call("git.pilot", { action: "diff", paths: ["missing.txt"] });
  assert.equal(missing.fileCount, 0);
  assert.equal(missing.diff.text, "");
  const log = await call("git.pilot", { action: "log", paths: ["gone.txt"], maxCount: 5 });
  assert.equal(log.commitCount, 1);
  assert.equal(log.commits[0].subject, "initial");
  const missingLog = await call("git.pilot", { action: "log", paths: ["missing.txt"] });
  assert.equal(missingLog.commitCount, 0);

  await expectCode(call("git.pilot", { action: "diff", paths: ["../a.txt"] }), "WORKSPACE_PATH_TRAVERSAL");
  await expectCode(call("git.pilot", { action: "diff", paths: ["*.txt"] }), "WORKSPACE_INVALID_PATH");
  await expectCode(call("git.pilot", { action: "diff", paths: [":!(glob)**"] }), "WORKSPACE_INVALID_PATH");
  await expectCode(call("git.pilot", { action: "diff", paths: ["dangling/file.txt"] }), "WORKSPACE_PATH_ESCAPE");
  await assert.rejects(call("git.pilot", { diff: " supplied ", action: "diff" }), /either supplied diff\/log text or workspace Git mode/);

  const plain = path.join(root, "plain");
  await mkdir(plain);
  process.env.XZARVON_WORKSPACE_DIR = plain;
  await expectCode(call("git.pilot", { action: "diff" }), "WORKSPACE_NOT_GIT_REPOSITORY");
  process.env.XZARVON_WORKSPACE_DIR = root;

  const worktree = path.join(root, "worktree");
  await mkdir(worktree);
  await writeFile(path.join(worktree, ".git"), `gitdir: ${path.join(root, ".git")}\n`);
  process.env.XZARVON_WORKSPACE_DIR = worktree;
  await expectCode(call("git.pilot", { action: "diff" }), "WORKSPACE_GIT_DIR_UNSAFE");
});

test("workspace Git does not execute filters or diff drivers from .git/config", async (context) => {
  const base = await temporaryDirectory(context, "xzarvon-git-filter-");
  const root = path.join(base, "root");
  await mkdir(root);
  git(root, "init", "-q");
  git(root, "config", "user.name", "Workspace Test");
  git(root, "config", "user.email", "workspace@example.invalid");
  await writeFile(path.join(root, "a.txt"), "one\n");
  await writeFile(path.join(root, ".gitattributes"), "*.txt filter=evil diff=evil\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "initial");
  await writeFile(path.join(root, "a.txt"), "two\n");

  const marker = path.join(base, "filter-executed");
  const filter = path.join(base, "filter.sh");
  await writeFile(filter, `#!/bin/sh\nprintf 'called\\n' >> ${JSON.stringify(marker)}\nprintf 'converted\\n'\n`);
  await chmod(filter, 0o755);
  git(root, "config", "filter.evil.clean", filter);
  git(root, "config", "filter.evil.smudge", filter);
  git(root, "config", "diff.evil.command", filter);
  git(root, "config", "diff.evil.textconv", filter);
  git(root, "config", "diff.external", filter);
  useWorkspace(context, root);

  const result = await call("git.pilot", { action: "diff", paths: ["a.txt"] });
  assert.match(result.diff.text, /\+two/);
  assert.doesNotMatch(result.diff.text, /converted/);
  await assert.rejects(access(marker), { code: "ENOENT" });
});

test("hub.run is a confirmed deterministic plan with called/avoided reports and ArtifactManager output", async (context) => {
  const artifacts = await temporaryDirectory(context, "xzarvon-hub-artifacts-");
  preserveEnvironment(context);
  process.env.XZARVON_ARTIFACT_DIR = artifacts;
  delete process.env.XZARVON_WORKSPACE_DIR;
  delete process.env.XZARZON_WORKSPACE_DIR;
  const steps = [
    { tool: "data.forge", args: { data: "a: 1\n", from: "yaml", to: "json" } },
    {
      tool: "response.validate",
      args: { value: "{{steps.0.result.value}}", schema: { type: "object", required: ["a"] } },
      verify: { expected: { valid: true, errors: [] } },
    },
  ];

  const dry = await call("hub.run", { objective: "convert and validate", steps, includeOutputs: true, saveArtifacts: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.executed, false);
  assert.deepEqual(dry.called, []);
  assert.deepEqual(dry.avoided, ["data.forge", "response.validate"]);
  assert.equal(dry.avoidedReport[0].reason, "confirmation-required");
  assert.deepEqual(dry.results, []);
  assert.equal(dry.artifact, null);
  assert.equal((await call("artifact.list", {})).count, 0);
  const sideEffectDry = await call("hub.run", {
    objective: "dry-run must not save",
    steps: [{ tool: "artifact.save", args: { id: "must-not-exist", content: "no" } }],
    saveArtifacts: true,
  });
  assert.deepEqual(sideEffectDry.called, []);
  assert.equal(sideEffectDry.artifact, null);
  await assert.rejects(call("artifact.get", { id: "must-not-exist" }), /not found/i);

  const blockedReport = await call("hub.run", {
    objective: "confirmation does not authorize report writes",
    confirm: true,
    steps: [{ tool: "data.detect", args: { data: "a" } }],
  });
  assert.equal(blockedReport.calledCount, 1);
  assert.equal(blockedReport.artifactSavingBlocked, true);
  assert.equal(blockedReport.artifactAvoided, "side-effects-not-authorized");
  assert.equal(blockedReport.artifact, null);
  assert.equal((await call("artifact.list", {})).count, 0);

  const confirmed = await call("hub.run", { objective: "convert and validate", steps, confirm: true, includeOutputs: true, saveArtifact: false });
  assert.equal(confirmed.dryRun, false);
  assert.deepEqual(confirmed.called, ["data.forge", "response.validate"]);
  assert.deepEqual(confirmed.avoided, []);
  assert.equal(confirmed.failed, false);
  assert.equal(confirmed.results[1].valid, true);
  assert.equal(confirmed.steps[1].verification.valid, true);

  const duplicate = await call("hub.run", {
    objective: "avoid duplicate calls",
    confirm: true,
    saveArtifact: false,
    steps: [
      { tool: "data.detect", args: { data: "a: 1" } },
      { tool: "data.detect", args: { data: "a: 1" } },
    ],
  });
  assert.equal(duplicate.calledCount, 1);
  assert.equal(duplicate.avoidedCount, 1);
  assert.equal(duplicate.avoidedReport[0].reason, "duplicate-call");

  const referencesAfterAvoidance = await call("hub.run", {
    objective: "retain step indexes after an avoided call",
    confirm: true,
    saveArtifact: false,
    steps: [
      { tool: "data.forge", args: { data: "a: 1\n", from: "yaml", to: "json" } },
      { tool: "data.forge", args: { data: "a: 1\n", from: "yaml", to: "json" } },
      { tool: "response.validate", args: { value: "{{steps.0.result.value}}", schema: { type: "object", required: ["a"] } } },
      { tool: "response.validate", args: { value: "{{steps.2.result}}", schema: { type: "object", required: ["valid"] } } },
    ],
  });
  assert.equal(referencesAfterAvoidance.failed, false);
  assert.equal(referencesAfterAvoidance.calledCount, 3);
  assert.equal(referencesAfterAvoidance.avoidedCount, 1);
  assert.equal(referencesAfterAvoidance.results[2].valid, true);

  const stopped = await call("hub.run", {
    objective: "stop after failed verification",
    confirm: true,
    saveArtifact: false,
    steps: [
      { tool: "data.detect", args: { data: "a: 1" }, verify: { schema: { type: "object", required: ["not-present"] } } },
      { tool: "data.forge", args: { data: "a: 1", from: "yaml", to: "json" } },
    ],
  });
  assert.equal(stopped.failed, true);
  assert.equal(stopped.calledCount, 1);
  assert.deepEqual(stopped.avoided, ["data.forge"]);
  assert.equal(stopped.avoidedReport[0].reason, "stopped-after-failure");

  const bounded = await call("hub.run", {
    objective: "enforce token budget",
    confirm: true,
    saveArtifact: false,
    maxTokens: 1,
    includeOutputs: true,
    steps: [
      { tool: "data.detect", args: { data: "a" } },
      { tool: "data.detect", args: { data: "b" } },
    ],
  });
  assert.equal(bounded.budgetExceeded, true);
  assert.equal(bounded.calledCount, 1);
  assert.equal(bounded.avoidedCount, 1);
  assert.equal(bounded.avoidedReport[0].reason, "token-budget");

  await assert.rejects(call("hub.run", { objective: "recursive", steps: [{ tool: "hub.run" }] }), /Recursive workflows/);
  await assert.rejects(call("hub.workflow", { objective: "recursive", steps: [{ tool: "hub.run" }] }), /Recursive workflows/);
  await assert.rejects(call("hub.run", { objective: "bad confirmation", confirm: "yes", steps: [{ tool: "data.detect", args: { data: "a" } }] }), /confirm must be a boolean/);
  await assert.rejects(call("hub.run", {
    objective: "confirmation is not side-effect authorization",
    confirm: true,
    saveArtifact: false,
    steps: [{ tool: "artifact.save", args: { id: "confirm-only-must-not-save", content: "no" } }],
  }), /side effects/);
  await assert.rejects(call("artifact.get", { id: "confirm-only-must-not-save" }), /not found/i);
  await assert.rejects(call("hub.run", { objective: "denied side effect", confirm: true, authorized: false, saveArtifact: false, steps: [{ tool: "artifact.save", args: { content: "no" } }] }), /side effects/);
  await assert.rejects(call("hub.run", { objective: "bad args", steps: [{ tool: "data.forge", args: {} }] }), /Invalid arguments/);

  const saved = await call("hub.run", {
    objective: "save converted output",
    confirm: true,
    authorized: true,
    allowSideEffects: true,
    saveOutputs: true,
    steps: [{ tool: "data.forge", args: { data: "a: 1\n", from: "yaml", to: "json" }, save: true }],
    verify: { schema: { type: "object", required: ["value"] } },
  });
  assert.equal(saved.failed, false);
  assert.equal(saved.verification.valid, true);
  assert.ok(saved.artifact.id);
  assert.ok(saved.artifacts.some((artifact) => artifact.id.startsWith("hubstep_")));
  const report = await call("artifact.get", { id: saved.artifact.id, includeContent: true });
  assert.deepEqual(JSON.parse(report.content).called, ["data.forge"]);
  const outputArtifact = saved.artifacts.find((artifact) => artifact.id.startsWith("hubstep_"));
  const output = await call("artifact.get", { id: outputArtifact.id, includeContent: true });
  assert.match(output.content, /"a"/);

  const binaryRun = await call("hub.run", {
    objective: "save binary output",
    confirm: true,
    authorized: true,
    allowSideEffects: true,
    allowTools: ["sprite.create"],
    saveArtifact: false,
    saveOutputs: true,
    steps: [{ tool: "sprite.create", args: { width: 1, height: 1, color: "#ff0000" } }],
  });
  const legacyPath = binaryRun.results[0]?.filePath;
  try {
    const binaryArtifact = binaryRun.artifacts.find((artifact) => artifact.id.startsWith("hubstep_"));
    assert.ok(binaryArtifact);
    const binary = await call("artifact.get", { id: binaryArtifact.id, includeContent: true });
    assert.equal(binary.encoding, "base64");
    assert.equal(Buffer.from(binary.dataBase64, "base64").subarray(1, 4).toString(), "PNG");
  } finally {
    if (legacyPath) await rm(legacyPath, { force: true });
  }
});

test("hub.run requires an explicit allowTools entry for side-effect steps", async (context) => {
  const artifacts = await temporaryDirectory(context, "xzarvon-hub-allowtools-");
  preserveEnvironment(context);
  process.env.XZARVON_ARTIFACT_DIR = artifacts;
  delete process.env.XZARVON_WORKSPACE_DIR;
  delete process.env.XZARZON_WORKSPACE_DIR;
  const step = () => ({ tool: "artifact.save", args: { id: "explicit-allow-tools", content: "approved" } });

  await assert.rejects(call("hub.run", {
    objective: "missing explicit allowlist",
    confirm: true,
    authorized: true,
    allowSideEffects: true,
    saveArtifact: false,
    steps: [step()],
  }), /allowTools/);
  await assert.rejects(call("artifact.get", { id: "explicit-allow-tools" }), /not found/i);

  const allowed = await call("hub.run", {
    objective: "explicit allowlist",
    confirm: true,
    authorized: true,
    allowSideEffects: true,
    allowTools: ["artifact.save"],
    saveArtifact: false,
    steps: [step()],
  });
  assert.deepEqual(allowed.called, ["artifact.save"]);
  assert.equal((await call("artifact.get", { id: "explicit-allow-tools" })).id, "explicit-allow-tools");
});

test("workspace and hub.run tools are available through MCP, HTTP, and CLI", async (context) => {
  const base = await temporaryDirectory(context, "xzarvon-transports-");
  const root = path.join(base, "root");
  const artifacts = path.join(base, "artifacts");
  await mkdir(root);
  await writeFile(path.join(root, "notes.txt"), "transport needle\n");
  useWorkspace(context, root, artifacts);

  assert.equal(TOOL_REGISTRY.length, 88);
  const listed = await handleMcpMessage({ jsonrpc: "2.0", id: 1000, method: "tools/list" });
  assert.equal(listed.result.tools.length, 93);
  for (const name of ["hub.run", "file.preview", "file.reader", "file.search", "local.index", "file.watcher", "file.convert"]) {
    assert.ok(listed.result.tools.some((tool) => tool.name === name), name);
  }
  const mcpRun = await handleMcpMessage({
    jsonrpc: "2.0", id: 1001, method: "tools/call",
    params: { name: "hub.run", arguments: { objective: "MCP dry run", steps: [{ tool: "data.detect", args: { data: "a" } }], saveArtifact: false } },
  });
  assert.equal(mcpRun.error, undefined);
  assert.equal(mcpRun.result.structuredContent.dryRun, true);
  assert.deepEqual(mcpRun.result.structuredContent.called, []);
  const mcpPreview = await handleMcpMessage({ jsonrpc: "2.0", id: 1002, method: "tools/call", params: { name: "file.preview", arguments: { path: "notes.txt" } } });
  assert.equal(mcpPreview.error, undefined);
  assert.equal(mcpPreview.result.structuredContent.enabled, true);

  const server = createVoiceForgeServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const httpRun = await fetch(`${baseUrl}/api/tools/call`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "hub.run", arguments: { objective: "HTTP dry run", steps: [{ tool: "data.detect", args: { data: "a" } }], saveArtifact: false } }),
  });
  assert.equal(httpRun.status, 200);
  assert.equal((await httpRun.json()).dryRun, true);
  const httpPreview = await fetch(`${baseUrl}/api/tools/call`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "file.preview", arguments: { path: "notes.txt" } }),
  });
  assert.equal(httpPreview.status, 200);
  assert.equal((await httpPreview.json()).enabled, true);

  const env = { ...process.env };
  const cliRun = spawnSync(process.execPath, ["cli/tools.js", "call", "hub.run", JSON.stringify({ objective: "CLI dry run", steps: [{ tool: "data.detect", args: { data: "a" } }], saveArtifact: false })], { cwd: ROOT, env, encoding: "utf8", timeout: 10000 });
  assert.equal(cliRun.status, 0, cliRun.stderr);
  assert.equal(JSON.parse(cliRun.stdout).dryRun, true);
  const cliPreview = spawnSync(process.execPath, ["cli/tools.js", "call", "file.preview", JSON.stringify({ path: "notes.txt" })], { cwd: ROOT, env, encoding: "utf8", timeout: 10000 });
  assert.equal(cliPreview.status, 0, cliPreview.stderr);
  assert.equal(JSON.parse(cliPreview.stdout).enabled, true);
  const cliFiles = spawnSync(process.execPath, ["cli/tools.js", "tools", "--category", "files", "--json"], { cwd: ROOT, env, encoding: "utf8", timeout: 10000 });
  assert.equal(cliFiles.status, 0, cliFiles.stderr);
  assert.equal(JSON.parse(cliFiles.stdout).length, 6);
  const cliAll = spawnSync(process.execPath, ["cli/tools.js", "tools", "--json"], { cwd: ROOT, env, encoding: "utf8", timeout: 10000 });
  assert.equal(cliAll.status, 0, cliAll.stderr);
  assert.equal(JSON.parse(cliAll.stdout).length, 88);
});

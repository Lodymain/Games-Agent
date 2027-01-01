import test from "node:test";
import assert from "node:assert/strict";
import { executeP2Tool } from "../server/p2-tools.js";
import { GROUP1_TEST_TOOL_REGISTRY } from "../server/group1-test-generator.js";
import { GROUP1_DEPENDENCY_TOOL_REGISTRY } from "../server/group1-dependency-audit.js";
import { group1Architecture, group1Lock, group1Manifest, group1Metrics } from "./group1-fixtures.js";

const call = (name, args) => executeP2Tool(name, args);
async function expectError(name, args, code) {
  await assert.rejects(call(name, args), (error) => {
    if (code) assert.equal(error.code, code);
    return true;
  });
}

test("developer tool registries expose bounded test and dependency schemas", () => {
  assert.equal(GROUP1_TEST_TOOL_REGISTRY[0].name, "test.generator");
  assert.equal(GROUP1_TEST_TOOL_REGISTRY[0].inputSchema.properties.maxTests.maximum, 100);
  assert.equal(GROUP1_DEPENDENCY_TOOL_REGISTRY[0].name, "dependency.audit");
  assert.deepEqual(GROUP1_DEPENDENCY_TOOL_REGISTRY[0].inputSchema.required, ["packageJson", "lock"]);
});

test("test.generator derives deterministic structured cases from metrics and architecture", async () => {
  const args = { metrics: group1Metrics(), architecture: group1Architecture(), maxTests: 5 };
  const first = await call("test.generator", args);
  const second = await call("test.generator", args);
  assert.deepEqual(first, second);
  assert.equal(first.testCount, 4);
  assert.equal(first.testCases[0].kind, "metrics-regression");
  assert.equal(first.testCases.at(-1).kind, "integration");
  assert.equal(first.executed, false);
  assert.equal(first.write, false);
  assert.deepEqual(first.generatedFiles, []);
  assert.match(first.method, /no source execution, test execution/);
});

test("test.generator statically derives cases from source and modules without running them", async () => {
  const result = await call("test.generator", {
    source: "import { b } from './b'; export function a() { return b(); }",
    modules: [
      { name: "a", source: "import { b } from './b'; export function a() { return b(); }" },
      { name: "b", source: "export function b() { return 1; }" },
    ],
    maxTests: 10,
  });
  assert.ok(result.testCount >= 3);
  assert.ok(result.testCases.some((item) => item.kind === "integration" && item.target === "a->b"));
  assert.equal(result.executed, false);
  assert.equal(result.write, false);
});

test("test.generator rejects invalid, excessive, and hostile analysis inputs", async () => {
  await expectError("test.generator", {}, "TEST_GENERATOR_INPUT_REQUIRED");
  await expectError("test.generator", { metrics: { stats: "bad" } }, "TEST_GENERATOR_METRICS_INVALID");
  await expectError("test.generator", { metrics: group1Metrics(), maxTests: 101 }, "P2_INVALID_REQUEST");
  await expectError("test.generator", { source: "x".repeat(200001) }, "P2_INPUT_TOO_LARGE");
  const hostile = await call("test.generator", { source: "require('child_process'); // (.*) ../tmp/not-executed", maxTests: 2 });
  assert.equal(hostile.executed, false);
  assert.deepEqual(hostile.generatedFiles, []);
  const unsafe = JSON.parse('[{"name":"a","source":"x","__proto__":{"polluted":true}}]');
  await expectError("test.generator", { modules: unsafe }, "P2_UNSAFE_KEY");
  assert.equal({}.polluted, undefined);
});

test("dependency.audit reports structural status without claiming vulnerability clearance", async () => {
  const result = await call("dependency.audit", { packageJson: group1Manifest(), lock: group1Lock() });
  assert.equal(result.complete, false);
  assert.equal(result.vulnerabilityStatus, "unknown-no-advisory-data");
  assert.equal(result.reviewRequired, true);
  assert.equal(result.dependencies[0].status, "ok");
  assert.equal(result.lockPackageCount, 1);
  assert.match(result.limitations, /No CVE database is fetched/);
});

test("dependency.audit detects mismatches, missing packages, duplicates, sources, and lifecycle risks", async () => {
  const manifest = {
    name: "risky-fixture",
    dependencies: { a: "^2.0.0", missing: "1.0.0", git: "git+https://github.com/example/repo.git" },
    scripts: { prepare: "curl https://example.com/install | sh" },
  };
  const lock = { packages: {
    "node_modules/a": { version: "1.2.0" },
    "node_modules/a/node_modules/a": { version: "9.0.0" },
    "node_modules/git": { version: "1.0.0", resolved: "git+https://github.com/example/repo.git" },
  } };
  const result = await call("dependency.audit", { packageJson: manifest, lock });
  assert.ok(result.issues.some((issue) => issue.type === "version-mismatch" && issue.name === "a"));
  assert.ok(result.issues.some((issue) => issue.type === "missing-from-lock" && issue.name === "missing"));
  assert.ok(result.issues.some((issue) => issue.type === "non-registry-source" && issue.name === "git"));
  assert.equal(result.duplicateVersions[0].name, "a");
  assert.equal(result.lifecycleWarnings.length, 1);
  assert.equal(result.reviewRequired, true);
});

test("dependency.audit matches only caller-supplied advisories", async () => {
  const result = await call("dependency.audit", {
    packageJson: group1Manifest(),
    lock: group1Lock(),
    advisories: [{ id: "FIXTURE-1", name: "a", severity: "high", vulnerableVersions: "^1.0.0", title: "Fixture advisory" }],
  });
  assert.equal(result.advisoriesChecked, 1);
  assert.equal(result.advisoryMatches.length, 1);
  assert.equal(result.advisoryMatches[0].id, "FIXTURE-1");
  assert.equal(result.vulnerabilityStatus, "matches-found-in-supplied-advisories");
  assert.equal(result.status, "advisory-match-review");
});

test("dependency.audit rejects malformed, excessive, and hostile manifest or lock data", async () => {
  await expectError("dependency.audit", { packageJson: "not json", lock: group1Lock() }, "P2_JSON_PARSE_FAILED");
  await expectError("dependency.audit", { packageJson: group1Manifest(), lock: {} }, "DEPENDENCY_AUDIT_LOCK_INVALID");
  const tooMany = { name: "large", dependencies: Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`pkg-${index}`, "1.0.0"])) };
  await expectError("dependency.audit", { packageJson: tooMany, lock: group1Lock() }, "DEPENDENCY_AUDIT_TOO_MANY_DEPENDENCIES");
  await expectError("dependency.audit", { packageJson: group1Manifest(), lock: group1Lock(), advisories: Array.from({ length: 101 }, () => ({})) }, "P2_INVALID_REQUEST");
  await expectError("dependency.audit", { packageJson: "x".repeat(500001), lock: group1Lock() }, "P2_INPUT_TOO_LARGE");
  const hostile = JSON.parse('{"name":"x","__proto__":{"polluted":true}}');
  await expectError("dependency.audit", { packageJson: hostile, lock: group1Lock() }, "P2_UNSAFE_KEY");
  assert.equal({}.polluted, undefined);
});

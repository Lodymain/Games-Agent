const plan = { objective: "fixture", steps: [{ tool: "data.detect", args: { data: "a: 1" } }] };

/** Safe, repeatable dispatcher/MCP/HTTP/CLI cases for every Group 2 tool. */
export const GROUP2_CASES = {
  "schema.convert": { data: { name: "Ada", active: true }, target: "ts" },
  "text.diff": { action: "diff", a: "one\ntwo\n", b: "one\nthree\n" },
  "jsonpath.query": { data: { items: [{ id: 1 }, { id: 2 }] }, path: "$.items[*].id" },
  "table.ops": { action: "group", rows: [{ id: 1, value: 2 }, { id: 1, value: 3 }], by: "id", aggregates: { value: "sum" } },
  "license.scanner": { lockfile: { packages: { "node_modules/example": { version: "1.0.0", license: "MIT" } } } },
  "secret.scanner": { text: "password = \"supersecret\"" },
  "config.files": { action: "validate", config: { enabled: true } },
  "backup.physical": { action: "create", dryRun: true },
  "tool.budget": { action: "profiles", catalog: [{ name: "data.detect", category: "data", description: "Detect data", inputSchema: { type: "object" } }] },
  "policy.engine": { action: "validate", policy: { allowedTools: ["data.detect"] } },
  "injection.scan": { text: "An ordinary narration sentence." },
  "workspace.impact": { plan },
  "repo.map": { files: [{ path: "a.js", source: "export const a = 1;" }] },
  "savings.report": { action: "measure", before: "a".repeat(40), after: "a".repeat(20) },
  "audit.chain": { action: "verify", entries: [] },
  "run.replay": { action: "compare", left: plan, right: plan },
  "result.handles": { action: "slice", value: [1, 2, 3], offset: 1, limit: 1 },
  "loop.guard": { action: "check", sessionId: "group2-fixture-empty", call: { tool: "not-recorded" } },
};

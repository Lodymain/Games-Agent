import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { executeAgentTool } from "../server/agent-tools.js";

const rustAvailable = spawnSync(process.env.CARGO || "cargo", ["--version"], { stdio: "ignore" }).status === 0
  || Boolean(process.env.XZARVON_RUST_BIN);

test("Rust metrics adapter uses the isolated core or reports a sanitized setup error", async () => {
  if (!rustAvailable) {
    await assert.rejects(
      executeAgentTool("code.rust_metrics", { source: "fn main() {}\n" }),
      /Rust\/Cargo is required/,
    );
    return;
  }
  const result = (await executeAgentTool("code.rust_metrics", {
    source: "fn main() {\n    println!(\"hello\");\n}\n",
  })).payload;
  assert.equal(result.language, "rust");
  assert.equal(result.valid, true);
  assert.equal(result.stats.lines, 3);
  assert.equal(result.stats.functions, 1);
  assert.ok(result.stats.characters > 0);
});

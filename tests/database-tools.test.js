import test from "node:test";
import assert from "node:assert/strict";
import { executeAgentTool } from "../server/agent-tools.js";
import { handleMcpMessage } from "../mcp/server.js";

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

test("SQLite executes isolated in-memory operations and blocks file escape", async () => {
  const result = await call("db.sqlite", {
    operations: [
      { sql: "create table items(id integer primary key, name text)" },
      { sql: "insert into items(name) values (?)", params: ["one"] },
      { sql: "insert into items(name) values (?)", params: ["two"] },
      { sql: "select * from items order by id" },
    ],
  });
  assert.equal(result.database, "sqlite-memory");
  assert.equal(result.persistent, false);
  assert.equal(result.statementCount, 4);
  assert.deepEqual(result.results.at(-1).rows, [[1, "one"], [2, "two"]]);

  await assert.rejects(
    call("db.sqlite", { operations: [{ sql: "attach database '/tmp/xzarvon-test' as other" }] }),
    /SQLite operation 0 failed/,
  );
  await assert.rejects(
    call("db.sqlite", { operations: [{ sql: "pragma table_info(items)" }] }),
    /SQLite operation 0 failed/,
  );
  await assert.rejects(
    call("db.sqlite", { operations: [{ sql: "select 1; select 2" }] }),
    /SQLite operation 0 failed/,
  );
});

test("PostgreSQL rejects credentials in arguments and missing runtime configuration safely", async () => {
  await assert.rejects(
    call("db.postgres", { query: "select 1", authorized: true, connectionString: "postgres://secret" }),
    /connection strings are not accepted/,
  );
  const previous = process.env.XZARVON_POSTGRES_URL;
  delete process.env.XZARVON_POSTGRES_URL;
  try {
    await assert.rejects(
      call("db.postgres", { query: "select 1", authorized: true }),
      /XZARVON_POSTGRES_URL/,
    );
  } finally {
    if (previous !== undefined) process.env.XZARVON_POSTGRES_URL = previous;
  }
  await assert.rejects(
    call("db.postgres", { query: "delete from items", authorized: true }),
    /allowWrite:true/,
  );
});

test("database tools are discoverable through MCP", async () => {
  const response = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 301,
    method: "tools/call",
    params: { name: "list_agent_tools", arguments: { category: "database" } },
  });
  assert.equal(response.result.structuredContent.tools.length, 2);
  assert.deepEqual(
    response.result.structuredContent.tools.map((tool) => tool.name).sort(),
    ["db.postgres", "db.sqlite"],
  );
});

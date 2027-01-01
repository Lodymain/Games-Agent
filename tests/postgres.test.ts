import test from "node:test";
import assert from "node:assert/strict";
import { newDb } from "pg-mem";
import { executePostgres } from "../server/postgres.js";

function memoryFactory() {
  const db = newDb();
  const { Client } = db.adapters.createPg();
  return () => new Client();
}

async function setup(factory: ReturnType<typeof memoryFactory>) {
  const client = factory();
  await client.connect();
  await client.query({ text: "create table items(id serial primary key, name text)", values: [] });
  await client.query({ text: "insert into items(name) values ('one')", values: [] });
  await client.end();
}

test("TypeScript PostgreSQL adapter runs parameterized reads and authorized writes", async () => {
  const factory = memoryFactory();
  await setup(factory);

  const read = await executePostgres({ query: "select * from items order by id", authorized: true }, factory);
  assert.equal(read.readOnly, true);
  assert.equal(read.rowCount, 1);
  assert.deepEqual(read.rows, [{ name: "one", id: 1 }]);

  await assert.rejects(
    executePostgres({ query: "delete from items", authorized: true }, factory),
    /allowWrite:true/,
  );
  await assert.rejects(
    executePostgres({ query: "select 1", authorized: false }, factory),
    /authorized:true/,
  );

  await executePostgres({
    query: "insert into items(name) values ($1)",
    params: ["two"],
    authorized: true,
    allowWrite: true,
  }, factory);
  const afterWrite = await executePostgres({ query: "select * from items order by id", authorized: true }, factory);
  assert.equal(afterWrite.rowCount, 2);
});

test("TypeScript PostgreSQL adapter requires runtime configuration without a test factory", async () => {
  const previous = process.env.XZARVON_POSTGRES_URL;
  delete process.env.XZARVON_POSTGRES_URL;
  try {
    await assert.rejects(
      executePostgres({ query: "select 1", authorized: true }),
      /XZARVON_POSTGRES_URL/,
    );
  } finally {
    if (previous !== undefined) process.env.XZARVON_POSTGRES_URL = previous;
  }
});

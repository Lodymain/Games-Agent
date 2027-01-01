import { fileURLToPath } from "node:url";
import { processError, runJsonProcess } from "./json-process-runner.js";

const SQLITE_SCRIPT = fileURLToPath(new URL("./sqlite_bridge.py", import.meta.url));
const POSTGRES_SCRIPT = fileURLToPath(new URL("./postgres-cli.ts", import.meta.url));

function unwrap(result, fallbackCode) {
  if (!result || result.ok !== true) {
    const error = result?.error || {};
    throw processError(
      typeof error.message === "string" ? error.message : "Database operation failed.",
      typeof error.code === "string" ? error.code : fallbackCode,
      400,
    );
  }
  const { ok, ...payload } = result;
  return payload;
}

async function runSQLite(args) {
  if (!Array.isArray(args.operations) || args.operations.length < 1 || args.operations.length > 100) {
    throw processError("operations must contain between 1 and 100 items.", "SQLITE_INVALID_REQUEST");
  }
  let result;
  try {
    result = await runJsonProcess({
      command: process.env.PYTHON || "python3",
      args: ["-I", SQLITE_SCRIPT],
      input: { operations: args.operations },
      timeoutMs: 8000,
    });
  } catch (error) {
    if (error.code === "PROCESS_UNAVAILABLE") {
      throw processError("Python 3 is required for db.sqlite.", "PYTHON_UNAVAILABLE", 503);
    }
    throw error;
  }
  return unwrap(result, "SQLITE_BRIDGE_FAILED");
}

async function runPostgres(args) {
  if (args.connectionString || args.connection || args.url) {
    throw processError("Use XZARVON_POSTGRES_URL in the runtime environment; connection strings are not accepted in tool arguments.", "POSTGRES_CREDENTIALS_IN_ARGUMENTS", 400);
  }
  const input = {
    query: args.query,
    params: args.params,
    allowWrite: args.allowWrite === true,
    authorized: args.authorized === true,
    maxRows: args.maxRows,
  };
  let result;
  try {
    result = await runJsonProcess({
      command: process.execPath,
      args: ["--import", "tsx", POSTGRES_SCRIPT],
      input,
      timeoutMs: 12000,
    });
  } catch (error) {
    if (error.code === "PROCESS_UNAVAILABLE") {
      throw processError("The TypeScript PostgreSQL adapter is unavailable. Run npm install first.", "TYPESCRIPT_UNAVAILABLE", 503);
    }
    throw error;
  }
  if (!result || result.ok !== true) {
    const error = result?.error || {};
    throw processError(
      typeof error.message === "string" ? error.message : "PostgreSQL operation failed.",
      typeof error.code === "string" ? error.code : "POSTGRES_EXECUTION_FAILED",
      typeof error.code === "string" && error.code === "POSTGRES_NOT_CONFIGURED" ? 503 : 400,
    );
  }
  return result.result;
}

export async function executeDatabaseTool(name, args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw processError("arguments must be an object.", "DATABASE_INVALID_ARGUMENTS");
  }
  switch (name) {
    case "db.sqlite": return runSQLite(args);
    case "db.postgres": return runPostgres(args);
    default: throw processError(`Unknown database tool: ${name}`, "DATABASE_UNKNOWN_TOOL", 404);
  }
}

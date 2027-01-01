import path from "node:path";
import { fileURLToPath } from "node:url";
import { processError, runJsonProcess } from "./json-process-runner.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = fileURLToPath(new URL("./memory_bridge.py", import.meta.url));
const TOOL_MAP = new Map([
  ["memory.vault", "vault"],
  ["memory.search", "search"],
  ["memory.update", "update"],
  ["memory.clean", "clean"],
  ["memory.snapshot", "snapshot"],
  ["knowledge.graph", "graph"],
  ["knowledge.extract", "extract"],
]);

function errorStatus(code) {
  if (code === "MEMORY_NOT_FOUND" || code === "SNAPSHOT_NOT_FOUND" || code === "ENTITY_NOT_FOUND") return 404;
  if (code === "MEMORY_DATABASE_UNAVAILABLE" || code === "PYTHON_UNAVAILABLE") return 503;
  return 400;
}

export async function executeMemoryTool(name, args = {}) {
  const tool = TOOL_MAP.get(name);
  if (!tool) throw processError(`Unknown memory tool: ${name}`, "MEMORY_UNKNOWN_TOOL", 404);
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw processError("arguments must be an object.", "MEMORY_INVALID_ARGUMENTS");
  }
  for (const key of ["path", "database", "databasePath", "dbPath", "connectionString"]) {
    if (args[key] !== undefined) {
      throw processError("Memory database paths and connection strings must come from the runtime environment.", "MEMORY_DATABASE_ARGUMENT_REJECTED");
    }
  }
  const database = process.env.XZARVON_MEMORY_DB || path.join(ROOT, "output", "xzarvon", "memory.sqlite");
  let result;
  try {
    result = await runJsonProcess({
      command: process.env.PYTHON || "python3",
      args: ["-I", SCRIPT],
      input: { tool, args },
      env: { ...process.env, XZARVON_MEMORY_DB: database },
      timeoutMs: 20000,
      // Full records and explicitly requested metadata may exceed the default
      // compact-output budget; keep a separate bounded ceiling for this bridge.
      maxOutputCharacters: 16 * 1024 * 1024,
    });
  } catch (error) {
    if (error.code === "PROCESS_UNAVAILABLE") {
      throw processError("Python 3 is required for persistent memory tools.", "PYTHON_UNAVAILABLE", 503);
    }
    throw error;
  }
  if (!result || result.ok !== true) {
    const error = result?.error || {};
    const code = typeof error.code === "string" ? error.code : "MEMORY_EXECUTION_FAILED";
    throw processError(
      typeof error.message === "string" ? error.message : "Memory operation failed.",
      code,
      errorStatus(code),
    );
  }
  const { ok, ...payload } = result;
  return payload;
}

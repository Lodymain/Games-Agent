import { executePostgres, PostgresToolError } from "./postgres.js";
import type { PostgresRequest } from "./postgres.js";

let input = "";
for await (const chunk of process.stdin) input += chunk.toString();

try {
  const request = JSON.parse(input || "{}") as PostgresRequest;
  const result = await executePostgres(request);
  process.stdout.write(JSON.stringify({ ok: true, result }));
} catch (error) {
  const publicError = error instanceof PostgresToolError
    ? { code: error.code, message: error.message }
    : { code: "POSTGRES_INVALID_RESPONSE", message: "PostgreSQL request could not be processed." };
  process.stdout.write(JSON.stringify({ ok: false, error: publicError }));
  process.exitCode = 2;
}

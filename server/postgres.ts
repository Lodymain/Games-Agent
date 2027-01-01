import { Client } from "pg";
import type { QueryResult, QueryResultRow } from "pg";

export interface PostgresRequest {
  query: string;
  params?: unknown[];
  allowWrite?: boolean;
  authorized?: boolean;
  maxRows?: number;
}

export interface PostgresClient {
  connect(): Promise<void>;
  query(config: { text: string; values: unknown[] }): Promise<QueryResult<QueryResultRow>>;
  end(): Promise<void>;
}

export type PostgresClientFactory = () => PostgresClient;

export class PostgresToolError extends Error {
  code: string;
  statusCode: number;

  constructor(message: string, code: string, statusCode = 400) {
    super(message);
    this.name = "PostgresToolError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fail(message: string, code: string, statusCode = 400): never {
  throw new PostgresToolError(message, code, statusCode);
}

function validateRequest(request: PostgresRequest): Required<Pick<PostgresRequest, "query" | "params" | "maxRows">> {
  if (!request || typeof request !== "object") fail("Request must be an object.", "POSTGRES_INVALID_REQUEST");
  if (typeof request.query !== "string" || !request.query.trim()) fail("query must be a non-empty string.", "POSTGRES_QUERY_REQUIRED");
  if (request.query.length > 20000) fail("query must be 20000 characters or fewer.", "POSTGRES_QUERY_TOO_LARGE");
  if (request.query.includes("\0")) fail("query contains an invalid null character.", "POSTGRES_INVALID_QUERY");
  if (request.params !== undefined && (!Array.isArray(request.params) || request.params.length > 100)) {
    fail("params must be an array with at most 100 items.", "POSTGRES_INVALID_PARAMS");
  }
  const maxRows = request.maxRows === undefined ? 50 : Number(request.maxRows);
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 100) fail("maxRows must be an integer between 1 and 100.", "POSTGRES_INVALID_LIMIT");
  return { query: request.query, params: request.params ?? [], maxRows };
}

function isReadOnlyQuery(query: string): boolean {
  return /^\s*(select|show|explain|values)\b/i.test(query);
}

export async function executePostgres(
  request: PostgresRequest,
  clientFactory?: PostgresClientFactory,
): Promise<Record<string, unknown>> {
  const validated = validateRequest(request);
  if (request.authorized !== true) fail("authorized:true is required for PostgreSQL access.", "POSTGRES_AUTHORIZATION_REQUIRED", 403);
  const readOnly = isReadOnlyQuery(validated.query);
  if (!readOnly && request.allowWrite !== true) {
    fail("Write queries require allowWrite:true and authorized:true.", "POSTGRES_WRITE_NOT_AUTHORIZED", 403);
  }

  const connectionString = process.env.XZARVON_POSTGRES_URL;
  if (!clientFactory && !connectionString) {
    fail("Set XZARVON_POSTGRES_URL in the runtime environment before using db.postgres.", "POSTGRES_NOT_CONFIGURED", 503);
  }

  let client: PostgresClient | undefined;
  let readOnlyTransaction = false;
  try {
    client = clientFactory
      ? clientFactory()
      : new Client({ connectionString, connectionTimeoutMillis: 5000 }) as PostgresClient;
    await client.connect();
    if (!readOnly) {
      // Write access was explicitly authorized above.
    } else {
      await client.query({ text: "BEGIN READ ONLY", values: [] });
      readOnlyTransaction = true;
    }
    const result = await client.query({ text: validated.query, values: validated.params });
    const rows = Array.isArray(result.rows) ? result.rows : [];
    const fields = Array.isArray(result.fields) ? result.fields.map((field) => field.name) : [];
    return {
      database: "postgresql",
      rowCount: rows.length,
      rows: rows.slice(0, validated.maxRows),
      fields,
      truncated: rows.length > validated.maxRows,
      persistent: true,
      readOnly,
    };
  } catch (error) {
    if (error instanceof PostgresToolError) throw error;
    throw new PostgresToolError("PostgreSQL query failed. Check the query, permissions, and runtime configuration.", "POSTGRES_EXECUTION_FAILED", 502);
  } finally {
    if (client) {
      if (readOnlyTransaction) {
        try {
          await client.query({ text: "ROLLBACK", values: [] });
        } catch {
          // Closing the client below releases the connection.
        }
      }
      try {
        await client.end();
      } catch {
        // Do not leak connection details through cleanup errors.
      }
    }
  }
}

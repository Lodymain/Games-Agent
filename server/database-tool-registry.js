const sql = {
  type: "string",
  maxLength: 10000,
  description: "One SQL statement. Multiple statements in one string are not accepted.",
};

export const DATABASE_TOOL_REGISTRY = [
  {
    name: "db.sqlite",
    category: "database",
    description: "SQLiteManager: execute isolated in-memory SQLite operations through Python. No database file is opened; ATTACH, PRAGMA, extensions, and file functions are blocked.",
    inputSchema: {
      type: "object",
      properties: {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              sql,
              params: { type: "array", maxItems: 100, items: { type: ["string", "number", "boolean", "null"] } },
            },
            required: ["sql"],
          },
        },
      },
      required: ["operations"],
    },
  },
  {
    name: "db.postgres",
    category: "database",
    description: "PostgreSQL adapter using TypeScript and pg. Requires authorized:true and XZARVON_POSTGRES_URL; queries are read-only unless allowWrite:true is explicitly set.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 20000 },
        params: { type: "array", maxItems: 100 },
        authorized: { type: "boolean", description: "Must be true to authorize database access." },
        allowWrite: { type: "boolean", description: "Required for non-SELECT/SHOW/EXPLAIN/VALUES statements." },
        maxRows: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      },
      required: ["query", "authorized"],
    },
  },
];

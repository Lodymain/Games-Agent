const namespace = { type: "string", maxLength: 100, default: "default" };
const metadata = { type: "object", description: "JSON metadata stored with the record; do not include credentials or database paths." };

export const MEMORY_TOOL_REGISTRY = [
  {
    name: "memory.vault",
    category: "memory",
    description: "MemoryVault: persist, retrieve, list, or delete agent memories in SQLite. List results are compact; get returns the full record and put can include text on request.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["put", "get", "list", "delete"] },
        id: { type: "string" },
        text: { type: "string", maxLength: 200000 },
        namespace,
        metadata,
        includeText: { type: "boolean", description: "Include full text in put responses. Default: false." },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: "memory.search",
    category: "memory",
    description: "MemorySearch: search stored memories with local keyword, synonym, and vector-like hybrid scoring; returns only relevant compact fragments.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", maxLength: 200000 }, namespace, limit: { type: "integer", minimum: 1, maximum: 50 }, includeMetadata: { type: "boolean" } },
      required: ["query"],
    },
  },
  {
    name: "memory.update",
    category: "memory",
    description: "MemoryUpdater: update a memory and merge metadata without creating an exact duplicate. Returns compact metadata by default; includeText:true returns full text.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, text: { type: "string", maxLength: 200000 }, namespace, metadata, includeText: { type: "boolean", description: "Include full updated text. Default: false." } },
      required: ["id"],
    },
  },
  {
    name: "memory.clean",
    category: "memory",
    description: "MemoryCleaner: identify duplicate, old, archived, or explicitly irrelevant memories. Dry-run by default; deletion requires apply:true and confirmed:true.",
    inputSchema: {
      type: "object",
      properties: { namespace, maxAgeDays: { type: "number", minimum: 0 }, apply: { type: "boolean" }, confirmed: { type: "boolean" } },
    },
  },
  {
    name: "memory.snapshot",
    category: "memory",
    description: "StateSnapshot: save versioned task state for later resumption, retrieve it, list snapshots, or delete them.",
    inputSchema: {
      type: "object",
      properties: { action: { type: "string", enum: ["put", "get", "list", "delete"] }, taskId: { type: "string" }, namespace, state: {}, version: { type: "integer", minimum: 1, description: "Optional historical version for action:get." } },
    },
  },
  {
    name: "knowledge.graph",
    category: "memory",
    description: "KnowledgeGraph: persist entities and relations, upsert a graph, query a neighborhood, search entities, or delete an entity.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["upsert", "query", "delete_entity"] },
        namespace,
        entities: { type: "array", maxItems: 200, items: { type: "object" } },
        relations: { type: "array", maxItems: 500, items: { type: "object" } },
        entity: { type: "string" },
        query: { type: "string" },
        depth: { type: "integer", minimum: 1, maximum: 3 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        id: { type: "string" },
        includeMetadata: { type: "boolean", description: "Include entity metadata in graph responses. Default: false." },
      },
    },
  },
  {
    name: "knowledge.extract",
    category: "memory",
    description: "KnowledgeExtractor: extract memories, entities, and relations from supplied documents, conversations, and web HTML without making network requests.",
    inputSchema: {
      type: "object",
      properties: {
        namespace,
        documents: { type: "array", maxItems: 50, items: { anyOf: [{ type: "string" }, { type: "object" }] } },
        conversations: { type: "array", maxItems: 50, items: { type: "array" } },
        webPages: { type: "array", maxItems: 50, items: { type: "object" } },
        maxMemories: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
  },
];

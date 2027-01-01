const text = { type: "string", maxLength: 200000 };
const textOrList = {
  anyOf: [
    text,
    { type: "array", maxItems: 500, items: text },
  ],
};
const maxTokens = { type: "integer", minimum: 1, maximum: 100000, description: "Estimated token budget; token counts are character-based estimates." };
const focus = { type: "string", description: "Optional keywords used to prioritize extractive output." };

export const CONTEXT_TOOL_REGISTRY = [
  {
    name: "context.smart_context",
    category: "context",
    description: "SmartContext: compact long context with extractive importance heuristics while preserving likely decisions and instructions.",
    inputSchema: { type: "object", properties: { text, maxTokens, focus }, required: ["text"] },
  },
  {
    name: "context.diff_answer",
    category: "context",
    description: "DiffAnswer: return only line-based changes between two documents instead of repeating the whole document.",
    inputSchema: { type: "object", properties: { before: text, after: text }, required: ["before", "after"] },
  },
  {
    name: "context.recall",
    category: "context",
    description: "ContextRecall: retrieve relevant supplied memory fragments by keyword overlap; no persistent store or embedding model is implied.",
    inputSchema: {
      type: "object",
      properties: {
        query: text,
        memories: { type: "array", maxItems: 500, items: { anyOf: [text, { type: "object" }] } },
        maxItems: { type: "integer", minimum: 1, maximum: 20 },
      },
      required: ["query", "memories"],
    },
  },
  {
    name: "context.tool_router",
    category: "context",
    description: "ToolRouter: rank supplied tool descriptions for a task without executing any tool.",
    inputSchema: {
      type: "object",
      properties: {
        task: text,
        tools: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", properties: { name: text, description: text, category: { type: "string" } }, required: ["name"] } },
      },
      required: ["task", "tools"],
    },
  },
  {
    name: "context.json_shrink",
    category: "context",
    description: "JSONShrink: recursively remove optional empty JSON values and optionally sort keys without executing data.",
    inputSchema: {
      type: "object",
      properties: {
        value: {},
        removeEmpty: { type: "boolean", description: "Remove null, empty strings, arrays, and objects. Default: false." },
        sortKeys: { type: "boolean" },
        includeJson: { type: "boolean", description: "Also return a compact JSON string. Default: false." },
      },
      required: ["value"],
    },
  },
  {
    name: "context.token_profiler",
    category: "context",
    description: "TokenProfiler: estimate tokens and identify repetition, filler, long sentences, and possible optimizations.",
    inputSchema: {
      type: "object",
      properties: { text, response: text, optimizedText: text },
      required: ["text"],
    },
  },
  {
    name: "context.prompt_compiler",
    category: "context",
    description: "PromptCompiler: combine instructions and reusable sections, substitute scalar {{variables}}, and report missing values.",
    inputSchema: {
      type: "object",
      properties: {
        instructions: textOrList,
        sections: { type: "object", additionalProperties: textOrList },
        variables: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] } },
        validate: { type: "boolean", description: "Mark missing variables invalid. Default: true." },
      },
      anyOf: [{ required: ["instructions"] }, { required: ["sections"] }],
    },
  },
  {
    name: "context.context_budget",
    category: "context",
    description: "ContextBudget: allocate a deterministic token budget across instructions, context, and expected results.",
    inputSchema: {
      type: "object",
      properties: { totalTokens: { type: "integer", minimum: 1, maximum: 100000 }, instructions: textOrList, context: textOrList, result: textOrList },
      required: ["totalTokens"],
    },
  },
  {
    name: "context.semantic_diff",
    category: "context",
    description: "SemanticDiff: approximate meaning similarity with lexical heuristics and return a compact line diff; not model-based semantic equivalence.",
    inputSchema: { type: "object", properties: { before: text, after: text }, required: ["before", "after"] },
  },
  {
    name: "context.response_compressor",
    category: "context",
    description: "ResponseCompressor: extractively compress a long response within a token budget and report possible information loss.",
    inputSchema: { type: "object", properties: { text, maxTokens, focus }, required: ["text"] },
  },
  {
    name: "context.prompt_optimizer",
    category: "context",
    description: "PromptOptimizer: remove safe filler/duplicate sentences and suggest a more efficient prompt without changing its meaning intentionally.",
    inputSchema: {
      type: "object",
      properties: { prompt: text, instructions: text, maxTokens },
      anyOf: [{ required: ["prompt"] }, { required: ["instructions"] }],
    },
  },
  {
    name: "context.deduplicator",
    category: "context",
    description: "ContextDeduplicator: remove exact duplicate sentences or normalized JSON items while retaining the first occurrence.",
    inputSchema: {
      type: "object",
      properties: { text, items: { type: "array", maxItems: 500 } },
      anyOf: [{ required: ["text"] }, { required: ["items"] }],
    },
  },
  {
    name: "context.summarizer",
    category: "context",
    description: "SmartSummarizer: create an extractive summary within a token budget; no generative model is called.",
    inputSchema: { type: "object", properties: { text, maxTokens, focus }, required: ["text"] },
  },
  {
    name: "context.manager",
    category: "context",
    description: "ContextManager: organize named context sections by priority and pack them into a token budget.",
    inputSchema: {
      type: "object",
      properties: {
        sections: { type: "object", additionalProperties: textOrList },
        priorities: { type: "object", additionalProperties: { type: "number" } },
        maxTokens,
      },
      required: ["sections"],
    },
  },
];

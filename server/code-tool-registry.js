const sourceProperties = {
  source: {
    type: "string",
    maxLength: 200000,
    description: "Source code to parse statically. It is never executed.",
  },
  filename: {
    type: "string",
    maxLength: 200,
    description: "Optional logical filename used for parser diagnostics; local paths are not returned.",
  },
  includeSymbols: {
    type: "boolean",
    description: "Include up to 80 compact symbol entries. Default: true.",
  },
};

const sourceSchema = {
  type: "object",
  properties: sourceProperties,
  required: ["source"],
};

export const CODE_TOOL_REGISTRY = [
  {
    name: "code.python_ast",
    category: "code",
    description: "Parse Python 3 source with the standard-library AST and return compact syntax, symbol, and import metrics. Python code is never executed; Python 3 is required.",
    inputSchema: sourceSchema,
  },
  {
    name: "code.javascript_ast",
    category: "code",
    description: "Parse JavaScript or JSX with the TypeScript compiler API and return compact syntax and symbol metrics without executing the source.",
    inputSchema: {
      type: "object",
      properties: {
        ...sourceProperties,
        jsx: { type: "boolean", description: "Parse as JSX instead of plain JavaScript. Default: false." },
      },
      required: ["source"],
    },
  },
  {
    name: "code.typescript_ast",
    category: "code",
    description: "Parse TypeScript or TSX with the TypeScript compiler API and return compact syntax and symbol metrics without type-checking or executing the source.",
    inputSchema: {
      type: "object",
      properties: {
        ...sourceProperties,
        tsx: { type: "boolean", description: "Parse as TSX instead of plain TypeScript. Default: false." },
      },
      required: ["source"],
    },
  },
  {
    name: "code.rust_metrics",
    category: "code",
    description: "Calculate static Rust source metrics through the dependency-free Rust core. Requires Rust/Cargo or XZARVON_RUST_BIN; submitted source is never compiled or executed.",
    inputSchema: {
      type: "object",
      properties: { source: sourceProperties.source },
      required: ["source"],
    },
  },
  {
    name: "code.metrics",
    category: "code",
    description: "CodeMetrics: report lexical lines, functions, imports, heuristic complexity, duplication, and quality warnings without executing source.",
    inputSchema: {
      type: "object",
      properties: { ...sourceProperties, language: { type: "string", enum: ["python", "javascript", "typescript", "rust"] } },
      required: ["source"],
    },
  },
  {
    name: "code.dependencies",
    category: "code",
    description: "DependencyMapper: map static imports/requires/uses between supplied logical source files; no filesystem access or execution.",
    inputSchema: {
      type: "object",
      properties: {
        source: sourceProperties.source,
        filename: sourceProperties.filename,
        language: { type: "string" },
        files: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", properties: { name: { type: "string" }, source: sourceProperties.source, language: { type: "string" } }, required: ["source"] } },
      },
    },
  },
];

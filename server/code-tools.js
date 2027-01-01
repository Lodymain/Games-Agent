import { estimateTokens } from "./token-budget.js";
import { runPythonAst } from "./python-runner.js";
import { analyzeJavaScriptLike } from "./typescript-analysis.js";
import { executeRustMetrics } from "./rust-tools.js";
import { analyzeCodeMetrics, mapCodeDependencies } from "./code-analytics.js";

const MAX_SOURCE_CHARACTERS = 200000;
const MAX_SYMBOLS = 80;
const MAX_DIAGNOSTICS = 20;

function codeError(message, code = "CODE_TOOL_ERROR", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function validateSource(args) {
  if (typeof args.source !== "string") throw codeError("source must be a string.", "CODE_SOURCE_REQUIRED");
  if (args.source.length > MAX_SOURCE_CHARACTERS) {
    throw codeError(`source must be ${MAX_SOURCE_CHARACTERS} characters or fewer.`, "CODE_SOURCE_TOO_LARGE");
  }
  if (args.includeSymbols !== undefined && typeof args.includeSymbols !== "boolean") {
    throw codeError("includeSymbols must be a boolean.", "CODE_INVALID_OPTION");
  }
  return args.source;
}

function logicalFilename(value, fallback) {
  const basename = String(value || fallback).split(/[\\/]/).pop() || fallback;
  return basename.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 200) || fallback;
}

function optionalBoolean(value, label) {
  if (value !== undefined && typeof value !== "boolean") throw codeError(`${label} must be a boolean.`, "CODE_INVALID_OPTION");
  return value === true;
}

function makeResult(language, filename, source, analysis, includeSymbols) {
  const availableSymbols = Array.isArray(analysis.symbols) ? analysis.symbols : [];
  const availableDiagnostics = Array.isArray(analysis.diagnostics) ? analysis.diagnostics : [];
  const symbols = includeSymbols ? availableSymbols.slice(0, MAX_SYMBOLS) : [];
  const diagnostics = availableDiagnostics.slice(0, MAX_DIAGNOSTICS);
  const compact = {
    language,
    filename,
    valid: analysis.valid,
    stats: analysis.stats,
    symbols,
    diagnostics,
  };
  const sourceTokens = estimateTokens(source);
  const returnedTokens = estimateTokens(JSON.stringify(compact));
  const savedTokens = Math.max(0, sourceTokens - returnedTokens);
  const warnings = [];
  if (!analysis.valid) warnings.push("Syntax errors were found; review the diagnostics before using the source.");
  if (!source.trim()) warnings.push("The source is empty.");
  if (includeSymbols && availableSymbols.length > symbols.length) warnings.push("Symbols were capped to reduce context size.");
  if (availableDiagnostics.length > diagnostics.length) warnings.push("Diagnostics were capped to reduce context size.");

  return {
    ...compact,
    metrics: {
      sourceTokens,
      returnedTokens,
      savedTokens,
      savedPercent: sourceTokens ? Math.round((savedTokens / sourceTokens) * 100) : 0,
      note: "Character-based estimates, not provider billing. Source is parsed statically and is never executed.",
    },
    quality: {
      status: warnings.length ? "review" : "ok",
      reviewRequired: warnings.length > 0,
      warnings,
    },
  };
}

export async function executeCodeTool(name, arguments_ = {}) {
  const args = arguments_ && typeof arguments_ === "object" && !Array.isArray(arguments_) ? arguments_ : {};
  const knownTools = new Set(["code.python_ast", "code.javascript_ast", "code.typescript_ast", "code.rust_metrics", "code.metrics", "code.dependencies"]);
  if (!knownTools.has(name)) throw codeError(`Unknown code tool: ${name}`, "CODE_UNKNOWN_TOOL", 404);
  if (name === "code.dependencies") return mapCodeDependencies(args);
  const source = validateSource(args);
  const includeSymbols = args.includeSymbols !== false;

  switch (name) {
    case "code.python_ast": {
      const analysis = await runPythonAst(source);
      return makeResult("python", logicalFilename(args.filename, "source.py"), source, analysis, includeSymbols);
    }
    case "code.javascript_ast": {
      const jsx = optionalBoolean(args.jsx, "jsx");
      const filename = logicalFilename(args.filename, jsx ? "source.jsx" : "source.js");
      const analysis = await analyzeJavaScriptLike(source, { language: jsx ? "jsx" : "javascript", filename, includeSymbols });
      return makeResult(jsx ? "javascript-jsx" : "javascript", filename, source, analysis, includeSymbols);
    }
    case "code.typescript_ast": {
      const tsx = optionalBoolean(args.tsx, "tsx");
      const filename = logicalFilename(args.filename, tsx ? "source.tsx" : "source.ts");
      const analysis = await analyzeJavaScriptLike(source, { language: tsx ? "tsx" : "typescript", filename, includeSymbols });
      return makeResult(tsx ? "typescript-tsx" : "typescript", filename, source, analysis, includeSymbols);
    }
    case "code.rust_metrics": {
      const analysis = await executeRustMetrics(source);
      return makeResult("rust", logicalFilename(args.filename, "source.rs"), source, analysis, includeSymbols);
    }
    case "code.metrics": {
      const filename = logicalFilename(args.filename, "source.js");
      const language = args.language || (filename.endsWith(".py") ? "python" : filename.endsWith(".rs") ? "rust" : filename.endsWith(".ts") || filename.endsWith(".tsx") ? "typescript" : "javascript");
      return analyzeCodeMetrics(source, language);
    }
    default:
      throw codeError(`Unknown code tool: ${name}`, "CODE_UNKNOWN_TOOL", 404);
  }
}

const MAX_FILES = 100;
const MAX_SOURCE_CHARACTERS = 200000;

function analyticsError(message, code = "CODE_ANALYTICS_ERROR") {
  const error = new Error(message);
  error.code = code;
  error.statusCode = 400;
  return error;
}

function logicalName(value, fallback) {
  const name = String(value || fallback).split(/[\\/]/).pop() || fallback;
  return name.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 200);
}

function countMatches(source, pattern) {
  return (source.match(pattern) || []).length;
}

export function analyzeCodeMetrics(source, language = "javascript") {
  if (typeof source !== "string") throw analyticsError("source must be a string.", "CODE_SOURCE_REQUIRED");
  if (!["python", "javascript", "typescript", "rust"].includes(language)) throw analyticsError("language must be python, javascript, typescript, or rust.", "CODE_INVALID_LANGUAGE");
  if (source.length > MAX_SOURCE_CHARACTERS) throw analyticsError("source is too large.", "CODE_SOURCE_TOO_LARGE");
  const lines = source ? source.split(/\r\n|\r|\n/) : [];
  const nonEmpty = lines.filter((line) => line.trim()).length;
  const commentLines = lines.filter((line) => {
    const trimmed = line.trim();
    return trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("/*") || trimmed.startsWith("*");
  }).length;
  const functionPattern = language === "python"
    ? /^\s*def\s+[A-Za-z_]/gm
    : language === "rust"
      ? /^\s*(?:pub\s+)?fn\s+[A-Za-z_]/gm
      : /\b(?:function\s+[A-Za-z_$]|const\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\(|def\s+[A-Za-z_])/g;
  const classPattern = language === "python" ? /^\s*class\s+[A-Za-z_]/gm : /\bclass\s+[A-Za-z_$]/g;
  const importPattern = language === "python" ? /^\s*(?:from|import)\s+/gm : /\b(?:import|from|require\s*\(|use\s+)/g;
  const complexity = 1 + countMatches(source, /\b(?:if|for|while|case|catch|except|elif|else\s+if)\b|&&|\|\||\?/g);
  const normalizedLines = lines.map((line) => line.trim()).filter((line) => line && !line.startsWith("//") && !line.startsWith("#"));
  const frequencies = new Map();
  for (const line of normalizedLines) frequencies.set(line, (frequencies.get(line) || 0) + 1);
  const duplicateLines = [...frequencies.values()].reduce((total, count) => total + Math.max(0, count - 1), 0);
  const longLines = lines.filter((line) => line.length > 120).length;
  const stats = {
    language,
    lines: lines.length,
    nonEmptyLines: nonEmpty,
    characters: source.length,
    functions: countMatches(source, functionPattern),
    classes: countMatches(source, classPattern),
    imports: countMatches(source, importPattern),
    cyclomaticComplexity: complexity,
    duplicateLines,
    duplicatePercent: nonEmpty ? Math.round((duplicateLines / nonEmpty) * 100) : 0,
    longLines,
    maxLineLength: lines.reduce((maximum, line) => Math.max(maximum, line.length), 0),
    commentLines,
  };
  const warnings = [];
  if (complexity > 20) warnings.push("High heuristic cyclomatic complexity; review control flow.");
  if (duplicateLines > Math.max(5, nonEmpty * 0.2)) warnings.push("Repeated lines may indicate duplication.");
  if (longLines > 0) warnings.push("Some lines exceed 120 characters.");
  return { stats, warnings, method: "lexical static heuristics; not a full parser or security audit" };
}

function extractDependencies(source, language) {
  const dependencies = [];
  if (language === "python") {
    for (const match of source.matchAll(/^\s*(?:from|import)\s+([A-Za-z_][\w.]*)/gm)) dependencies.push(match[1]);
  } else if (language === "rust") {
    for (const match of source.matchAll(/^\s*(?:pub\s+)?use\s+([A-Za-z_][\w:]*)/gm)) dependencies.push(match[1]);
    for (const match of source.matchAll(/extern\s+crate\s+([A-Za-z_][\w]*)/g)) dependencies.push(match[1]);
  } else {
    const patterns = [
      /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
      /require\s*\(\s*["']([^"']+)["']\s*\)/g,
      /import\s*\(\s*["']([^"']+)["']\s*\)/g,
    ];
    for (const pattern of patterns) for (const match of source.matchAll(pattern)) dependencies.push(match[1]);
  }
  return [...new Set(dependencies)].slice(0, 100);
}

export function mapCodeDependencies(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw analyticsError("arguments must be an object.");
  if (input.files !== undefined && !Array.isArray(input.files)) throw analyticsError("files must be an array.");
  const files = Array.isArray(input.files) && input.files.length ? input.files : [{ name: input.filename, source: input.source }];
  if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw analyticsError(`files must contain 1–${MAX_FILES} items.`);
  const nodes = [];
  const edges = [];
  const names = new Set();
  for (const [index, file] of files.entries()) {
    if (!file || typeof file !== "object" || typeof file.source !== "string") throw analyticsError(`files[${index}].source must be a string.`);
    if (file.source.length > MAX_SOURCE_CHARACTERS) throw analyticsError(`files[${index}].source is too large.`);
    const name = logicalName(file.name, `source_${index + 1}`);
    if (names.has(name)) throw analyticsError(`Duplicate logical filename: ${name}.`);
    names.add(name);
    const language = String(file.language || input.language || (name.endsWith(".py") ? "python" : name.endsWith(".rs") ? "rust" : "javascript")).toLowerCase();
    nodes.push({ id: name, language, lines: file.source ? file.source.split(/\r\n|\r|\n/).length : 0 });
    for (const dependency of extractDependencies(file.source, language)) {
      edges.push({ source: name, target: dependency, external: !dependency.startsWith(".") && !dependency.startsWith("/") });
    }
  }
  return {
    nodes,
    edges: edges.slice(0, 500),
    truncated: edges.length > 500,
    method: "static import/require/use extraction; no files are read and no source is executed",
  };
}

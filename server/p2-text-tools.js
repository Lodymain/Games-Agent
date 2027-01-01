import { regexIsConservative } from "./validation.js";
import {
  canonicalize,
  compactList,
  p2Error,
  requireArray,
  requireEnum,
  requireObject,
  requireText,
  sha256,
  stableJson,
} from "./p2-utils.js";

const MAX_PATTERN = 200;
const MAX_REGEX_TEXT = 10000;

function parseJson(value, label) {
  if (typeof value === "string") {
    requireText(value, label, { max: 500000 });
    try { return canonicalize(JSON.parse(value)); } catch (error) {
      if (error.code) throw error;
      throw p2Error(`${label} must contain valid JSON.`, "P2_JSON_PARSE_FAILED");
    }
  }
  return canonicalize(value);
}

function regexFlags(value) {
  const flags = value === undefined ? "" : requireText(value, "flags", { max: 3, allowEmpty: true });
  if (!/^[ims]*$/.test(flags) || new Set(flags).size !== flags.length) throw p2Error("flags may contain only unique i, m, and s characters.");
  return flags;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makePattern(parts, depth = 0) {
  if (depth > 5) throw p2Error("Regex parts are nested too deeply.");
  return requireArray(parts, "parts", { min: 1, max: 30 }).map((part) => {
    if (typeof part === "string") return escapeRegex(part);
    requireObject(part, "regex part");
    const type = requireEnum(part.type, "part.type", ["literal", "digits", "letters", "word", "space", "any", "group"]);
    let source;
    if (type === "literal") source = escapeRegex(requireText(part.value, "part.value", { max: 100 }));
    else if (type === "digits") source = "\\d";
    else if (type === "letters") source = "[A-Za-z]";
    else if (type === "word") source = "\\w";
    else if (type === "space") source = "\\s";
    else if (type === "any") source = ".";
    else source = `(?:${makePattern(part.parts, depth + 1)})`;
    const quantifier = part.quantifier === undefined ? "" : requireEnum(part.quantifier, "part.quantifier", ["?", "+", "*", "{2}", "{2,4}"]);
    return `${source}${quantifier}`;
  }).join("");
}

function explainRegex(pattern) {
  const tokens = [];
  for (let index = 0; index < pattern.length && tokens.length < 100; index += 1) {
    const character = pattern[index];
    if (character === "\\" && index + 1 < pattern.length) {
      const escaped = pattern[index + 1];
      const meanings = { d: "digit", D: "non-digit", w: "word character", W: "non-word character", s: "whitespace", S: "non-whitespace", b: "word boundary" };
      tokens.push({ token: `\\${escaped}`, meaning: meanings[escaped] || "escaped literal" });
      index += 1;
    } else if (character === "[") {
      const end = pattern.indexOf("]", index + 1);
      const content = end < 0 ? pattern.slice(index + 1, index + 20) : pattern.slice(index + 1, end);
      tokens.push({ token: end < 0 ? character : pattern.slice(index, end + 1), meaning: `character class [${content.slice(0, 40)}]` });
      if (end >= 0) index = end;
    } else if (["?", "+", "*"].includes(character)) {
      tokens.push({ token: character, meaning: character === "?" ? "zero or one" : character === "+" ? "one or more" : "zero or more" });
    } else if (character === "(" || character === ")") {
      tokens.push({ token: character, meaning: character === "(" ? "group start" : "group end" });
    } else if (character === "|") {
      tokens.push({ token: character, meaning: "alternation" });
    } else if (character === "^" || character === "$") {
      tokens.push({ token: character, meaning: character === "^" ? "start anchor" : "end anchor" });
    } else if (character === ".") {
      tokens.push({ token: character, meaning: "any character except line terminators by default" });
    } else if (!/[\s]/.test(character)) {
      tokens.push({ token: character, meaning: "literal character" });
    }
  }
  return tokens;
}

function regexGenius(args) {
  const action = requireEnum(args.action || "test", "action", ["create", "test", "explain"]);
  if (action === "create") {
    const pattern = makePattern(args.parts);
    if (pattern.length > MAX_PATTERN || !regexIsConservative(pattern)) throw p2Error("The generated pattern is too large or unsafe.", "REGEX_UNSAFE");
    const flags = regexFlags(args.flags);
    try { new RegExp(pattern, flags); } catch { throw p2Error("The generated pattern is not valid.", "REGEX_INVALID"); }
    return { action, pattern, flags, valid: true, method: "deterministic pattern construction" };
  }
  const pattern = requireText(args.pattern, "pattern", { max: MAX_PATTERN });
  if (!regexIsConservative(pattern)) throw p2Error("pattern uses an unsupported or unsafe construct.", "REGEX_UNSAFE");
  const flags = regexFlags(args.flags);
  let expression;
  try { expression = new RegExp(pattern, flags); } catch { throw p2Error("pattern is not a valid regular expression.", "REGEX_INVALID"); }
  if (action === "explain") {
    return { action, pattern, flags, valid: true, tokens: explainRegex(pattern), method: "static token explanation; not a full regex parser" };
  }
  const text = requireText(args.text, "text", { max: MAX_REGEX_TEXT, allowEmpty: true });
  const matched = expression.test(text.slice(0, 5000));
  const match = matched ? expression.exec(text.slice(0, 5000)) : null;
  return { action, valid: true, matched, match: match ? match[0].slice(0, 100) : null, index: match?.index ?? null, method: "bounded local regex test" };
}

function diagramForge(args) {
  const description = parseJson(args.description, "description");
  requireObject(description, "description");
  const direction = requireEnum(description.direction || "TD", "direction", ["TD", "LR", "BT", "RL"]);
  const nodes = requireArray(description.nodes, "description.nodes", { min: 1, max: 100 });
  const edges = description.edges === undefined ? [] : requireArray(description.edges, "description.edges", { min: 0, max: 200 });
  const ids = new Set();
  const lines = [`flowchart ${direction}`];
  for (const [index, node] of nodes.entries()) {
    requireObject(node, `nodes[${index}]`);
    const id = requireText(node.id, `nodes[${index}].id`, { max: 80 });
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(id) || ids.has(id)) throw p2Error(`Invalid or duplicate node id: ${id}.`);
    ids.add(id);
    const label = requireText(node.label || id, `nodes[${index}].label`, { max: 200 });
    const shape = node.shape || "rect";
    requireEnum(shape, `nodes[${index}].shape`, ["rect", "round", "circle", "diamond"]);
    const quoted = JSON.stringify(label).replaceAll("|", "\\|");
    const nodeText = shape === "round" ? `(${quoted})` : shape === "circle" ? `(${quoted})` : shape === "diamond" ? `{${quoted}}` : `[${quoted}]`;
    lines.push(`  ${id}${nodeText}`);
  }
  for (const [index, edge] of edges.entries()) {
    requireObject(edge, `edges[${index}]`);
    const from = requireText(edge.from, `edges[${index}].from`, { max: 80 });
    const to = requireText(edge.to, `edges[${index}].to`, { max: 80 });
    if (!ids.has(from) || !ids.has(to)) throw p2Error(`Edge ${index} references an unknown node.`);
    const label = edge.label === undefined ? "" : `|${requireText(edge.label, `edges[${index}].label`, { max: 100 }).replaceAll("|", "\\|")}|`;
    lines.push(`  ${from} -->${label} ${to}`);
  }
  return { format: "mermaid", text: `${lines.join("\n")}\n`, nodeCount: nodes.length, edgeCount: edges.length, method: "deterministic Mermaid text generation; no rendering" };
}

function pathValue(value, path) {
  let current = value;
  for (const part of path.split(".")) {
    if (!part || current === null || current === undefined || !Object.hasOwn(Object(current), part)) return undefined;
    current = current[part];
  }
  return current;
}

function dataDeduplicator(args) {
  let records;
  if (args.records !== undefined) records = requireArray(args.records, "records", { min: 0, max: 1000 });
  else {
    const text = requireText(args.text, "text", { max: 500000, allowEmpty: true });
    records = text ? text.split(/\r\n|\r|\n/).filter((line) => line.length > 0) : [];
  }
  const normalize = requireEnum(args.normalize || "exact", "normalize", ["exact", "trim", "lowercase"]);
  const keyPath = args.key === undefined ? null : requireText(args.key, "key", { max: 200 });
  const seen = new Map();
  const unique = [];
  const duplicates = [];
  let missingKeys = 0;
  for (const [index, record] of records.entries()) {
    const value = canonicalize(record);
    let keyValue = keyPath ? pathValue(value, keyPath) : value;
    if (keyPath && keyValue === undefined) { keyValue = null; missingKeys += 1; }
    if (typeof keyValue === "string" && normalize !== "exact") keyValue = normalize === "trim" ? keyValue.trim() : keyValue.toLocaleLowerCase();
    const serialized = stableJson(keyValue);
    const digest = sha256(serialized);
    if (seen.has(digest)) duplicates.push({ index, firstIndex: seen.get(digest).index, key: digest });
    else {
      const entry = { index, value, key: digest };
      seen.set(digest, entry);
      unique.push(entry);
    }
  }
  const uniqueValues = compactList(unique.map((entry) => entry.value), 100);
  const duplicateList = compactList(duplicates, 100);
  return {
    inputCount: records.length,
    uniqueCount: unique.length,
    duplicateCount: duplicates.length,
    unique: uniqueValues.values,
    duplicates: duplicateList.values,
    truncated: uniqueValues.truncated || duplicateList.truncated,
    missingKeys,
    method: "canonical JSON key deduplication; first occurrence retained",
  };
}

function errorDoctor(args) {
  const input = args.error ?? args.message;
  let name = "Error";
  let message;
  let code;
  if (typeof input === "string") message = input;
  else {
    requireObject(input, "error");
    name = typeof input.name === "string" ? input.name : name;
    message = input.message;
    code = typeof input.code === "string" ? input.code : undefined;
  }
  message = requireText(message, "error.message", { max: 5000 });
  const lower = `${name} ${message} ${code || ""}`.toLocaleLowerCase();
  let category = "unknown";
  const suggestions = ["Review the supplied message and the smallest reproducible input."];
  if (/syntaxerror|unexpected end/.test(lower)) { category = "syntax"; suggestions.unshift("Check brackets, quotes, and statement boundaries near the reported location."); }
  else if (/json|unexpected token|position \d+/.test(lower)) { category = "json_parse"; suggestions.unshift("Check commas, quotes, brackets, and the reported JSON position."); }
  else if (/referenceerror|is not defined/.test(lower)) { category = "reference"; suggestions.unshift("Check imports, declarations, and spelling of the referenced name."); }
  else if (/typeerror|cannot read|not a function/.test(lower)) { category = "type"; suggestions.unshift("Check the value type and whether the expected property or function exists."); }
  else if (/rangeerror|out of range|maximum call stack/.test(lower)) { category = "range"; suggestions.unshift("Check bounds, recursion depth, and input size."); }
  const locationMatch = message.match(/(?:line\s+)?(\d+)(?::(\d+))?/i);
  return {
    category,
    name: name.slice(0, 100),
    message: message.slice(0, 500),
    ...(code ? { code: code.slice(0, 100) } : {}),
    location: locationMatch ? { line: Number(locationMatch[1]), column: locationMatch[2] ? Number(locationMatch[2]) : null } : null,
    suggestions: suggestions.slice(0, 4),
    confidence: "heuristic",
    reviewRequired: true,
    method: "deterministic error classification; no code execution or stack trace returned",
  };
}

function queryOptimizer(args) {
  const sql = requireText(args.sql, "sql", { max: 100000 });
  const normalized = sql.trim().replace(/\s+/g, " ");
  const operation = (normalized.match(/^(select|insert|update|delete|with)\b/i)?.[1] || "other").toLowerCase();
  const tables = [...new Set([...normalized.matchAll(/\b(?:from|join|into|update)\s+([A-Za-z_][\w.]*)/gi)].map((match) => match[1]))].slice(0, 50);
  const hasWhere = /\bwhere\b/i.test(normalized);
  const hasLimit = /\blimit\b/i.test(normalized);
  const selectStar = /^select\s+\*/i.test(normalized);
  const functionCount = (normalized.match(/\b[a-z_][\w]*\s*\(/gi) || []).length;
  const suggestions = [];
  if (selectStar) suggestions.push("Select only the required columns instead of SELECT *.");
  if (["select", "update", "delete"].includes(operation) && !hasWhere) suggestions.push("Review whether the statement intentionally scans or modifies every row.");
  if (operation === "select" && !hasLimit) suggestions.push("Consider a bounded LIMIT after checking the expected result size.");
  if (/\border\s+by\b/i.test(normalized)) suggestions.push("Review indexes for the ORDER BY columns when the dataset is large.");
  return {
    operation,
    tables,
    hasWhere,
    hasLimit,
    selectStar,
    functionCount,
    suggestions: suggestions.slice(0, 5),
    executed: false,
    method: "lexical SQL inspection only; no parser, database connection, or query execution",
  };
}

export async function executeP2TextTool(name, args = {}) {
  requireObject(args);
  if (name === "regex.genius") return regexGenius(args);
  if (name === "diagram.forge") return diagramForge(args);
  if (name === "data.deduplicator") return dataDeduplicator(args);
  if (name === "error.doctor") return errorDoctor(args);
  if (name === "query.optimizer") return queryOptimizer(args);
  throw p2Error(`Unknown text tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
}

const objectSchema = { type: "object" };
export const P2_TEXT_TOOL_REGISTRY = [
  {
    name: "regex.genius", category: "developer",
    description: "RegexGenius: deterministic regex creation from parts, bounded testing, and static token explanation.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["create", "test", "explain"] }, parts: { type: "array" }, pattern: { type: "string", maxLength: 200 }, flags: { type: "string" }, text: { type: "string", maxLength: 10000 } }, required: ["action"] },
  },
  {
    name: "diagram.forge", category: "developer",
    description: "DiagramForge: generate Mermaid flowchart text from a bounded structured node/edge description.",
    inputSchema: { type: "object", properties: { description: objectSchema }, required: ["description"] },
  },
  {
    name: "data.deduplicator", category: "data",
    description: "DataDeduplicator: canonical JSON or line deduplication with optional key path and normalization.",
    inputSchema: { type: "object", properties: { records: { type: "array", maxItems: 1000 }, text: { type: "string" }, key: { type: "string" }, normalize: { type: "string", enum: ["exact", "trim", "lowercase"] } }, anyOf: [{ required: ["records"] }, { required: ["text"] }] },
  },
  {
    name: "error.doctor", category: "developer",
    description: "ErrorDoctor: classify a supplied error message and return deterministic review suggestions without a stack trace.",
    inputSchema: { type: "object", properties: { error: {}, message: { type: "string" } }, anyOf: [{ required: ["error"] }, { required: ["message"] }] },
  },
  {
    name: "query.optimizer", category: "developer",
    description: "QueryOptimizer: lexical SQL metadata and review suggestions without connecting to or executing a database.",
    inputSchema: { type: "object", properties: { sql: { type: "string", maxLength: 100000 } }, required: ["sql"] },
  },
];

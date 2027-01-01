import { inferSchema } from "./validation.js";
import { canonicalize, compactList, stableJson } from "./p2-utils.js";
import {
  array,
  boolean,
  compact,
  enumeration,
  group2Error,
  hash,
  integer,
  jsonValue,
  object,
  scanSecrets,
  text,
} from "./group2-utils.js";

const MAX_JSON_CHARACTERS = 500000;
const MAX_TEXT_CHARACTERS = 100000;
const MAX_ROWS = 1000;
const MAX_RESULT_ROWS = 200;
const MAX_WORK_ROWS = 10000;
const MAX_PATH_RESULTS = 200;
const MAX_LICENSE_ENTRIES = 200;

function invalid(message, code = "GROUP2_CORE_INVALID", statusCode = 400) {
  throw group2Error(message, code, statusCode);
}

function own(value, key) {
  return Object.hasOwn(value, key);
}

function parseJson(value, label) {
  return jsonValue(value, label, MAX_JSON_CHARACTERS);
}

function safeProperty(value, label = "property") {
  const input = text(value, label, { max: 200, allowEmpty: false });
  if (["__proto__", "prototype", "constructor"].includes(input)) invalid(`${label} is forbidden.`, "GROUP2_UNSAFE_KEY", 403);
  return input;
}

function literal(value) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return "unknown";
}

function tsType(schema, depth = 0) {
  if (depth > 12) return "unknown";
  if (schema === true || schema === undefined) return "unknown";
  if (schema === false) return "never";
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return "unknown";
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum.slice(0, 100).map(literal).join(" | ");
  if (own(schema, "const")) return literal(schema.const);
  for (const keyword of ["anyOf", "oneOf"]) {
    if (Array.isArray(schema[keyword]) && schema[keyword].length) {
      return [...new Set(schema[keyword].slice(0, 50).map((part) => tsType(part, depth + 1)))].join(" | ");
    }
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length) {
    return schema.allOf.slice(0, 20).map((part) => `(${tsType(part, depth + 1)})`).join(" & ");
  }
  const rawTypes = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const types = rawTypes.length ? rawTypes : schema.properties ? ["object"] : schema.items ? ["array"] : [];
  if (!types.length) return "unknown";
  const converted = types.map((type) => {
    if (type === "null") return "null";
    if (type === "string") return "string";
    if (type === "number" || type === "integer") return "number";
    if (type === "boolean") return "boolean";
    if (type === "array") return `Array<${tsType(schema.items || {}, depth + 1)}>`;
    if (type === "object") {
      const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
        ? Object.entries(schema.properties).slice(0, 100)
        : [];
      const required = new Set(Array.isArray(schema.required) ? schema.required : []);
      const fields = properties.map(([key, child]) => {
        const name = JSON.stringify(key);
        return `${name}${required.has(key) ? "" : "?"}: ${tsType(child, depth + 1)}`;
      });
      if (schema.additionalProperties === true) fields.push("[key: string]: unknown");
      return `{ ${fields.join("; ")} }`;
    }
    return "unknown";
  });
  return [...new Set(converted)].join(" | ");
}

function sqlIdentifier(value, fallback, quote) {
  const input = value === undefined ? fallback : text(value, "table", { max: 100, allowEmpty: false });
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(input)) invalid("SQL table names may contain only letters, numbers, underscores, and must start with a letter or underscore.", "GROUP2_SQL_IDENTIFIER");
  const escaped = input.replaceAll(quote, quote + quote);
  return `${quote}${escaped}${quote}`;
}

function sqlColumn(value, quote) {
  const input = safeProperty(value, "column");
  return `${quote}${input.replaceAll(quote, quote + quote)}${quote}`;
}

function sqlType(schema) {
  const type = Array.isArray(schema?.type) ? schema.type.find((entry) => entry !== "null") : schema?.type;
  if (type === "integer") return "INTEGER";
  if (type === "number") return "REAL";
  if (type === "boolean") return "BOOLEAN";
  if (type === "object" || type === "array") return "JSON";
  return "TEXT";
}

function schemaConvert(args) {
  const hasSchema = own(args, "schema");
  const hasData = own(args, "data");
  if (hasSchema === hasData) invalid("Provide exactly one of schema or data.", "GROUP2_SCHEMA_INPUT");
  const source = hasSchema ? "schema" : "data";
  const input = parseJson(args[source], source);
  const target = enumeration(args.target, "target", ["jsonschema", "ts", "sql"]);
  const dialect = args.dialect === undefined ? null : text(args.dialect, "dialect", { max: 40, allowEmpty: false }).toLocaleLowerCase();
  if (dialect && !/^[a-z][a-z0-9_.-]*$/.test(dialect)) invalid("dialect contains unsupported characters.", "GROUP2_DIALECT_INVALID");
  const schema = source === "schema" ? input : inferSchema(input);
  const warnings = [];
  if (source === "data" && input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length > 100) {
    warnings.push("Object properties were capped at 100 during schema inference.");
  }
  if (target === "jsonschema") {
    const serialized = stableJson(schema);
    if (serialized.length > 100000) invalid("Converted schema exceeds 100000 characters.", "GROUP2_OUTPUT_TOO_LARGE", 413);
    return {
      action: "convert", source, target, dialect, schema, text: serialized,
      method: source === "schema" ? "canonical bounded JSON Schema conversion" : "deterministic bounded structure inference to JSON Schema",
      warnings,
      limitations: "Inference is structural and does not prove runtime types or validate a complete JSON Schema.",
    };
  }
  if (target === "ts") {
    const generated = `export type Root = ${tsType(schema)};\n`;
    if (generated.length > 100000) invalid("TypeScript output exceeds 100000 characters.", "GROUP2_OUTPUT_TOO_LARGE", 413);
    return {
      action: "convert", source, target, dialect: dialect || "typescript", schema,
      text: generated, format: "typescript", mimeType: "text/plain",
      method: "deterministic TypeScript type rendering from a bounded JSON Schema subset; generated text is not executed",
      warnings,
      limitations: "Supports common JSON Schema types, object properties, arrays, enums, and unions; advanced schema keywords are approximated.",
    };
  }
  const quote = dialect === "mysql" ? "`" : "\"";
  const properties = schema && typeof schema === "object" && !Array.isArray(schema) && schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
    ? Object.entries(schema.properties).slice(0, 100)
    : [["value", schema || {}]];
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const columns = properties.map(([name, child]) => `${sqlColumn(name, quote)} ${sqlType(child)}${required.has(name) ? " NOT NULL" : ""}`);
  const table = sqlIdentifier(args.table, "root", quote);
  const generated = `CREATE TABLE ${table} (\n  ${columns.join(",\n  ")}\n);\n`;
  if (generated.length > 100000) invalid("SQL output exceeds 100000 characters.", "GROUP2_OUTPUT_TOO_LARGE", 413);
  return {
    action: "convert", source, target, dialect: dialect || "sqlite", schema,
    text: generated, sql: generated, format: "sql", mimeType: "text/plain",
    method: "deterministic SQL DDL rendering from a bounded JSON Schema subset; no SQL was executed",
    warnings,
    limitations: "Nested objects/arrays are represented as JSON; this is a small DDL generator, not a database migration tool.",
  };
}

function linesOf(value, label) {
  const input = text(value, label, { max: MAX_TEXT_CHARACTERS, allowEmpty: true });
  const normalized = input.replace(/\r\n?/g, "\n");
  const finalNewline = normalized.endsWith("\n");
  const lines = normalized.split("\n");
  if (finalNewline) lines.pop();
  if (!normalized) lines.length = 0;
  return { input: normalized, lines, finalNewline };
}

function lineOperations(left, right) {
  const operations = [];
  const product = left.length * right.length;
  if (product <= 250000) {
    const width = right.length + 1;
    const table = new Uint32Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i -= 1) {
      for (let j = right.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = left[i] === right[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0; let j = 0;
    while (i < left.length && j < right.length) {
      if (left[i] === right[j]) { operations.push({ type: " ", line: left[i] }); i += 1; j += 1; }
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) { operations.push({ type: "-", line: left[i] }); i += 1; }
      else { operations.push({ type: "+", line: right[j] }); j += 1; }
    }
    while (i < left.length) { operations.push({ type: "-", line: left[i] }); i += 1; }
    while (j < right.length) { operations.push({ type: "+", line: right[j] }); j += 1; }
    return operations;
  }
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < left.length - prefix && suffix < right.length - prefix && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix += 1;
  for (let index = 0; index < prefix; index += 1) operations.push({ type: " ", line: left[index] });
  for (let index = prefix; index < left.length - suffix; index += 1) operations.push({ type: "-", line: left[index] });
  for (let index = prefix; index < right.length - suffix; index += 1) operations.push({ type: "+", line: right[index] });
  for (let index = left.length - suffix; index < left.length; index += 1) operations.push({ type: " ", line: left[index] });
  return operations;
}

function makePatch(left, right, operations) {
  const oldStart = left.length ? 1 : 0;
  const newStart = right.length ? 1 : 0;
  const body = operations.map((operation) => `${operation.type}${operation.line}`).join("\n");
  return `--- a\n+++ b\n@@ -${oldStart},${left.length} +${newStart},${right.length} @@\n${body}${body ? "\n" : ""}`;
}

function applyPatch(source, patch) {
  const original = linesOf(source, "a");
  const patchText = text(patch, "patch", { max: MAX_TEXT_CHARACTERS * 2, allowEmpty: false });
  const patchLines = patchText.replace(/\r\n?/g, "\n").split("\n");
  const output = [];
  let cursor = 0;
  let index = 0;
  let hunks = 0;
  while (index < patchLines.length) {
    const header = patchLines[index].match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (!header) { index += 1; continue; }
    hunks += 1;
    const oldStart = Number(header[1]);
    const oldCount = header[2] === undefined ? 1 : Number(header[2]);
    const target = Math.max(0, oldStart - 1);
    if (target < cursor || target > original.lines.length) invalid("Patch hunk is outside the source or overlaps a previous hunk.", "GROUP2_PATCH_INVALID");
    while (cursor < target) { output.push(original.lines[cursor]); cursor += 1; }
    index += 1;
    let seenOld = 0;
    let seenNew = 0;
    while (index < patchLines.length && !patchLines[index].startsWith("@@ ")) {
      const line = patchLines[index];
      if (line === "\\ No newline at end of file") { index += 1; continue; }
      if (!line) { index += 1; continue; }
      const type = line[0];
      const content = line.slice(1);
      if (type === " ") {
        if (cursor >= original.lines.length || original.lines[cursor] !== content) invalid("Patch context does not match the supplied source.", "GROUP2_PATCH_MISMATCH");
        output.push(content); cursor += 1; seenOld += 1; seenNew += 1;
      } else if (type === "-") {
        if (cursor >= original.lines.length || original.lines[cursor] !== content) invalid("Patch deletion does not match the supplied source.", "GROUP2_PATCH_MISMATCH");
        cursor += 1; seenOld += 1;
      } else if (type === "+") {
        output.push(content); seenNew += 1;
      } else invalid("Patch contains an unsupported line prefix.", "GROUP2_PATCH_INVALID");
      index += 1;
    }
    if (seenOld !== oldCount) invalid("Patch hunk old-line count does not match its header.", "GROUP2_PATCH_INVALID");
  }
  if (!hunks) invalid("Patch contains no unified-diff hunks.", "GROUP2_PATCH_INVALID");
  while (cursor < original.lines.length) { output.push(original.lines[cursor]); cursor += 1; }
  const finalNewline = original.finalNewline;
  return { text: output.length ? `${output.join("\n")}${finalNewline ? "\n" : ""}` : "", lines: output, hunks };
}

function textDiff(args) {
  const action = enumeration(args.action || "diff", "action", ["diff", "apply"]);
  const a = linesOf(args.a, "a");
  if (action === "apply") {
    if (!own(args, "patch")) invalid("patch is required when action is apply.", "GROUP2_PATCH_REQUIRED");
    const applied = applyPatch(args.a, args.patch);
    return {
      action, applied: true, text: applied.text, lines: applied.lines.length, hunks: applied.hunks,
      sha256: hash(applied.text), method: "in-memory unified-diff application with context verification; no files were read or written",
      limitations: "Unified diff hunks only; binary patches, file renames, and executable patch instructions are not supported.",
    };
  }
  if (!own(args, "b")) invalid("b is required when action is diff.", "GROUP2_DIFF_INPUT");
  const b = linesOf(args.b, "b");
  const operations = lineOperations(a.lines, b.lines);
  const additions = operations.filter((operation) => operation.type === "+").length;
  const deletions = operations.filter((operation) => operation.type === "-").length;
  const patch = makePatch(a.lines, b.lines, operations);
  const truncated = patch.length > 50000 || operations.length > 2000;
  return {
    action, aLines: a.lines.length, bLines: b.lines.length, additions, deletions,
    changes: compactList(operations.slice(0, 500).map((operation, index) => ({ index, type: operation.type, text: compact(operation.line, 300) })), 500).values,
    patch: truncated ? patch.slice(0, 50000) : patch,
    truncated, outputTruncated: truncated,
    method: "deterministic bounded line diff and unified-diff generation; no files or commands were executed",
    limitations: "Large inputs use a prefix/suffix fallback and output is capped; request a smaller diff for a complete patch.",
  };
}

function pathTokens(value) {
  const input = text(value, "path", { max: 500, allowEmpty: false });
  if (input[0] !== "$") invalid("JSONPath must start with $.", "GROUP2_JSONPATH_INVALID");
  if (input.includes("..") || input.includes("@") || /[()]/.test(input)) invalid("Recursive descent, filters, and script expressions are not supported.", "GROUP2_JSONPATH_UNSUPPORTED");
  const tokens = [];
  let index = 1;
  while (index < input.length) {
    if (input[index] === ".") {
      index += 1;
      if (input[index] === "*") { tokens.push({ type: "wildcard" }); index += 1; continue; }
      const start = index;
      while (index < input.length && input[index] !== "." && input[index] !== "[") index += 1;
      if (start === index) invalid("JSONPath contains an empty property.", "GROUP2_JSONPATH_INVALID");
      tokens.push({ type: "property", value: safeProperty(input.slice(start, index), "JSONPath property") });
      continue;
    }
    if (input[index] !== "[") invalid(`Unexpected JSONPath character at ${index}.`, "GROUP2_JSONPATH_INVALID");
    const start = index;
    index += 1;
    let quote = null;
    let escaped = false;
    let end = -1;
    for (; index < input.length; index += 1) {
      const character = input[index];
      if (escaped) { escaped = false; continue; }
      if (character === "\\" && quote) { escaped = true; continue; }
      if (quote) { if (character === quote) quote = null; continue; }
      if (character === "\"" || character === "'") { quote = character; continue; }
      if (character === "]") { end = index; break; }
    }
    if (end < 0 || quote) invalid("JSONPath contains an unterminated bracket expression.", "GROUP2_JSONPATH_INVALID");
    const raw = input.slice(start + 1, end).trim();
    index = end + 1;
    if (raw === "*") tokens.push({ type: "wildcard" });
    else if (/^\d+$/.test(raw)) tokens.push({ type: "index", value: Number(raw) });
    else if ((raw.startsWith("\"") && raw.endsWith("\"")) || (raw.startsWith("'") && raw.endsWith("'"))) {
      const quoted = raw.slice(1, -1).replaceAll("\\\"", "\"").replaceAll("\\'", "'").replaceAll("\\\\", "\\");
      tokens.push({ type: "property", value: safeProperty(quoted, "JSONPath property") });
    } else invalid("JSONPath brackets support only numeric indexes, quoted properties, and *.", "GROUP2_JSONPATH_UNSUPPORTED");
    if (index !== start + raw.length + 2 && input[index] !== "." && input[index] !== "[" && index < input.length) invalid("Invalid JSONPath bracket syntax.", "GROUP2_JSONPATH_INVALID");
  }
  return tokens;
}

function queryJsonPath(data, tokens) {
  let current = [{ value: data, path: "$" }];
  let truncated = false;
  for (const token of tokens) {
    const next = [];
    for (const entry of current) {
      const value = entry.value;
      if (token.type === "property") {
        if (value && typeof value === "object" && !Array.isArray(value) && own(value, token.value)) {
          next.push({ value: value[token.value], path: `${entry.path}.${token.value}` });
        }
      } else if (token.type === "index") {
        if (Array.isArray(value) && token.value < value.length) next.push({ value: value[token.value], path: `${entry.path}[${token.value}]` });
      } else if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index += 1) next.push({ value: value[index], path: `${entry.path}[${index}]` });
      } else if (value && typeof value === "object") {
        for (const key of Object.keys(value).sort()) next.push({ value: value[key], path: `${entry.path}.${key}` });
      }
      if (next.length > 5000) { truncated = true; break; }
    }
    current = next.slice(0, MAX_PATH_RESULTS);
    if (next.length > MAX_PATH_RESULTS) truncated = true;
    if (!current.length || truncated) break;
  }
  return { results: current, truncated };
}

function jsonPathQuery(args) {
  const data = parseJson(args.data, "data");
  const tokens = pathTokens(args.path);
  const queried = queryJsonPath(data, tokens);
  const results = queried.results.map((entry) => ({ path: entry.path, value: compact(entry.value, 2000) }));
  return {
    action: "query", path: args.path, count: results.length, results,
    truncated: queried.truncated || results.length >= MAX_PATH_RESULTS,
    method: "bounded JSONPath subset over caller-supplied JSON; property, index, and wildcard traversal only",
    limitations: "No recursive descent, filters, scripts, external references, or arbitrary code evaluation.",
  };
}

function pathValue(value, path) {
  if (!path) return value;
  let current = value;
  for (const part of String(path).split(".")) {
    if (!part || current === null || current === undefined || !own(Object(current), part)) return undefined;
    current = current[part];
  }
  return current;
}

function tableRows(value, label) {
  return array(value, label, { min: 0, max: MAX_ROWS }).map((row, index) => object(row, `${label}[${index}]`));
}

function keyList(value, label, fallback = ["id"]) {
  if (value === undefined) return fallback;
  const input = typeof value === "string" ? value.split(",").map((entry) => entry.trim()).filter(Boolean) : value;
  return array(input, label, { min: 1, max: 20 }).map((entry, index) => safeProperty(entry, `${label}[${index}]`));
}

function joinKey(row, keys, label) {
  return stableJson(keys.map((key) => pathValue(row, key) ?? null));
}

function tableJoin(args) {
  const leftValue = args.left ?? args.rows ?? args.data;
  const rightValue = args.right ?? args.rightRows;
  const left = tableRows(leftValue, "left");
  const right = tableRows(rightValue, "right");
  const on = args.on === undefined ? undefined : args.on;
  const leftKeys = keyList(args.leftOn ?? (typeof on === "string" || Array.isArray(on) ? on : undefined), "leftOn");
  const rightKeys = keyList(args.rightOn ?? (typeof on === "string" || Array.isArray(on) ? on : undefined), "rightOn");
  if (leftKeys.length !== rightKeys.length) invalid("leftOn and rightOn must contain the same number of keys.", "GROUP2_JOIN_KEYS");
  const mode = enumeration(args.type || args.join || "inner", "type", ["inner", "left", "right", "full"]);
  const rightIndex = new Map();
  for (const row of right) {
    const key = joinKey(row, rightKeys, "right");
    if (!rightIndex.has(key)) rightIndex.set(key, []);
    rightIndex.get(key).push(row);
  }
  const leftMatched = new Set();
  const rightMatched = new Set();
  const output = [];
  let work = 0;
  let truncated = false;
  outer: for (const leftRow of left) {
    const key = joinKey(leftRow, leftKeys, "left");
    const matches = rightIndex.get(key) || [];
    if (!matches.length && (mode === "left" || mode === "full")) {
      output.push({ ...leftRow, ...Object.fromEntries(rightKeys.map((column) => [column, null])) });
      if (output.length >= MAX_RESULT_ROWS) { truncated = true; break outer; }
    }
    for (const rightRow of matches) {
      work += 1;
      if (work > MAX_WORK_ROWS) { truncated = true; break outer; }
      leftMatched.add(leftRow); rightMatched.add(rightRow);
      output.push({ ...leftRow, ...rightRow });
      if (output.length >= MAX_RESULT_ROWS) { truncated = true; break outer; }
    }
  }
  if (mode === "right" || mode === "full") {
    for (const rightRow of right) {
      if (rightMatched.has(rightRow)) continue;
      output.push({ ...Object.fromEntries(leftKeys.map((column) => [column, null])), ...rightRow });
      if (output.length >= MAX_RESULT_ROWS) { truncated = true; break; }
    }
  }
  return {
    action: "join", joinType: mode, inputRows: left.length + right.length, rowCount: output.length,
    rows: compactList(output, MAX_RESULT_ROWS).values, truncated: truncated || output.length >= MAX_RESULT_ROWS,
    method: "deterministic bounded hash join over supplied row objects; no code or external data source was used",
    limitations: "Duplicate keys produce a bounded Cartesian expansion; output is capped at 200 rows and 10000 join attempts.",
  };
}

function aggregateValue(rows, field, operation) {
  if (operation === "count") return rows.length;
  if (!rows.length) return null;
  const values = rows.map((row) => pathValue(row, field)).filter((value) => typeof value === "number" && Number.isFinite(value));
  if (operation === "first") return pathValue(rows[0], field) ?? null;
  if (operation === "last") return pathValue(rows.at(-1), field) ?? null;
  if (!values.length) return null;
  if (operation === "sum") return values.reduce((sum, value) => sum + value, 0);
  if (operation === "avg") return values.reduce((sum, value) => sum + value, 0) / values.length;
  if (operation === "min") return Math.min(...values);
  if (operation === "max") return Math.max(...values);
  invalid(`Unsupported aggregate: ${operation}.`, "GROUP2_AGGREGATE_INVALID");
}

function aggregateSpec(args) {
  const input = args.aggregates ?? args.aggregate;
  if (input === undefined) return { count: "count" };
  if (typeof input === "string") return { count: input };
  const value = object(input, "aggregates");
  const entries = Object.entries(value).slice(0, 20);
  if (!entries.length) return { count: "count" };
  return Object.fromEntries(entries.map(([field, operation]) => [safeProperty(field, "aggregate field"), enumeration(operation, `aggregate ${field}`, ["count", "sum", "avg", "min", "max", "first", "last"])]));
}

function tableGroup(args) {
  const rows = tableRows(args.rows ?? args.data ?? args.items, "rows");
  const keys = keyList(args.by ?? args.keys ?? args.groupBy, "by");
  const aggregates = aggregateSpec(args);
  const groups = new Map();
  for (const row of rows) {
    const key = stableJson(keys.map((field) => pathValue(row, field) ?? null));
    if (!groups.has(key)) groups.set(key, { key: Object.fromEntries(keys.map((field) => [field, pathValue(row, field) ?? null])), rows: [] });
    groups.get(key).rows.push(row);
  }
  const output = [...groups.values()].slice(0, MAX_RESULT_ROWS).map((group) => ({
    key: group.key,
    count: group.rows.length,
    values: Object.fromEntries(Object.entries(aggregates).map(([field, operation]) => [field, aggregateValue(group.rows, field === "count" ? keys[0] : field, operation)])),
  }));
  return {
    action: "group", rowCount: rows.length, groupCount: groups.size, groups: output,
    truncated: groups.size > MAX_RESULT_ROWS,
    method: "deterministic bounded grouping and fixed aggregates over supplied rows",
    limitations: "At most 200 groups are returned; aggregation is in memory and does not execute functions.",
  };
}

function tablePivot(args) {
  const rows = tableRows(args.rows ?? args.data ?? args.items, "rows");
  const indexKeys = keyList(args.index ?? args.by ?? args.keys, "index");
  const columnKey = safeProperty(args.column ?? args.pivot ?? args.columns ?? "type", "column");
  const valueKey = args.value === undefined ? null : safeProperty(args.value, "value");
  const operation = enumeration(args.aggregate || (valueKey ? "sum" : "count"), "aggregate", ["count", "sum", "avg", "min", "max", "first", "last"]);
  const groups = new Map();
  const columns = new Set();
  for (const row of rows) {
    const index = Object.fromEntries(indexKeys.map((field) => [field, pathValue(row, field) ?? null]));
    const key = stableJson(index);
    const column = String(pathValue(row, columnKey) ?? "null");
    safeProperty(column, "pivot column");
    columns.add(column);
    if (!groups.has(key)) groups.set(key, { index, rows: new Map() });
    const group = groups.get(key);
    if (!group.rows.has(column)) group.rows.set(column, []);
    group.rows.get(column).push(row);
  }
  const orderedColumns = [...columns].sort().slice(0, 100);
  const output = [...groups.values()].slice(0, MAX_RESULT_ROWS).map((group) => {
    const row = { ...group.index };
    for (const column of orderedColumns) {
      const values = group.rows.get(column) || [];
      row[column] = valueKey ? aggregateValue(values, valueKey, operation) : values.length;
    }
    return row;
  });
  return {
    action: "pivot", rowCount: rows.length, pivotCount: groups.size, columns: orderedColumns,
    rows: output, truncated: groups.size > MAX_RESULT_ROWS || columns.size > 100,
    method: "deterministic bounded pivot over supplied rows with fixed count/sum/avg/min/max/first/last aggregates",
    limitations: "At most 200 index rows and 100 columns are returned; no arbitrary expressions are evaluated.",
  };
}

function tableOps(args) {
  const action = enumeration(args.action, "action", ["join", "group", "pivot"]);
  if (action === "join") return tableJoin(args);
  if (action === "group") return tableGroup(args);
  return tablePivot(args);
}

function licenseText(value) {
  if (typeof value === "string") return value.slice(0, 200);
  if (Array.isArray(value)) return value.map(licenseText).filter(Boolean).join(", ").slice(0, 500);
  if (value && typeof value === "object") return Object.values(value).map(licenseText).filter(Boolean).join(", ").slice(0, 500);
  return "unknown";
}

function packageName(key) {
  const marker = "node_modules/";
  const index = key.lastIndexOf(marker);
  return index >= 0 ? key.slice(index + marker.length) : key;
}

function licenseScanner(args) {
  if (!own(args, "lockfile")) invalid("lockfile is required and must be supplied JSON, not a path.", "GROUP2_LOCKFILE_REQUIRED");
  const lockfile = parseJson(args.lockfile, "lockfile");
  if (!lockfile || typeof lockfile !== "object" || Array.isArray(lockfile)) invalid("lockfile must be a package-lock JSON object.", "GROUP2_LOCKFILE_INVALID");
  const entries = new Map();
  function add(name, value) {
    if (!name || name === "" || entries.size >= MAX_LICENSE_ENTRIES) return;
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const version = value.version === undefined ? "unknown" : text(String(value.version), "package version", { max: 100 });
    const key = `${name}@${version}`;
    if (entries.has(key)) return;
    const license = licenseText(value.license ?? value.licenses ?? value.licenseType);
    entries.set(key, { name, version, license, copyleft: /\b(?:A?GPL|LGPL|GPL|SSPL|MPL|EPL|CC-BY-SA)\b/i.test(license), unknown: license === "unknown" || !license });
  }
  if (lockfile.packages && typeof lockfile.packages === "object" && !Array.isArray(lockfile.packages)) {
    for (const [key, value] of Object.entries(lockfile.packages).slice(0, 1000)) add(packageName(key), value);
  }
  function dependencies(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    for (const [name, child] of Object.entries(value).slice(0, 1000)) {
      add(name, child);
      if (child && typeof child === "object" && !Array.isArray(child)) dependencies(child.dependencies);
    }
  }
  dependencies(lockfile.dependencies);
  const list = [...entries.values()].sort((left, right) => left.name.localeCompare(right.name) || left.version.localeCompare(right.version));
  const counts = {};
  for (const entry of list) counts[entry.license] = (counts[entry.license] || 0) + 1;
  const bounded = compactList(list, MAX_LICENSE_ENTRIES);
  return {
    action: "scan", packageCount: list.length, entries: bounded.values, truncated: bounded.truncated,
    licenses: Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right))),
    copyleftCount: list.filter((entry) => entry.copyleft).length,
    unknownCount: list.filter((entry) => entry.unknown).length,
    method: "static license-metadata extraction from a supplied npm package-lock object; no lockfile path, network, install, or lifecycle script was used",
    limitations: "Missing licenses remain unknown; this is not a CVE/advisory scan or a legal clearance and does not fetch license texts.",
  };
}

function secretScanner(args) {
  if (!own(args, "text")) invalid("text is required.", "GROUP2_SECRET_INPUT");
  const input = text(args.text, "text", { max: 1000000, allowEmpty: true });
  const redact = boolean(args.redact, "redact", true);
  const scanned = scanSecrets(input);
  const outputTruncated = scanned.redacted.length > 100000;
  const result = {
    action: "scan", findingCount: scanned.findingCount, findings: scanned.findings,
    truncated: scanned.truncated || outputTruncated,
    method: "heuristic regex and credential-context entropy scanning with redacted findings; no network or secret store was accessed",
    limitations: "Heuristics can produce false positives and false negatives; a clean scan is not proof that no secret exists.",
  };
  if (redact) result.redacted = outputTruncated ? `${scanned.redacted.slice(0, 100000)}…` : scanned.redacted;
  else result.redacted = null;
  return result;
}

export async function executeGroup2CoreTool(name, args = {}) {
  if (name === "schema.convert") return schemaConvert(args);
  if (name === "text.diff") return textDiff(args);
  if (name === "jsonpath.query") return jsonPathQuery(args);
  if (name === "table.ops") return tableOps(args);
  if (name === "license.scanner") return licenseScanner(args);
  if (name === "secret.scanner") return secretScanner(args);
  throw group2Error(`Unknown Group 2 core tool: ${name}`, "GROUP2_UNKNOWN_TOOL", 404);
}

const objectSchema = { type: "object" };
export const GROUP2_CORE_TOOL_REGISTRY = [
  {
    name: "schema.convert", category: "developer",
    description: "SchemaConvert: convert supplied data or a bounded JSON Schema to JSON Schema, TypeScript, or SQL DDL text without executing generated output.",
    inputSchema: { type: "object", properties: { schema: {}, data: {}, target: { type: "string", enum: ["jsonschema", "ts", "sql"] }, dialect: { type: "string", maxLength: 40 }, table: { type: "string", maxLength: 100 } }, anyOf: [{ required: ["schema"] }, { required: ["data"] }], required: ["target"] },
  },
  {
    name: "text.diff", category: "language",
    description: "TextDiff: bounded in-memory line diff/unified patch generation and verified patch application; no files are accessed.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["diff", "apply"] }, a: { type: "string", maxLength: 100000 }, b: { type: "string", maxLength: 100000 }, patch: { type: "string", maxLength: 200000 } }, required: ["action", "a"] },
  },
  {
    name: "jsonpath.query", category: "data",
    description: "JsonPathQuery: query supplied JSON with documented dot, bracket index/property, and wildcard subset; no scripts or recursive descent.",
    inputSchema: { type: "object", properties: { data: {}, path: { type: "string", maxLength: 500 } }, required: ["data", "path"] },
  },
  {
    name: "table.ops", category: "data",
    description: "TableOps: bounded deterministic join, group, and pivot operations over supplied row objects with fixed aggregates.",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["join", "group", "pivot"] }, rows: { type: "array", maxItems: 1000 }, left: { type: "array", maxItems: 1000 }, right: { type: "array", maxItems: 1000 }, data: { type: "array", maxItems: 1000 }, on: {}, leftOn: {}, rightOn: {}, by: {}, keys: {}, index: {}, column: {}, value: {}, aggregates: objectSchema, aggregate: {}, type: { type: "string", enum: ["inner", "left", "right", "full"] } }, required: ["action"] },
  },
  {
    name: "license.scanner", category: "developer",
    description: "LicenseScanner: extract bounded license metadata from a supplied package-lock JSON object; no path, network, install, or advisory lookup.",
    inputSchema: { type: "object", properties: { lockfile: objectSchema }, required: ["lockfile"] },
  },
  {
    name: "secret.scanner", category: "developer",
    description: "SecretScanner: heuristic regex/entropy secret findings with optional redacted output; findings never contain matched secrets.",
    inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 1000000 }, redact: { type: "boolean", default: true } }, required: ["text"] },
  },
];

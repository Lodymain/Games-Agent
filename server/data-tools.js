import { parse as parseHtml } from "node-html-parser";
import { estimateTokens } from "./token-budget.js";

const MAX_INPUT_CHARACTERS = 500000;
const MAX_OUTPUT_CHARACTERS = 500000;
const MAX_ROWS = 1000;
const MAX_DEPTH = 20;

function dataError(message, code = "DATA_INVALID_REQUEST", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function checkText(value, label = "data") {
  if (typeof value !== "string") throw dataError(`${label} must be a string.`);
  if (value.length > MAX_INPUT_CHARACTERS) throw dataError(`${label} exceeds ${MAX_INPUT_CHARACTERS} characters.`, "DATA_INPUT_TOO_LARGE", 413);
  return value;
}

function checkValue(value, depth = 0) {
  if (depth > MAX_DEPTH) throw dataError("Data nesting is too deep.", "DATA_NESTING_TOO_DEEP");
  if (value === null || ["string", "boolean"].includes(typeof value)) return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw dataError("Data numbers must be finite.");
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ROWS) throw dataError(`Data arrays are limited to ${MAX_ROWS} items.`, "DATA_TOO_MANY_ROWS", 413);
    for (const item of value) checkValue(item, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length > 500) throw dataError("Data objects are limited to 500 properties.", "DATA_TOO_MANY_PROPERTIES", 413);
    for (const [key, item] of entries) {
      if (key.length > 200) throw dataError("Data property names are too long.");
      checkValue(item, depth + 1);
    }
    return;
  }
  throw dataError("Data must contain only JSON-compatible values.");
}

function checkedJson(value) {
  checkValue(value);
  const text = JSON.stringify(value);
  if (text.length > MAX_OUTPUT_CHARACTERS) throw dataError("Serialized output is too large.", "DATA_OUTPUT_TOO_LARGE", 413);
  return text;
}

export function detectFormat(value, filename = "") {
  const extension = String(filename).toLowerCase().split(".").pop();
  if (extension === "json") return "json";
  if (extension === "jsonl" || extension === "ndjson") return "jsonl";
  if (["csv", "tsv"].includes(extension)) return "csv";
  if (["xml"].includes(extension)) return "xml";
  if (["yaml", "yml"].includes(extension)) return "yaml";
  if (["txt", "md", "markdown", "js", "ts", "py", "rs", "html", "htm"].includes(extension)) return "text";
  if (typeof value !== "string") return "json";
  const text = value.trimStart();
  if (!text) return "text";
  if (text.startsWith("{") || text.startsWith("[")) return "json";
  if (text.startsWith("<")) return "xml";
  const firstLine = text.split(/\r?\n/, 1)[0];
  if (/^(?:---|[^#\n]+:\s+)/m.test(firstLine) && !firstLine.includes(",")) return "yaml";
  if (firstLine.includes(",") || firstLine.includes("\t")) return "csv";
  return "text";
}

export function parseCsv(text, options = {}) {
  checkText(text, "CSV input");
  const delimiter = options.delimiter || (options.format === "tsv" ? "\t" : ",");
  if (delimiter.length !== 1) throw dataError("CSV delimiter must be one character.");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else field += character;
      continue;
    }
    if (character === '"' && field === "") {
      quoted = true;
      continue;
    }
    if (character === delimiter) {
      row.push(field);
      field = "";
      continue;
    }
    if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      if (row.some((entry) => entry !== "")) rows.push(row);
      row = [];
      field = "";
      continue;
    }
    field += character;
  }
  if (quoted) throw dataError("CSV contains an unterminated quoted field.");
  row.push(field);
  if (row.some((entry) => entry !== "")) rows.push(row);
  if (rows.length > MAX_ROWS + 1) throw dataError(`CSV is limited to ${MAX_ROWS} data rows.`, "DATA_TOO_MANY_ROWS", 413);
  const headers = options.headers === false ? null : rows.shift() || [];
  if (headers && new Set(headers).size !== headers.length) throw dataError("CSV headers must be unique.");
  if (headers) {
    for (const [index, entries] of rows.entries()) {
      if (entries.length > headers.length) throw dataError(`CSV data row ${index + 1} has more fields than the header.`);
    }
  }
  const records = headers
    ? rows.map((entries) => Object.fromEntries(headers.map((header, index) => [header || `column_${index + 1}`, entries[index] ?? ""])))
    : rows;
  return { rows: records, headers: headers || undefined, rowCount: rows.length };
}

function csvCell(value, delimiter = ",") {
  const text = value === null || value === undefined ? "" : typeof value === "object" ? checkedJson(value) : String(value);
  return text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function serializeCsv(value, options = {}) {
  if (!Array.isArray(value)) throw dataError("CSV output needs an array of rows or objects.");
  if (value.length > MAX_ROWS) throw dataError(`CSV output is limited to ${MAX_ROWS} rows.`, "DATA_TOO_MANY_ROWS", 413);
  const delimiter = options.delimiter || (options.format === "tsv" ? "\t" : ",");
  if (delimiter.length !== 1) throw dataError("CSV delimiter must be one character.");
  let rows;
  if (value.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry))) {
    const headers = options.headers && Array.isArray(options.headers)
      ? options.headers
      : [...new Set(value.flatMap((entry) => Object.keys(entry)))].slice(0, 100);
    rows = [headers, ...value.map((entry) => headers.map((header) => entry[header]))];
  } else {
    rows = value.map((entry) => Array.isArray(entry) ? entry : [entry]);
    if (options.headers && Array.isArray(options.headers)) rows.unshift(options.headers);
  }
  const text = rows.map((row) => row.map((cell) => csvCell(cell, delimiter)).join(delimiter)).join("\n");
  if (text.length > MAX_OUTPUT_CHARACTERS) throw dataError("CSV output is too large.", "DATA_OUTPUT_TOO_LARGE", 413);
  return text;
}

function yamlScalar(text) {
  const value = text.trim();
  if (!value) return "";
  if (value === "null" || value === "~") return null;
  if (/^(?:true|false)$/i.test(value)) return value.toLowerCase() === "true";
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) return Number(value);
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value); } catch { throw dataError("YAML contains an invalid double-quoted scalar."); }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (value.startsWith("[") || value.startsWith("{")) {
    try { return JSON.parse(value); } catch { throw dataError("YAML inline collections must use JSON-compatible syntax."); }
  }
  if (/^[|>]/.test(value) || /[&*!?]/.test(value[0])) throw dataError("YAML anchors, tags, and block scalars are not supported by the dependency-free parser.", "YAML_UNSUPPORTED");
  return value;
}

function splitYamlPair(content) {
  let quote = null;
  let escaped = false;
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\" && quote === '"') escaped = true;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === ":" && (index + 1 === content.length || /\s/.test(content[index + 1]))) {
      return [content, content.slice(0, index).trim(), content.slice(index + 1).trimStart()];
    }
  }
  return null;
}

function yamlKey(raw, line) {
  let key = raw.trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    try {
      key = key.startsWith('"') ? JSON.parse(key) : key.slice(1, -1).replaceAll("''", "'");
    } catch {
      throw dataError(`Invalid quoted YAML key on line ${line}.`, "YAML_UNSUPPORTED");
    }
  }
  if (!key) throw dataError(`Invalid YAML key on line ${line}.`);
  return key;
}

export function parseYaml(text) {
  checkText(text, "YAML input");
  const lines = text.replace(/\r/g, "").split("\n").map((raw, index) => ({ raw, index: index + 1 })).filter(({ raw }) => {
    const trimmed = raw.trim();
    return trimmed && !trimmed.startsWith("#") && trimmed !== "---" && trimmed !== "...";
  });
  if (!lines.length) return null;
  if (lines.some(({ raw }) => raw.includes("\t") || (raw.match(/^ */)[0].length % 2 !== 0))) throw dataError("YAML indentation must use consistent spaces.", "YAML_UNSUPPORTED");

  function parseBlock(start, indent) {
    if (start >= lines.length) return [null, start];
    const isList = lines[start].raw.slice(indent).startsWith("-") && (lines[start].raw[indent + 1] === " " || lines[start].raw[indent + 1] === undefined);
    const container = isList ? [] : {};
    let index = start;
    while (index < lines.length) {
      const line = lines[index];
      const currentIndent = line.raw.match(/^ */)[0].length;
      if (currentIndent < indent) break;
      if (currentIndent > indent) throw dataError(`Unexpected YAML indentation on line ${line.index}.`, "YAML_UNSUPPORTED");
      const content = line.raw.slice(indent);
      if (isList) {
        if (!content.startsWith("-") || (content.length > 1 && content[1] !== " ")) break;
        const rest = content.slice(1).trimStart();
        if (!rest) {
          if (index + 1 < lines.length && lines[index + 1].raw.match(/^ */)[0].length > indent) {
            const [value, next] = parseBlock(index + 1, lines[index + 1].raw.match(/^ */)[0].length);
            container.push(value);
            index = next;
          } else {
            container.push(null);
            index += 1;
          }
          continue;
        }
        const pair = splitYamlPair(rest);
        if (pair) {
          const item = {};
          const key = yamlKey(pair[1], line.index);
          if (!key) throw dataError(`Invalid YAML key on line ${line.index}.`);
          if (pair[2]) item[key] = yamlScalar(pair[2]);
          else if (index + 1 < lines.length && lines[index + 1].raw.match(/^ */)[0].length > indent + 2) {
            const [value, next] = parseBlock(index + 1, lines[index + 1].raw.match(/^ */)[0].length);
            item[key] = value;
            index = next;
          } else item[key] = null;
          index += 1;
          if (index < lines.length && lines[index].raw.match(/^ */)[0].length > indent) {
            const childIndent = lines[index].raw.match(/^ */)[0].length;
            const [extra, next] = parseBlock(index, childIndent);
            if (!extra || Array.isArray(extra) || typeof extra !== "object") throw dataError("YAML list map items must be objects.", "YAML_UNSUPPORTED");
            Object.assign(item, extra);
            index = next;
          }
          container.push(item);
          continue;
        }
        container.push(yamlScalar(rest));
        index += 1;
        continue;
      }
      if (content.startsWith("-")) break;
      const pair = splitYamlPair(content);
      if (!pair) throw dataError(`Expected a YAML key on line ${line.index}.`, "YAML_UNSUPPORTED");
      const key = yamlKey(pair[1], line.index);
      if (pair[2]) {
        container[key] = yamlScalar(pair[2]);
        index += 1;
      } else if (index + 1 < lines.length && lines[index + 1].raw.match(/^ */)[0].length > indent) {
        const [value, next] = parseBlock(index + 1, lines[index + 1].raw.match(/^ */)[0].length);
        container[key] = value;
        index = next;
      } else {
        container[key] = null;
        index += 1;
      }
    }
    return [container, index];
  }

  const indent = lines[0].raw.match(/^ */)[0].length;
  const [value, next] = parseBlock(0, indent);
  if (next !== lines.length) throw dataError(`Could not parse YAML near line ${lines[next].index}.`, "YAML_UNSUPPORTED");
  checkValue(value);
  return value;
}

function yamlScalarText(value) {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const text = String(value);
  if (!text || /[:#\[\]{},&*!|>'"%@`\n\r]/.test(text) || /^\s|\s$/.test(text) || /^(?:null|true|false|~|-?\d+(?:\.\d+)?)$/i.test(text)) return JSON.stringify(text);
  return text;
}

function yamlKeyText(value) {
  const key = String(value);
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) && !/^(?:null|true|false|~)$/i.test(key) ? key : JSON.stringify(key);
}

function yamlLines(value, indent = 0) {
  const prefix = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return [`${prefix}[]`];
    return value.flatMap((item) => {
      if (item && typeof item === "object") {
        const lines = yamlLines(item, indent + 2);
        return [`${prefix}-`, ...lines];
      }
      return [`${prefix}- ${yamlScalarText(item)}`];
    });
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) return [`${prefix}{}`];
    return entries.flatMap(([key, item]) => {
      const serializedKey = yamlKeyText(key);
      if (item && typeof item === "object") return [`${prefix}${serializedKey}:`, ...yamlLines(item, indent + 2)];
      return [`${prefix}${serializedKey}: ${yamlScalarText(item)}`];
    });
  }
  return [`${prefix}${yamlScalarText(value)}`];
}

export function serializeYaml(value) {
  checkValue(value);
  const text = `${yamlLines(value).join("\n")}\n`;
  if (text.length > MAX_OUTPUT_CHARACTERS) throw dataError("YAML output is too large.", "DATA_OUTPUT_TOO_LARGE", 413);
  return text;
}

function xmlElementValue(element) {
  const children = element.childNodes.filter((node) => node.nodeType === 1);
  const text = element.childNodes.filter((node) => node.nodeType === 3).map((node) => node.textContent || "").join("").trim();
  const attributes = { ...element.attributes };
  if (!children.length) {
    if (!Object.keys(attributes).length) return text || null;
    return { ...Object.fromEntries(Object.entries(attributes).map(([key, value]) => [`@${key}`, value])), ...(text ? { "#text": text } : {}) };
  }
  const result = { ...Object.fromEntries(Object.entries(attributes).map(([key, value]) => [`@${key}`, value])) };
  if (text) result["#text"] = text;
  for (const child of children) {
    const key = child.rawTagName || child.tagName;
    const value = xmlElementValue(child);
    if (Object.hasOwn(result, key)) result[key] = Array.isArray(result[key]) ? [...result[key], value] : [result[key], value];
    else result[key] = value;
  }
  return result;
}

export function parseXml(text) {
  checkText(text, "XML input");
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw dataError("XML doctypes and entities are not allowed.", "XML_UNSAFE");
  let document;
  try { document = parseHtml(text); } catch { throw dataError("XML could not be parsed.", "XML_PARSE_FAILED"); }
  const roots = document.childNodes.filter((node) => node.nodeType === 1);
  if (roots.length !== 1) throw dataError("XML needs exactly one root element.", "XML_PARSE_FAILED");
  const root = roots[0];
  const value = { [root.rawTagName || root.tagName]: xmlElementValue(root) };
  checkValue(value);
  return value;
}

function xmlName(value) {
  const name = String(value);
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name)) throw dataError(`Invalid XML element name: ${name.slice(0, 80)}.`);
  return name;
}

function xmlEscape(value, attribute = false) {
  let text = String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  if (attribute) text = text.replaceAll('"', "&quot;").replaceAll("'", "&apos;");
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
}

function xmlNode(name, value) {
  const tag = xmlName(name);
  if (Array.isArray(value)) return value.map((item) => xmlNode(tag, item)).join("");
  if (value === null || value === undefined) return `<${tag}/>`;
  if (typeof value !== "object") return `<${tag}>${xmlEscape(value)}</${tag}>`;
  const attributes = Object.entries(value).filter(([key]) => key.startsWith("@")).map(([key, item]) => ` ${xmlName(key.slice(1))}="${xmlEscape(item, true)}"`).join("");
  const children = Object.entries(value).filter(([key]) => !key.startsWith("@") && key !== "#text");
  const text = value["#text"] === undefined ? "" : xmlEscape(value["#text"]);
  if (!children.length) return `<${tag}${attributes}>${text}</${tag}>`;
  return `<${tag}${attributes}>${text}${children.map(([key, item]) => xmlNode(key, item)).join("")}</${tag}>`;
}

export function serializeXml(value) {
  checkValue(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw dataError("XML output needs an object with one root key.");
  const entries = Object.entries(value);
  const text = entries.length === 1 ? xmlNode(entries[0][0], entries[0][1]) : `<root>${entries.map(([key, item]) => xmlNode(key, item)).join("")}</root>`;
  if (text.length > MAX_OUTPUT_CHARACTERS) throw dataError("XML output is too large.", "DATA_OUTPUT_TOO_LARGE", 413);
  return text;
}

function parseJsonLines(text) {
  checkText(text, "JSONL input");
  const lines = text.split(/\r\n|\r|\n/).filter((line) => line.trim());
  if (lines.length > MAX_ROWS) throw dataError(`JSONL is limited to ${MAX_ROWS} rows.`, "DATA_TOO_MANY_ROWS", 413);
  return lines.map((line, index) => {
    try {
      const value = JSON.parse(line);
      checkValue(value);
      return value;
    } catch (error) {
      if (error.code) throw error;
      throw dataError(`Invalid JSONL input on line ${index + 1}.`, "JSONL_PARSE_FAILED");
    }
  });
}

function serializeJsonLines(value) {
  if (!Array.isArray(value)) throw dataError("JSONL output needs an array of records.");
  if (value.length > MAX_ROWS) throw dataError(`JSONL output is limited to ${MAX_ROWS} rows.`, "DATA_TOO_MANY_ROWS", 413);
  const text = value.map((item) => checkedJson(item)).join("\n");
  if (text.length > MAX_OUTPUT_CHARACTERS) throw dataError("JSONL output is too large.", "DATA_OUTPUT_TOO_LARGE", 413);
  return text ? `${text}\n` : "";
}

export function parseData(text, format) {
  checkText(text, "Data input");
  const normalized = String(format || "").toLowerCase();
  if (normalized === "jsonl" || normalized === "ndjson") return parseJsonLines(text);
  if (normalized === "json") {
    try {
      const value = JSON.parse(text);
      checkValue(value);
      return value;
    } catch (error) {
      if (error.code) throw error;
      throw dataError("Invalid JSON input.", "JSON_PARSE_FAILED");
    }
  }
  if (normalized === "csv" || normalized === "tsv") return parseCsv(text, { format: normalized }).rows;
  if (normalized === "yaml" || normalized === "yml") return parseYaml(text);
  if (normalized === "xml") return parseXml(text);
  if (normalized === "text" || normalized === "txt" || normalized === "md") return text;
  throw dataError(`Unsupported input format: ${format}.`);
}

export function serializeData(value, format) {
  const normalized = String(format || "").toLowerCase();
  if (normalized === "jsonl" || normalized === "ndjson") return serializeJsonLines(value);
  if (normalized === "json") return checkedJson(value);
  if (normalized === "csv" || normalized === "tsv") return serializeCsv(value, { format: normalized });
  if (normalized === "yaml" || normalized === "yml") return serializeYaml(value);
  if (normalized === "xml") return serializeXml(value);
  if (normalized === "text" || normalized === "txt" || normalized === "md") {
    if (typeof value !== "string") throw dataError("Text output needs a string value.");
    if (value.length > MAX_OUTPUT_CHARACTERS) throw dataError("Text output is too large.", "DATA_OUTPUT_TOO_LARGE", 413);
    return value;
  }
  throw dataError(`Unsupported output format: ${format}.`);
}

function rowCount(value) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) if (Array.isArray(item)) return item.length;
  }
  return undefined;
}

export function forgeData(args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw dataError("arguments must be an object.");
  if (!Object.hasOwn(args, "data")) throw dataError("data is required.");
  const input = args.data;
  const from = args.from || detectFormat(input, args.filename);
  let value;
  if (typeof input === "string" && !["json-object"].includes(from)) value = parseData(input, from);
  else {
    value = input;
    checkValue(value);
  }
  const to = args.to || "json";
  const text = serializeData(value, to);
  const result = {
    format: to,
    ...(to === "json" || to === "jsonl" || to === "ndjson" ? { value } : {}),
    ...(to !== "json" || args.includeText === true ? { text } : {}),
    ...(rowCount(value) !== undefined ? { rowCount: rowCount(value) } : {}),
    metrics: {
      inputTokens: estimateTokens(typeof input === "string" ? input : checkedJson(input)),
      outputTokens: estimateTokens(text),
      note: "Character-based estimates, not provider billing.",
    },
  };
  return result;
}

export async function executeDataTool(name, args = {}) {
  if (name === "data.forge") return forgeData(args);
  if (name === "data.detect") {
    if (!Object.hasOwn(args, "data")) throw dataError("data is required.");
    if (typeof args.data === "string") checkText(args.data);
    const format = detectFormat(args.data, args.filename);
    const mimeType = format === "json" ? "application/json"
      : format === "jsonl" ? "application/x-ndjson"
        : format === "csv" ? "text/csv"
          : format === "xml" ? "application/xml"
            : format === "yaml" ? "application/yaml"
              : "text/plain";
    return { format, mimeType };
  }
  throw dataError(`Unknown data tool: ${name}`, "DATA_UNKNOWN_TOOL", 404);
}

export const DATA_TOOL_REGISTRY = [
  {
    name: "data.forge",
    category: "data",
    description: "DataForge: convert dependency-free JSON, JSONL, CSV, XML, a YAML subset, and text between formats with bounded output.",
    inputSchema: {
      type: "object",
      properties: {
        data: {},
        from: { type: "string", enum: ["json", "jsonl", "ndjson", "csv", "tsv", "xml", "yaml", "yml", "text"] },
        to: { type: "string", enum: ["json", "jsonl", "ndjson", "csv", "tsv", "xml", "yaml", "yml", "text"] },
        filename: { type: "string", maxLength: 200 },
        includeText: { type: "boolean", description: "Also return serialized JSON text. Default: false." },
      },
      required: ["data"],
    },
  },
  {
    name: "data.detect",
    category: "data",
    description: "Detect the format of supplied content or a logical filename without reading a file.",
    inputSchema: { type: "object", properties: { data: {}, filename: { type: "string" } }, required: ["data"] },
  },
];

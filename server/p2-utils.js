import { createHash } from "node:crypto";

export function p2Error(message, code = "P2_INVALID_REQUEST", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

export function requireObject(value, label = "arguments") {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw p2Error(`${label} must be an object.`);
  return value;
}

export function requireText(value, label, { max = 100000, allowEmpty = false } = {}) {
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) throw p2Error(`${label} must be a non-empty string.`);
  if (value.length > max) throw p2Error(`${label} exceeds ${max} characters.`, "P2_INPUT_TOO_LARGE", 413);
  return value;
}

export function requireArray(value, label, { min = 1, max = 1000 } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw p2Error(`${label} must contain ${min}–${max} items.`);
  return value;
}

export function requireNumber(value, label, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (value === null || value === "" || typeof value === "boolean" || typeof value === "object" || (typeof value === "string" && !value.trim())) {
    throw p2Error(`${label} must be a finite number.`);
  }
  const resolved = Number(value);
  if (!Number.isFinite(resolved) || (integer && !Number.isSafeInteger(resolved)) || resolved < min || resolved > max) {
    throw p2Error(`${label} is outside the allowed range.`);
  }
  return resolved;
}

export function requireEnum(value, label, choices) {
  if (!choices.includes(value)) throw p2Error(`${label} must be one of: ${choices.join(", ")}.`);
  return value;
}

export function requireBoolean(value, label, fallback = false) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw p2Error(`${label} must be a boolean.`);
  return value;
}

export function requireStringArray(value, label, { min = 1, max = 100 } = {}) {
  return requireArray(value, label, { min, max }).map((item, index) =>
    requireText(item, `${label}[${index}]`, { max: 10000 }));
}

export function assertSafeKeys(value, label = "value") {
  if (!value || typeof value !== "object") return value;
  for (const [key, child] of Object.entries(value)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) {
      throw p2Error(`${label} contains a forbidden property: ${key}.`, "P2_UNSAFE_KEY");
    }
    assertSafeKeys(child, `${label}.${key}`);
  }
  return value;
}

export function rounded(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function canonicalize(value, depth = 0, seen = new Set()) {
  if (depth > 20) throw p2Error("JSON nesting is too deep.", "P2_NESTING_TOO_DEEP");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw p2Error("JSON numbers must be finite.");
    return value;
  }
  if (typeof value !== "object") throw p2Error("Value must be JSON-compatible.");
  if (seen.has(value)) throw p2Error("JSON values must not contain cycles.", "P2_CYCLIC_VALUE");
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    if (value.length > 5000) throw p2Error("JSON arrays are too large.", "P2_INPUT_TOO_LARGE", 413);
    result = value.map((item) => canonicalize(item, depth + 1, seen));
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw p2Error("Only plain JSON objects are supported.");
    const entries = Object.entries(value);
    if (entries.length > 1000) throw p2Error("JSON objects are too large.", "P2_INPUT_TOO_LARGE", 413);
    result = Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonicalize(item, depth + 1, seen)]));
  }
  seen.delete(value);
  return result;
}

export function stableJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function sha256(value) {
  return createHash("sha256").update(typeof value === "string" ? value : stableJson(value)).digest("hex");
}

export function decodeBase64(value, label, maxBytes = 4 * 1024 * 1024) {
  if (typeof value !== "string" || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw p2Error(`${label} must be valid base64.`);
  const buffer = Buffer.from(value, "base64");
  if (buffer.length > maxBytes) throw p2Error(`${label} exceeds ${maxBytes} bytes.`, "P2_INPUT_TOO_LARGE", 413);
  return buffer;
}

export function compactList(values, maximum = 100) {
  return { values: values.slice(0, maximum), truncated: values.length > maximum, total: values.length };
}

export function normalizeId(value, label = "id") {
  return requireText(value, label, { max: 100 }).replace(/[^A-Za-z0-9_.-]/g, "_");
}

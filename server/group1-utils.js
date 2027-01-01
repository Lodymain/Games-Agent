import {
  assertSafeKeys,
  canonicalize,
  p2Error,
  requireText,
} from "./p2-utils.js";

export const GROUP1_MAX_BINARY_BYTES = 8 * 1024 * 1024;

/** Decode strict base64 without allocating before the input limit is checked. */
export function binaryBase64(value, label, maxBytes = GROUP1_MAX_BINARY_BYTES) {
  if (typeof value !== "string") throw p2Error(`${label} must be a base64 string.`);
  if (value.length > Math.ceil(maxBytes / 3) * 4 + 4) {
    throw p2Error(`${label} exceeds ${maxBytes} bytes.`, "P2_INPUT_TOO_LARGE", 413);
  }
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw p2Error(`${label} must be valid base64.`);
  }
  const buffer = Buffer.from(value, "base64");
  if (buffer.length > maxBytes) throw p2Error(`${label} exceeds ${maxBytes} bytes.`, "P2_INPUT_TOO_LARGE", 413);
  return buffer;
}

/** Parse caller-supplied JSON without executing it or accepting prototype keys. */
export function parseJsonValue(value, label, { max = 500000 } = {}) {
  let parsed = value;
  if (typeof value === "string") {
    requireText(value, label, { max, allowEmpty: true });
    try { parsed = JSON.parse(value); } catch {
      throw p2Error(`${label} must contain valid JSON.`, "P2_JSON_PARSE_FAILED");
    }
  }
  return assertSafeKeys(canonicalize(parsed), label);
}

export function jsonObject(value, label) {
  const parsed = parseJsonValue(value, label);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw p2Error(`${label} must be a JSON object.`);
  }
  return parsed;
}

export function boundedString(value, label, max, allowEmpty = false) {
  return requireText(value, label, { max, allowEmpty });
}

export function finiteInteger(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === null || value === "" || typeof value === "boolean" || typeof value === "object") {
    throw p2Error(`${label} must be an integer from ${min} to ${max}.`);
  }
  const resolved = Number(value);
  if (!Number.isSafeInteger(resolved) || resolved < min || resolved > max) {
    throw p2Error(`${label} is outside the allowed range.`, resolved > max ? "P2_INPUT_TOO_LARGE" : "P2_INVALID_REQUEST", resolved > max ? 413 : 400);
  }
  return resolved;
}

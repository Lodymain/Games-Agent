import { createHash } from "node:crypto";
import {
  assertSafeKeys,
  canonicalize,
  p2Error,
  requireArray,
  requireBoolean,
  requireEnum,
  requireNumber,
  requireObject,
  requireText,
  stableJson,
} from "./p2-utils.js";
import { estimateTokens } from "./token-budget.js";

export const GROUP2_LIMITS = Object.freeze({
  maxInputCharacters: 1000000,
  maxOutputCharacters: 100000,
  maxTextCharacters: 100000,
  maxRows: 1000,
  maxItems: 200,
  maxDepth: 20,
  maxArtifactBytes: 1024 * 1024,
});

export function group2Error(message, code = "GROUP2_INVALID_REQUEST", statusCode = 400) {
  return p2Error(message, code, statusCode);
}

export function object(value, label = "value") {
  return assertSafeKeys(canonicalize(requireObject(value, label)), label);
}

/** Parse or canonicalize any bounded JSON value, including arrays and scalars. */
export function jsonValue(value, label = "value", maximum = 500000) {
  let parsed = value;
  if (typeof value === "string") {
    requireText(value, label, { max: maximum, allowEmpty: true });
    try { parsed = JSON.parse(value); } catch {
      throw group2Error(`${label} must contain valid JSON.`, "GROUP2_JSON_INVALID");
    }
  }
  if (parsed === undefined || typeof parsed === "function" || typeof parsed === "symbol" || typeof parsed === "bigint") {
    throw group2Error(`${label} must contain a JSON value.`, "GROUP2_JSON_INVALID");
  }
  let result;
  try { result = assertSafeKeys(canonicalize(parsed), label); } catch (error) {
    if (error.code) throw error;
    throw group2Error(`${label} must contain JSON-compatible values.`, "GROUP2_JSON_INVALID");
  }
  if (JSON.stringify(result).length > maximum) {
    throw group2Error(`${label} exceeds ${maximum} JSON characters.`, "GROUP2_INPUT_TOO_LARGE", 413);
  }
  return result;
}

export function text(value, label = "text", { max = GROUP2_LIMITS.maxTextCharacters, allowEmpty = true } = {}) {
  return requireText(value, label, { max, allowEmpty });
}

export function array(value, label = "value", { min = 0, max = GROUP2_LIMITS.maxItems } = {}) {
  return requireArray(value, label, { min, max });
}

export function integer(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback } = {}) {
  if (value === undefined && fallback !== undefined) return fallback;
  return requireNumber(value, label, { min, max, integer: true });
}

export function boolean(value, label, fallback = false) {
  return requireBoolean(value, label, fallback);
}

export function enumeration(value, label, choices, fallback) {
  return requireEnum(value === undefined ? fallback : value, label, choices);
}

export function identifier(value, label = "id", { max = 100, pattern = /^[A-Za-z0-9_.-]+$/ } = {}) {
  const input = text(value, label, { max, allowEmpty: false });
  if (!pattern.test(input)) throw group2Error(`${label} contains unsupported characters.`, "GROUP2_INVALID_IDENTIFIER");
  return input;
}

export function hash(value) {
  const content = Buffer.isBuffer(value) || value instanceof Uint8Array
    ? value
    : typeof value === "string" ? value : stableJson(value);
  return createHash("sha256").update(content).digest("hex");
}

export function tokens(value) {
  return estimateTokens(typeof value === "string" ? value : stableJson(value));
}

export function clipText(value, maximum = 500) {
  const input = String(value ?? "");
  return input.length <= maximum ? input : `${input.slice(0, maximum)}…`;
}

export function compact(value, maximum = 10000) {
  let serialized;
  try { serialized = JSON.stringify(value); } catch { return { truncated: true, preview: "[unserializable]" }; }
  if (serialized === undefined) return null;
  if (serialized.length <= maximum) {
    try { return JSON.parse(serialized); } catch { return serialized; }
  }
  return { truncated: true, preview: serialized.slice(0, maximum), originalCharacters: serialized.length };
}

export function pathRisk(value) {
  const input = String(value ?? "");
  const segments = input.split(/[\\/]/).filter((segment) => segment && segment !== ".");
  const sensitive = segments.some((segment) => {
    const lower = segment.toLocaleLowerCase();
    return segment.startsWith(".")
      || /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials?|secrets?)(?:\.|$)/i.test(segment)
      || /\.(?:pem|key|p12|pfx)$/i.test(segment)
      || /^(?:\.env|\.git|\.ssh|\.aws|\.npmrc|\.pnpmrc|\.netrc)$/i.test(segment)
      || lower === ".env" || lower === ".git";
  });
  return {
    path: clipText(input, 300),
    traversal: input.includes("\0") || input.split(/[\\/]/).includes(".."),
    absolute: input.startsWith("/") || input.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(input),
    sensitive,
  };
}

/** Lexical check only. Filesystem access must still use resolveWorkspacePath/readWorkspaceFile. */
export function safeRelativePath(value, label = "path", { allowDot = false } = {}) {
  const input = text(value, label, { max: 4096, allowEmpty: false });
  if (input.includes("\0")) throw group2Error(`${label} contains a null byte.`, "GROUP2_PATH_INVALID");
  const risk = pathRisk(input);
  if (risk.traversal) throw group2Error(`${label} contains traversal segments.`, "GROUP2_PATH_TRAVERSAL", 403);
  if (risk.absolute) throw group2Error(`${label} must be workspace-relative.`, "GROUP2_PATH_ESCAPE", 403);
  if (risk.sensitive) throw group2Error(`${label} is a sensitive path.`, "GROUP2_SENSITIVE_PATH", 403);
  const normalized = input.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!allowDot && normalized === ".") throw group2Error(`${label} must name a file.`, "GROUP2_PATH_INVALID");
  return normalized;
}

const SECRET_PATTERNS = [
  {
    id: "private-key",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g,
  },
  { id: "private-key-header", pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g },
  { id: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { id: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { id: "jwt", pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g },
];

const CREDENTIAL_PATTERN = /(["']?)\b(password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b(["']?)(\s*[:=]\s*)(?:(["'])([^"'\r\n]{4,})\5|([^\s,;"'}]{4,}))/gi;

function entropy(value) {
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) || 0) + 1);
  let result = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    result -= probability * Math.log2(probability);
  }
  return result;
}

function lineColumn(input, index) {
  const before = input.slice(0, Math.max(0, index));
  const lines = before.split(/\r\n|\r|\n/);
  return { line: lines.length, column: lines.at(-1).length + 1 };
}

function addFinding(findings, rule, path, input, index, extra = {}) {
  findings.totalFindings = (findings.totalFindings || 0) + 1;
  if (findings.length >= (findings.findingLimit ?? 100)) return;
  findings.push({ rule, path, ...lineColumn(input, index), ...extra });
}

/**
 * Scan strings recursively and return a redacted copy. Findings never contain
 * the matched secret. This is heuristic scanning, not a guarantee of absence.
 */
export function scanSecrets(value, { maximumFindings = 100 } = {}) {
  const findings = [];
  const findingLimit = Math.max(0, Math.min(100, Math.floor(maximumFindings)));
  findings.findingLimit = findingLimit;
  function scanString(input, path = "$") {
    if (typeof input !== "string" || !input) return input;
    let redacted = input;
    const replace = (rule, pattern, replacement) => {
      pattern.lastIndex = 0;
      redacted = redacted.replace(pattern, (match, ...args) => {
        const index = args.at(-2);
        addFinding(findings, rule, path, input, index);
        return typeof replacement === "function" ? replacement(match, ...args) : replacement;
      });
    };
    for (const { id, pattern } of SECRET_PATTERNS) replace(id, pattern, `[REDACTED:${id}]`);
    CREDENTIAL_PATTERN.lastIndex = 0;
    redacted = redacted.replace(CREDENTIAL_PATTERN, (match, keyOpen, key, keyClose, separator, quote, quotedSecret, unquotedSecret, offset) => {
      addFinding(findings, "credential-assignment", path, input, offset);
      const delimiter = quote || "";
      return `${keyOpen}${key}${keyClose}${separator}${delimiter}[REDACTED:credential]${delimiter}`;
    });
    // High-entropy candidates are only considered near credential-related
    // words. The marker intentionally excludes any part of the candidate.
    if (/secret|token|password|api[_-]?key|credential/i.test(input)) {
      const candidates = input.match(/\b[A-Za-z0-9_+/=-]{24,}\b/g) || [];
      for (const candidate of candidates.slice(0, 100)) {
        if (findings.length >= findingLimit) break;
        if (redacted.includes(candidate)) continue;
        const classes = [/[a-z]/.test(candidate), /[A-Z]/.test(candidate), /\d/.test(candidate), /[^A-Za-z0-9]/.test(candidate)].filter(Boolean).length;
        const score = entropy(candidate);
        if (classes >= 2 && score >= 3.5) {
          const index = input.indexOf(candidate);
          addFinding(findings, "high-entropy", path, input, index, { entropy: Number(score.toFixed(3)) });
          redacted = redacted.replaceAll(candidate, "[REDACTED:high-entropy]");
        }
      }
    }
    return redacted;
  }
  function visit(item, path, depth) {
    if (depth > GROUP2_LIMITS.maxDepth) throw group2Error("Secret scan nesting is too deep.", "GROUP2_NESTING_TOO_DEEP");
    if (typeof item === "string") return scanString(item, path);
    if (Array.isArray(item)) return item.map((entry, index) => visit(entry, `${path}[${index}]`, depth + 1));
    if (item && typeof item === "object") {
      const result = {};
      for (const [key, entry] of Object.entries(item)) result[key] = visit(entry, `${path}.${key}`, depth + 1);
      return result;
    }
    return item;
  }
  const redacted = visit(value, "$", 0);
  const total = findings.totalFindings || 0;
  return {
    redacted,
    findings: findings.slice(0, findingLimit),
    findingCount: total,
    truncated: total > findings.length,
  };
}

export function redactedSummary(value, maximum = 2000) {
  const scanned = scanSecrets(value);
  return { value: compact(scanned.redacted, maximum), findings: scanned.findings, findingCount: scanned.findingCount };
}

export function assertGroup2Input(args) {
  const input = object(args, "arguments");
  if (JSON.stringify(input).length > GROUP2_LIMITS.maxInputCharacters) {
    throw group2Error("Group 2 arguments exceed 1000000 JSON characters.", "GROUP2_INPUT_TOO_LARGE", 413);
  }
  return input;
}

export function assertGroup2Output(result) {
  const output = canonicalize(result);
  if (JSON.stringify(output).length > GROUP2_LIMITS.maxOutputCharacters) {
    throw group2Error("Group 2 result exceeds 100000 JSON characters; request a smaller result or a handle.", "GROUP2_OUTPUT_TOO_LARGE", 413);
  }
  return output;
}

/** New write-capable tools are also subject to the existing HUB allowlist. */
export const GROUP2_SIDE_EFFECT_TOOLS = new Set([
  "config.files",
  "backup.physical",
  "result.handles",
  "savings.report",
]);

function physicalWriteRequested(args) {
  if (args?.dryRun === true) return false;
  if (args?.dryRun === false) return true;
  // Omission is a dry-run for the new physical-write tools. An explicit
  // confirmation opts into a write; hub.run confirmation is supplied separately
  // through the executor context and does not change this lexical classification.
  return args?.confirm === true || args?.confirmed === true;
}

export function group2HasSideEffects(name, args = {}) {
  if (!GROUP2_SIDE_EFFECT_TOOLS.has(name)) return false;
  if (name === "config.files") return args?.action === "write" && physicalWriteRequested(args);
  if (name === "backup.physical") return (args?.action || "create") === "create" && physicalWriteRequested(args);
  if (name === "result.handles" || name === "savings.report") return args?.persist === true && physicalWriteRequested(args);
  return false;
}

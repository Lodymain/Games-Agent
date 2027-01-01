import {
  assertSafeKeys,
  canonicalize,
  compactList,
  p2Error,
  requireArray,
  requireBoolean,
  requireEnum,
  requireNumber,
  requireObject,
  requireText,
  rounded,
} from "./p2-utils.js";

function jsonObject(value, label) {
  let parsed = value;
  if (typeof value === "string") {
    requireText(value, label, { max: 500000 });
    try { parsed = JSON.parse(value); } catch { throw p2Error(`${label} must contain valid JSON.`, "P2_JSON_PARSE_FAILED"); }
  }
  return assertSafeKeys(canonicalize(requireObject(parsed, label)), label);
}

function object(value, label) {
  return assertSafeKeys(canonicalize(requireObject(value, label)), label);
}

function color(value, label) {
  let hex;
  let rgb;
  if (typeof value === "string") {
    const match = value.match(/^#?([0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (!match) throw p2Error(`${label} must be a hex RGB/RGBA color.`);
    hex = match[1].toUpperCase();
    rgb = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  } else {
    requireArray(value, label, { min: 3, max: 4 });
    rgb = value.map((channel, index) => requireNumber(channel, `${label}[${index}]`, { min: 0, max: 255, integer: true }));
    hex = rgb.slice(0, 3).map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase();
    if (value.length === 4) hex += rgb[3].toString(16).padStart(2, "0").toUpperCase();
  }
  const linear = rgb.slice(0, 3).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  const luminance = linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  return { hex: `#${hex}`, rgb, luminance };
}

function contrastRatio(first, second) {
  const lighter = Math.max(first.luminance, second.luminance);
  const darker = Math.min(first.luminance, second.luminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function colorLab(args) {
  const input = args.colors === undefined ? [args.color] : args.colors;
  const colors = requireArray(input, "colors", { min: 1, max: 64 }).map((value, index) => color(value, `colors[${index}]`));
  const background = color(args.background === undefined ? "#ffffff" : args.background, "background");
  const targetRatio = requireNumber(args.targetRatio === undefined ? 4.5 : args.targetRatio, "targetRatio", { min: 1, max: 21 });
  const unique = new Map();
  for (const item of colors) if (!unique.has(item.hex)) unique.set(item.hex, item);
  const palette = [...unique.values()];
  const pairs = [];
  for (let left = 0; left < palette.length; left += 1) {
    for (let right = left + 1; right < palette.length; right += 1) {
      const ratio = contrastRatio(palette[left], palette[right]);
      pairs.push({
        foreground: palette[left].hex,
        background: palette[right].hex,
        ratio: rounded(ratio, 2),
        aa: ratio >= 4.5,
        aaa: ratio >= 7,
        largeText: ratio >= 3,
        meetsTarget: ratio >= targetRatio,
      });
    }
  }
  for (const item of palette) {
    const ratio = contrastRatio(item, background);
    if (!pairs.some((pair) => pair.foreground === item.hex && pair.background === background.hex)) {
      pairs.push({ foreground: item.hex, background: background.hex, ratio: rounded(ratio, 2), aa: ratio >= 4.5, aaa: ratio >= 7, largeText: ratio >= 3, meetsTarget: ratio >= targetRatio });
    }
  }
  pairs.sort((left, right) => right.ratio - left.ratio || left.foreground.localeCompare(right.foreground) || left.background.localeCompare(right.background));
  const bounded = compactList(pairs, 100);
  return {
    palette: palette.map((item) => ({ hex: item.hex, rgb: item.rgb, luminance: rounded(item.luminance, 5) })),
    background: background.hex,
    targetRatio,
    pairCount: pairs.length,
    pairs: bounded.values,
    truncated: bounded.truncated,
    bestPair: pairs[0] || null,
    method: "deterministic sRGB luminance and WCAG contrast calculation; alpha is reported but not composited",
  };
}

function flatten(value, prefix = "", output = []) {
  if (output.length >= 500) return output;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) flatten(child, prefix ? `${prefix}.${key}` : key, output);
  } else output.push({ path: prefix || "$", value });
  return output;
}

function mergeValues(base, override) {
  if (!base || !override || typeof base !== "object" || typeof override !== "object" || Array.isArray(base) || Array.isArray(override)) return canonicalize(override);
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) result[key] = Object.hasOwn(result, key) ? mergeValues(result[key], value) : canonicalize(value);
  return result;
}

function diffValues(left, right, prefix = "", output = []) {
  if (output.length >= 500) return output;
  const leftObject = left && typeof left === "object" && !Array.isArray(left);
  const rightObject = right && typeof right === "object" && !Array.isArray(right);
  if (leftObject && rightObject) {
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (!Object.hasOwn(left, key)) output.push({ path, change: "added", value: right[key] });
      else if (!Object.hasOwn(right, key)) output.push({ path, change: "removed", previous: left[key] });
      else diffValues(left[key], right[key], path, output);
    }
  } else if (JSON.stringify(left) !== JSON.stringify(right)) output.push({ path: prefix || "$", change: "changed", previous: left, value: right });
  return output;
}

function configManager(args) {
  const action = requireEnum(args.action || "validate", "action", ["validate", "merge", "flatten", "diff"]);
  if (action === "merge") {
    const base = object(args.base === undefined ? args.config : args.base, "base");
    const overrides = object(args.overrides, "overrides");
    const merged = assertSafeKeys(canonicalize(mergeValues(base, overrides)), "merged");
    if (JSON.stringify(merged).length > 100000) throw p2Error("Merged configuration is too large to return.", "P2_OUTPUT_TOO_LARGE", 413);
    return { action, valid: true, config: merged, method: "recursive in-memory merge; arrays are replaced" };
  }
  if (action === "diff") {
    const left = object(args.left === undefined ? args.config : args.left, "left");
    const right = object(args.right === undefined ? args.other : args.right, "right");
    const changes = diffValues(left, right);
    return { action, valid: true, changes: compactList(changes, 100).values, truncated: changes.length > 100, changeCount: changes.length, method: "deterministic recursive JSON diff" };
  }
  const config = object(args.config, "config");
  const entries = flatten(config);
  if (action === "flatten") return { action, valid: true, entries: compactList(entries, 100).values, truncated: entries.length > 100, pathCount: entries.length, method: "deterministic JSON path flattening" };
  return { action, valid: true, pathCount: entries.length, propertyCount: Object.keys(config).length, method: "bounded in-memory JSON validation; no file or environment access" };
}

function cacheInspector(args) {
  const entries = requireArray(args.entries, "entries", { min: 0, max: 1000 });
  const now = requireNumber(args.now === undefined ? 0 : args.now, "now");
  const includeValues = requireBoolean(args.includeValues, "includeValues");
  const inspected = entries.map((entry, index) => {
    requireObject(entry, `entries[${index}]`);
    const key = requireText(entry.key, `entries[${index}].key`, { max: 200 });
    const size = requireNumber(entry.size === undefined ? 0 : entry.size, `entries[${index}].size`, { min: 0, max: 1000000000000, integer: true });
    const hits = requireNumber(entry.hits === undefined ? 0 : entry.hits, `entries[${index}].hits`, { min: 0, max: 1000000000, integer: true });
    const expiresAt = entry.expiresAt === undefined || entry.expiresAt === null ? null : requireNumber(entry.expiresAt, `entries[${index}].expiresAt`);
    const expired = expiresAt !== null && expiresAt <= now;
    const result = { key, size, hits, expiresAt, expired };
    if (includeValues && Object.hasOwn(entry, "value")) result.value = entry.value;
    return result;
  });
  inspected.sort((left, right) => right.hits - left.hits || left.key.localeCompare(right.key));
  const bounded = compactList(inspected, 100);
  return {
    entryCount: inspected.length,
    activeCount: inspected.filter((entry) => !entry.expired).length,
    expiredCount: inspected.filter((entry) => entry.expired).length,
    totalBytes: inspected.reduce((sum, entry) => sum + entry.size, 0),
    entries: bounded.values,
    truncated: bounded.truncated,
    method: "inspection of caller-supplied cache metadata only; no cache or filesystem was read",
  };
}

function decisionEngine(args) {
  const criteria = requireArray(args.criteria, "criteria", { min: 1, max: 20 }).map((criterion, index) => {
    requireObject(criterion, `criteria[${index}]`);
    return { id: requireText(criterion.id, `criteria[${index}].id`, { max: 100 }), weight: requireNumber(criterion.weight, `criteria[${index}].weight`, { min: 0, max: 1000 }) };
  });
  if (new Set(criteria.map((criterion) => criterion.id)).size !== criteria.length) throw p2Error("Criterion ids must be unique.");
  const totalWeight = criteria.reduce((sum, criterion) => sum + criterion.weight, 0);
  if (totalWeight <= 0) throw p2Error("At least one criterion weight must be positive.");
  const alternatives = requireArray(args.alternatives, "alternatives", { min: 1, max: 20 }).map((alternative, index) => {
    requireObject(alternative, `alternatives[${index}]`);
    const scores = object(alternative.scores, `alternatives[${index}].scores`);
    const risks = alternative.risks === undefined ? {} : object(alternative.risks, `alternatives[${index}].risks`);
    const known = new Set(criteria.map((criterion) => criterion.id));
    const warnings = Object.keys(scores).filter((key) => !known.has(key)).map((key) => `Ignored unknown score criterion: ${key}.`);
    const score = criteria.reduce((sum, criterion) => sum + (requireNumber(scores[criterion.id] === undefined ? 0 : scores[criterion.id], `scores.${criterion.id}`, { min: -1000, max: 1000 }) * criterion.weight), 0) / totalWeight;
    const riskValues = Object.values(risks).map((value, riskIndex) => requireNumber(value, `risks[${riskIndex}]`, { min: 0, max: 1 }));
    const risk = riskValues.length ? riskValues.reduce((sum, value) => sum + value, 0) / riskValues.length : 0;
    return { id: requireText(alternative.id, `alternatives[${index}].id`, { max: 100 }), label: alternative.label === undefined ? undefined : requireText(alternative.label, `alternatives[${index}].label`, { max: 200 }), score: rounded(score, 4), risk: rounded(risk, 4), warnings };
  });
  if (new Set(alternatives.map((alternative) => alternative.id)).size !== alternatives.length) throw p2Error("Alternative ids must be unique.");
  alternatives.sort((left, right) => right.score - left.score || left.risk - right.risk || left.id.localeCompare(right.id));
  return {
    ranking: alternatives.map((alternative, index) => ({ rank: index + 1, id: alternative.id, ...(alternative.label ? { label: alternative.label } : {}), score: alternative.score, risk: alternative.risk, warnings: alternative.warnings })),
    criteria: criteria.map((criterion) => ({ id: criterion.id, weight: criterion.weight })),
    method: "deterministic weighted scoring with equal-weight risk summaries; review before making a decision",
    reviewRequired: true,
  };
}

function apiInspector(args) {
  const document = jsonObject(args.document, "document");
  const paths = object(document.paths, "document.paths");
  const totalPaths = Object.keys(paths).length;
  const methods = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];
  const endpoints = [];
  const warnings = [];
  let pathCount = 0;
  for (const [path, pathItemValue] of Object.entries(paths)) {
    pathCount += 1;
    if (pathCount > 100) break;
    const pathItem = object(pathItemValue, `paths.${path}`);
    for (const method of methods) {
      if (!Object.hasOwn(pathItem, method)) continue;
      const operation = object(pathItem[method], `paths.${path}.${method}`);
      if (operation.operationId !== undefined) requireText(operation.operationId, `paths.${path}.${method}.operationId`, { max: 200 });
      const parameters = operation.parameters === undefined ? [] : requireArray(operation.parameters, `paths.${path}.${method}.parameters`, { min: 0, max: 100 });
      const responses = operation.responses === undefined ? {} : object(operation.responses, `paths.${path}.${method}.responses`);
      const responseCodes = Object.keys(responses).slice(0, 30);
      const sensitive = parameters.filter((parameter) => {
        requireObject(parameter, `paths.${path}.${method}.parameters[]`);
        return /password|token|secret|authorization/i.test(String(parameter.name || ""));
      }).map((parameter) => String(parameter.name).slice(0, 100));
      if (sensitive.length) warnings.push(`${method.toUpperCase()} ${path} has sensitive parameter names: ${sensitive.join(", ")}.`);
      if (!operation.operationId) warnings.push(`${method.toUpperCase()} ${path} has no operationId.`);
      if (!responseCodes.length) warnings.push(`${method.toUpperCase()} ${path} has no declared responses.`);
      endpoints.push({
        method: method.toUpperCase(),
        path: path.slice(0, 300),
        ...(operation.operationId ? { operationId: String(operation.operationId).slice(0, 200) } : {}),
        parameterCount: parameters.length,
        responseCodes,
        security: operation.security === undefined ? "inherited" : "declared",
      });
      if (endpoints.length >= 200) break;
    }
    if (endpoints.length >= 200) break;
  }
  return {
    format: document.openapi ? "openapi" : document.swagger ? "swagger" : "paths",
    pathCount: totalPaths,
    inspectedPathCount: Math.min(pathCount, 100),
    operationCount: endpoints.length,
    endpoints,
    truncated: totalPaths > 100 || endpoints.length >= 200,
    warnings: warnings.slice(0, 50),
    method: "static inspection of supplied OpenAPI/Swagger JSON; no URL was fetched",
  };
}

export async function executeP2DataTool(name, args = {}) {
  if (name === "color.lab") return colorLab(args);
  if (name === "config.manager") return configManager(args);
  if (name === "cache.inspector") return cacheInspector(args);
  if (name === "decision.engine") return decisionEngine(args);
  if (name === "api.inspector") return apiInspector(args);
  throw p2Error(`Unknown data tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
}

const objectSchema = { type: "object" };
export const P2_DATA_TOOL_REGISTRY = [
  { name: "color.lab", category: "developer", description: "ColorLab: deterministic palettes and WCAG contrast checks for supplied colors.", inputSchema: { type: "object", properties: { colors: { type: "array", maxItems: 64 }, color: {}, background: {}, targetRatio: { type: "number", minimum: 1, maximum: 21 } }, anyOf: [{ required: ["colors"] }, { required: ["color"] }] } },
  { name: "config.manager", category: "developer", description: "ConfigManager: validate, merge, flatten, and diff supplied JSON configuration without file access.", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["validate", "merge", "flatten", "diff"] }, config: objectSchema, base: objectSchema, overrides: objectSchema, left: objectSchema, right: objectSchema, other: objectSchema } } },
  { name: "cache.inspector", category: "data", description: "CacheInspector: inspect caller-supplied cache metadata, expiry, size, and hits without reading a cache.", inputSchema: { type: "object", properties: { entries: { type: "array", maxItems: 1000 }, now: { type: "number" }, includeValues: { type: "boolean" } }, required: ["entries"] } },
  { name: "decision.engine", category: "developer", description: "DecisionEngine: rank supplied alternatives using deterministic criterion weights and risk summaries.", inputSchema: { type: "object", properties: { criteria: { type: "array", maxItems: 20 }, alternatives: { type: "array", maxItems: 20 } }, required: ["criteria", "alternatives"] } },
  { name: "api.inspector", category: "developer", description: "APIInspector: inspect supplied OpenAPI/Swagger JSON endpoints without fetching URLs.", inputSchema: { type: "object", properties: { document: {} }, required: ["document"] } },
];

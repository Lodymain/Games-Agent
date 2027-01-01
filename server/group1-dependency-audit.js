import {
  assertSafeKeys,
  canonicalize,
  p2Error,
  requireArray,
  requireEnum,
  requireObject,
  requireText,
} from "./p2-utils.js";
import { jsonObject as parseJsonObject } from "./group1-utils.js";

const MAX_JSON_CHARACTERS = 500000;
const MAX_LOCK_PACKAGES = 1000;
const MAX_DIRECT_DEPENDENCIES = 200;
const MAX_ADVISORIES = 100;

function invalid(message, code = "DEPENDENCY_AUDIT_INVALID", statusCode = 400) {
  throw p2Error(message, code, statusCode);
}

function objectInput(value, label) {
  const result = parseJsonObject(value, label);
  if (JSON.stringify(result).length > MAX_JSON_CHARACTERS) invalid(`${label} exceeds 500000 JSON characters.`, "DEPENDENCY_AUDIT_TOO_LARGE", 413);
  return result;
}

function parseVersion(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = String(value).trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  const core = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (core.some((part) => !Number.isSafeInteger(part))) return null;
  return { core, prerelease: match[4] ? match[4].split(".") : [] };
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) if (left.core[index] !== right.core[index]) return left.core[index] < right.core[index] ? -1 : 1;
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return 1;
  if (!right.prerelease.length) return -1;
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    const a = left.prerelease[index]; const b = right.prerelease[index];
    if (a === undefined) return -1; if (b === undefined) return 1;
    if (a === b) continue;
    const aNumber = /^\d+$/.test(a); const bNumber = /^\d+$/.test(b);
    if (aNumber && bNumber) return Number(a) < Number(b) ? -1 : 1;
    if (aNumber !== bNumber) return aNumber ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

function versionFromParts(parts) {
  return { core: parts, prerelease: [] };
}

function satisfyComparator(version, comparator) {
  const text = comparator.trim();
  if (!text) return null;
  if (["*", "x", "X"].includes(text)) return true;
  const wildcard = text.match(/^v?(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/);
  if (wildcard && (wildcard[2] === undefined || /^(?:x|X|\*)$/.test(wildcard[2]) || wildcard[3] !== undefined && /^(?:x|X|\*)$/.test(wildcard[3]))) {
    const major = Number(wildcard[1]);
    if (wildcard[2] === undefined || /^(?:x|X|\*)$/.test(wildcard[2])) return version.core[0] === major;
    if (wildcard[3] === undefined || /^(?:x|X|\*)$/.test(wildcard[3])) return version.core[0] === major && version.core[1] === Number(wildcard[2]);
  }
  const match = text.match(/^(>=|<=|>|<|=|\^|~)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/);
  if (!match) return null;
  const operator = match[1] || "=";
  const target = parseVersion(match[2]);
  if (!target) return null;
  const comparison = compareVersions(version, target);
  if (operator === ">=") return comparison >= 0;
  if (operator === "<=") return comparison <= 0;
  if (operator === ">") return comparison > 0;
  if (operator === "<") return comparison < 0;
  if (operator === "=") return comparison === 0;
  if (operator === "~") {
    if (comparison < 0) return false;
    return version.core[0] === target.core[0] && version.core[1] === target.core[1];
  }
  if (operator === "^") {
    if (comparison < 0) return false;
    if (target.core[0] > 0) return version.core[0] === target.core[0];
    if (target.core[1] > 0) return version.core[0] === 0 && version.core[1] === target.core[1];
    return version.core[0] === 0 && version.core[1] === 0 && version.core[2] === target.core[2];
  }
  return null;
}

/** Conservative npm semver subset; unsupported ranges return null rather than guessing. */
function satisfies(versionValue, rangeValue) {
  const version = parseVersion(versionValue);
  if (!version || typeof rangeValue !== "string" || !rangeValue.trim() || rangeValue.length > 200) return null;
  const range = rangeValue.trim();
  if (/\s+-\s+/.test(range)) {
    const [from, to] = range.split(/\s+-\s+/);
    const lower = parseVersion(from); const upper = parseVersion(to);
    if (!lower || !upper) return null;
    return compareVersions(version, lower) >= 0 && compareVersions(version, upper) <= 0;
  }
  const alternatives = range.split("||").map((part) => part.trim());
  const results = [];
  for (const alternative of alternatives) {
    const tokens = alternative.split(/\s+/).filter(Boolean);
    if (!tokens.length) return null;
    const tokenResults = tokens.map((token) => satisfyComparator(version, token));
    if (tokenResults.some((result) => result === null)) results.push(null);
    else results.push(tokenResults.every(Boolean));
  }
  if (results.some((result) => result === true)) return true;
  return results.every((result) => result === false) ? false : null;
}

function packageNameFromPath(path) {
  const marker = "node_modules/";
  const index = path.lastIndexOf(marker);
  if (index < 0) return null;
  const rest = path.slice(index + marker.length);
  const parts = rest.split("/");
  if (!parts[0]) return null;
  return parts[0].startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function lockEntries(lock) {
  const entries = [];
  if (lock.packages !== undefined) {
    const packages = objectInput(lock.packages, "lock.packages");
    const keys = Object.keys(packages);
    if (keys.length > MAX_LOCK_PACKAGES) invalid(`lock.packages contains more than ${MAX_LOCK_PACKAGES} entries.`, "DEPENDENCY_AUDIT_TOO_MANY_PACKAGES", 413);
    for (const path of keys) {
      if (!path) continue;
      const metadata = packages[path];
      requireObject(metadata, `lock.packages.${path}`);
      const name = packageNameFromPath(path);
      if (!name) invalid(`lock.packages has an invalid package path: ${path.slice(0, 200)}.`, "DEPENDENCY_AUDIT_LOCK_INVALID");
      entries.push({ name, version: metadata.version, path, metadata });
    }
  } else if (lock.dependencies !== undefined) {
    const visit = (dependencies, prefix = "") => {
      const values = objectInput(dependencies, "lock.dependencies");
      const keys = Object.keys(values);
      if (keys.length > MAX_LOCK_PACKAGES) invalid(`lock.dependencies contains too many entries.`, "DEPENDENCY_AUDIT_TOO_MANY_PACKAGES", 413);
      for (const name of keys) {
        const metadata = values[name];
        requireObject(metadata, `lock.dependencies.${name}`);
        const path = `${prefix}node_modules/${name}`;
        entries.push({ name, version: metadata.version, path, metadata });
        if (metadata.dependencies !== undefined) visit(metadata.dependencies, `${path}/`);
      }
    };
    visit(lock.dependencies);
  } else invalid("lock must contain packages or dependencies data.", "DEPENDENCY_AUDIT_LOCK_INVALID");
  if (entries.length > MAX_LOCK_PACKAGES) invalid(`Lock data contains more than ${MAX_LOCK_PACKAGES} package entries.`, "DEPENDENCY_AUDIT_TOO_MANY_PACKAGES", 413);
  return entries;
}

function directDependencies(manifest) {
  const result = new Map();
  const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
  for (const section of sections) {
    if (manifest[section] === undefined) continue;
    const values = objectInput(manifest[section], `packageJson.${section}`);
    for (const [name, range] of Object.entries(values)) {
      requireText(name, `packageJson.${section} package name`, { max: 200 });
      requireText(range, `packageJson.${section}.${name}`, { max: 200 });
      if (!result.has(name)) result.set(name, { name, sections: [], ranges: [] });
      const entry = result.get(name);
      entry.sections.push(section);
      entry.ranges.push(range);
    }
  }
  if (result.size > MAX_DIRECT_DEPENDENCIES) invalid(`Manifest contains more than ${MAX_DIRECT_DEPENDENCIES} direct dependencies.`, "DEPENDENCY_AUDIT_TOO_MANY_DEPENDENCIES", 413);
  return [...result.values()];
}

function isNonRegistrySource(value) {
  return typeof value === "string" && /^(?:git\+|github:|gitlab:|bitbucket:|file:|link:|workspace:|http:|https:\/\/(?!registry\.npmjs\.org))/i.test(value);
}

function lifecycleWarnings(manifest) {
  if (manifest.scripts === undefined) return [];
  const scripts = objectInput(manifest.scripts, "packageJson.scripts");
  const warnings = [];
  for (const [name, script] of Object.entries(scripts)) {
    requireText(script, `packageJson.scripts.${name}`, { max: 2000, allowEmpty: true });
    if (/(?:curl|wget|eval|exec|spawn|child_process|node\s+-e|https?:\/\/)/i.test(script)) warnings.push({ name, script: script.slice(0, 200), reason: "lifecycle script contains a potentially external or executable command; review only" });
  }
  return warnings.slice(0, 50);
}

function advisoryMatches(advisories, entries) {
  const matches = [];
  for (const [index, advisoryValue] of advisories.entries()) {
    requireObject(advisoryValue, `advisories[${index}]`);
    const name = requireText(advisoryValue.name, `advisories[${index}].name`, { max: 200 });
    const id = requireText(advisoryValue.id || advisoryValue.title || `advisory-${index + 1}`, `advisories[${index}].id`, { max: 200 });
    const severity = requireEnum(advisoryValue.severity || "unknown", `advisories[${index}].severity`, ["low", "moderate", "high", "critical", "unknown"]);
    const ranges = advisoryValue.vulnerableVersions === undefined ? [] : Array.isArray(advisoryValue.vulnerableVersions) ? advisoryValue.vulnerableVersions : [advisoryValue.vulnerableVersions];
    if (ranges.length > 20) invalid(`advisories[${index}].vulnerableVersions has too many ranges.`, "DEPENDENCY_AUDIT_INVALID");
    for (const entry of entries) {
      if (entry.name !== name) continue;
      if (advisoryValue.version !== undefined && String(entry.version) !== String(advisoryValue.version)) continue;
      let matched = ranges.length === 0;
      for (const range of ranges) {
        if (typeof range !== "string") invalid(`advisories[${index}].vulnerableVersions must contain strings.`, "DEPENDENCY_AUDIT_INVALID");
        if (satisfies(entry.version, range) === true || String(entry.version) === range) matched = true;
      }
      if (matched) matches.push({ id, name, version: entry.version || null, severity, title: advisoryValue.title === undefined ? null : String(advisoryValue.title).slice(0, 200) });
    }
  }
  return matches.slice(0, MAX_ADVISORIES);
}

export async function executeGroup1DependencyTool(name, args = {}) {
  if (name !== "dependency.audit") throw p2Error(`Unknown group 1 dependency tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
  const manifest = objectInput(args.packageJson, "packageJson");
  const lock = objectInput(args.lock, "lock");
  const entries = lockEntries(lock);
  const direct = directDependencies(manifest);
  const byName = new Map();
  for (const entry of entries) {
    if (!byName.has(entry.name)) byName.set(entry.name, []);
    byName.get(entry.name).push(entry);
  }
  const issues = [];
  const dependencies = [];
  for (const dependency of direct) {
    const candidates = byName.get(dependency.name) || [];
    const entry = candidates.find((candidate) => candidate.path === `node_modules/${dependency.name}`) || candidates[0];
    const result = { name: dependency.name, sections: dependency.sections, requested: dependency.ranges, lockedVersion: entry?.version || null, status: "ok" };
    if (!entry) { result.status = "missing-from-lock"; issues.push({ type: "missing-from-lock", name: dependency.name }); }
    else {
      if (typeof entry.version !== "string" || !entry.version) { result.status = "invalid-lock-version"; issues.push({ type: "invalid-lock-version", name: dependency.name }); }
      else {
        const checks = dependency.ranges.map((range) => satisfies(entry.version, range));
        if (checks.some((check) => check === false)) { result.status = "version-mismatch"; issues.push({ type: "version-mismatch", name: dependency.name, requested: dependency.ranges, lockedVersion: entry.version }); }
        else if (checks.some((check) => check === null)) { result.status = "range-unverified"; issues.push({ type: "range-unverified", name: dependency.name, requested: dependency.ranges, lockedVersion: entry.version }); }
      }
    }
    if (dependency.ranges.some(isNonRegistrySource) || (entry && isNonRegistrySource(entry.metadata.resolved))) {
      result.nonRegistrySource = true;
      issues.push({ type: "non-registry-source", name: dependency.name });
    }
    dependencies.push(result);
  }
  const duplicateVersions = [...byName.entries()].map(([name, values]) => ({ name, versions: [...new Set(values.map((entry) => entry.version).filter(Boolean))].sort() })).filter((entry) => entry.versions.length > 1);
  for (const duplicate of duplicateVersions) issues.push({ type: "multiple-versions", name: duplicate.name, versions: duplicate.versions });
  const lifecycle = lifecycleWarnings(manifest);
  const advisories = args.advisories === undefined ? [] : requireArray(args.advisories, "advisories", { min: 0, max: MAX_ADVISORIES }).map((value, index) =>
    assertSafeKeys(canonicalize(requireObject(value, `advisories[${index}]`)), `advisories[${index}]`));
  const matches = advisoryMatches(advisories, entries);
  const vulnerabilityStatus = args.advisories === undefined ? "unknown-no-advisory-data" : matches.length ? "matches-found-in-supplied-advisories" : "no-matches-in-supplied-advisories";
  const reviewRequired = issues.length > 0 || lifecycle.length > 0 || matches.length > 0 || args.advisories === undefined;
  return {
    status: matches.length ? "advisory-match-review" : issues.length ? "structural-issues-review" : "structural-ok-advisory-status-limited",
    complete: false,
    vulnerabilityStatus,
    reviewRequired,
    manifestName: manifest.name === undefined ? null : String(manifest.name).slice(0, 200),
    directDependencyCount: direct.length,
    lockPackageCount: entries.length,
    dependencies: dependencies.slice(0, 200),
    issues: issues.slice(0, 100),
    duplicateVersions: duplicateVersions.slice(0, 100),
    lifecycleWarnings: lifecycle,
    advisoriesChecked: advisories.length,
    advisoryMatches: matches,
    method: "deterministic static package.json/lock consistency checks and optional caller-supplied advisory matching; no network, install, lifecycle execution, or filesystem access",
    limitations: "Structural audit only by default. Semver supports a conservative subset; unsupported ranges are marked unverified. No CVE database is fetched, and a clean result does not prove absence of vulnerabilities.",
  };
}

export const GROUP1_DEPENDENCY_TOOL_REGISTRY = [
  {
    name: "dependency.audit",
    category: "developer",
    description: "DependencyAudit: statically compare supplied package.json and npm lock data, flag structural risks, and optionally match supplied advisories; no network or install.",
    inputSchema: {
      type: "object",
      properties: {
        packageJson: { description: "Supplied package.json object or JSON string; at most 500000 characters." },
        lock: { description: "Supplied npm lock object or JSON string with packages or dependencies; at most 500000 characters." },
        advisories: { type: "array", maxItems: MAX_ADVISORIES, description: "Optional caller-supplied advisory records; no advisory database is fetched." },
      },
      required: ["packageJson", "lock"],
    },
  },
];

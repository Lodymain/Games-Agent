import {
  assertSafeKeys,
  canonicalize,
  p2Error,
  requireArray,
  requireEnum,
  requireNumber,
  requireObject,
  requireText,
} from "./p2-utils.js";
import { jsonObject as parseJsonObject } from "./group1-utils.js";
import { analyzeCodeMetrics, mapCodeDependencies } from "./code-analytics.js";

const MAX_SOURCE_CHARACTERS = 200000;
const MAX_MODULES = 100;
const MAX_EDGES = 200;
const MAX_TESTS = 100;

function invalid(message, code = "TEST_GENERATOR_INVALID", statusCode = 400) {
  throw p2Error(message, code, statusCode);
}

function objectInput(value, label) {
  const result = parseJsonObject(value, label);
  if (JSON.stringify(result).length > 500000) invalid(`${label} exceeds 500000 JSON characters.`, "TEST_GENERATOR_TOO_LARGE", 413);
  return result;
}

function normalizeMetrics(args) {
  if (args.metrics !== undefined) {
    const metrics = objectInput(args.metrics, "metrics");
    if (!metrics.stats || typeof metrics.stats !== "object" || Array.isArray(metrics.stats)) invalid("metrics.stats must be an object.", "TEST_GENERATOR_METRICS_INVALID");
    return metrics;
  }
  if (args.source === undefined) return null;
  const source = requireText(args.source, "source", { max: MAX_SOURCE_CHARACTERS, allowEmpty: true });
  const language = requireEnum(args.language || "javascript", "language", ["python", "javascript", "typescript", "rust"]);
  return analyzeCodeMetrics(source, language);
}

function rawArchitecture(args) {
  if (args.modules !== undefined) {
    const modules = assertSafeKeys(canonicalize(requireArray(args.modules, "modules", { min: 1, max: MAX_MODULES })), "modules");
    const files = modules.map((module, index) => typeof module === "string" ? { name: `module-${index + 1}`, source: module } : module);
    const mapped = mapCodeDependencies({ files });
    const names = mapped.nodes.map((node) => node.id);
    return {
      modules: mapped.nodes.map((node) => ({ name: node.id, lines: node.lines })),
      edges: mapped.edges.map((edge) => {
        const target = names.find((name) => name === edge.target || name.endsWith(`/${edge.target}`) || edge.target.endsWith(`/${name}`)) || edge.target;
        return { from: edge.source, to: target, external: edge.external && !names.includes(target) };
      }),
      cycles: [],
    };
  }
  if (args.source !== undefined) {
    const source = requireText(args.source, "source", { max: MAX_SOURCE_CHARACTERS, allowEmpty: true });
    const filename = args.filename === undefined ? "source" : requireText(args.filename, "filename", { max: 200 });
    const mapped = mapCodeDependencies({ files: [{ name: filename, source, language: args.language }] });
    return { modules: mapped.nodes.map((node) => ({ name: node.id, lines: node.lines })), edges: [], cycles: [] };
  }
  return null;
}

function normalizeArchitecture(args) {
  if (args.architecture !== undefined) {
    const architecture = objectInput(args.architecture, "architecture");
    if (!Array.isArray(architecture.modules) || architecture.modules.length > MAX_MODULES) invalid(`architecture.modules must contain 0–${MAX_MODULES} modules.`, "TEST_GENERATOR_ARCHITECTURE_INVALID");
    if (architecture.edges !== undefined && (!Array.isArray(architecture.edges) || architecture.edges.length > MAX_EDGES)) invalid(`architecture.edges must contain 0–${MAX_EDGES} edges.`, "TEST_GENERATOR_ARCHITECTURE_INVALID");
    return architecture;
  }
  return rawArchitecture(args);
}

function normalizeModules(architecture) {
  if (!architecture) return [];
  const names = new Set();
  return architecture.modules.map((moduleValue, index) => {
    requireObject(moduleValue, `architecture.modules[${index}]`);
    const name = requireText(moduleValue.name || moduleValue.id || `module-${index + 1}`, `architecture.modules[${index}].name`, { max: 200 });
    if (names.has(name)) invalid(`Duplicate architecture module: ${name}.`, "TEST_GENERATOR_ARCHITECTURE_INVALID");
    names.add(name);
    const strings = (value, label) => value === undefined ? [] : requireArray(value, label, { min: 0, max: 100 }).map((item, itemIndex) => requireText(item, `${label}[${itemIndex}]`, { max: 200 }));
    const numeric = (value, label) => value === undefined ? null : requireNumber(value, label, { min: 0, max: 100000000, integer: true });
    return {
      name,
      exports: strings(moduleValue.exports, `architecture.modules[${index}].exports`),
      imports: strings(moduleValue.imports, `architecture.modules[${index}].imports`),
      functionCount: numeric(moduleValue.functionCount, `architecture.modules[${index}].functionCount`),
      classCount: numeric(moduleValue.classCount, `architecture.modules[${index}].classCount`),
      lines: numeric(moduleValue.lines, `architecture.modules[${index}].lines`),
    };
  });
}

function normalizeEdges(architecture, modules) {
  if (!architecture || architecture.edges === undefined) return [];
  const names = new Set(modules.map((module) => module.name));
  return architecture.edges.map((edgeValue, index) => {
    requireObject(edgeValue, `architecture.edges[${index}]`);
    const from = requireText(edgeValue.from || edgeValue.source, `architecture.edges[${index}].from`, { max: 200 });
    const to = requireText(edgeValue.to || edgeValue.target, `architecture.edges[${index}].to`, { max: 200 });
    const external = edgeValue.external === true;
    if ((!names.has(from) || !names.has(to)) && !external) invalid(`Architecture edge ${index} references an unknown module.`, "TEST_GENERATOR_ARCHITECTURE_INVALID");
    return { from, to, ...(external ? { external: true } : {}) };
  });
}

function normalizeCycles(architecture) {
  if (!architecture || architecture.cycles === undefined) return [];
  return requireArray(architecture.cycles, "architecture.cycles", { min: 0, max: 20 }).map((cycle, index) =>
    requireArray(cycle, `architecture.cycles[${index}]`, { min: 1, max: 100 }).map((name, nameIndex) => requireText(name, `architecture.cycles[${index}][${nameIndex}]`, { max: 200 })));
}

function metricAssertions(stats) {
  return Object.entries(stats).filter(([, value]) => typeof value === "number" && Number.isFinite(value)).slice(0, 40).map(([field, expected]) => ({ type: "metric-equals", field, expected }));
}

function makeCandidates(metrics, architecture, modules, edges, cycles) {
  const candidates = [];
  if (metrics) {
    const assertions = metricAssertions(metrics.stats);
    if (assertions.length) candidates.push({
      kind: "metrics-regression",
      target: "code.metrics",
      title: "Preserve the supplied lexical metrics snapshot",
      assertions,
      setup: { language: typeof metrics.stats.language === "string" ? metrics.stats.language.slice(0, 30) : null },
    });
  }
  for (const module of modules.slice(0, 50)) {
    const assertions = [
      { type: "exports-equals", expected: module.exports },
      { type: "imports-equals", expected: module.imports },
    ];
    const counts = {};
    for (const field of ["functionCount", "classCount", "lines"]) if (module[field] !== null) counts[field] = module[field];
    if (Object.keys(counts).length) assertions.push({ type: "module-metrics-equals", expected: counts });
    candidates.push({ kind: "unit", target: module.name, title: `Verify the public surface of ${module.name}`, assertions });
  }
  for (const edge of edges.slice(0, 50)) candidates.push({
    kind: "integration",
    target: `${edge.from}->${edge.to}`,
    title: `Verify the supplied dependency edge ${edge.from} to ${edge.to}`,
    assertions: [{ type: "dependency-edge", expected: { from: edge.from, to: edge.to, ...(edge.external ? { external: true } : {}) } }],
  });
  if (cycles.length) candidates.push({
    kind: "cycle-regression",
    target: "architecture",
    title: "Preserve detected architecture cycles for review",
    assertions: [{ type: "cycles-equals", expected: cycles }],
  });
  return candidates;
}

export async function executeGroup1TestTool(name, args = {}) {
  if (name !== "test.generator") throw p2Error(`Unknown group 1 test tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
  const metrics = normalizeMetrics(args);
  const architecture = normalizeArchitecture(args);
  if (!metrics && !architecture) invalid("Supply metrics/code.metrics output, architecture/code.architect output, source, or modules.", "TEST_GENERATOR_INPUT_REQUIRED");
  const modules = normalizeModules(architecture);
  const edges = normalizeEdges(architecture, modules);
  const cycles = normalizeCycles(architecture);
  const maxTests = requireNumber(args.maxTests === undefined ? 20 : args.maxTests, "maxTests", { min: 1, max: MAX_TESTS, integer: true });
  const candidates = makeCandidates(metrics, architecture, modules, edges, cycles);
  if (!candidates.length) invalid("The supplied metrics/architecture did not yield any test cases.", "TEST_GENERATOR_NO_CASES");
  const bounded = candidates.slice(0, maxTests).map((candidate, index) => ({
    id: `test-${String(index + 1).padStart(3, "0")}`,
    ...candidate,
    execution: "not-executed",
    write: false,
    reviewRequired: true,
  }));
  return {
    testCount: bounded.length,
    totalCandidateCount: candidates.length,
    truncated: candidates.length > bounded.length,
    testCases: bounded,
    metricsSnapshot: metrics ? { language: typeof metrics.stats.language === "string" ? metrics.stats.language : null, stats: Object.fromEntries(Object.entries(metrics.stats).slice(0, 40)) } : null,
    architectureSummary: architecture ? { moduleCount: modules.length, edgeCount: edges.length, cycleCount: cycles.length } : null,
    executed: false,
    write: false,
    generatedFiles: [],
    method: "deterministic structured test specifications derived from supplied code.metrics/code.architect data or static lexical analysis; no source execution, test execution, filesystem write, or generative model",
    limitations: "Tests are reviewable JSON specifications, not runnable proof of correctness. Lexical metrics and module graphs can be incomplete; generated assertions require human review.",
  };
}

export const GROUP1_TEST_TOOL_REGISTRY = [
  {
    name: "test.generator",
    category: "code",
    description: "TestGenerator: derive bounded structured test specifications from supplied code.metrics/code.architect results or static source/modules; never executes tests or source.",
    inputSchema: {
      type: "object",
      properties: {
        metrics: { type: "object", description: "Result of code.metrics, including stats." },
        architecture: { type: "object", description: "Result of code.architect, including modules and edges." },
        source: { type: "string", maxLength: MAX_SOURCE_CHARACTERS, description: "Optional source for static metrics; never executed." },
        modules: { type: "array", maxItems: MAX_MODULES, description: "Optional source modules for static architecture mapping." },
        filename: { type: "string", maxLength: 200 },
        language: { type: "string", enum: ["python", "javascript", "typescript", "rust"] },
        maxTests: { type: "integer", minimum: 1, maximum: MAX_TESTS, default: 20 },
      },
      anyOf: [{ required: ["metrics"] }, { required: ["architecture"] }, { required: ["source"] }, { required: ["modules"] }],
    },
  },
];

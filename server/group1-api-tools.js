import {
  assertSafeKeys,
  canonicalize,
  p2Error,
  requireArray,
  requireBoolean,
  requireNumber,
  requireObject,
  requireText,
} from "./p2-utils.js";

const MAX_DOCUMENT_CHARACTERS = 500000;
const MAX_PATHS = 100;
const MAX_OPERATIONS = 200;
const MAX_MOCKS = 20;
const MAX_PARAMETERS = 100;
const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];

function invalid(message, code = "API_MOCK_INVALID", statusCode = 400) {
  throw p2Error(message, code, statusCode);
}

function jsonObject(value, label) {
  let parsed = value;
  if (typeof value === "string") {
    requireText(value, label, { max: MAX_DOCUMENT_CHARACTERS });
    try { parsed = JSON.parse(value); } catch { invalid(`${label} must contain valid JSON.`, "API_MOCK_JSON_INVALID"); }
  }
  const result = assertSafeKeys(canonicalize(requireObject(parsed, label)), label);
  if (JSON.stringify(result).length > MAX_DOCUMENT_CHARACTERS) invalid(`${label} exceeds 500000 JSON characters.`, "API_MOCK_TOO_LARGE", 413);
  return result;
}

function resolveRef(document, reference, stack = new Set()) {
  if (typeof reference !== "string" || !reference) invalid("$ref must be a non-empty local JSON pointer.", "API_MOCK_REF_INVALID");
  if (reference !== "#" && !reference.startsWith("#/")) invalid(`External or unsupported $ref is not fetched: ${reference.slice(0, 200)}`, "API_MOCK_EXTERNAL_REF");
  if (stack.has(reference)) return null;
  const nextStack = new Set(stack);
  nextStack.add(reference);
  if (reference === "#") return { value: document, stack: nextStack };
  let current = document;
  for (const rawPart of reference.slice(2).split("/")) {
    const part = rawPart.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!current || typeof current !== "object" || !Object.hasOwn(current, part)) invalid(`Local $ref does not exist: ${reference}`, "API_MOCK_REF_INVALID");
    current = current[part];
  }
  return { value: current, stack: nextStack };
}

function clipValue(value, warnings, depth = 0) {
  const canonical = canonicalize(value);
  if (depth > 5) {
    warnings.push("A generated value exceeded the schema depth limit and was replaced with null.");
    return null;
  }
  if (typeof canonical === "string") return canonical.length > 200 ? `${canonical.slice(0, 200)}…` : canonical;
  if (Array.isArray(canonical)) {
    if (canonical.length > 5) warnings.push("A generated array was capped to five items.");
    return canonical.slice(0, 5).map((item) => clipValue(item, warnings, depth + 1));
  }
  if (canonical && typeof canonical === "object") {
    const entries = Object.entries(canonical);
    if (entries.length > 20) warnings.push("A generated object was capped to twenty properties.");
    return Object.fromEntries(entries.slice(0, 20).map(([key, item]) => [key, clipValue(item, warnings, depth + 1)]));
  }
  return canonical;
}

function schemaValue(document, schema, context, stack = new Set(), depth = 0) {
  if (depth > 6 || !schema || typeof schema !== "object" || Array.isArray(schema)) return null;
  if (schema.$ref !== undefined) {
    const resolved = resolveRef(document, schema.$ref, stack);
    if (!resolved) {
      context.warnings.push(`Recursive $ref ${schema.$ref} was replaced with null.`);
      return null;
    }
    return schemaValue(document, resolved.value, context, resolved.stack, depth + 1);
  }
  if (Object.hasOwn(schema, "example")) return clipValue(schema.example, context.warnings, depth);
  if (Object.hasOwn(schema, "default")) return clipValue(schema.default, context.warnings, depth);
  if (Array.isArray(schema.enum) && schema.enum.length) return clipValue(schema.enum[0], context.warnings, depth);
  for (const keyword of ["allOf", "oneOf", "anyOf"]) {
    if (Array.isArray(schema[keyword]) && schema[keyword].length) {
      const values = schema[keyword].map((item) => schemaValue(document, item, context, stack, depth + 1));
      if (keyword === "allOf" && values.every((item) => item && typeof item === "object" && !Array.isArray(item))) return Object.assign({}, ...values);
      return values[0] ?? null;
    }
  }
  const type = Array.isArray(schema.type) ? schema.type.find((item) => item !== "null") : schema.type;
  if (!type && schema.properties) return schemaValue(document, { ...schema, type: "object" }, context, stack, depth + 1);
  if (!type && schema.items) return schemaValue(document, { ...schema, type: "array" }, context, stack, depth + 1);
  if (type === "object" || (!type && schema.properties)) {
    const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties) ? schema.properties : {};
    const entries = Object.entries(properties);
    if (entries.length > 20) context.warnings.push("A generated object schema was capped to twenty properties.");
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    const ordered = [...entries].sort(([left], [right]) => Number(required.has(right)) - Number(required.has(left)));
    return Object.fromEntries(ordered.slice(0, 20).map(([key, child]) => [key, schemaValue(document, child, context, stack, depth + 1)]));
  }
  if (type === "array") {
    const minimum = Number.isInteger(schema.minItems) ? Math.max(0, Math.min(5, schema.minItems)) : 1;
    return Array.from({ length: minimum }, () => schemaValue(document, schema.items || {}, context, stack, depth + 1));
  }
  if (type === "integer" || type === "number") {
    const minimum = Number.isFinite(schema.minimum) ? schema.minimum : 0;
    return type === "integer" ? Math.ceil(minimum) : minimum;
  }
  if (type === "boolean") return true;
  if (type === "null") return null;
  if (type === "string" || !type) {
    const formats = {
      "date-time": "2027-01-01T00:00:00.000Z",
      date: "2027-01-01",
      email: "user@example.com",
      uuid: "00000000-0000-4000-8000-000000000000",
      uri: "https://example.com/",
      hostname: "example.com",
    };
    return formats[schema.format] || "string";
  }
  return null;
}

function chooseContentType(response, requested) {
  if (!response.content || typeof response.content !== "object" || Array.isArray(response.content)) return null;
  const choices = Object.keys(response.content).sort((left, right) => Number(!left.includes("json")) - Number(!right.includes("json")) || left.localeCompare(right));
  if (requested) {
    if (!choices.includes(requested)) invalid(`Content type ${requested} is not declared by this response.`, "API_MOCK_CONTENT_TYPE_NOT_FOUND", 404);
    return requested;
  }
  return choices[0] || null;
}

function responseBody(document, response, contentType, context) {
  if (!response || typeof response !== "object" || Array.isArray(response)) return null;
  if (response.$ref !== undefined) {
    const resolved = resolveRef(document, response.$ref, context.stack);
    if (!resolved) return null;
    return responseBody(document, resolved.value, contentType, { ...context, stack: resolved.stack });
  }
  if (contentType && response.content?.[contentType]) {
    const media = response.content[contentType];
    if (!media || typeof media !== "object" || Array.isArray(media)) return null;
    if (Object.hasOwn(media, "example")) return clipValue(media.example, context.warnings);
    if (media.examples && typeof media.examples === "object" && !Array.isArray(media.examples)) {
      const first = Object.entries(media.examples).sort(([left], [right]) => left.localeCompare(right))[0];
      if (first) {
        const example = first[1];
        if (example && typeof example === "object" && Object.hasOwn(example, "value")) return clipValue(example.value, context.warnings);
        if (example?.$ref !== undefined) {
          const resolved = resolveRef(document, example.$ref, context.stack);
          if (resolved?.value && typeof resolved.value === "object" && Object.hasOwn(resolved.value, "value")) return clipValue(resolved.value.value, context.warnings);
        }
        if (example?.externalValue !== undefined) context.warnings.push("An external example value was not fetched; the schema fallback was used.");
      }
    }
    return schemaValue(document, media.schema || {}, context, context.stack);
  }
  if (Object.hasOwn(response, "example")) return clipValue(response.example, context.warnings);
  if (response.schema) return schemaValue(document, response.schema, context, context.stack);
  return null;
}

function parameterValue(document, parameter, context) {
  let value = parameter;
  let stack = context.stack;
  if (parameter?.$ref !== undefined) {
    const resolved = resolveRef(document, parameter.$ref, stack);
    if (!resolved) return null;
    value = resolved.value;
    stack = resolved.stack;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const name = requireText(value.name || "parameter", "parameter.name", { max: 100 });
  const sensitive = /password|token|secret|authorization/i.test(name);
  return {
    name,
    in: typeof value.in === "string" ? value.in.slice(0, 30) : "query",
    required: value.required === true,
    sensitive,
    value: sensitive ? "[redacted]" : schemaValue(document, value.schema || { type: "string" }, { ...context, stack }),
  };
}

function makeMock(document, path, pathItem, httpMethod, operation, args, context) {
  const responses = operation.responses && typeof operation.responses === "object" && !Array.isArray(operation.responses) ? operation.responses : {};
  const responseCodes = Object.keys(responses).sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  let status = args.status === undefined ? responseCodes.find((code) => /^2\d\d$/.test(code)) || responseCodes.find((code) => code === "default") || responseCodes[0] || "200" : String(args.status);
  if (!Object.hasOwn(responses, status) && responseCodes.length) {
    if (args.status !== undefined || args.method || args.path || args.operationId) invalid(`Response ${status} is not declared for ${httpMethod.toUpperCase()} ${path}.`, "API_MOCK_RESPONSE_NOT_FOUND", 404);
    context.warnings.push(`${httpMethod.toUpperCase()} ${path} does not declare status ${status}; another response was selected.`);
    status = responseCodes.find((code) => /^2\d\d$/.test(code)) || responseCodes[0];
  }
  let response = responses[status] || {};
  if (response?.$ref !== undefined) {
    const resolved = resolveRef(document, response.$ref, context.stack);
    if (!resolved) return null;
    response = resolved.value;
  }
  const contentType = chooseContentType(response, args.contentType);
  const body = responseBody(document, response, contentType, context);
  const parameters = [...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []), ...(Array.isArray(operation.parameters) ? operation.parameters : [])]
    .slice(0, MAX_PARAMETERS)
    .map((parameter) => parameterValue(document, parameter, context))
    .filter(Boolean);
  const headers = {};
  if (response.headers && typeof response.headers === "object" && !Array.isArray(response.headers)) {
    for (const [name, header] of Object.entries(response.headers).slice(0, 10)) {
      const value = schemaValue(document, header?.schema || {}, context, context.stack);
      headers[name] = value === null || ["string", "number", "boolean"].includes(typeof value) ? String(value) : JSON.stringify(value);
    }
  }
  return {
    operationId: operation.operationId === undefined ? `${httpMethod}_${path}`.slice(0, 200) : requireText(operation.operationId, "operationId", { max: 200 }),
    httpMethod: httpMethod.toUpperCase(),
    path: path.slice(0, 300),
    status,
    ...(contentType ? { contentType } : {}),
    body: body === undefined ? null : body,
    headers,
    parameters,
  };
}

export async function executeGroup1ApiTool(name, args = {}) {
  if (name !== "api.mock") throw p2Error(`Unknown group 1 API tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
  const document = jsonObject(args.document, "document");
  if (!document.openapi && !document.swagger && !document.paths) invalid("document must be an OpenAPI or Swagger JSON object.", "API_MOCK_DOCUMENT_INVALID");
  const paths = jsonObject(document.paths, "document.paths");
  if (Object.keys(paths).length > MAX_PATHS) invalid(`OpenAPI document contains more than ${MAX_PATHS} paths.`, "API_MOCK_TOO_MANY_PATHS", 413);
  const method = args.method === undefined ? null : requireText(args.method, "method", { max: 20 }).toLowerCase();
  if (method && !HTTP_METHODS.includes(method)) invalid(`Unsupported HTTP method: ${method}.`, "API_MOCK_METHOD_INVALID");
  const pathFilter = args.path === undefined ? null : requireText(args.path, "path", { max: 300 });
  const operationIdFilter = args.operationId === undefined ? null : requireText(args.operationId, "operationId", { max: 200 });
  const maxMocks = requireNumber(args.maxMocks === undefined ? 20 : args.maxMocks, "maxMocks", { min: 1, max: MAX_MOCKS, integer: true });
  const includeParameters = requireBoolean(args.includeParameters, "includeParameters", true);
  const context = { warnings: [], stack: new Set() };
  const candidates = [];
  for (const path of Object.keys(paths).sort()) {
    if (pathFilter !== null && path !== pathFilter) continue;
    const pathItem = jsonObject(paths[path], `paths.${path}`);
    for (const httpMethod of HTTP_METHODS) {
      if (!Object.hasOwn(pathItem, httpMethod)) continue;
      if (method !== null && method !== httpMethod) continue;
      const operation = jsonObject(pathItem[httpMethod], `paths.${path}.${httpMethod}`);
      if (operationIdFilter !== null && operation.operationId !== operationIdFilter) continue;
      candidates.push({ path, pathItem, httpMethod, operation });
    }
  }
  const boundedCandidates = candidates.slice(0, MAX_OPERATIONS);
  const mocks = [];
  for (const candidate of boundedCandidates) {
    const mock = makeMock(document, candidate.path, candidate.pathItem, candidate.httpMethod, candidate.operation, { ...args, status: args.status === undefined ? undefined : String(args.status) }, context);
    if (mock) mocks.push(includeParameters ? mock : { ...mock, parameters: [] });
    if (mocks.length >= maxMocks) break;
  }
  return {
    documentFormat: document.openapi ? "openapi" : document.swagger ? "swagger" : "paths",
    matchedOperationCount: candidates.length,
    mockCount: mocks.length,
    truncated: candidates.length > boundedCandidates.length || candidates.length > mocks.length,
    mocks,
    warnings: context.warnings.slice(0, 50),
    method: "deterministic OpenAPI/Swagger stub generation from supplied JSON and bounded local $ref resolution; no HTTP listener, network fetch, or code execution",
    limitations: "JSON OpenAPI/Swagger subset only; external refs/examples are not fetched, generated values are placeholders, and no server is started.",
  };
}

export const GROUP1_API_TOOL_REGISTRY = [
  {
    name: "api.mock",
    category: "developer",
    description: "APIMock: generate deterministic response stubs from supplied OpenAPI/Swagger JSON with bounded local refs; no listener or network.",
    inputSchema: {
      type: "object",
      properties: {
        document: { description: "Supplied OpenAPI/Swagger JSON object or JSON string; at most 500000 characters." },
        method: { type: "string", maxLength: 20 },
        path: { type: "string", maxLength: 300 },
        operationId: { type: "string", maxLength: 200 },
        status: { type: ["string", "integer"] },
        contentType: { type: "string", maxLength: 200 },
        maxMocks: { type: "integer", minimum: 1, maximum: MAX_MOCKS, default: 20 },
        includeParameters: { type: "boolean", default: true },
      },
      required: ["document"],
    },
  },
];

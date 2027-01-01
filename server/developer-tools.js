import { inferSchema, validateSchema } from "./validation.js";
import { detectFormat, parseData } from "./data-tools.js";

function developerError(message, code = "DEVELOPER_INVALID_REQUEST", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw developerError(`${label} must be an object.`);
  return value;
}

export async function executeDeveloperTool(name, args = {}) {
  requireObject(args, "arguments");
  if (name === "response.validate") {
    if (!Object.hasOwn(args, "value")) throw developerError("value is required.");
    if (!args.schema || typeof args.schema !== "object" || Array.isArray(args.schema)) throw developerError("schema must be an object.");
    return validateSchema(args.value, args.schema);
  }
  if (name === "schema.infer") {
    let value;
    if (Object.hasOwn(args, "value")) value = args.value;
    else if (Object.hasOwn(args, "data")) {
      const format = args.from || detectFormat(args.data, args.filename);
      value = typeof args.data === "string" ? parseData(args.data, format) : args.data;
    } else throw developerError("value or data is required.");
    return {
      schema: inferSchema(value),
      method: "deterministic structure inference; examples and source values are not returned",
      warnings: value && typeof value === "object" && Object.keys(value).length > 100
        ? ["Object properties were capped at 100 during inference."]
        : [],
    };
  }
  throw developerError(`Unknown developer tool: ${name}`, "DEVELOPER_UNKNOWN_TOOL", 404);
}

export const DEVELOPER_TOOL_REGISTRY = [
  {
    name: "response.validate",
    category: "developer",
    description: "ResponseValidator: validate a supplied value against a bounded JSON Schema subset without returning the value.",
    inputSchema: {
      type: "object",
      properties: { value: {}, schema: { type: "object" } },
      required: ["value", "schema"],
    },
  },
  {
    name: "schema.infer",
    category: "developer",
    description: "SchemaInfer: infer a compact schema from supplied JSON-compatible data or supported text formats.",
    inputSchema: {
      type: "object",
      properties: { value: {}, data: {}, from: { type: "string" }, filename: { type: "string" } },
    },
  },
];

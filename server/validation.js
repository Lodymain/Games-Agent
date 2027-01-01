import { isDeepStrictEqual } from "node:util";

const MAX_ERRORS = 50;
const MAX_DEPTH = 30;
const MAX_PATTERN_LENGTH = 200;
const MAX_REGEX_INPUT = 200;

function error(path, message) {
  return { path: path || "$", message: String(message).slice(0, 300) };
}

function valueType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
}

function matchesType(value, expected) {
  const types = Array.isArray(expected) ? expected : [expected];
  return types.some((type) => {
    if (type === "any") return true;
    if (type === "number") return typeof value === "number" && Number.isFinite(value);
    if (type === "integer") return Number.isInteger(value);
    if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
    return valueType(value) === type;
  });
}

function addError(errors, path, message) {
  if (errors.length < MAX_ERRORS) errors.push(error(path, message));
}

// Avoid running user-supplied expressions with nested/unbounded quantifiers.
// This is intentionally a conservative subset, not a full regex engine.
export function regexIsConservative(pattern) {
  if (typeof pattern !== "string" || pattern.length > MAX_PATTERN_LENGTH) return false;
  if (/\\[0-9]|\\k|\(\?(?!:)/.test(pattern)) return false;
  if (/[*+?]{2}|\*[+?]|\+[*?]|\?[*+?]/.test(pattern)) return false;
  if (/\{[0-9]+,\}/.test(pattern)) return false;

  // Inspect group contents with a small scanner rather than a regular
  // expression so escaped parentheses and character classes are not confused
  // with group syntax. A quantified group must contain one simple atom sequence:
  // no alternation, nested group, or quantifier of its own.
  const stack = [];
  const groups = [];
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "\\") { index += 1; continue; }
    if (character === "[") { inClass = true; continue; }
    if (character === "]" && inClass) { inClass = false; continue; }
    if (inClass) continue;
    if (character === "(") { stack.push(index); continue; }
    if (character !== ")") continue;
    const start = stack.pop();
    if (start === undefined) return false;
    const contentStart = pattern[start + 1] === "?" && pattern[start + 2] === ":" ? start + 3 : start + 1;
    const content = pattern.slice(contentStart, index);
    let quantifier = "";
    const next = pattern[index + 1];
    if (["*", "+", "?"].includes(next)) quantifier = next;
    else if (next === "{") {
      const match = pattern.slice(index + 1).match(/^\{[0-9]+(?:,[0-9]+)?\}/);
      if (match) quantifier = match[0];
    }
    groups.push({ content, quantifier });
  }
  if (stack.length || inClass) return false;
  for (const group of groups) {
    if (!group.quantifier) continue;
    if (/[()*+?|]/.test(group.content) || /\{[0-9]/.test(group.content)) return false;
  }
  // More than two unbounded quantifiers can create avoidable polynomial
  // backtracking even when they are not nested. Bounded {m,n} quantifiers are
  // still allowed, and the caller separately limits pattern/input sizes.
  const unbounded = pattern.replace(/\\./g, "").replace(/\[[^\]]*\]/g, "").match(/[*+]/g) || [];
  return unbounded.length <= 2;
}

function validate(patternValue, schema, path, errors, depth) {
  if (errors.length >= MAX_ERRORS || depth > MAX_DEPTH) {
    addError(errors, path, "Validation depth or error limit exceeded.");
    return;
  }
  if (schema === true || schema === undefined) return;
  if (schema === false) {
    addError(errors, path, "Value is not allowed by this schema.");
    return;
  }
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    addError(errors, path, "Schema must be an object or boolean.");
    return;
  }

  if (schema.allOf !== undefined) {
    if (!Array.isArray(schema.allOf)) addError(errors, path, "allOf must be an array.");
    else for (const part of schema.allOf) validate(patternValue, part, path, errors, depth + 1);
  }
  if (schema.anyOf !== undefined) {
    if (!Array.isArray(schema.anyOf)) addError(errors, path, "anyOf must be an array.");
    else {
      const matches = schema.anyOf.some((part) => {
        const candidateErrors = [];
        validate(patternValue, part, path, candidateErrors, depth + 1);
        return candidateErrors.length === 0;
      });
      if (!matches) addError(errors, path, "Value does not match any anyOf schema.");
    }
  }
  if (schema.oneOf !== undefined) {
    if (!Array.isArray(schema.oneOf)) addError(errors, path, "oneOf must be an array.");
    else {
      const matches = schema.oneOf.filter((part) => {
        const candidateErrors = [];
        validate(patternValue, part, path, candidateErrors, depth + 1);
        return candidateErrors.length === 0;
      }).length;
      if (matches !== 1) addError(errors, path, "Value must match exactly one oneOf schema.");
    }
  }
  if (schema.not !== undefined) {
    const candidateErrors = [];
    validate(patternValue, schema.not, path, candidateErrors, depth + 1);
    if (candidateErrors.length === 0) addError(errors, path, "Value matches a forbidden not schema.");
  }

  if (schema.type !== undefined && !matchesType(patternValue, schema.type)) {
    addError(errors, path, `Expected type ${Array.isArray(schema.type) ? schema.type.join("|") : schema.type}.`);
    return;
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.some((entry) => isDeepStrictEqual(entry, patternValue)))) {
    addError(errors, path, "Value is not in the allowed enum.");
  }
  if (Object.hasOwn(schema, "const") && !isDeepStrictEqual(schema.const, patternValue)) {
    addError(errors, path, "Value does not match const.");
  }

  if (typeof patternValue === "string") {
    if (schema.minLength !== undefined && patternValue.length < schema.minLength) addError(errors, path, `Minimum length is ${schema.minLength}.`);
    if (schema.maxLength !== undefined && patternValue.length > schema.maxLength) addError(errors, path, `Maximum length is ${schema.maxLength}.`);
    if (schema.pattern !== undefined) {
      if (typeof schema.pattern !== "string" || schema.pattern.length > MAX_PATTERN_LENGTH) {
        addError(errors, path, "pattern must be a string of at most 200 characters.");
      } else if (!regexIsConservative(schema.pattern)) {
        addError(errors, path, "pattern uses an unsupported or unsafe regular-expression construct.");
      } else {
        try {
          if (!new RegExp(schema.pattern, "u").test(patternValue.slice(0, MAX_REGEX_INPUT))) addError(errors, path, "String does not match pattern.");
        } catch {
          addError(errors, path, "pattern is not a valid regular expression.");
        }
      }
    }
  }

  if (typeof patternValue === "number" && Number.isFinite(patternValue)) {
    if (schema.minimum !== undefined && patternValue < schema.minimum) addError(errors, path, `Minimum is ${schema.minimum}.`);
    if (schema.maximum !== undefined && patternValue > schema.maximum) addError(errors, path, `Maximum is ${schema.maximum}.`);
    if (schema.exclusiveMinimum !== undefined && patternValue <= schema.exclusiveMinimum) addError(errors, path, `Must be greater than ${schema.exclusiveMinimum}.`);
    if (schema.exclusiveMaximum !== undefined && patternValue >= schema.exclusiveMaximum) addError(errors, path, `Must be less than ${schema.exclusiveMaximum}.`);
    if (schema.multipleOf !== undefined && Number.isFinite(schema.multipleOf) && schema.multipleOf !== 0) {
      const quotient = patternValue / schema.multipleOf;
      if (Math.abs(quotient - Math.round(quotient)) > 1e-9) addError(errors, path, "Must be a multiple of " + schema.multipleOf + ".");
    }
  }

  if (Array.isArray(patternValue)) {
    if (schema.minItems !== undefined && patternValue.length < schema.minItems) addError(errors, path, `Minimum items is ${schema.minItems}.`);
    if (schema.maxItems !== undefined && patternValue.length > schema.maxItems) addError(errors, path, `Maximum items is ${schema.maxItems}.`);
    if (schema.uniqueItems === true) {
      const seen = new Set();
      for (const item of patternValue.slice(0, 1000)) {
        const key = JSON.stringify(item);
        if (seen.has(key)) {
          addError(errors, path, "Array items must be unique.");
          break;
        }
        seen.add(key);
      }
    }
    if (schema.items) {
      const limit = Math.min(patternValue.length, 100);
      for (let index = 0; index < limit; index += 1) validate(patternValue[index], schema.items, `${path}[${index}]`, errors, depth + 1);
    }
  }

  if (patternValue && typeof patternValue === "object" && !Array.isArray(patternValue)) {
    const entries = Object.entries(patternValue);
    if (schema.minProperties !== undefined && entries.length < schema.minProperties) addError(errors, path, `Minimum properties is ${schema.minProperties}.`);
    if (schema.maxProperties !== undefined && entries.length > schema.maxProperties) addError(errors, path, `Maximum properties is ${schema.maxProperties}.`);
    if (schema.required !== undefined && !Array.isArray(schema.required)) addError(errors, path, "required must be an array.");
    else for (const key of schema.required || []) {
      if (!Object.hasOwn(patternValue, key)) addError(errors, path, `Required property ${key} is missing.`);
    }
    const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties) ? schema.properties : {};
    for (const [key, value] of entries.slice(0, 100)) {
      if (Object.hasOwn(properties, key)) validate(value, properties[key], `${path}.${key}`, errors, depth + 1);
      else if (schema.additionalProperties === false) addError(errors, `${path}.${key}`, "Additional property is not allowed.");
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object") validate(value, schema.additionalProperties, `${path}.${key}`, errors, depth + 1);
    }
  }
}

export function validateSchema(value, schema) {
  const errors = [];
  validate(value, schema, "$", errors, 0);
  return { valid: errors.length === 0, errors };
}

function mergeSchemas(left, right) {
  if (!left) return right;
  if (!right) return left;
  if (isDeepStrictEqual(left, right)) return left;
  const leftTypes = Array.isArray(left.type) ? left.type : left.type ? [left.type] : [];
  const rightTypes = Array.isArray(right.type) ? right.type : right.type ? [right.type] : [];
  const types = [...new Set([...leftTypes, ...rightTypes])];
  const merged = { ...left, ...right };
  if (types.length) merged.type = types.length === 1 ? types[0] : types;
  if (left.properties || right.properties) {
    const properties = Object.fromEntries([
      ...Object.entries(left.properties || {}),
      ...Object.entries(right.properties || {}),
    ]);
    for (const key of Object.keys(left.properties || {})) {
      if (right.properties?.[key]) properties[key] = mergeSchemas(left.properties[key], right.properties[key]);
    }
    merged.properties = properties;
    const leftRequired = Array.isArray(left.required) ? left.required : Object.keys(left.properties || {});
    const rightRequired = Array.isArray(right.required) ? right.required : Object.keys(right.properties || {});
    merged.required = leftRequired.filter((key) => rightRequired.includes(key));
    merged.additionalProperties = false;
  }
  if (left.items || right.items) merged.items = mergeSchemas(left.items, right.items);
  return merged;
}

export function inferSchema(value, depth = 0) {
  if (depth > 20) return { type: "object", description: "Maximum inference depth reached." };
  if (value === null) return { type: "null" };
  if (Array.isArray(value)) {
    const items = value.slice(0, 100).reduce((schema, item) => mergeSchemas(schema, inferSchema(item, depth + 1)), null);
    return { type: "array", items: items || {} };
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).slice(0, 100).map(([key, item]) => [key, inferSchema(item, depth + 1)]);
    const properties = Object.fromEntries(entries);
    return { type: "object", properties, required: entries.map(([key]) => key), additionalProperties: false };
  }
  if (typeof value === "number" && Number.isInteger(value)) return { type: "integer" };
  return { type: typeof value };
}

export function verifyResult(result, schema, expected) {
  const validation = schema === undefined ? { valid: true, errors: [] } : validateSchema(result, schema);
  const hasExpected = arguments.length >= 3;
  const expectedMatch = hasExpected ? isDeepStrictEqual(result, expected) : undefined;
  return {
    valid: validation.valid && (!hasExpected || expectedMatch),
    errors: validation.errors,
    ...(hasExpected ? { expectedMatch } : {}),
  };
}

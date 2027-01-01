import test from "node:test";
import assert from "node:assert/strict";
import { executeP2Tool } from "../server/p2-tools.js";
import { GROUP1_API_TOOL_REGISTRY } from "../server/group1-api-tools.js";
import { group1OpenApi } from "./group1-fixtures.js";

const call = (name, args) => executeP2Tool(name, args);
async function expectError(name, args, code) {
  await assert.rejects(call(name, args), (error) => {
    if (code) assert.equal(error.code, code);
    return true;
  });
}

test("api.mock is registered with bounded OpenAPI inputs", () => {
  assert.equal(GROUP1_API_TOOL_REGISTRY.length, 1);
  assert.equal(GROUP1_API_TOOL_REGISTRY[0].name, "api.mock");
  assert.deepEqual(GROUP1_API_TOOL_REGISTRY[0].inputSchema.required, ["document"]);
  assert.equal(GROUP1_API_TOOL_REGISTRY[0].inputSchema.properties.maxMocks.maximum, 20);
});

test("api.mock generates deterministic OpenAPI stubs with local refs and redacted parameters", async () => {
  const first = await call("api.mock", { document: group1OpenApi(), maxMocks: 1 });
  const second = await call("api.mock", { document: group1OpenApi(), maxMocks: 1 });
  assert.deepEqual(first, second);
  assert.equal(first.matchedOperationCount, 1);
  assert.equal(first.mocks[0].httpMethod, "GET");
  assert.equal(first.mocks[0].status, "200");
  assert.deepEqual(first.mocks[0].body, { id: 0, name: "string", tags: ["string"] });
  assert.equal(first.mocks[0].parameters.find((parameter) => parameter.name === "X-Token").value, "[redacted]");
  assert.match(first.method, /no HTTP listener, network fetch/);

  const filtered = await call("api.mock", { document: group1OpenApi(), method: "GET", path: "/users/{id}", operationId: "getUser", status: 200, includeParameters: false });
  assert.equal(filtered.mockCount, 1);
  assert.deepEqual(filtered.mocks[0].parameters, []);
});

test("api.mock supports Swagger 2 schemas and recursive local refs without hanging", async () => {
  const swagger = {
    swagger: "2.0",
    paths: { "/ping": { get: { responses: { 200: { schema: { type: "object", properties: { ok: { type: "boolean" } } } } } } } },
  };
  const result = await call("api.mock", { document: swagger });
  assert.deepEqual(result.mocks[0].body, { ok: true });
  const recursive = group1OpenApi();
  recursive.components.schemas.User.properties.name = { $ref: "#/components/schemas/User" };
  const recursiveResult = await call("api.mock", { document: recursive });
  assert.equal(recursiveResult.mocks[0].body.name, null);
  assert.ok(recursiveResult.warnings.some((warning) => warning.includes("Recursive")));
});

test("api.mock rejects invalid, excessive, and hostile documents without fetching them", async () => {
  await expectError("api.mock", { document: "not json" }, "API_MOCK_JSON_INVALID");
  await expectError("api.mock", { document: { openapi: "3.0.0" } }, "P2_INVALID_REQUEST");
  await expectError("api.mock", { document: group1OpenApi(), maxMocks: 21 }, "P2_INVALID_REQUEST");
  await expectError("api.mock", { document: group1OpenApi(), status: 599 }, "API_MOCK_RESPONSE_NOT_FOUND");
  const external = group1OpenApi();
  external.components.schemas.User.properties.name = { $ref: "https://example.com/schema.json" };
  await expectError("api.mock", { document: external }, "API_MOCK_EXTERNAL_REF");
  const missing = group1OpenApi();
  missing.components.schemas.User.properties.name = { $ref: "#/components/schemas/Missing" };
  await expectError("api.mock", { document: missing }, "API_MOCK_REF_INVALID");
  const manyPaths = { openapi: "3.0.0", paths: Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`/${index}`, { get: { responses: {} } }])) };
  await expectError("api.mock", { document: manyPaths }, "API_MOCK_TOO_MANY_PATHS");
  await expectError("api.mock", { document: "x".repeat(500001) }, "P2_INPUT_TOO_LARGE");
  const hostile = JSON.parse('{"openapi":"3.0.0","paths":{},"__proto__":{"polluted":true}}');
  await expectError("api.mock", { document: hostile }, "P2_UNSAFE_KEY");
  assert.equal({}.polluted, undefined);
});

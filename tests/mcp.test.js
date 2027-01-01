import test from "node:test";
import assert from "node:assert/strict";
import { handleMcpMessage } from "../mcp/server.js";

test("MCP server lists tools", async () => {
  const response = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
  });
  assert.equal(response.result.tools.length, 101);
  const speechTool = response.result.tools.find((tool) => tool.name === "synthesize_speech");
  assert.ok(speechTool);
  assert.ok(speechTool.inputSchema.properties.bitrate.enum.includes(128));
  assert.equal(speechTool.inputSchema.properties.speed.minimum, 0.5);
  assert.ok(response.result.tools.some((tool) => tool.name === "mesh.create"));
  assert.ok(response.result.tools.some((tool) => tool.name === "sprite.create"));
  assert.ok(response.result.tools.some((tool) => tool.name === "web.navigate"));
  assert.ok(response.result.tools.some((tool) => tool.name === "web.login"));
  assert.ok(response.result.tools.some((tool) => tool.name === "code.python_ast"));
  assert.ok(response.result.tools.some((tool) => tool.name === "code.javascript_ast"));
  assert.ok(response.result.tools.some((tool) => tool.name === "code.typescript_ast"));
  assert.ok(response.result.tools.some((tool) => tool.name === "context.smart_context"));
  assert.ok(response.result.tools.some((tool) => tool.name === "context.manager"));
  assert.ok(response.result.tools.some((tool) => tool.name === "db.sqlite"));
  assert.ok(response.result.tools.some((tool) => tool.name === "db.postgres"));
  assert.ok(response.result.tools.some((tool) => tool.name === "code.rust_metrics"));
  assert.ok(response.result.tools.some((tool) => tool.name === "memory.vault"));
  assert.ok(response.result.tools.some((tool) => tool.name === "knowledge.graph"));
});

test("MCP server identifies as XZARVON", async () => {
  const response = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "branding-test", version: "1.0.0" },
    },
  });
  assert.equal(response.result.serverInfo.name, "XZARVON");
});

test("MCP creative tools execute mesh and sprite requests", async () => {
  const meshResponse = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "mesh.create",
      arguments: { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] },
    },
  });
  assert.equal(meshResponse.error, undefined);
  assert.equal(meshResponse.result.structuredContent.stats.triangleCount, 1);

  const spriteResponse = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "sprite.create",
      arguments: { width: 1, height: 1, color: "#ff0000" },
    },
  });
  assert.equal(spriteResponse.error, undefined);
  assert.equal(spriteResponse.result.structuredContent.format, "png");
  assert.ok(spriteResponse.result.structuredContent.url.startsWith("/api/artifacts/"));

  const discoveryResponse = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "list_agent_tools", arguments: { category: "sprites" } },
  });
  assert.ok(discoveryResponse.result.structuredContent.tools.every((tool) => tool.inputSchema === undefined));
});

test("MCP optimization tool returns a speech plan", async () => {
  const response = await handleMcpMessage({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "optimize_speech_text",
      arguments: { text: "Well, hello. This is a test." },
    },
  });
  assert.equal(response.error, undefined);
  assert.ok(response.result.structuredContent.plan.speechText.length > 0);
});

import { estimateTokens } from "./token-budget.js";
import { WEB_TOOL_REGISTRY } from "./web-tool-registry.js";
import { CODE_TOOL_REGISTRY } from "./code-tool-registry.js";
import { CONTEXT_TOOL_REGISTRY } from "./context-tool-registry.js";
import { DATABASE_TOOL_REGISTRY } from "./database-tool-registry.js";
import { MEMORY_TOOL_REGISTRY } from "./memory-tool-registry.js";
import { DATA_TOOL_REGISTRY } from "./data-tools.js";
import { DEVELOPER_TOOL_REGISTRY } from "./developer-tools.js";
import { ARTIFACT_TOOL_REGISTRY } from "./artifact-manager.js";
import { HUB_TOOL_REGISTRY } from "./hub-tools.js";
import { P2_TOOL_REGISTRY } from "./p2-tools.js";
import { WORKSPACE_TOOL_REGISTRY } from "./workspace.js";

const meshSchema = {
  type: "object",
  properties: {
    vertices: {
      type: "array",
      description: "Arbitrary 3D vertices as [x, y, z] arrays.",
      items: { type: "array", minItems: 3, maxItems: 3, items: { type: "number" } },
    },
    faces: {
      type: "array",
      description: "Faces as arrays of zero-based vertex indices.",
      items: { type: "array", minItems: 3, items: { type: "integer" } },
    },
  },
  required: ["vertices", "faces"],
};

const meshReferenceSchema = {
  type: "object",
  properties: {
    mesh: meshSchema,
    vertices: meshSchema.properties.vertices,
    faces: meshSchema.properties.faces,
  },
  anyOf: [{ required: ["mesh"] }, { required: ["vertices", "faces"] }],
};

const spriteSchema = {
  type: "object",
  properties: {
    width: { type: "integer", minimum: 1, maximum: 1024 },
    height: { type: "integer", minimum: 1, maximum: 1024 },
    pixels: {
      type: "array",
      description: "Rows of hex colors, flat RGBA values, or palette indices.",
    },
    palette: { type: "array" },
    color: { type: "string" },
    includeData: { type: "boolean", description: "Include base64 PNG data in JSON." },
    includePixels: { type: "boolean", description: "Include updated hex pixel rows for chaining tools." },
  },
  required: ["width", "height"],
};

export const TOOL_REGISTRY = [
  {
    name: "mesh.create",
    category: "3d",
    description: "Create an arbitrary mesh from explicit vertices and faces. No primitive presets.",
    inputSchema: meshReferenceSchema,
    example: { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] },
  },
  {
    name: "mesh.grid",
    category: "3d",
    description: "Create quad topology from an arbitrary grid of points.",
    inputSchema: {
      type: "object",
      properties: {
        rows: { type: "integer", minimum: 2 },
        columns: { type: "integer", minimum: 2 },
        points: { type: "array" },
      },
      required: ["rows", "columns", "points"],
    },
  },
  {
    name: "mesh.transform",
    category: "3d",
    description: "Translate, rotate, and scale an existing mesh.",
    inputSchema: {
      ...meshReferenceSchema,
      properties: {
        ...meshReferenceSchema.properties,
        translate: { type: "array", items: { type: "number" } },
        rotate: { type: "array", description: "Euler angles in radians." },
        scale: { type: ["number", "array"] },
      },
    },
  },
  {
    name: "mesh.stats",
    category: "3d",
    description: "Inspect vertex count, triangle count, bounds, and degenerate faces.",
    inputSchema: meshReferenceSchema,
  },
  {
    name: "mesh.export_obj",
    category: "3d",
    description: "Export a mesh as Wavefront OBJ text.",
    inputSchema: meshReferenceSchema,
  },
  {
    name: "mesh.export_glb",
    category: "3d",
    description: "Export a triangulated mesh as a binary glTF 2.0 file.",
    inputSchema: meshReferenceSchema,
  },
  {
    name: "sprite.create",
    category: "sprites",
    description: "Create or edit a pixel sprite and export it as PNG.",
    inputSchema: spriteSchema,
    example: { width: 2, height: 2, pixels: [["#ff0000", "#00ff00"], ["#0000ff", "#ffffff"]] },
  },
  {
    name: "sprite.operations",
    category: "sprites",
    description: "Draw lines, rectangles, flood fill, scale, flip, and rotate sprites.",
    inputSchema: {
      type: "object",
      properties: {
        sprite: spriteSchema,
        includeData: { type: "boolean" },
        includePixels: { type: "boolean" },
        operations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["line", "rect", "fill", "scale", "flip", "rotate"] },
              start: { type: "array" },
              end: { type: "array" },
              color: { type: "string" },
              filled: { type: "boolean" },
              scale: { type: "integer" },
              direction: { type: "string" },
            },
          },
        },
      },
      required: ["sprite", "operations"],
    },
  },
  {
    name: "sprite.sheet",
    category: "sprites",
    description: "Combine multiple sprites into a PNG sprite sheet with frame metadata.",
    inputSchema: {
      type: "object",
      properties: {
        sprites: { type: "array", items: spriteSchema },
        includeData: { type: "boolean" },
        columns: { type: "integer", minimum: 1 },
        spacing: { type: "integer", minimum: 0 },
      },
      required: ["sprites"],
    },
  },
  {
    name: "text.optimize",
    category: "language",
    description: "Normalize narration, remove conservative filler, and estimate token savings.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" }, removeFiller: { type: "boolean" }, deduplicate: { type: "boolean" } },
      required: ["text"],
    },
  },
  {
    name: "text.quality",
    category: "language",
    description: "Check narration clarity, repetition, generic phrases, and sentence length.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  ...WEB_TOOL_REGISTRY,
  ...CODE_TOOL_REGISTRY,
  ...CONTEXT_TOOL_REGISTRY,
  ...DATABASE_TOOL_REGISTRY,
  ...MEMORY_TOOL_REGISTRY,
  ...DATA_TOOL_REGISTRY,
  ...DEVELOPER_TOOL_REGISTRY,
  ...ARTIFACT_TOOL_REGISTRY,
  ...HUB_TOOL_REGISTRY,
  ...P2_TOOL_REGISTRY,
  ...WORKSPACE_TOOL_REGISTRY,
];

export function listToolRegistry(category) {
  return category ? TOOL_REGISTRY.filter((tool) => tool.category === category) : TOOL_REGISTRY;
}

export function listToolSummaries(category) {
  return listToolRegistry(category).map(({ name, category: toolCategory, description }) => ({
    name,
    category: toolCategory,
    description,
  }));
}

export function getToolDefinition(name) {
  return TOOL_REGISTRY.find((tool) => tool.name === name);
}

export function buildToolPrompt(category) {
  const tools = listToolRegistry(category);
  const lines = tools.map((tool) => `- ${tool.name}: ${tool.description}`);
  const prompt = [
    "Use only the tools relevant to the request. Return compact JSON and avoid repeating schemas.",
    ...lines,
  ].join("\n");
  return { prompt, tools: tools.map((tool) => tool.name), estimatedTokens: estimateTokens(prompt) };
}

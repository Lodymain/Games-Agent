import path from "node:path";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  createGridMesh,
  exportGlb,
  exportObj,
  getMeshStats,
  normalizeMesh,
  transformMesh,
} from "./mesh.js";
import {
  createSprite,
  createSpriteSheet,
  drawLine,
  drawRect,
  encodePng,
  floodFill,
  flipSprite,
  rotateSprite,
  scaleSprite,
  spriteFromPixels,
} from "./sprite.js";
import { createSpeechPlan } from "./token-budget.js";
import { analyzeScript } from "./script-quality.js";
import { executeWebTool } from "./web.js";
import { executeCodeTool } from "./code-tools.js";
import { executeContextTool } from "./context-tools.js";
import { executeDatabaseTool } from "./database-tools.js";
import { executeMemoryTool } from "./memory-tools.js";
import { executeDataTool } from "./data-tools.js";
import { executeDeveloperTool } from "./developer-tools.js";
import { executeArtifactTool } from "./artifact-manager.js";
import { executeHubTool } from "./hub-tools.js";
import { listToolRegistry } from "./tool-registry.js";
import { executeP2Tool, P2_TOOL_REGISTRY } from "./p2-tools.js";
import { executeWorkspaceTool, WORKSPACE_TOOL_REGISTRY } from "./workspace.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = path.join(ROOT, "output");

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value;
}

function getMesh(value) {
  return normalizeMesh(requireObject(value, "mesh"));
}

function meshFromArguments(args) {
  return getMesh(args.mesh || (args.vertices && args.faces ? args : undefined));
}

function makeSprite(value) {
  requireObject(value, "sprite");
  if (value.pixels !== undefined) {
    return spriteFromPixels({
      width: value.width,
      height: value.height,
      pixels: value.pixels,
      palette: value.palette,
    });
  }
  return createSprite(value.width, value.height, value.color);
}

function applyOperations(sprite, operations) {
  if (!Array.isArray(operations)) throw new Error("operations must be an array.");
  for (const [index, operation] of operations.entries()) {
    if (!operation || typeof operation !== "object") {
      throw new Error(`Operation ${index} must be an object.`);
    }
    const color = operation.color || "#ffffff";
    switch (operation.type) {
      case "line":
        if (!operation.start || !operation.end) throw new Error(`Operation ${index} needs start and end.`);
        drawLine(sprite, operation.start, operation.end, color);
        break;
      case "rect":
        if (!operation.start || !operation.end) throw new Error(`Operation ${index} needs start and end.`);
        drawRect(sprite, operation.start, operation.end, color, operation.filled === true);
        break;
      case "fill":
        if (!operation.start) throw new Error(`Operation ${index} needs start.`);
        floodFill(sprite, operation.start, color);
        break;
      case "scale": {
        const scaled = scaleSprite(sprite, Number(operation.scale));
        sprite.width = scaled.width;
        sprite.height = scaled.height;
        sprite.pixels = scaled.pixels;
        break;
      }
      case "flip": {
        const flipped = flipSprite(sprite, operation.direction);
        sprite.width = flipped.width;
        sprite.height = flipped.height;
        sprite.pixels = flipped.pixels;
        break;
      }
      case "rotate": {
        const rotated = rotateSprite(sprite);
        sprite.width = rotated.width;
        sprite.height = rotated.height;
        sprite.pixels = rotated.pixels;
        break;
      }
      default:
        throw new Error(`Unknown sprite operation: ${operation.type}`);
    }
  }
  return sprite;
}

async function saveArtifact(buffer, extension, label) {
  await mkdir(OUTPUT_DIR, { recursive: true });
  const digest = createHash("sha256").update(buffer).digest("hex").slice(0, 24);
  const filename = `${label}-${digest}.${extension}`;
  const filePath = path.join(OUTPUT_DIR, filename);
  await writeFile(filePath, buffer);
  return {
    filePath,
    fileUri: `file://${filePath}`,
    filename,
    url: `/api/artifacts/${filename}`,
    bytes: buffer.length,
  };
}

function spriteRows(sprite) {
  const rows = [];
  for (let y = 0; y < sprite.height; y += 1) {
    const row = [];
    for (let x = 0; x < sprite.width; x += 1) {
      const offset = (y * sprite.width + x) * 4;
      row.push(`#${Array.from(sprite.pixels.slice(offset, offset + 4))
        .map((channel) => channel.toString(16).padStart(2, "0"))
        .join("")}`);
    }
    rows.push(row);
  }
  return rows;
}

function pngPayload(sprite, artifact, includeData, png, includePixels = false) {
  return {
    format: "png",
    mimeType: "image/png",
    ...artifact,
    metadata: { width: sprite.width, height: sprite.height },
    ...(includeData ? { data: png.toString("base64"), encoding: "base64" } : {}),
    ...(includePixels ? { sprite: { width: sprite.width, height: sprite.height, pixels: spriteRows(sprite) } } : {}),
  };
}

function meshPayload(mesh, extra = {}) {
  return {
    mesh,
    stats: getMeshStats(mesh),
    ...extra,
  };
}

/**
 * Execute a tool without coupling HTTP and MCP transports.
 * Binary results are kept separate so JSON transports never stringify a Buffer.
 */
export async function executeAgentTool(name, arguments_ = {}, context = {}) {
  const args = requireObject(arguments_, "arguments");
  if (typeof name === "string" && WORKSPACE_TOOL_REGISTRY.some((tool) => tool.name === name)) {
    return { payload: await executeWorkspaceTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && P2_TOOL_REGISTRY.some((tool) => tool.name === name)) {
    const toolContext = {
      ...context,
      listTools: typeof context.listTools === "function" ? context.listTools : () => listToolRegistry(),
      executeTool: typeof context.executeTool === "function"
        ? context.executeTool
        : (toolName, toolArgs, toolContext) => executeAgentTool(toolName, toolArgs, toolContext),
    };
    return { payload: await executeP2Tool(name, args, toolContext), binary: null, mimeType: null };
  }
  if (typeof name === "string" && name.startsWith("web.")) {
    return { payload: await executeWebTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && name.startsWith("code.")) {
    return { payload: await executeCodeTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && name.startsWith("context.")) {
    return { payload: executeContextTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && name.startsWith("db.")) {
    return { payload: await executeDatabaseTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && (name.startsWith("memory.") || name.startsWith("knowledge."))) {
    return { payload: await executeMemoryTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && name.startsWith("data.")) {
    return { payload: await executeDataTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && (name === "response.validate" || name === "schema.infer")) {
    return { payload: await executeDeveloperTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && name.startsWith("artifact.")) {
    return { payload: await executeArtifactTool(name, args), binary: null, mimeType: null };
  }
  if (typeof name === "string" && (name.startsWith("hub.") || name === "tool.make" || name === "tool.benchmark")) {
    const context = {
      listTools: () => listToolRegistry(),
      executeTool: (toolName, toolArgs, toolContext) => executeAgentTool(toolName, toolArgs, toolContext),
    };
    return { payload: await executeHubTool(name, args, context), binary: null, mimeType: null };
  }
  let mesh;
  let sprite;
  let payload;
  let binary = null;
  let mimeType = null;

  switch (name) {
    case "mesh.create":
      mesh = meshFromArguments(args);
      payload = meshPayload(mesh);
      break;
    case "mesh.grid":
      mesh = createGridMesh(args.points, Number(args.rows), Number(args.columns));
      payload = meshPayload(mesh);
      break;
    case "mesh.transform":
      mesh = transformMesh(meshFromArguments(args), {
        translate: args.translate,
        rotate: args.rotate,
        scale: args.scale,
      });
      payload = meshPayload(mesh);
      break;
    case "mesh.stats":
      payload = { stats: getMeshStats(meshFromArguments(args)) };
      break;
    case "mesh.export_obj": {
      mesh = meshFromArguments(args);
      const text = exportObj(mesh);
      const artifact = await saveArtifact(Buffer.from(text), "obj", "mesh");
      payload = { format: "obj", mimeType: "text/plain", ...artifact, text, stats: getMeshStats(mesh) };
      binary = Buffer.from(text);
      mimeType = "text/plain";
      break;
    }
    case "mesh.export_glb": {
      mesh = meshFromArguments(args);
      binary = exportGlb(mesh);
      const artifact = await saveArtifact(binary, "glb", "mesh");
      payload = {
        format: "glb",
        mimeType: "model/gltf-binary",
        ...artifact,
        stats: getMeshStats(mesh),
        ...(args.includeData ? { data: binary.toString("base64"), encoding: "base64" } : {}),
      };
      mimeType = "model/gltf-binary";
      break;
    }
    case "sprite.create":
      sprite = makeSprite(args);
      if (args.operations) applyOperations(sprite, args.operations);
      binary = encodePng(sprite);
      const createArtifact = await saveArtifact(binary, "png", "sprite");
      payload = pngPayload(sprite, createArtifact, args.includeData === true, binary, args.includePixels === true);
      mimeType = "image/png";
      break;
    case "sprite.operations":
      sprite = applyOperations(makeSprite(args.sprite), args.operations);
      binary = encodePng(sprite);
      const operationArtifact = await saveArtifact(binary, "png", "sprite");
      payload = pngPayload(sprite, operationArtifact, args.includeData === true, binary, args.includePixels === true);
      mimeType = "image/png";
      break;
    case "sprite.sheet": {
      if (!Array.isArray(args.sprites)) throw new Error("sprites must be an array.");
      const sprites = args.sprites.map(makeSprite);
      const sheet = createSpriteSheet(sprites, { columns: args.columns, spacing: args.spacing });
      const artifact = await saveArtifact(sheet.png, "png", "sprite-sheet");
      payload = {
        format: "png",
        mimeType: "image/png",
        ...artifact,
        metadata: sheet.metadata,
        ...(args.includeData ? { data: sheet.png.toString("base64"), encoding: "base64" } : {}),
      };
      binary = sheet.png;
      mimeType = "image/png";
      break;
    }
    case "text.optimize": {
      const plan = createSpeechPlan(String(args.text || ""), {
        removeFiller: args.removeFiller !== false,
        deduplicate: args.deduplicate === true,
        maxChunkCharacters: args.maxChunkCharacters,
      });
      payload = { plan, quality: analyzeScript(plan.speechText) };
      break;
    }
    case "text.quality":
      payload = { quality: analyzeScript(String(args.text || "")) };
      break;
    default:
      throw new Error(`Unknown agent tool: ${name}`);
  }

  return { payload, binary, mimeType };
}

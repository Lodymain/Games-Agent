import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { listVoices, synthesizeWav } from "../server/tts.js";
import { listVozzVoices, synthesizeVozzWav } from "../server/vozz-provider.js";
import { getProviderDefinition } from "../server/providers.js";
import { createCacheKey, DEFAULT_MP3_BITRATE, MP3_BITRATES, getWavMetadata, normalizeBitrate, wavToMp3 } from "../server/audio.js";
import { createSpeechPlan } from "../server/token-budget.js";
import { analyzeScript } from "../server/script-quality.js";
import { executeAgentTool } from "../server/agent-tools.js";
import { TOOL_REGISTRY, buildToolPrompt, listToolSummaries } from "../server/tool-registry.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = path.join(ROOT, "output");

const TOOLS = [
  {
    name: "synthesize_speech",
    description: "Convert text into a downloadable WAV or MP3 audio file.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The final narration text." },
        provider: { type: "string", enum: ["mespeak", "vozz-pt"], description: "Optional local speech provider." },
        voice: { type: "string", description: "Voice ID, for example en-us, pt, clara, or bruno." },
        format: { type: "string", enum: ["wav", "mp3"] },
        bitrate: { type: "number", enum: [...MP3_BITRATES], description: "Standard MP3 CBR bitrate in kbps (default: 128); supported values depend on the audio sample rate." },
        speed: { type: "number", minimum: 0.5, maximum: 300, description: "Provider-specific: 80-300 for mespeak, 0.5-2 for vozz-pt." },
        pitch: { type: "number", minimum: 0, maximum: 99 },
        amplitude: { type: "number", minimum: 0, maximum: 100 },
        wordgap: { type: "number", minimum: 0, maximum: 20 },
      },
      required: ["text"],
    },
  },
  {
    name: "optimize_speech_text",
    description: "Clean narration text and estimate token/context savings.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        removeFiller: { type: "boolean" },
        deduplicate: { type: "boolean" },
      },
      required: ["text"],
    },
  },
  {
    name: "list_voices",
    description: "List the available local speech voices for a provider.",
    inputSchema: {
      type: "object",
      properties: { provider: { type: "string", enum: ["mespeak", "vozz-pt"] } },
    },
  },
];

TOOLS.push(
  ...TOOL_REGISTRY.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  })),
  {
    name: "list_agent_tools",
    description: "List reusable mesh, sprite, language, web, code, context, database, memory, data, developer, artifact, hub, and workspace file tools without loading their schemas.",
    inputSchema: {
      type: "object",
      properties: { category: { type: "string", enum: ["3d", "sprites", "language", "web", "code", "context", "database", "memory", "data", "developer", "artifacts", "hub", "files"] } },
    },
  },
  {
    name: "get_agent_prompt",
    description: "Get a compact instruction prompt for a tool category.",
    inputSchema: {
      type: "object",
      properties: { category: { type: "string", enum: ["3d", "sprites", "language", "web", "code", "context", "database", "memory", "data", "developer", "artifacts", "hub", "files"] } },
    },
  },
);

function textResult(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

async function synthesizeTool(arguments_) {
  const text = String(arguments_.text || "").trim();
  if (!text) throw new Error("The text argument is required.");
  if (text.length > 20000) throw new Error("Text must be 20000 characters or fewer.");

  const format = String(arguments_.format || "wav").toLowerCase();
  if (!["wav", "mp3"].includes(format)) throw new Error("Format must be wav or mp3.");
  const bitrate = format === "mp3"
    ? normalizeBitrate(arguments_.bitrate ?? DEFAULT_MP3_BITRATE)
    : DEFAULT_MP3_BITRATE;
  const provider = String(arguments_.provider || "mespeak");
  if (!getProviderDefinition(provider)) throw new Error(`Unknown speech provider: ${provider}`);
  const isVozz = provider === "vozz-pt";
  const plan = createSpeechPlan(text, {
    removeFiller: arguments_.removeFiller !== false,
    deduplicate: arguments_.deduplicate === true,
  });
  const settings = {
    provider,
    voice: arguments_.voice || (isVozz ? "clara" : "en-us"),
    speed: arguments_.speed ?? (isVozz ? 1 : 175),
    pitch: arguments_.pitch ?? 50,
    amplitude: arguments_.amplitude ?? 100,
    wordgap: arguments_.wordgap ?? 0,
    ...(format === "mp3" ? { bitrate } : {}),
  };
  const wav = isVozz
    ? await synthesizeVozzWav(plan.speechText, settings)
    : synthesizeWav(plan.speechText, settings);
  const audio = format === "mp3" ? await wavToMp3(wav, bitrate) : wav;
  const cacheKey = createCacheKey([plan.speechText, settings, format]);
  const filename = `${cacheKey}.${format}`;
  const audioPath = path.join(OUTPUT_DIR, filename);
  await mkdir(OUTPUT_DIR, { recursive: true });
  await writeFile(audioPath, audio);

  return textResult({
    audioPath,
    fileUri: `file://${audioPath}`,
    format,
    ...(format === "mp3" ? { bitrate } : {}),
    provider,
    bytes: audio.length,
    durationSeconds: getWavMetadata(wav).durationSeconds,
    speechText: plan.speechText,
    metrics: plan.metrics,
    quality: analyzeScript(plan.speechText),
  });
}

async function callTool(name, arguments_) {
  if (name === "synthesize_speech") return synthesizeTool(arguments_);
  if (name === "optimize_speech_text") {
    const plan = createSpeechPlan(String(arguments_.text || ""), {
      removeFiller: arguments_.removeFiller !== false,
      deduplicate: arguments_.deduplicate === true,
    });
    return textResult({ plan, quality: analyzeScript(plan.speechText) });
  }
  if (name === "list_voices") {
    const provider = String(arguments_.provider || "mespeak");
    if (provider === "vozz-pt") return textResult({ voices: listVozzVoices() });
    if (provider !== "mespeak") throw new Error(`Unknown speech provider: ${provider}`);
    return textResult({ voices: listVoices() });
  }
  if (name === "list_agent_tools") {
    return textResult({ tools: listToolSummaries(arguments_.category || undefined) });
  }
  if (name === "get_agent_prompt") {
    return textResult(buildToolPrompt(arguments_.category || undefined));
  }
  if (TOOL_REGISTRY.some((tool) => tool.name === name)) {
    const result = await executeAgentTool(name, arguments_);
    return textResult(result.payload);
  }
  throw new Error(`Unknown tool: ${name}`);
}

export async function handleMcpMessage(message) {
  if (!message || message.jsonrpc !== "2.0") {
    return {
      jsonrpc: "2.0",
      id: message?.id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC request." },
    };
  }

  if (message.method === "notifications/initialized") return null;

  if (message.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "voiceforge", version: "1.0.0" },
      },
    };
  }

  if (message.method === "ping") {
    return { jsonrpc: "2.0", id: message.id, result: {} };
  }

  if (message.method === "tools/list") {
    return { jsonrpc: "2.0", id: message.id, result: { tools: TOOLS } };
  }

  if (message.method === "tools/call") {
    try {
      const result = await callTool(
        message.params?.name,
        message.params?.arguments || {},
      );
      return { jsonrpc: "2.0", id: message.id, result };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32602, message: error.message },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id: message.id ?? null,
    error: { code: -32601, message: `Method not found: ${message.method}` },
  };
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", async (line) => {
    if (!line.trim()) return;
    let response;
    try {
      response = await handleMcpMessage(JSON.parse(line));
    } catch (error) {
      response = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error." },
      };
    }
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}

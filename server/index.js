import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { synthesizeWav, listVoices } from "./tts.js";
import { listVozzVoices, synthesizeVozzWav } from "./vozz-provider.js";
import { getProviderDefinition, listProviders } from "./providers.js";
import { createCacheKey, DEFAULT_MP3_BITRATE, getWavMetadata, normalizeBitrate, wavToMp3 } from "./audio.js";
import { createSpeechPlan } from "./token-budget.js";
import { analyzeScript, buildCreativeBrief } from "./script-quality.js";
import { executeAgentTool } from "./agent-tools.js";
import { buildToolPrompt, getToolDefinition, listToolRegistry, listToolSummaries } from "./tool-registry.js";
import { resolveArtifactDownload } from "./artifact-manager.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = path.join(ROOT, "output");
export function getServerConfig(env = process.env) {
  return {
    port: Number(env.PORT) || 8000,
    // Loopback is the safe default. Remote/preview exposure must be an explicit
    // operator choice and is not a substitute for authentication.
    host: env.HOST || "127.0.0.1",
  };
}

const { port: PORT, host: HOST } = getServerConfig();
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_TEXT_LENGTH = 20000;

const STATIC_FILES = new Map([
  ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/index.html", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/styles.css", { file: "styles.css", type: "text/css; charset=utf-8" }],
  ["/script.js", { file: "script.js", type: "text/javascript; charset=utf-8" }],
  ["/creative.js", { file: "creative.js", type: "text/javascript; charset=utf-8" }],
  ["/assets/xzarvon-icon.png", { file: "assets/xzarvon-icon.png", type: "image/png" }],
  ["/README.md", { file: "README.md", type: "text/markdown; charset=utf-8" }],
  ["/LICENSE", { file: "LICENSE", type: "text/plain; charset=utf-8" }],
  ["/PROMPTS.md", { file: "PROMPTS.md", type: "text/markdown; charset=utf-8" }],
  ["/ROADMAP.md", { file: "ROADMAP.md", type: "text/markdown; charset=utf-8" }],
  ["/LICENSE_POLICY.md", { file: "LICENSE_POLICY.md", type: "text/markdown; charset=utf-8" }],
  [
    "/THIRD_PARTY_NOTICES.md",
    { file: "THIRD_PARTY_NOTICES.md", type: "text/markdown; charset=utf-8" },
  ],
  [
    "/licenses/mespeak-GPL-3.0.txt",
    { file: "licenses/mespeak-GPL-3.0.txt", type: "text/plain; charset=utf-8" },
  ],
  [
    "/licenses/lamejs-LGPL-3.0.txt",
    { file: "licenses/lamejs-LGPL-3.0.txt", type: "text/plain; charset=utf-8" },
  ],
  [
    "/licenses/lamejs-LAME-LICENSE.txt",
    { file: "licenses/lamejs-LAME-LICENSE.txt", type: "text/plain; charset=utf-8" },
  ],
  [
    "/licenses/vozz-Apache-2.0.txt",
    { file: "licenses/vozz-Apache-2.0.txt", type: "text/plain; charset=utf-8" },
  ],
]);

await mkdir(OUTPUT_DIR, { recursive: true });

function sendJson(response, statusCode, payload, headers = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...headers,
  });
  response.end(body);
}

function sendError(response, statusCode, message, code = "REQUEST_ERROR") {
  sendJson(response, statusCode, { error: { code, message } });
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      const error = new Error("Request body is too large.");
      error.statusCode = 413;
      throw error;
    }
  }

  try {
    return JSON.parse(body || "{}");
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.statusCode = 400;
    throw error;
  }
}

function validateText(value) {
  if (typeof value !== "string" || !value.trim()) {
    const error = new Error("The text field is required.");
    error.statusCode = 400;
    throw error;
  }
  if (value.length > MAX_TEXT_LENGTH) {
    const error = new Error(`Text must be ${MAX_TEXT_LENGTH} characters or fewer.`);
    error.statusCode = 400;
    throw error;
  }
  return value;
}

function validateFormat(value) {
  const format = String(value || "wav").toLowerCase();
  if (!["wav", "mp3"].includes(format)) {
    const error = new Error("Format must be wav or mp3.");
    error.statusCode = 400;
    throw error;
  }
  return format;
}

function planOptions(body) {
  return {
    removeFiller: body.removeFiller !== false,
    deduplicate: body.deduplicate === true,
    maxChunkCharacters: body.maxChunkCharacters,
  };
}

async function fileExists(filePath) {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function synthesize(request, response, url) {
  const body = await readJson(request);
  const text = validateText(body.text);
  const format = validateFormat(body.format);
  const bitrate = format === "mp3"
    ? normalizeBitrate(body.bitrate ?? DEFAULT_MP3_BITRATE)
    : DEFAULT_MP3_BITRATE;
  const provider = String(body.provider || "mespeak");
  if (!getProviderDefinition(provider)) {
    const error = new Error(`Unknown speech provider: ${provider}`);
    error.statusCode = 400;
    throw error;
  }
  const isVozz = provider === "vozz-pt";
  const voice = String(body.voice || (isVozz ? "clara" : "en-us"));
  const settings = {
    provider,
    voice,
    speed: body.speed ?? (isVozz ? 1 : 175),
    pitch: body.pitch ?? 50,
    amplitude: body.amplitude ?? 100,
    wordgap: body.wordgap ?? 0,
    ...(format === "mp3" ? { bitrate } : {}),
  };
  const optimize = body.optimize !== false;
  const plan = optimize
    ? createSpeechPlan(text, planOptions(body))
    : {
        speechText: text.trim(),
        metrics: {
          originalTokens: null,
          optimizedTokens: null,
          savedTokens: 0,
          savedPercent: 0,
          chunkCount: 1,
          note: "Optimization was disabled for this request.",
        },
      };
  const speechText = plan.speechText;
  const cacheKey = createCacheKey([speechText, settings, format]);
  const filename = `${cacheKey}.${format}`;
  const audioPath = path.join(OUTPUT_DIR, filename);
  const metadataPath = `${audioPath}.json`;
  const cached = await fileExists(audioPath);
  let audio;
  let metadata = {};

  if (cached) {
    audio = await readFile(audioPath);
    try {
      metadata = JSON.parse(await readFile(metadataPath, "utf8"));
    } catch {
      metadata = {};
    }
  } else {
    const wav = isVozz
      ? await synthesizeVozzWav(speechText, settings)
      : synthesizeWav(speechText, settings);
    audio = format === "mp3" ? await wavToMp3(wav, bitrate) : wav;
    metadata = getWavMetadata(wav);
    await writeFile(audioPath, audio);
    await writeFile(metadataPath, JSON.stringify(metadata));
  }

  const mimeType = format === "wav" ? "audio/wav" : "audio/mpeg";
  const payload = {
    id: cacheKey,
    format,
    ...(format === "mp3" ? { bitrate } : {}),
    provider,
    voice,
    url: `/api/audio/${filename}`,
    downloadUrl: `/api/audio/${filename}?download=1`,
    mimeType,
    bytes: audio.length,
    durationSeconds: metadata.durationSeconds ?? null,
    cached,
    plan: {
      speechText,
      metrics: plan.metrics,
    },
    quality: analyzeScript(speechText),
  };

  if (url.searchParams.get("raw") === "1" || request.headers.accept?.includes("audio/")) {
    response.writeHead(200, {
      "Content-Type": mimeType,
      "Content-Length": audio.length,
      "Content-Disposition": `inline; filename="${filename}"`,
      "X-XZARVON-Cache": String(cached),
    });
    response.end(audio);
    return;
  }

  sendJson(response, 200, payload);
}

async function serveAudio(request, response, url) {
  const filename = path.basename(url.pathname);
  if (!/^[a-f0-9]{24}\.(wav|mp3)$/.test(filename)) {
    sendError(response, 404, "Audio file not found.", "NOT_FOUND");
    return;
  }

  const audioPath = path.join(OUTPUT_DIR, filename);
  if (!(await fileExists(audioPath))) {
    sendError(response, 404, "Audio file not found.", "NOT_FOUND");
    return;
  }

  const audio = await readFile(audioPath);
  const format = path.extname(filename).slice(1);
  response.writeHead(200, {
    "Content-Type": format === "wav" ? "audio/wav" : "audio/mpeg",
    "Content-Length": audio.length,
    "Content-Disposition": `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="${filename}"`,
    "Cache-Control": "public, max-age=31536000, immutable",
  });
  if (request.method === "HEAD") response.end();
  else response.end(audio);
}

async function serveArtifact(request, response, url) {
  const filename = path.basename(url.pathname);
  const legacy = /^(?:mesh|sprite|sprite-sheet)-[a-f0-9]{24}\.(?:obj|glb|png)$/.test(filename);
  let artifactPath;
  let mimeType;
  if (legacy) {
    artifactPath = path.join(OUTPUT_DIR, filename);
    const extension = path.extname(filename).slice(1);
    mimeType = extension === "png"
      ? "image/png"
      : extension === "glb"
        ? "model/gltf-binary"
        : "text/plain; charset=utf-8";
  } else {
    const artifact = await resolveArtifactDownload(filename);
    if (!artifact) {
      sendError(response, 404, "Artifact not found.", "NOT_FOUND");
      return;
    }
    artifactPath = artifact.filePath;
    mimeType = artifact.mimeType;
  }
  if (!(await fileExists(artifactPath))) {
    sendError(response, 404, "Artifact not found.", "NOT_FOUND");
    return;
  }
  const content = await readFile(artifactPath);
  response.writeHead(200, {
    "Content-Type": mimeType,
    "Content-Length": content.length,
    "Content-Disposition": `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="${filename}"`,
    "Cache-Control": "public, max-age=31536000, immutable",
  });
  if (request.method === "HEAD") response.end();
  else response.end(content);
}

async function serveStatic(request, response, pathname) {
  const staticFile = STATIC_FILES.get(pathname);
  if (!staticFile) return false;

  const content = await readFile(path.join(ROOT, staticFile.file));
  response.writeHead(200, {
    "Content-Type": staticFile.type,
    "Content-Length": content.length,
    "Cache-Control": "no-cache",
  });
  if (request.method === "HEAD") response.end();
  else response.end(content);
  return true;
}

async function runAgentTool(name, args) {
  try {
    return await executeAgentTool(name, args);
  } catch (error) {
    if (!error.statusCode) error.statusCode = 400;
    throw error;
  }
}

function sendToolResult(request, response, url, result) {
  const acceptsBinary = request.headers.accept?.includes("image/png")
    || request.headers.accept?.includes("model/gltf-binary")
    || request.headers.accept?.includes("text/plain");
  if ((url.searchParams.get("raw") === "1" || acceptsBinary) && result.binary) {
    response.writeHead(200, {
      "Content-Type": result.mimeType || "application/octet-stream",
      "Content-Length": result.binary.length,
      "Cache-Control": "no-cache",
    });
    response.end(result.binary);
    return;
  }
  sendJson(response, 200, result.payload);
}

async function handleRequest(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);

  try {
    if (request.method === "GET" && url.pathname === "/api/health") {
      sendJson(response, 200, {
        status: "ok",
        name: "XZARVON",
        engines: listProviders().map((provider) => provider.id),
        formats: ["wav", "mp3"],
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/providers") {
      sendJson(response, 200, {
        providers: listProviders(),
        voices: { mespeak: listVoices(), "vozz-pt": listVozzVoices() },
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/voices") {
      const provider = url.searchParams.get("provider") || "mespeak";
      if (provider === "vozz-pt") sendJson(response, 200, { voices: listVozzVoices() });
      else if (provider === "mespeak") sendJson(response, 200, { voices: listVoices() });
      else sendError(response, 400, `Unknown speech provider: ${provider}`, "INVALID_PROVIDER");
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/optimize") {
      const body = await readJson(request);
      try {
        const text = validateText(body.text);
        const plan = createSpeechPlan(text, planOptions(body));
        sendJson(response, 200, { plan, quality: analyzeScript(plan.speechText) });
      } catch (error) {
        if (!error.statusCode) error.statusCode = 400;
        throw error;
      }
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/brief") {
      const body = await readJson(request);
      try {
        sendJson(response, 200, { brief: buildCreativeBrief(body) });
      } catch (error) {
        if (!error.statusCode) error.statusCode = 400;
        throw error;
      }
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/synthesize") {
      await synthesize(request, response, url);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/tools") {
      const category = url.searchParams.get("category") || undefined;
      const compact = url.searchParams.get("compact") === "1";
      sendJson(response, 200, {
        tools: compact ? listToolSummaries(category) : listToolRegistry(category),
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/tools/prompt") {
      const category = url.searchParams.get("category") || undefined;
      sendJson(response, 200, buildToolPrompt(category));
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/tools/call") {
      const body = await readJson(request);
      const name = String(body.name || body.tool || "");
      if (!getToolDefinition(name)) {
        const error = new Error(`Unknown agent tool: ${name}`);
        error.statusCode = 400;
        throw error;
      }
      const result = await runAgentTool(name, body.arguments || body);
      sendToolResult(request, response, url, result);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/mesh") {
      const body = await readJson(request);
      const operation = String(body.operation || "create");
      const name = `mesh.${operation}`;
      if (!getToolDefinition(name)) {
        const error = new Error(`Unknown mesh operation: ${operation}`);
        error.statusCode = 400;
        throw error;
      }
      const args = ["create", "grid"].includes(operation)
        ? body
        : { ...body, mesh: body.mesh || { vertices: body.vertices, faces: body.faces } };
      const result = await runAgentTool(name, args);
      sendToolResult(request, response, url, result);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/sprite/sheet") {
      const body = await readJson(request);
      const result = await runAgentTool("sprite.sheet", body);
      sendToolResult(request, response, url, result);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/sprite") {
      const body = await readJson(request);
      const result = body.sprite
        ? await runAgentTool("sprite.operations", body)
        : await runAgentTool("sprite.create", body);
      sendToolResult(request, response, url, result);
      return;
    }

    if (
      (request.method === "GET" || request.method === "HEAD") &&
      url.pathname.startsWith("/api/audio/")
    ) {
      await serveAudio(request, response, url);
      return;
    }

    if (
      (request.method === "GET" || request.method === "HEAD") &&
      url.pathname.startsWith("/api/artifacts/")
    ) {
      await serveArtifact(request, response, url);
      return;
    }

    if (
      (request.method === "GET" || request.method === "HEAD") &&
      (await serveStatic(request, response, url.pathname))
    ) {
      return;
    }

    sendError(response, 404, "Route not found.", "NOT_FOUND");
  } catch (error) {
    const statusCode = error.statusCode || 500;
    if (statusCode >= 500) console.error(error);
    sendError(response, statusCode, error.message || "Unexpected server error.");
  }
}

export function createXZARVONServer() {
  return http.createServer(handleRequest);
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  createXZARVONServer().listen(PORT, HOST, () => {
    console.log(`XZARVON is running on http://${HOST}:${PORT}`);
  });
}

import { createHash } from "node:crypto";
import {
  computeFaceNormal,
  computeVertexNormals,
  getMeshStats,
  normalizeMesh,
} from "./mesh.js";
import { createSprite, encodePng, spriteFromPixels } from "./sprite.js";
import { decodePngBase64, rgbaHex } from "./png-codec.js";
import {
  assertSafeKeys,
  p2Error,
  requireArray,
  requireBoolean,
  requireEnum,
  requireNumber,
  requireObject,
  requireText,
  rounded,
} from "./p2-utils.js";
import { jsonObject as parseJsonObject } from "./group1-utils.js";

const MAX_MESH_VERTICES = 5000;
const MAX_MESH_FACES = 5000;
const MAX_FACE_VERTICES = 100;
const MAX_DIAGNOSTICS = 100;
const MAX_NORMALS = 200;
const MAX_TIMELINE_FRAMES = 120;
const MAX_TIMELINE_DIMENSION = 256;
const MAX_TIMELINE_PIXELS = 1000000;
const MAX_TIMELINE_OUTPUT_PIXELS = 4096;
const MAX_TIMELINE_PNG_BYTES = 16384;

function invalid(message, code, statusCode = 400) {
  throw p2Error(message, code, statusCode);
}

function cleanNormal(normal) {
  return normal.map((value) => {
    if (!Number.isFinite(value)) return 0;
    const roundedValue = rounded(value, 6);
    return roundedValue === 0 ? 0 : roundedValue;
  });
}

function meshInput(args) {
  let input = args.mesh;
  if (input === undefined && args.vertices !== undefined && args.faces !== undefined) input = { vertices: args.vertices, faces: args.faces };
  if (typeof input === "string") input = parseJsonObject(input, "mesh");
  else input = parseJsonObject(requireObject(input, "mesh"), "mesh");
  try {
    const mesh = normalizeMesh(input);
    if (mesh.vertices.length > MAX_MESH_VERTICES || mesh.faces.length > MAX_MESH_FACES) invalid(`Mesh exceeds ${MAX_MESH_VERTICES} vertices or ${MAX_MESH_FACES} faces.`, "MESH_DOCTOR_TOO_LARGE", 413);
    if (mesh.faces.some((face) => face.length > MAX_FACE_VERTICES)) invalid(`Mesh faces cannot exceed ${MAX_FACE_VERTICES} vertices.`, "MESH_DOCTOR_TOO_LARGE", 413);
    if (mesh.vertices.some((vertex) => vertex.some((component) => Math.abs(component) > 1e100))) invalid("Mesh coordinates exceed the safe analysis range.", "MESH_DOCTOR_COORDINATE_INVALID");
    return mesh;
  } catch (error) {
    if (error?.code) throw error;
    throw p2Error(`Invalid mesh: ${error.message}`, "MESH_DOCTOR_INVALID");
  }
}

function edgeKey(first, second) {
  return first < second ? `${first},${second}` : `${second},${first}`;
}

function faceKey(face) {
  return [...face].sort((left, right) => left - right).join(",");
}

function diagnoseMesh(mesh) {
  const edges = new Map();
  const links = mesh.vertices.map(() => new Map());
  const degenerateFaces = [];
  const duplicateFaces = [];
  const seenFaces = new Set();
  const usedVertices = new Set();
  for (const [faceIndex, face] of mesh.faces.entries()) {
    const distinct = new Set(face);
    const degenerate = face.length < 3 || distinct.size !== face.length;
    if (degenerate) degenerateFaces.push(faceIndex);
    const key = faceKey(face);
    if (seenFaces.has(key)) duplicateFaces.push(faceIndex);
    else seenFaces.add(key);
    for (const index of face) usedVertices.add(index);
    if (degenerate) continue;
    for (let index = 0; index < face.length; index += 1) {
      const first = face[index]; const second = face[(index + 1) % face.length];
      const key = edgeKey(first, second);
      if (!edges.has(key)) edges.set(key, { vertices: [Math.min(first, second), Math.max(first, second)], count: 0, faces: [] });
      const edge = edges.get(key);
      edge.count += 1;
      if (edge.faces.length < 20) edge.faces.push(faceIndex);
      const previous = face[(index - 1 + face.length) % face.length];
      const next = face[(index + 1) % face.length];
      if (previous === next) continue;
      if (!links[first].has(previous)) links[first].set(previous, new Set());
      if (!links[first].has(next)) links[first].set(next, new Set());
      links[first].get(previous).add(next);
      links[first].get(next).add(previous);
    }
  }
  const edgeValues = [...edges.values()];
  const boundaryEdges = edgeValues.filter((edge) => edge.count === 1);
  const nonManifoldEdges = edgeValues.filter((edge) => edge.count > 2);
  const nonManifoldVertices = [];
  for (const [vertex, link] of links.entries()) {
    if (!usedVertices.has(vertex)) continue;
    const linkVertices = [...link.keys()];
    if (!linkVertices.length) { nonManifoldVertices.push(vertex); continue; }
    const degreeExcess = linkVertices.some((neighbor) => link.get(neighbor).size > 2);
    const unvisited = new Set(linkVertices);
    let components = 0;
    while (unvisited.size) {
      components += 1;
      const queue = [unvisited.values().next().value];
      unvisited.delete(queue[0]);
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        for (const neighbor of link.get(queue[cursor])) if (unvisited.delete(neighbor)) queue.push(neighbor);
      }
    }
    const linkEdges = linkVertices.reduce((sum, neighbor) => sum + link.get(neighbor).size, 0) / 2;
    const validLink = components === 1 && !degreeExcess && (linkEdges === linkVertices.length - 1 || linkEdges === linkVertices.length);
    if (!validLink) nonManifoldVertices.push(vertex);
  }
  const isolatedVertices = mesh.vertices.map((_, index) => index).filter((index) => !usedVertices.has(index));
  const edgeManifold = nonManifoldEdges.length === 0;
  const vertexManifold = nonManifoldVertices.length === 0;
  const manifold = mesh.vertices.length > 0 && mesh.faces.length > 0 && edgeManifold && vertexManifold && degenerateFaces.length === 0 && duplicateFaces.length === 0;
  const issues = [];
  for (const face of degenerateFaces) issues.push({ type: "degenerate-face", face });
  for (const face of duplicateFaces) issues.push({ type: "duplicate-face", face });
  for (const edge of nonManifoldEdges) issues.push({ type: "non-manifold-edge", vertices: edge.vertices, count: edge.count, faces: edge.faces });
  for (const vertex of nonManifoldVertices) issues.push({ type: "non-manifold-vertex", vertex });
  for (const vertex of isolatedVertices) issues.push({ type: "isolated-vertex", vertex });
  return {
    manifold,
    closed: manifold && boundaryEdges.length === 0,
    open: boundaryEdges.length > 0,
    edgeManifold,
    vertexManifold,
    edgeCount: edgeValues.length,
    boundaryEdgeCount: boundaryEdges.length,
    nonManifoldEdgeCount: nonManifoldEdges.length,
    nonManifoldVertexCount: nonManifoldVertices.length,
    degenerateFaceCount: degenerateFaces.length,
    duplicateFaceCount: duplicateFaces.length,
    isolatedVertexCount: isolatedVertices.length,
    issues: issues.slice(0, MAX_DIAGNOSTICS),
    issuesTruncated: issues.length > MAX_DIAGNOSTICS,
    edges: edgeValues.filter((edge) => edge.count !== 2).slice(0, MAX_DIAGNOSTICS).map((edge) => ({ vertices: edge.vertices, count: edge.count, faces: edge.faces, kind: edge.count === 1 ? "boundary" : "non-manifold" })),
  };
}

function normalsForMesh(mesh, includeNormals) {
  if (!includeNormals) return { faceNormals: [], vertexNormals: [], normalsTruncated: false };
  const faceNormals = mesh.faces.map((face) => cleanNormal(computeFaceNormal(mesh.vertices, face)));
  const vertexNormals = computeVertexNormals(mesh).map(cleanNormal);
  return {
    faceNormals: faceNormals.slice(0, MAX_NORMALS),
    vertexNormals: vertexNormals.slice(0, MAX_NORMALS),
    normalsTruncated: faceNormals.length > MAX_NORMALS || vertexNormals.length > MAX_NORMALS,
  };
}

function safeStats(mesh) {
  if (!mesh.vertices.length || !mesh.faces.length) return null;
  return getMeshStats(mesh);
}

function repairMesh(mesh, mode) {
  let faces = mesh.faces.map((face) => [...face]);
  let duplicateFacesRemoved = 0;
  let degenerateFacesRemoved = 0;
  const deduplicate = mode === "all" || mode === "deduplicate";
  const dropDegenerate = mode === "all" || mode === "drop-degenerate";
  if (deduplicate || dropDegenerate) {
    const seen = new Set();
    faces = faces.filter((face) => {
      const degenerate = face.length < 3 || new Set(face).size !== face.length;
      if (dropDegenerate && degenerate) { degenerateFacesRemoved += 1; return false; }
      const key = faceKey(face);
      if (deduplicate && seen.has(key)) { duplicateFacesRemoved += 1; return false; }
      seen.add(key);
      return true;
    });
  }
  let vertices = mesh.vertices.map((vertex) => [...vertex]);
  let vertexMap = null;
  let unusedVerticesRemoved = 0;
  if (mode === "all" || mode === "remove-unused") {
    const used = new Set(faces.flat());
    const oldIndices = vertices.map((_, index) => index).filter((index) => used.has(index));
    unusedVerticesRemoved = vertices.length - oldIndices.length;
    const remap = new Map(oldIndices.map((oldIndex, newIndex) => [oldIndex, newIndex]));
    vertices = oldIndices.map((index) => vertices[index]);
    faces = faces.map((face) => face.map((index) => remap.get(index)));
    vertexMap = oldIndices;
  }
  return {
    mesh: { vertices, faces },
    repairs: { duplicateFacesRemoved, degenerateFacesRemoved, unusedVerticesRemoved, vertexMap: vertexMap?.slice(0, MAX_NORMALS) || null, vertexMapTruncated: vertexMap ? vertexMap.length > MAX_NORMALS : false },
  };
}

function meshDoctor(args) {
  const mesh = meshInput(args);
  const action = requireEnum(args.action || "inspect", "action", ["inspect", "repair"]);
  const includeNormals = requireBoolean(args.includeNormals, "includeNormals", true);
  const before = diagnoseMesh(mesh);
  if (action === "inspect") {
    return {
      action,
      stats: safeStats(mesh),
      ...before,
      ...normalsForMesh(mesh, includeNormals),
      reviewRequired: !before.manifold || before.boundaryEdgeCount > 0 || before.isolatedVertexCount > 0,
      method: "deterministic mesh normals and edge/vertex-link manifold diagnostics; no mesh files were read or written",
      limitations: "Polygonal faces are analyzed as supplied; boundary edges are reported separately from non-manifold edges. No automatic hole filling or orientation rewriting.",
    };
  }
  const mode = requireEnum(args.repairMode || "all", "repairMode", ["all", "deduplicate", "drop-degenerate", "remove-unused", "none"]);
  const repaired = repairMesh(mesh, mode);
  const after = diagnoseMesh(repaired.mesh);
  const repairCount = repaired.repairs.duplicateFacesRemoved + repaired.repairs.degenerateFacesRemoved + repaired.repairs.unusedVerticesRemoved;
  return {
    action,
    repairMode: mode,
    mesh: repaired.mesh,
    repairs: repaired.repairs,
    repaired: repairCount > 0,
    complete: after.manifold && after.degenerateFaceCount === 0 && after.duplicateFaceCount === 0,
    before: { manifold: before.manifold, boundaryEdgeCount: before.boundaryEdgeCount, nonManifoldEdgeCount: before.nonManifoldEdgeCount, nonManifoldVertexCount: before.nonManifoldVertexCount, degenerateFaceCount: before.degenerateFaceCount, duplicateFaceCount: before.duplicateFaceCount, isolatedVertexCount: before.isolatedVertexCount },
    after,
    stats: safeStats(repaired.mesh),
    ...normalsForMesh(repaired.mesh, includeNormals),
    reviewRequired: !after.manifold || after.boundaryEdgeCount > 0 || after.isolatedVertexCount > 0,
    inMemory: true,
    write: false,
    method: "deterministic in-memory mesh cleanup and normals/manifold reanalysis; no files, hole filling, or topology fabrication",
    limitations: "Only exact duplicate removal, degenerate-face removal, and unused-vertex removal are automatic. Non-manifold edges and bow-tie vertices remain for human repair.",
  };
}

function timelineFrameSprite(frame) {
  if (typeof frame === "string") {
    const decoded = decodePngBase64(frame, "frame PNG");
    return { sprite: { width: decoded.width, height: decoded.height, pixels: decoded.pixels }, source: "png" };
  }
  requireObject(frame, "frames[]");
  const source = frame.sprite && typeof frame.sprite === "object" ? frame.sprite : frame;
  const png = frame.png || frame.dataBase64 || source.png || source.dataBase64;
  if (png !== undefined) {
    const decoded = decodePngBase64(png, "frame PNG");
    if ((source.width !== undefined && Number(source.width) !== decoded.width) || (source.height !== undefined && Number(source.height) !== decoded.height)) invalid("Frame dimensions do not match the supplied PNG.", "TIMELINE_DIMENSION_MISMATCH");
    return { sprite: { width: decoded.width, height: decoded.height, pixels: decoded.pixels }, source: "png" };
  }
  if (source.pixels !== undefined) {
    if (Array.isArray(source.palette) && source.palette.length > 256) invalid("Frame palette cannot exceed 256 colors.", "TIMELINE_TOO_LARGE", 413);
    return { sprite: spriteFromPixels({ width: source.width, height: source.height, pixels: source.pixels, palette: source.palette }), source: "json" };
  }
  return { sprite: createSprite(source.width, source.height, source.color || [0, 0, 0, 0]), source: "json" };
}

function pixelRows(sprite) {
  const rows = [];
  for (let y = 0; y < sprite.height; y += 1) {
    const row = [];
    for (let x = 0; x < sprite.width; x += 1) row.push(rgbaHex(sprite.pixels.subarray((y * sprite.width + x) * 4, (y * sprite.width + x) * 4 + 4)));
    rows.push(row);
  }
  return rows;
}

function spriteTimeline(args) {
  const input = requireArray(args.frames, "frames", { min: 1, max: MAX_TIMELINE_FRAMES });
  assertSafeKeys(input, "frames");
  const fps = args.fps === undefined ? null : requireNumber(args.fps, "fps", { min: 0.001, max: 1000 });
  if (fps !== null && args.defaultDurationMs !== undefined) invalid("Provide either fps or defaultDurationMs, not both.", "TIMELINE_INVALID_DURATION");
  const defaultDuration = fps === null ? requireNumber(args.defaultDurationMs === undefined ? 100 : args.defaultDurationMs, "defaultDurationMs", { min: 1, max: 86400000 }) : 1000 / fps;
  const includePixels = requireBoolean(args.includePixels, "includePixels", false);
  const includePng = requireBoolean(args.includePng, "includePng", false);
  const loop = requireBoolean(args.loop, "loop", true);
  const frames = [];
  const ids = new Set();
  let totalPixels = 0;
  let totalPngBytes = 0;
  for (const [index, frameValue] of input.entries()) {
    const frame = typeof frameValue === "object" && frameValue !== null ? frameValue : {};
    const normalized = timelineFrameSprite(frameValue);
    const sprite = normalized.sprite;
    if (sprite.width > MAX_TIMELINE_DIMENSION || sprite.height > MAX_TIMELINE_DIMENSION) invalid(`Timeline frames cannot exceed ${MAX_TIMELINE_DIMENSION} pixels per axis.`, "TIMELINE_TOO_LARGE", 413);
    totalPixels += sprite.width * sprite.height;
    if (totalPixels > MAX_TIMELINE_PIXELS) invalid(`Timeline exceeds ${MAX_TIMELINE_PIXELS} total pixels.`, "TIMELINE_TOO_LARGE", 413);
    if (includePixels && totalPixels > MAX_TIMELINE_OUTPUT_PIXELS) invalid(`includePixels supports at most ${MAX_TIMELINE_OUTPUT_PIXELS} total pixels.`, "TIMELINE_OUTPUT_TOO_LARGE", 413);
    if (frames.length && (sprite.width !== frames[0].width || sprite.height !== frames[0].height)) invalid("All timeline frames must have identical dimensions.", "TIMELINE_DIMENSION_MISMATCH");
    const id = frame.id === undefined ? `frame-${index + 1}` : requireText(frame.id, `frames[${index}].id`, { max: 100 });
    if (ids.has(id)) invalid(`Duplicate timeline frame id: ${id}.`, "TIMELINE_DUPLICATE_ID");
    ids.add(id);
    const durationMs = frame.durationMs === undefined ? defaultDuration : requireNumber(frame.durationMs, `frames[${index}].durationMs`, { min: 1, max: 86400000 });
    const metadata = {
      index,
      id,
      width: sprite.width,
      height: sprite.height,
      durationMs: rounded(durationMs, 3),
      source: normalized.source,
      sha256: createHash("sha256").update(Buffer.from(sprite.pixels)).digest("hex"),
    };
    if (includePixels) metadata.pixels = pixelRows(sprite);
    if (includePng) {
      const png = encodePng(sprite);
      totalPngBytes += png.length;
      if (totalPngBytes > MAX_TIMELINE_PNG_BYTES) invalid(`includePng exceeds ${MAX_TIMELINE_PNG_BYTES} total PNG bytes.`, "TIMELINE_OUTPUT_TOO_LARGE", 413);
      metadata.dataBase64 = png.toString("base64");
      metadata.encoding = "base64";
    }
    frames.push(metadata);
  }
  if (includePixels && totalPixels > MAX_TIMELINE_OUTPUT_PIXELS) invalid(`includePixels supports at most ${MAX_TIMELINE_OUTPUT_PIXELS} total pixels.`, "TIMELINE_OUTPUT_TOO_LARGE", 413);
  const totalDurationMs = rounded(frames.reduce((sum, frame) => sum + frame.durationMs, 0), 3);
  return {
    format: "sprite-timeline",
    version: 1,
    frameCount: frames.length,
    width: frames[0].width,
    height: frames[0].height,
    totalPixels,
    totalDurationMs,
    fps: rounded((frames.length * 1000) / totalDurationMs, 4),
    loop,
    frames,
    executed: false,
    write: false,
    generatedFiles: [],
    method: "deterministic JSON sprite frame normalization and timeline metadata; optional bounded pixel/PNG output; no files were read or written",
    limitations: "Frames must have identical dimensions. JSON timeline only; no GIF, APNG, sprite-sheet, or video encoding. PNG input is limited to the native non-interlaced 8-bit subset.",
  };
}

export async function executeGroup1CreativeTool(name, args = {}) {
  if (name === "mesh.doctor") return meshDoctor(args);
  if (name === "sprite.timeline") return spriteTimeline(args);
  throw p2Error(`Unknown group 1 creative tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
}

const meshReference = {
  type: "object",
  properties: {
    mesh: { type: "object" },
    vertices: { type: "array", maxItems: MAX_MESH_VERTICES },
    faces: { type: "array", maxItems: MAX_MESH_FACES },
    action: { type: "string", enum: ["inspect", "repair"] },
    repairMode: { type: "string", enum: ["all", "deduplicate", "drop-degenerate", "remove-unused", "none"] },
    includeNormals: { type: "boolean", default: true },
  },
  anyOf: [{ required: ["mesh"] }, { required: ["vertices", "faces"] }],
};

export const GROUP1_CREATIVE_TOOL_REGISTRY = [
  {
    name: "mesh.doctor",
    category: "3d",
    description: "MeshDoctor v2: compute bounded normals and edge/vertex-link manifold diagnostics, with conservative in-memory duplicate/degenerate/unused-vertex repair; no files written.",
    inputSchema: meshReference,
  },
  {
    name: "sprite.timeline",
    category: "sprites",
    description: "SpriteTimeline: normalize a bounded JSON frame sequence from supplied sprite objects or PNG base64, with durations, hashes, and optional bounded pixels/PNG; no files written.",
    inputSchema: {
      type: "object",
      properties: {
        frames: { type: "array", minItems: 1, maxItems: MAX_TIMELINE_FRAMES },
        fps: { type: "number", minimum: 0.001, maximum: 1000 },
        defaultDurationMs: { type: "number", minimum: 1, maximum: 86400000 },
        loop: { type: "boolean", default: true },
        includePixels: { type: "boolean", default: false },
        includePng: { type: "boolean", default: false },
      },
      required: ["frames"],
    },
  },
];

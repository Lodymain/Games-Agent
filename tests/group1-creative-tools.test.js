import test from "node:test";
import assert from "node:assert/strict";
import { executeP2Tool } from "../server/p2-tools.js";
import { GROUP1_CREATIVE_TOOL_REGISTRY } from "../server/group1-creative-tools.js";
import { encodePng } from "../server/sprite.js";
import { group1Mesh, group1Sprite } from "./group1-fixtures.js";

const call = (name, args) => executeP2Tool(name, args);
async function expectError(name, args, code) {
  await assert.rejects(call(name, args), (error) => {
    if (code) assert.equal(error.code, code);
    return true;
  });
}

function png(sprite) {
  return encodePng(sprite).toString("base64");
}

test("creative registry contains mesh.doctor v2 and sprite.timeline", () => {
  assert.deepEqual(GROUP1_CREATIVE_TOOL_REGISTRY.map((tool) => tool.name), ["mesh.doctor", "sprite.timeline"]);
  for (const tool of GROUP1_CREATIVE_TOOL_REGISTRY) assert.ok(tool.inputSchema && tool.description);
});

test("mesh.doctor computes normals and closed/open manifold diagnostics", async () => {
  const closed = await call("mesh.doctor", { mesh: group1Mesh() });
  const second = await call("mesh.doctor", { mesh: group1Mesh() });
  assert.deepEqual(closed, second);
  assert.equal(closed.manifold, true);
  assert.equal(closed.closed, true);
  assert.equal(closed.boundaryEdgeCount, 0);
  assert.equal(closed.nonManifoldEdgeCount, 0);
  assert.equal(closed.faceNormals.length, 4);
  assert.equal(closed.vertexNormals.length, 4);
  const open = await call("mesh.doctor", { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 2]] });
  assert.equal(open.manifold, true);
  assert.equal(open.closed, false);
  assert.equal(open.boundaryEdgeCount, 3);
  assert.deepEqual(open.faceNormals[0], [0, 0, 1]);
  const withoutNormals = await call("mesh.doctor", { mesh: group1Mesh(), includeNormals: false });
  assert.deepEqual(withoutNormals.faceNormals, []);
  assert.deepEqual(withoutNormals.vertexNormals, []);
});

test("mesh.doctor detects non-manifold edges and bow-tie vertices", async () => {
  const edgeMesh = {
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]],
    faces: [[0, 1, 2], [0, 1, 3], [0, 1, 4]],
  };
  const edge = await call("mesh.doctor", { mesh: edgeMesh });
  assert.equal(edge.manifold, false);
  assert.equal(edge.nonManifoldEdgeCount, 1);
  assert.ok(edge.issues.some((issue) => issue.type === "non-manifold-edge"));
  const bowTie = {
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]],
    faces: [[0, 1, 2], [0, 3, 4]],
  };
  const vertex = await call("mesh.doctor", { mesh: bowTie });
  assert.equal(vertex.edgeManifold, true);
  assert.equal(vertex.vertexManifold, false);
  assert.ok(vertex.issues.some((issue) => issue.type === "non-manifold-vertex" && issue.vertex === 0));
});

test("mesh.doctor repairs only conservative in-memory issues and reports remaining boundaries", async () => {
  const mesh = {
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [9, 9, 9]],
    faces: [[0, 1, 2], [0, 1, 2], [0, 1, 1]],
  };
  const result = await call("mesh.doctor", { mesh, action: "repair", repairMode: "all" });
  assert.equal(result.repaired, true);
  assert.equal(result.repairs.duplicateFacesRemoved, 1);
  assert.equal(result.repairs.degenerateFacesRemoved, 1);
  assert.equal(result.repairs.unusedVerticesRemoved, 1);
  assert.equal(result.mesh.vertices.length, 3);
  assert.equal(result.mesh.faces.length, 1);
  assert.equal(result.after.manifold, true);
  assert.equal(result.after.boundaryEdgeCount, 3);
  assert.equal(result.complete, true);
  assert.equal(result.write, false);
  assert.equal(result.inMemory, true);
});

test("mesh.doctor rejects invalid, excessive, and hostile mesh input", async () => {
  await expectError("mesh.doctor", {}, "P2_INVALID_REQUEST");
  await expectError("mesh.doctor", { mesh: { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 9]] } }, "MESH_DOCTOR_INVALID");
  const tooManyFace = { vertices: Array.from({ length: 101 }, (_, index) => [index, 0, 0]), faces: [Array.from({ length: 101 }, (_, index) => index)] };
  await expectError("mesh.doctor", { mesh: tooManyFace }, "MESH_DOCTOR_TOO_LARGE");
  const hostile = JSON.parse('{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]],"__proto__":{"polluted":true}}');
  await expectError("mesh.doctor", { mesh: hostile }, "P2_UNSAFE_KEY");
  assert.equal({}.polluted, undefined);
});

test("sprite.timeline normalizes JSON and PNG frames with bounded optional output", async () => {
  const first = group1Sprite();
  const second = group1Sprite();
  const result = await call("sprite.timeline", {
    frames: [
      { width: 2, height: 1, pixels: [["#ff0000", "#0000ff"]], durationMs: 100 },
      { png: png(second), durationMs: 200 },
    ],
    includePixels: true,
    includePng: true,
  });
  assert.equal(result.frameCount, 2);
  assert.equal(result.totalDurationMs, 300);
  assert.equal(result.fps, 6.6667);
  assert.equal(result.frames[0].source, "json");
  assert.equal(result.frames[1].source, "png");
  assert.deepEqual(result.frames[0].pixels[0], ["#FF0000", "#0000FF"]);
  assert.match(result.frames[1].dataBase64, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.equal(result.write, false);
  assert.deepEqual(result.generatedFiles, []);
  const fps = await call("sprite.timeline", { frames: [{ width: 1, height: 1, color: "#ffffff" }], fps: 10 });
  assert.equal(fps.frames[0].durationMs, 100);
  assert.equal(fps.frames[0].sha256.length, 64);
  assert.ok(first);
});

test("sprite.timeline rejects invalid, excessive, and hostile frame input", async () => {
  await expectError("sprite.timeline", { frames: [] }, "P2_INVALID_REQUEST");
  await expectError("sprite.timeline", { frames: [{ width: 1, height: 1 }, { width: 2, height: 1 }] }, "TIMELINE_DIMENSION_MISMATCH");
  await expectError("sprite.timeline", { frames: [{ id: "same", width: 1, height: 1 }, { id: "same", width: 1, height: 1 }] }, "TIMELINE_DUPLICATE_ID");
  await expectError("sprite.timeline", { frames: [{ png: Buffer.from("bad png").toString("base64") }] }, "PNG_INVALID");
  await expectError("sprite.timeline", { frames: [{ width: 1, height: 1 }], fps: 10, defaultDurationMs: 100 }, "TIMELINE_INVALID_DURATION");
  await expectError("sprite.timeline", { frames: Array.from({ length: 121 }, () => ({ width: 1, height: 1 })) }, "P2_INVALID_REQUEST");
  await expectError("sprite.timeline", { frames: Array.from({ length: 16 }, () => ({ width: 256, height: 256, color: "#000000" })) }, "TIMELINE_TOO_LARGE");
  await expectError("sprite.timeline", { frames: [{ width: 65, height: 65, color: "#000000" }], includePixels: true }, "TIMELINE_OUTPUT_TOO_LARGE");
  const hostile = await call("sprite.timeline", { frames: [{ id: "../frame", width: 1, height: 1, color: "#ffffff" }] });
  assert.equal(hostile.frames[0].id, "../frame");
  assert.equal(hostile.write, false);
  const unsafe = JSON.parse('{"frames":[{"width":1,"height":1,"__proto__":{"polluted":true}}]}');
  await expectError("sprite.timeline", unsafe, "P2_UNSAFE_KEY");
  assert.equal({}.polluted, undefined);
});

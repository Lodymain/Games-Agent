import { createHmac } from "node:crypto";
import { createSprite, encodePng, setPixel } from "../server/sprite.js";

export function group1Sprite() {
  const value = createSprite(2, 1);
  setPixel(value, 0, 0, "#ff0000");
  setPixel(value, 1, 0, "#0000ff");
  return value;
}

export function group1Png(sprite = group1Sprite()) {
  return encodePng(sprite).toString("base64");
}

export function group1Sfnt(version = 0x00010000) {
  const header = Buffer.alloc(12);
  header.writeUInt32BE(version, 0);
  header.writeUInt16BE(1, 4);
  const record = Buffer.alloc(16);
  record.write("head", 0, "ascii");
  record.writeUInt32BE(28, 8);
  record.writeUInt32BE(54, 12);
  const head = Buffer.alloc(54);
  head.writeUInt16BE(1000, 18);
  head.writeInt16BE(-10, 36);
  head.writeInt16BE(-20, 38);
  head.writeInt16BE(500, 40);
  head.writeInt16BE(600, 42);
  return Buffer.concat([header, record, head]);
}

export function group1Woff() {
  const header = Buffer.alloc(44);
  header.write("wOFF", 0, "ascii");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt32BE(68, 8);
  header.writeUInt16BE(1, 12);
  header.writeUInt32BE(32, 16);
  const record = Buffer.alloc(20);
  record.write("head", 0, "ascii");
  record.writeUInt32BE(64, 4);
  record.writeUInt32BE(4, 8);
  record.writeUInt32BE(4, 12);
  return Buffer.concat([header, record, Buffer.alloc(4)]);
}

function atom(type, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + 8, 0);
  header.write(type, 4, "ascii");
  return Buffer.concat([header, payload]);
}

export function group1Mp4() {
  const ftyp = Buffer.alloc(16);
  ftyp.write("isom", 0, "ascii");
  ftyp.write("isom", 8, "ascii");
  ftyp.write("iso2", 12, "ascii");
  const mvhd = Buffer.alloc(20);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(2000, 16);
  return Buffer.concat([atom("ftyp", ftyp), atom("moov", atom("mvhd", mvhd)), atom("mdat")]);
}

function ebmlElement(id, value) {
  const identifier = Buffer.from(id.toString(16), "hex");
  const size = Buffer.from([0x80 | value.length]);
  return Buffer.concat([identifier, size, value]);
}

export function group1Webm() {
  const payload = Buffer.concat([
    ebmlElement(0x4286, Buffer.from([1])),
    ebmlElement(0x4282, Buffer.from("webm", "ascii")),
    ebmlElement(0x4287, Buffer.from([2])),
  ]);
  return Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from([0x80 | payload.length]), payload]);
}

export const GROUP1_MEDIA_CASES = {
  "font.inspector": { font: group1Sfnt().toString("base64") },
  "image.diff": { left: group1Png(), right: group1Png() },
  "video.metadata": { video: group1Mp4().toString("base64") },
  "color.extract": { png: group1Png(), maxColors: 8 },
};

const webhookBody = "{\"ok\":true}";
const webhookTimestamp = "2027-01-01T00:00:00.000Z";
const webhookSignature = `sha256=${createHmac("sha256", "test-secret").update(`${webhookTimestamp}.${webhookBody}`).digest("hex")}`;

export function group1Mesh() {
  return {
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]],
    faces: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]],
  };
}

export const GROUP1_CREATIVE_CASES = {
  "mesh.doctor": { mesh: group1Mesh() },
  "sprite.timeline": {
    frames: [
      { width: 1, height: 1, pixels: [["#ff0000"]], durationMs: 100 },
      { width: 1, height: 1, pixels: [["#0000ff"]], durationMs: 200 },
    ],
    includePixels: true,
  },
};

export function group1Metrics() {
  return {
    stats: { language: "javascript", lines: 12, nonEmptyLines: 10, functions: 1, classes: 0, cyclomaticComplexity: 3, imports: 1 },
    warnings: [],
  };
}

export function group1Architecture() {
  return {
    modules: [
      { name: "a", imports: ["b"], exports: ["a"], functionCount: 1, classCount: 0, lines: 5 },
      { name: "b", imports: [], exports: ["b"], functionCount: 0, classCount: 0, lines: 3 },
    ],
    edges: [{ from: "a", to: "b" }],
    cycles: [],
  };
}

export function group1Manifest() {
  return { name: "fixture", dependencies: { a: "^1.0.0" } };
}

export function group1Lock() {
  return { lockfileVersion: 3, packages: { "node_modules/a": { version: "1.2.0" } } };
}

export const GROUP1_TEST_CASES = {
  "test.generator": { metrics: group1Metrics(), architecture: group1Architecture(), maxTests: 5 },
};

export const GROUP1_DEPENDENCY_CASES = {
  "dependency.audit": { packageJson: group1Manifest(), lock: group1Lock() },
};

export function group1OpenApi() {
  return {
    openapi: "3.0.0",
    paths: {
      "/users/{id}": {
        get: {
          operationId: "getUser",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "X-Token", in: "header", schema: { type: "string" } },
          ],
          responses: {
            200: {
              description: "A user",
              content: { "application/json": { schema: { $ref: "#/components/schemas/User" } } },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        User: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "integer", minimum: 0 }, name: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
        },
      },
    },
  };
}

export const GROUP1_API_CASES = {
  "api.mock": { document: group1OpenApi(), maxMocks: 1 },
};

export const GROUP1_EVENT_CASES = {
  "event.bus": { action: "inspect", state: { sequence: 0, topics: [] } },
};

export const GROUP1_TEXT_CASES = {
  "qr.forge": { text: "HELLO", format: "text", version: 1, errorCorrection: "L" },
  "subtitle.tools": { action: "convert", text: "1\n00:00:00,000 --> 00:00:02,000\nHello\n", to: "vtt" },
  "schedule.engine": { expression: "*/15 9-17 * * MON-FRI", from: "2027-01-01T09:00:00.000Z", count: 3 },
  "webhook.manager": { action: "verify", body: webhookBody, secret: "test-secret", signature: webhookSignature, eventId: "event-1", timestamp: webhookTimestamp, now: webhookTimestamp },
};

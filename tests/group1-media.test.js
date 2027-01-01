import test from "node:test";
import assert from "node:assert/strict";
import { executeAgentTool } from "../server/agent-tools.js";
import { createSprite, encodePng, setPixel } from "../server/sprite.js";
import { GROUP1_MEDIA_TOOL_REGISTRY } from "../server/group1-media-tools.js";

async function call(name, args) {
  return (await executeAgentTool(name, args)).payload;
}

function png(sprite) {
  return encodePng(sprite).toString("base64");
}

function sprite() {
  const value = createSprite(2, 1);
  setPixel(value, 0, 0, "#ff0000");
  setPixel(value, 1, 0, "#0000ff");
  return value;
}

function sfnt(version = 0x00010000) {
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

function woff() {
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

function mp4() {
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

function webm() {
  const payload = Buffer.concat([
    ebmlElement(0x4286, Buffer.from([1])),
    ebmlElement(0x4282, Buffer.from("webm", "ascii")),
    ebmlElement(0x4287, Buffer.from([2])),
  ]);
  return Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from([0x80 | payload.length]), payload]);
}

test("font.inspector handles TTF, OTF, and WOFF and rejects malformed or excessive input", async () => {
  const ttf = await call("font.inspector", { font: sfnt().toString("base64") });
  assert.equal(ttf.format, "ttf");
  assert.equal(ttf.unitsPerEm, 1000);
  assert.equal(ttf.tables[0].tag, "head");
  const otf = await call("font.inspector", { font: sfnt(0x4f54544f).toString("base64") });
  assert.equal(otf.format, "otf");
  const compressed = await call("font.inspector", { font: woff().toString("base64") });
  assert.equal(compressed.format, "woff");
  assert.equal(compressed.tableCount, 1);

  await assert.rejects(call("font.inspector", { font: "!!!!" }), /base64/);
  const malformed = sfnt();
  malformed.writeUInt32BE(9999, 20);
  await assert.rejects(call("font.inspector", { font: malformed.toString("base64") }), /outside|invalid/i);
  const excessive = Buffer.alloc(12 + 201 * 16);
  excessive.writeUInt32BE(0x00010000, 0);
  excessive.writeUInt16BE(201, 4);
  await assert.rejects(call("font.inspector", { font: excessive.toString("base64") }), /too large|truncated/i);
});

test("image.diff compares native PNG pixels and bounds malformed or oversized inputs", async () => {
  const first = sprite();
  const same = await call("image.diff", { left: png(first), right: png(first) });
  assert.equal(same.identical, true);
  assert.equal(same.changedPixels, 0);
  const changedSprite = sprite();
  setPixel(changedSprite, 1, 0, "#00ff00");
  const changed = await call("image.diff", { left: png(first), right: png(changedSprite) });
  assert.equal(changed.identical, false);
  assert.equal(changed.changedPixels, 1);
  assert.equal(changed.maxChannelDelta, 255);

  await assert.rejects(call("image.diff", { left: "!!!!", right: png(first) }), /base64/);
  await assert.rejects(call("image.diff", { left: Buffer.from("not a png").toString("base64"), right: png(first) }), /signature|PNG/);
  await assert.rejects(call("image.diff", { left: "A".repeat(1000001), right: png(first) }), /1000000|too large/i);
});

test("video.metadata reads MP4/MOV atoms and WebM headers and rejects malformed input", async () => {
  const movie = await call("video.metadata", { video: mp4().toString("base64") });
  assert.equal(movie.format, "mp4");
  assert.equal(movie.majorBrand, "isom");
  assert.equal(movie.durationSeconds, 2);
  assert.equal(movie.atomCount >= 3, true);
  const webmResult = await call("video.metadata", { video: webm().toString("base64") });
  assert.equal(webmResult.format, "webm");
  assert.equal(webmResult.docType, "webm");
  assert.equal(webmResult.ebmlVersion, 1);

  await assert.rejects(call("video.metadata", { video: "!!!!" }), /base64/);
  await assert.rejects(call("video.metadata", { video: Buffer.from("bad").toString("base64") }), /atom|video|input/i);
  const excessive = Buffer.alloc(16);
  excessive.writeUInt32BE(1, 0);
  excessive.write("moov", 4, "ascii");
  excessive.writeBigUInt64BE(100000n, 8);
  await assert.rejects(call("video.metadata", { video: excessive.toString("base64") }), /exceeds|too large/i);
});

test("color.extract returns bounded palettes and rejects invalid colors or PNGs", async () => {
  const result = await call("color.extract", { png: png(sprite()), maxColors: 8 });
  assert.equal(result.uniqueColorCount, 2);
  assert.deepEqual(result.colors.map((color) => color.hex).sort(), ["#0000FF", "#FF0000"]);
  const limited = await call("color.extract", { png: png(sprite()), maxColors: 1 });
  assert.equal(limited.colorCount, 1);

  await assert.rejects(call("color.extract", { png: png(sprite()), maxColors: 0 }), /range|allowed/);
  await assert.rejects(call("color.extract", { png: png(sprite()), maxColors: 33 }), /range|allowed|large/i);
  await assert.rejects(call("color.extract", { png: Buffer.from("bad png").toString("base64") }), /signature|PNG/);
});

test("group 1 media registry contains four uniquely named tools", () => {
  assert.equal(GROUP1_MEDIA_TOOL_REGISTRY.length, 4);
  assert.equal(new Set(GROUP1_MEDIA_TOOL_REGISTRY.map((tool) => tool.name)).size, 4);
  for (const tool of GROUP1_MEDIA_TOOL_REGISTRY) assert.ok(tool.inputSchema && tool.description);
});

import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { executeP2Tool } from "../server/p2-tools.js";
import { generateQrMatrix } from "../server/qr-code.js";
import { GROUP1_TEXT_TOOL_REGISTRY } from "../server/group1-text-tools.js";

const call = (name, args) => executeP2Tool(name, args);

async function expectError(name, args, code) {
  await assert.rejects(call(name, args), (error) => {
    assert.equal(typeof error.message, "string");
    if (code) assert.equal(error.code, code);
    return true;
  });
}

const GF_EXP = new Array(512);
const GF_LOG = new Array(256).fill(0);
let gfValue = 1;
for (let index = 0; index < 255; index += 1) {
  GF_EXP[index] = gfValue;
  GF_LOG[gfValue] = index;
  gfValue <<= 1;
  if (gfValue & 0x100) gfValue ^= 0x11d;
}
for (let index = 255; index < GF_EXP.length; index += 1) GF_EXP[index] = GF_EXP[index - 255];
const gfMultiply = (left, right) => left && right ? GF_EXP[GF_LOG[left] + GF_LOG[right]] : 0;

function qrMask(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function qrFunctionModules(version, size) {
  const functions = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (x, y) => { if (x >= 0 && y >= 0 && x < size && y < size) functions[y][x] = true; };
  for (const [left, top] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    for (let dy = -1; dy <= 7; dy += 1) for (let dx = -1; dx <= 7; dx += 1) mark(left + dx, top + dy);
  }
  for (let index = 0; index < size; index += 1) { mark(index, 6); mark(6, index); }
  if (version >= 2) {
    const center = size - 7;
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) mark(center + dx, center + dy);
  }
  for (let index = 0; index <= 5; index += 1) mark(8, index);
  mark(8, 7); mark(8, 8); mark(9, 8);
  for (let index = 9; index < 15; index += 1) mark(14 - index, 8);
  for (let index = 0; index < 8; index += 1) mark(size - 1 - index, 8);
  for (let index = 8; index < 15; index += 1) mark(8, size - 15 + index);
  mark(8, size - 8);
  return functions;
}

function decodeQrForTest(generated) {
  const size = generated.size;
  const functions = qrFunctionModules(generated.version, size);
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) for (let column = 0; column < 2; column += 1) {
      const x = right - column;
      const y = ((right + 1) & 2) === 0 ? size - 1 - vertical : vertical;
      if (!functions[y][x]) bits.push((generated.matrix[y][x] ? 1 : 0) ^ (qrMask(generated.mask, x, y) ? 1 : 0));
    }
  }
  const raw = [];
  for (let index = 0; index + 7 < bits.length; index += 8) {
    let value = 0;
    for (let bit = 0; bit < 8; bit += 1) value = (value << 1) | bits[index + bit];
    raw.push(value);
  }
  const layouts = {
    1: { L: [[1, 19, 7]], M: [[1, 16, 10]] },
    2: { L: [[1, 34, 10]], M: [[1, 28, 16]] },
    3: { L: [[1, 55, 15]], M: [[1, 44, 26]] },
    4: { L: [[1, 80, 20]], M: [[2, 32, 18]] },
  };
  const groups = layouts[generated.version][generated.errorCorrection];
  const blocks = [];
  for (const [count, dataLength, ecLength] of groups) for (let index = 0; index < count; index += 1) blocks.push({ data: new Array(dataLength), ec: new Array(ecLength) });
  let offset = 0;
  const maxData = Math.max(...blocks.map((block) => block.data.length));
  for (let index = 0; index < maxData; index += 1) for (const block of blocks) if (index < block.data.length) block.data[index] = raw[offset++];
  const maxEc = Math.max(...blocks.map((block) => block.ec.length));
  for (let index = 0; index < maxEc; index += 1) for (const block of blocks) if (index < block.ec.length) block.ec[index] = raw[offset++];
  assert.equal(offset, raw.length, "all QR codewords must be consumed");
  const data = blocks.flatMap((block) => block.data);
  const dataBits = data.flatMap((value) => Array.from({ length: 8 }, (_, bit) => (value >>> (7 - bit)) & 1));
  const read = (start, length) => {
    let value = 0;
    for (let index = 0; index < length; index += 1) value = (value << 1) | dataBits[start + index];
    return value;
  };
  assert.equal(read(0, 4), 4, "QR must use byte mode");
  const length = read(4, 8);
  const payload = Buffer.from(Array.from({ length }, (_, index) => read(12 + index * 8, 8))).toString("utf8");
  for (const block of blocks) {
    const codewords = [...block.data, ...block.ec];
    for (let root = 0; root < block.ec.length; root += 1) {
      let syndrome = 0;
      for (const byte of codewords) syndrome = gfMultiply(syndrome, GF_EXP[root]) ^ byte;
      assert.equal(syndrome, 0, `Reed–Solomon syndrome at root ${root}`);
    }
  }
  return payload;
}

test("group 1 text registry exposes four bounded tools", () => {
  assert.deepEqual(GROUP1_TEXT_TOOL_REGISTRY.map((tool) => tool.name), ["qr.forge", "subtitle.tools", "schedule.engine", "webhook.manager"]);
  for (const tool of GROUP1_TEXT_TOOL_REGISTRY) {
    assert.equal(tool.inputSchema.type, "object");
    assert.ok(tool.description.length > 20);
  }
});

test("qr.forge generates decodable SVG/text QR versions 1–4 with valid Reed–Solomon blocks", async () => {
  for (const version of [1, 2, 3, 4]) for (const errorCorrection of ["L", "M"]) {
    const text = version === 4 && errorCorrection === "M" ? "A".repeat(50) : `QR-${version}-${errorCorrection}`;
    const generated = generateQrMatrix(text, { version, errorCorrection });
    assert.equal(decodeQrForTest(generated), text);
  }
  const result = await call("qr.forge", { text: "HELLO", format: "both", version: 1, errorCorrection: "L" });
  assert.equal(result.version, 1);
  assert.equal(result.size, 21);
  assert.match(result.svg, /^<svg/);
  assert.match(result.text, /##/);
  assert.doesNotMatch(result.svg, /HELLO|onerror|<script/);
});

test("qr.forge rejects invalid, excessive, and hostile inputs without executing them", async () => {
  await expectError("qr.forge", { text: 42 }, "P2_INVALID_REQUEST");
  await expectError("qr.forge", { text: "x", errorCorrection: "Q" }, "P2_INVALID_REQUEST");
  await expectError("qr.forge", { text: "x", version: 5 }, "P2_INVALID_REQUEST");
  await expectError("qr.forge", { text: "x".repeat(513) }, "P2_INPUT_TOO_LARGE");
  await expectError("qr.forge", { text: "x".repeat(100), version: 1 }, "QR_PAYLOAD_TOO_LARGE");
  const hostile = await call("qr.forge", { text: "<script>onerror=../tmp/x</script>", format: "svg" });
  assert.doesNotMatch(hostile.svg, /<script|onerror|\.\.\//);
});

test("subtitle.tools parses, converts, and shifts bounded SRT/VTT cues", async () => {
  const srt = "1\n00:00:01,000 --> 00:00:03,500\nHello\n\n2\n00:00:04,000 --> 00:00:05,000\nWorld\n";
  const parsed = await call("subtitle.tools", { action: "parse", text: srt });
  assert.equal(parsed.format, "srt");
  assert.equal(parsed.cueCount, 2);
  assert.equal(parsed.cues[0].start, "00:00:01,000");
  const converted = await call("subtitle.tools", { action: "convert", text: srt, to: "vtt" });
  assert.match(converted.text, /^WEBVTT/);
  assert.match(converted.text, /00:00:01\.000 --> 00:00:03\.500/);
  const shifted = await call("subtitle.tools", { action: "shift", text: srt, offsetSeconds: 1.5 });
  assert.match(shifted.text, /00:00:02,500 --> 00:00:05,000/);
  const vtt = "WEBVTT\n\nNOTE ignored\n00:99:99,000 --> 00:99:99,000\n\nSTYLE\n::cue { color: red }\n\n1\n00:00:00.000 --> 00:00:01.000 align:start\nHello\n";
  const parsedVtt = await call("subtitle.tools", { text: vtt });
  assert.equal(parsedVtt.cueCount, 1);
  assert.equal(parsedVtt.cues[0].settings, "align:start");
});

test("subtitle.tools rejects malformed, excessive, and hostile subtitle input", async () => {
  await expectError("subtitle.tools", { text: "1\nnot a timestamp\nHello\n" }, "SUBTITLE_TIMESTAMP_INVALID");
  await expectError("subtitle.tools", { text: "1\n00:00:02,000 --> 00:00:01,000\nBad\n" }, "SUBTITLE_TIME_ORDER");
  await expectError("subtitle.tools", { text: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nX\n", from: "srt" }, "SUBTITLE_FORMAT_MISMATCH");
  await expectError("subtitle.tools", { text: "x".repeat(100001) }, "P2_INPUT_TOO_LARGE");
  const many = Array.from({ length: 501 }, (_, index) => `${index + 1}\n00:00:00,000 --> 00:00:01,000\nX\n`).join("\n");
  await expectError("subtitle.tools", { text: many }, "SUBTITLE_TOO_MANY_CUES");
  const hostile = await call("subtitle.tools", { text: "1\n00:00:00,000 --> 00:00:01,000\n../etc/passwd <script>alert(1)</script>\n" });
  assert.equal(hostile.cueCount, 1);
  assert.match(hostile.method, /no file/);
});

test("schedule.engine calculates exact bounded UTC cron executions without a scheduler", async () => {
  const result = await call("schedule.engine", { expression: "*/15 9-17 * * MON-FRI", from: "2027-01-01T09:00:00.000Z", count: 3 });
  assert.deepEqual(result.executions, ["2027-01-01T09:15:00.000Z", "2027-01-01T09:30:00.000Z", "2027-01-01T09:45:00.000Z"]);
  assert.equal(result.count, 3);
  const leap = await call("schedule.engine", { expression: "0 0 29 2 *", from: "2027-01-01T00:00:00.000Z", count: 1 });
  assert.deepEqual(leap.executions, ["2028-02-29T00:00:00.000Z"]);
});

test("schedule.engine rejects invalid, excessive, and impossible cron expressions", async () => {
  await expectError("schedule.engine", { expression: "* * * *", from: "2027-01-01T00:00:00.000Z" }, "SCHEDULE_CRON_INVALID");
  await expectError("schedule.engine", { expression: "*/x * * * *", from: "2027-01-01T00:00:00.000Z" }, "SCHEDULE_CRON_INVALID");
  await expectError("schedule.engine", { expression: "* * * * *", from: "2027-01-01T00:00:00.000Z", count: 101 }, "P2_INVALID_REQUEST");
  await expectError("schedule.engine", { expression: "0 0 30 2 *", from: "2027-01-01T00:00:00.000Z", count: 1 }, "SCHEDULE_NO_MATCH");
  await expectError("schedule.engine", { expression: "0 0 * * (.*)", from: "2027-01-01T00:00:00.000Z" }, "SCHEDULE_CRON_INVALID");
});

test("webhook.manager signs and verifies HMAC with window and anti-replay checks", async () => {
  const body = "{\"ok\":true}";
  const timestamp = "2027-01-01T00:00:00.000Z";
  const signed = await call("webhook.manager", { action: "sign", body, secret: "test-secret", timestamp, eventId: "event-1" });
  const expected = createHmac("sha256", "test-secret").update(`${timestamp}.${body}`).digest("hex");
  assert.equal(signed.signature, `sha256=${expected}`);
  const verified = await call("webhook.manager", { action: "verify", body, secret: "test-secret", signature: signed.signature, eventId: "event-1", timestamp, now: timestamp });
  assert.equal(verified.valid, true);
  assert.equal(verified.reason, null);
  const tampered = await call("webhook.manager", { action: "verify", body: `${body} `, secret: "test-secret", signature: signed.signature, eventId: "event-1", timestamp, now: timestamp });
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, "signature-mismatch");
  const stale = await call("webhook.manager", { action: "verify", body, secret: "test-secret", signature: signed.signature, eventId: "event-1", timestamp, now: "2027-01-01T00:10:00.000Z" });
  assert.equal(stale.reason, "timestamp-outside-window");
  const replay = await call("webhook.manager", { action: "verify", body, secret: "test-secret", signature: signed.signature, eventId: "event-1", timestamp, now: timestamp, seenEventIds: ["event-1"] });
  assert.equal(replay.reason, "replay-detected");
});

test("webhook.manager rejects malformed, excessive, and hostile webhook input", async () => {
  const body = "hello";
  const timestamp = "2027-01-01T00:00:00.000Z";
  await expectError("webhook.manager", { action: "verify", body, secret: "secret", signature: "not-a-signature", eventId: "e", timestamp, now: timestamp }, "WEBHOOK_SIGNATURE_INVALID");
  await expectError("webhook.manager", { action: "sign", body: "x".repeat(100001), secret: "secret", timestamp }, "P2_INPUT_TOO_LARGE");
  const signature = createHmac("sha256", "secret").update(`${timestamp}.${body}`).digest("hex");
  const hostileBody = "../tmp/<script>";
  const hostileSignature = createHmac("sha256", "secret").update(`${timestamp}.${hostileBody}`).digest("hex");
  const hostile = await call("webhook.manager", { action: "verify", body: hostileBody, secret: "secret", signature: hostileSignature, eventId: "../event", timestamp, now: timestamp });
  assert.equal(hostile.valid, true);
  assert.equal(signature.length, 64);
});

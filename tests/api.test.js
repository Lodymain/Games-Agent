import test from "node:test";
import assert from "node:assert/strict";
import { createXZARVONServer } from "../server/index.js";

test("HTTP API serves health, optimization, and audio", async (context) => {
  const server = createXZARVONServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const healthResponse = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthResponse.status, 200);
  const health = await healthResponse.json();
  assert.equal(health.status, "ok");
  assert.equal(health.name, "XZARVON");

  const iconResponse = await fetch(`${baseUrl}/assets/xzarvon-icon.png`);
  assert.equal(iconResponse.status, 200);
  assert.equal(iconResponse.headers.get("content-type"), "image/png");
  const icon = Buffer.from(await iconResponse.arrayBuffer());
  assert.equal(icon.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(icon.readUInt32BE(16), 1024);
  assert.equal(icon.readUInt32BE(20), 1024);

  const optimizeResponse = await fetch(`${baseUrl}/api/optimize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Well, hello. This is a test." }),
  });
  assert.equal(optimizeResponse.status, 200);
  const optimization = await optimizeResponse.json();
  assert.ok(optimization.plan.speechText.length > 0);

  const synthesizeResponse = await fetch(`${baseUrl}/api/synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Hello from the API test.", format: "wav" }),
  });
  assert.equal(synthesizeResponse.status, 200);
  const audio = await synthesizeResponse.json();
  assert.equal(audio.format, "wav");
  assert.ok(audio.bytes > 0);

  const audioResponse = await fetch(`${baseUrl}${audio.url}`);
  assert.equal(audioResponse.status, 200);
  assert.equal(audioResponse.headers.get("content-type"), "audio/wav");
  assert.ok((await audioResponse.arrayBuffer()).byteLength > 0);

  const synthesizeMp3 = async (bitrate) => {
    const response = await fetch(`${baseUrl}/api/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Bitrate cache test.", format: "mp3", bitrate }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const lowBitrate = await synthesizeMp3(64);
  const highBitrate = await synthesizeMp3(160);
  assert.notEqual(lowBitrate.url, highBitrate.url);
  assert.equal(lowBitrate.bitrate, 64);
  assert.equal(highBitrate.bitrate, 160);
  const cachedLowBitrate = await synthesizeMp3(64);
  assert.equal(cachedLowBitrate.url, lowBitrate.url);
  assert.equal(cachedLowBitrate.cached, true);

  const invalidBitrate = await fetch(`${baseUrl}/api/synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Invalid bitrate.", format: "mp3", bitrate: 0 }),
  });
  assert.equal(invalidBitrate.status, 400);
});

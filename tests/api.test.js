import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createXZARVONServer, getServerConfig } from "../server/index.js";

test("server binds to loopback by default and requires an explicit remote-host override", () => {
  assert.deepEqual(getServerConfig({}), { host: "127.0.0.1", port: 8000 });
  assert.deepEqual(getServerConfig({ HOST: "0.0.0.0", PORT: "9000" }), { host: "0.0.0.0", port: 9000 });
  assert.deepEqual(getServerConfig({ HOST: "", PORT: "" }), { host: "127.0.0.1", port: 8000 });
});

test("project license metadata and notices consistently use GPL-3.0-only", async () => {
  const readJson = async (name) => JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));
  const pkg = await readJson("package.json");
  const lock = await readJson("package-lock.json");
  const license = await readFile(new URL("../LICENSE", import.meta.url), "utf8");
  const notices = await readFile(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8");
  assert.equal(pkg.license, "GPL-3.0-only");
  assert.equal(lock.packages[""].license, "GPL-3.0-only");
  assert.match(license, /GNU GENERAL PUBLIC LICENSE/);
  assert.match(license, /version 3 of the License only/);
  assert.match(notices, /GPL-3.0-only/);
  assert.match(notices, /dependencies are separate third-party works and retain their own licenses/);
});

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

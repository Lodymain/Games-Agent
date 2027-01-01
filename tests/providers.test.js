import test from "node:test";
import assert from "node:assert/strict";
import { listProviders } from "../server/providers.js";
import { listVozzVoices, synthesizeVozzWav } from "../server/vozz-provider.js";
import { wavToMp3 } from "../server/audio.js";
import { createVoiceForgeServer } from "../server/index.js";

let vozzAvailable = true;
try {
  await import("@pedrobef/vozz/sintetizador");
} catch {
  vozzAvailable = false;
}

test("provider catalog distinguishes the default and optional permissive provider", async (context) => {
  const providers = listProviders();
  assert.equal(providers.find((provider) => provider.id === "mespeak").optional, false);
  assert.equal(providers.find((provider) => provider.id === "vozz-pt").license, "Apache-2.0");
  assert.equal(listVozzVoices().length, 3);

  const server = createVoiceForgeServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${baseUrl}/api/providers`);
  assert.equal(response.status, 200);
  const catalog = await response.json();
  assert.equal(catalog.voices["vozz-pt"].length, 3);

  const invalid = await fetch(`${baseUrl}/api/synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Hello", provider: "not-a-provider" }),
  });
  assert.equal(invalid.status, 400);

  const invalidVoice = await fetch(`${baseUrl}/api/synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Hello", provider: "vozz-pt", voice: "not-a-voice" }),
  });
  assert.equal(invalidVoice.status, 400);
});

test("optional Vozz provider generates local WAV and MP3", { skip: !vozzAvailable && "Install the optional Vozz adapter to run this test." }, async () => {
  const wav = await synthesizeVozzWav("Hello from the local provider.", { voice: "clara", speed: 1 });
  assert.equal(wav.subarray(0, 4).toString(), "RIFF");
  assert.equal(wav.subarray(8, 12).toString(), "WAVE");
  const mp3 = await wavToMp3(wav);
  assert.ok(mp3.length > 100);
  assert.notEqual(mp3.subarray(0, 3).toString(), "RIFF");
});

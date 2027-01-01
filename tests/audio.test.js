import test from "node:test";
import assert from "node:assert/strict";
import { synthesizeWav } from "../server/tts.js";
import { DEFAULT_MP3_BITRATE, getWavMetadata, normalizeBitrate, parseWav, wavToMp3 } from "../server/audio.js";

test("generates a valid local WAV file", () => {
  const wav = synthesizeWav("Hello from the audio test.", { voice: "en-us" });
  assert.equal(wav.subarray(0, 4).toString("ascii"), "RIFF");
  const metadata = getWavMetadata(wav);
  assert.equal(metadata.channels, 1);
  assert.equal(metadata.sampleRate, 22050);
  assert.ok(metadata.durationSeconds > 0);
  assert.equal(parseWav(wav).pcm.length > 0, true);
});

test("converts generated WAV audio to MP3", async () => {
  const wav = synthesizeWav("MP3 export test.", { voice: "en-us" });
  const mp3 = await wavToMp3(wav);
  assert.ok(mp3.length > 1000);
  assert.notEqual(mp3.subarray(0, 4).toString("ascii"), "RIFF");
});

test("validates MP3 bitrate without changing the default", async () => {
  assert.equal(DEFAULT_MP3_BITRATE, 128);
  assert.equal(normalizeBitrate(), 128);
  assert.equal(normalizeBitrate("64"), 64);
  for (const value of [0, 7, 100, 321, 12.5, "invalid", Number.NaN]) {
    assert.throws(() => normalizeBitrate(value), /bitrate/);
  }
  const wav = synthesizeWav("Invalid bitrate test.", { voice: "en-us" });
  await assert.rejects(wavToMp3(wav, 0), /bitrate/);
  await assert.rejects(wavToMp3(wav, 192), /not supported at 22050 Hz/);
});

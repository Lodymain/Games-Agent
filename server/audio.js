import { createHash } from "node:crypto";

export function parseWav(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) {
    throw new Error("Invalid WAV buffer.");
  }
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("The audio is not a RIFF/WAVE file.");
  }

  let offset = 12;
  let format = null;
  let data = null;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;
    if (chunkEnd > buffer.length) throw new Error("The WAV file is truncated.");

    if (chunkId === "fmt ") {
      format = {
        encoding: buffer.readUInt16LE(chunkStart),
        channels: buffer.readUInt16LE(chunkStart + 2),
        sampleRate: buffer.readUInt32LE(chunkStart + 4),
        bitsPerSample: buffer.readUInt16LE(chunkStart + 14),
      };
    } else if (chunkId === "data") {
      data = buffer.subarray(chunkStart, chunkEnd);
    }

    offset = chunkEnd + (chunkSize % 2);
  }

  if (!format || !data) throw new Error("The WAV file is missing format or data.");
  if (format.encoding !== 1 || format.bitsPerSample !== 16) {
    throw new Error("Only 16-bit PCM WAV input is supported.");
  }

  const pcm = new Int16Array(data.length / 2);
  for (let index = 0; index < pcm.length; index += 1) {
    pcm[index] = data.readInt16LE(index * 2);
  }

  return { ...format, pcm };
}

export function getWavMetadata(buffer) {
  const { channels, sampleRate, bitsPerSample, pcm } = parseWav(buffer);
  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
  return {
    channels,
    sampleRate,
    bitsPerSample,
    samples: pcm.length,
    durationSeconds: Number((pcm.length / (sampleRate * channels)).toFixed(2)),
    bytesPerSecond,
  };
}

export const DEFAULT_MP3_BITRATE = 128;
export const MP3_BITRATES = Object.freeze([
  8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 192, 224, 256, 320,
]);

export function normalizeBitrate(value = DEFAULT_MP3_BITRATE) {
  const bitrate = Number(value);
  if (!MP3_BITRATES.includes(bitrate)) {
    const error = new Error("MP3 bitrate must be a standard CBR value from 8 to 320 kbps.");
    error.statusCode = 400;
    throw error;
  }
  return bitrate;
}

function assertBitrateSupported(sampleRate, bitrate) {
  const supported = sampleRate >= 32000
    ? [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : sampleRate >= 16000
      ? [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
      : [8, 16, 24, 32, 40, 48, 56, 64];
  if (!supported.includes(bitrate)) {
    const error = new Error(`MP3 bitrate ${bitrate} kbps is not supported at ${sampleRate} Hz.`);
    error.statusCode = 400;
    throw error;
  }
}

export async function wavToMp3(buffer, bitrate = DEFAULT_MP3_BITRATE) {
  const normalizedBitrate = normalizeBitrate(bitrate);
  const { channels, sampleRate, pcm } = parseWav(buffer);
  if (channels !== 1) throw new Error("MP3 export currently supports mono WAV only.");
  assertBitrateSupported(sampleRate, normalizedBitrate);
  const { Mp3Encoder } = await import("@breezystack/lamejs");

  const encoder = new Mp3Encoder(1, sampleRate, normalizedBitrate);
  const chunks = [];
  const blockSize = 1152;

  for (let index = 0; index < pcm.length; index += blockSize) {
    const encoded = encoder.encodeBuffer(pcm.subarray(index, index + blockSize));
    if (encoded.length) chunks.push(Buffer.from(encoded));
  }

  const finalChunk = encoder.flush();
  if (finalChunk.length) chunks.push(Buffer.from(finalChunk));
  return Buffer.concat(chunks);
}

export function createCacheKey(parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
}

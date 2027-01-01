import { parseWav } from "./audio.js";
import {
  compactList,
  decodeBase64,
  p2Error,
  requireArray,
  requireBoolean,
  requireNumber,
  requireText,
  rounded,
} from "./p2-utils.js";

function samplesFromWav(value) {
  let parsed;
  try { parsed = parseWav(decodeBase64(value, "wav", 8 * 1024 * 1024)); } catch (error) {
    if (error.code) throw error;
    throw p2Error(`wav must be a valid 16-bit PCM WAV: ${error.message}`, "P2_WAV_INVALID");
  }
  if (!Number.isSafeInteger(parsed.channels) || parsed.channels < 1 || parsed.channels > 8 || !Number.isSafeInteger(parsed.sampleRate) || parsed.sampleRate < 8000 || parsed.sampleRate > 192000 || parsed.pcm.length === 0) {
    throw p2Error("wav must contain non-empty PCM audio with 1–8 channels and a supported sample rate.", "P2_WAV_INVALID");
  }
  const pcm = Array.from(parsed.pcm, (sample) => sample / 32768);
  return { pcm, channels: parsed.channels, sampleRate: parsed.sampleRate };
}

function samplesFromArguments(args) {
  if (args.wav !== undefined) return samplesFromWav(requireText(args.wav, "wav", { max: 12000000 }));
  if (args.samples === undefined) throw p2Error("Provide wav base64 or samples.");
  const values = requireArray(args.samples, "samples", { min: 1, max: 2000000 }).map((sample, index) => requireNumber(sample, `samples[${index}]`, { min: -1, max: 1 }));
  const sampleRate = requireNumber(args.sampleRate === undefined ? 22050 : args.sampleRate, "sampleRate", { min: 8000, max: 192000, integer: true });
  const channels = requireNumber(args.channels === undefined ? 1 : args.channels, "channels", { min: 1, max: 8, integer: true });
  if (values.length % channels !== 0) throw p2Error("samples length must be divisible by channels.");
  return { pcm: values, channels, sampleRate };
}

function wavSegment(pcm, startFrame, endFrame, channels, sampleRate) {
  const start = startFrame * channels;
  const end = endFrame * channels;
  const data = Buffer.alloc((end - start) * 2);
  for (let index = start; index < end; index += 1) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm[index] * 32767))), (index - start) * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii"); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii"); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * channels * 2, 28); header.writeUInt16LE(channels * 2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii"); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function audioSplitter(args) {
  const { pcm, channels, sampleRate } = samplesFromArguments(args);
  const segmentSeconds = requireNumber(args.segmentSeconds === undefined ? 1 : args.segmentSeconds, "segmentSeconds", { min: 0.01, max: 3600 });
  const includeAudio = requireBoolean(args.includeAudio, "includeAudio");
  const frames = pcm.length / channels;
  const framesPerSegment = Math.max(1, Math.round(sampleRate * segmentSeconds));
  const segmentCount = Math.ceil(frames / framesPerSegment);
  const segments = [];
  const maxAudioBytes = 24 * 1024;
  const maxAudioSegments = 8;
  let audioBytes = 0;
  let audioSegmentCount = 0;
  let audioTruncated = false;
  for (let index = 0; index < segmentCount && index < 1000; index += 1) {
    const startFrame = index * framesPerSegment;
    const endFrame = Math.min(frames, startFrame + framesPerSegment);
    let peak = 0; let sumSquares = 0;
    for (let frame = startFrame; frame < endFrame; frame += 1) {
      for (let channel = 0; channel < channels; channel += 1) {
        const sample = pcm[frame * channels + channel]; peak = Math.max(peak, Math.abs(sample)); sumSquares += sample * sample;
      }
    }
    const count = Math.max(1, (endFrame - startFrame) * channels);
    const segment = {
      index,
      startSeconds: rounded(startFrame / sampleRate, 5),
      endSeconds: rounded(endFrame / sampleRate, 5),
      durationSeconds: rounded((endFrame - startFrame) / sampleRate, 5),
      frames: endFrame - startFrame,
      peak: rounded(peak, 5),
      rms: rounded(Math.sqrt(sumSquares / count), 5),
    };
    if (includeAudio) {
      if (audioSegmentCount >= maxAudioSegments || audioBytes >= maxAudioBytes) audioTruncated = true;
      else {
        const audio = wavSegment(pcm, startFrame, endFrame, channels, sampleRate);
        if (audio.length > 1024 * 1024) throw p2Error("A requested audio segment exceeds 1 MiB; disable includeAudio or use shorter segments.", "P2_OUTPUT_TOO_LARGE", 413);
        if (audioBytes + audio.length > maxAudioBytes) audioTruncated = true;
        else {
          segment.audioBase64 = audio.toString("base64");
          segment.mimeType = "audio/wav";
          audioBytes += audio.length;
          audioSegmentCount += 1;
        }
      }
    }
    segments.push(segment);
  }
  return {
    format: includeAudio ? "wav-segments" : "wav-segment-metadata",
    channels,
    sampleRate,
    totalFrames: frames,
    durationSeconds: rounded(frames / sampleRate, 5),
    segmentCount,
    segments: compactList(segments, 100).values,
    truncated: segmentCount > 100,
    ...(includeAudio ? { audioTruncated, audioBytes, audioSegmentCount } : {}),
    method: "deterministic PCM segmentation of supplied audio; no file was read or written",
  };
}

function waveformGenerator(args) {
  let pcm;
  let sampleRate;
  if (args.samples !== undefined) {
    pcm = requireArray(args.samples, "samples", { min: 1, max: 200000 }).map((sample, index) => requireNumber(sample, `samples[${index}]`, { min: -1, max: 1 }));
    sampleRate = requireNumber(args.sampleRate === undefined ? 8000 : args.sampleRate, "sampleRate", { min: 8000, max: 48000, integer: true });
  } else {
    const durationSeconds = requireNumber(args.durationSeconds === undefined ? 1 : args.durationSeconds, "durationSeconds", { min: 0.001, max: 10 });
    sampleRate = requireNumber(args.sampleRate === undefined ? 8000 : args.sampleRate, "sampleRate", { min: 8000, max: 48000, integer: true });
    const count = Math.max(1, Math.round(durationSeconds * sampleRate));
    if (count > 200000) throw p2Error("Requested waveform exceeds 200000 samples.", "P2_INPUT_TOO_LARGE", 413);
    const frequency = requireNumber(args.frequency === undefined ? 440 : args.frequency, "frequency", { min: 0, max: sampleRate / 2 });
    const amplitude = requireNumber(args.amplitude === undefined ? 0.8 : args.amplitude, "amplitude", { min: 0, max: 1 });
    const phase = requireNumber(args.phase === undefined ? 0 : args.phase, "phase", { min: -1000000, max: 1000000 });
    pcm = Array.from({ length: count }, (_, index) => amplitude * Math.sin(2 * Math.PI * frequency * index / sampleRate + phase));
  }
  const pointCount = Math.min(256, pcm.length);
  const points = [];
  for (let index = 0; index < pointCount; index += 1) {
    const start = Math.floor(index * pcm.length / pointCount);
    const end = Math.max(start + 1, Math.floor((index + 1) * pcm.length / pointCount));
    let min = Infinity; let max = -Infinity; let sum = 0;
    for (let sample = start; sample < end && sample < pcm.length; sample += 1) { min = Math.min(min, pcm[sample]); max = Math.max(max, pcm[sample]); sum += pcm[sample]; }
    points.push({ x: rounded(index / Math.max(1, pointCount - 1), 5), min: rounded(Number.isFinite(min) ? min : 0, 5), max: rounded(Number.isFinite(max) ? max : 0, 5), average: rounded(sum / Math.max(1, end - start), 5) });
  }
  const coordinates = points.map((point) => `${Math.round(point.x * 800)},${Math.round(100 - point.average * 90)}`).join(" ");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200" role="img" aria-label="Deterministic waveform"><rect width="800" height="200" fill="#111827"/><line x1="0" y1="100" x2="800" y2="100" stroke="#374151"/><polyline points="${coordinates}" fill="none" stroke="#67e8f9" stroke-width="2"/></svg>`;
  const peak = pcm.reduce((value, sample) => Math.max(value, Math.abs(sample)), 0);
  const rms = Math.sqrt(pcm.reduce((sum, sample) => sum + sample * sample, 0) / pcm.length);
  return { format: "svg", svg, points, width: 800, height: 200, sampleRate, durationSeconds: rounded(pcm.length / sampleRate, 5), peak: rounded(peak, 5), rms: rounded(rms, 5), method: "deterministic PCM analysis and SVG generation; no audio or file output" };
}

export async function executeP2MediaTool(name, args = {}) {
  if (name === "audio.splitter") return audioSplitter(args);
  if (name === "waveform.generator") return waveformGenerator(args);
  throw p2Error(`Unknown media tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
}

export const P2_MEDIA_TOOL_REGISTRY = [
  { name: "audio.splitter", category: "language", description: "AudioSplitter: segment supplied PCM WAV base64 or numeric samples with optional bounded WAV output.", inputSchema: { type: "object", properties: { wav: { type: "string" }, samples: { type: "array", maxItems: 2000000 }, sampleRate: { type: "integer" }, channels: { type: "integer" }, segmentSeconds: { type: "number", minimum: 0.01 }, includeAudio: { type: "boolean" } }, anyOf: [{ required: ["wav"] }, { required: ["samples"] }] } },
  { name: "waveform.generator", category: "language", description: "WaveformGenerator: create a deterministic SVG waveform from supplied samples or sine parameters.", inputSchema: { type: "object", properties: { samples: { type: "array", maxItems: 200000 }, sampleRate: { type: "integer" }, durationSeconds: { type: "number" }, frequency: { type: "number" }, amplitude: { type: "number" }, phase: { type: "number" } } } },
];

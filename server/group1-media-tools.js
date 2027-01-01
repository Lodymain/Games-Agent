import {
  compactList,
  p2Error,
  requireEnum,
  requireNumber,
  rounded,
} from "./p2-utils.js";
import { binaryBase64, finiteInteger } from "./group1-utils.js";
import { decodePngBase64, rgbaHex } from "./png-codec.js";

const MAX_BINARY = 8 * 1024 * 1024;

function invalid(message, code = "GROUP1_BINARY_INVALID", statusCode = 400) {
  throw p2Error(message, code, statusCode);
}

function ascii(buffer, start, length) {
  return buffer.toString("ascii", start, start + length).replace(/[^\x20-\x7e]/g, "?");
}

function decodeName(bytes, platformId) {
  if (platformId === 0 || platformId === 3) {
    if (bytes.length % 2 !== 0) return null;
    let value = "";
    for (let index = 0; index < bytes.length; index += 2) value += String.fromCharCode(bytes.readUInt16BE(index));
    return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").slice(0, 200);
  }
  return bytes.toString("latin1").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").slice(0, 200);
}

function inspectNames(buffer, record) {
  const names = [];
  if (!record || record.length < 6) return names;
  const count = buffer.readUInt16BE(record.offset + 2);
  const storage = record.offset + buffer.readUInt16BE(record.offset + 4);
  if (count > 200 || storage > record.offset + record.length) invalid("Font name table is malformed.", "FONT_INVALID");
  const available = Math.min(count, Math.floor((record.length - 6) / 12), 200);
  for (let index = 0; index < available; index += 1) {
    const at = record.offset + 6 + index * 12;
    const platformId = buffer.readUInt16BE(at);
    const languageId = buffer.readUInt16BE(at + 4);
    const nameId = buffer.readUInt16BE(at + 6);
    const length = buffer.readUInt16BE(at + 8);
    const offset = buffer.readUInt16BE(at + 10);
    if (![1, 2, 4, 6].includes(nameId)) continue;
    const start = storage + offset;
    if (start < record.offset || start + length > record.offset + record.length) invalid("Font name string exceeds its table.", "FONT_INVALID");
    const value = decodeName(buffer.subarray(start, start + length), platformId);
    if (value && !names.some((name) => name.nameId === nameId && name.value === value)) {
      names.push({ nameId, platformId, languageId, value });
    }
    if (names.length >= 20) break;
  }
  return names;
}

function inspectSfnt(buffer) {
  if (buffer.length < 12) invalid("Font sfnt header is truncated.", "FONT_INVALID");
  const version = buffer.readUInt32BE(0);
  const versions = new Map([
    [0x00010000, "ttf"], [0x4f54544f, "otf"], [0x74727565, "ttf"], [0x74797031, "otf"],
  ]);
  const format = versions.get(version);
  if (!format) invalid("Font is not a supported TTF/OTF sfnt or WOFF file.", "FONT_UNSUPPORTED");
  const count = buffer.readUInt16BE(4);
  const directoryEnd = 12 + count * 16;
  if (count < 1 || count > 200 || directoryEnd > buffer.length) invalid("Font table directory is truncated or too large.", "FONT_TOO_LARGE");
  const records = [];
  const byTag = new Map();
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16;
    const tag = ascii(buffer, at, 4);
    const offset = buffer.readUInt32BE(at + 8);
    const length = buffer.readUInt32BE(at + 12);
    if (offset < directoryEnd || length < 1 || offset + length > buffer.length) invalid(`Font table ${tag} is outside the input.`, "FONT_INVALID");
    const record = { tag, offset, length, checksum: buffer.readUInt32BE(at + 4).toString(16).padStart(8, "0") };
    records.push(record);
    if (!byTag.has(tag)) byTag.set(tag, record);
  }
  let unitsPerEm = null;
  let bbox = null;
  const head = byTag.get("head");
  if (head) {
    if (head.length < 54) invalid("Font head table is truncated.", "FONT_INVALID");
    unitsPerEm = buffer.readUInt16BE(head.offset + 18);
    if (unitsPerEm < 16 || unitsPerEm > 16384) invalid("Font head table has an invalid unitsPerEm.", "FONT_INVALID");
    bbox = {
      xMin: buffer.readInt16BE(head.offset + 36), yMin: buffer.readInt16BE(head.offset + 38),
      xMax: buffer.readInt16BE(head.offset + 40), yMax: buffer.readInt16BE(head.offset + 42),
    };
  }
  const bounded = compactList(records, 100);
  return {
    format,
    flavor: `0x${version.toString(16).padStart(8, "0")}`,
    tableCount: count,
    unitsPerEm,
    bbox,
    names: inspectNames(buffer, byTag.get("name")),
    tables: bounded.values,
    truncated: bounded.truncated,
    method: "deterministic sfnt header/table/name inspection; font glyphs were not rendered",
    limitations: "TTF/OTF header inspection only; no font validation, hinting, or glyph rendering.",
  };
}

function inspectWoff(buffer) {
  if (buffer.length < 44) invalid("WOFF header is truncated.", "FONT_INVALID");
  const length = buffer.readUInt32BE(8);
  const count = buffer.readUInt16BE(12);
  if (length !== buffer.length || count < 1 || count > 200 || 44 + count * 20 > buffer.length) invalid("WOFF header or table directory is invalid.", "FONT_TOO_LARGE");
  const records = [];
  for (let index = 0; index < count; index += 1) {
    const at = 44 + index * 20;
    const tag = ascii(buffer, at, 4);
    const offset = buffer.readUInt32BE(at + 4);
    const compressedLength = buffer.readUInt32BE(at + 8);
    const originalLength = buffer.readUInt32BE(at + 12);
    if (offset < 44 + count * 20 || compressedLength < 1 || originalLength < compressedLength || offset + compressedLength > buffer.length) {
      invalid(`WOFF table ${tag} is outside the input or has invalid lengths.`, "FONT_INVALID");
    }
    records.push({ tag, offset, compressedLength, originalLength, checksum: buffer.readUInt32BE(at + 16).toString(16).padStart(8, "0") });
  }
  const bounded = compactList(records, 100);
  return {
    format: "woff",
    flavor: `0x${buffer.readUInt32BE(4).toString(16).padStart(8, "0")}`,
    tableCount: count,
    totalSfntSize: buffer.readUInt32BE(16),
    majorVersion: buffer.readUInt16BE(20),
    minorVersion: buffer.readUInt16BE(22),
    unitsPerEm: null,
    bbox: null,
    names: [],
    tables: bounded.values,
    truncated: bounded.truncated,
    method: "deterministic WOFF header/table-directory inspection; compressed font payloads were not decoded",
    limitations: "WOFF header inspection only; name/glyph extraction and WOFF2 are not supported.",
  };
}

function fontInspector(args) {
  const value = args.font ?? args.fontBase64 ?? args.dataBase64;
  const buffer = binaryBase64(value, "font", MAX_BINARY);
  if (buffer.length < 4) invalid("Font input is empty or truncated.", "FONT_INVALID");
  const signature = buffer.toString("ascii", 0, 4);
  const result = signature === "wOFF" ? inspectWoff(buffer) : inspectSfnt(buffer);
  return { ...result, bytes: buffer.length };
}

function readAtom(buffer, offset, end) {
  if (offset + 8 > end) invalid("MP4 atom header is truncated.", "VIDEO_INVALID");
  let size = buffer.readUInt32BE(offset);
  const type = ascii(buffer, offset + 4, 4);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > end) invalid("MP4 extended atom header is truncated.", "VIDEO_INVALID");
    const extended = buffer.readBigUInt64BE(offset + 8);
    if (extended > BigInt(end)) invalid("MP4 extended atom exceeds the input.", "VIDEO_TOO_LARGE");
    size = Number(extended);
    header = 16;
  } else if (size === 0) size = end - offset;
  if (size < header || offset + size > end) invalid(`MP4 atom ${type} has an invalid size.`, "VIDEO_INVALID");
  return { type, start: offset, size, header, end: offset + size };
}

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf", "udta", "mvex", "moof", "traf", "mfra"]);

function walkAtoms(buffer, start, end, depth, output) {
  let cursor = start;
  let count = 0;
  while (cursor < end) {
    if (end - cursor < 8) {
      if (buffer.subarray(cursor, end).every((value) => value === 0)) break;
      invalid("MP4 has trailing bytes that are not a complete atom.", "VIDEO_INVALID");
    }
    const atom = readAtom(buffer, cursor, end);
    output.push(atom);
    count += 1;
    if (count > 500 || output.length > 1000 || depth > 8) invalid("MP4 atom nesting/count exceeds the limit.", "VIDEO_TOO_LARGE");
    if (CONTAINERS.has(atom.type)) walkAtoms(buffer, atom.start + atom.header, atom.end, depth + 1, output);
    else if (atom.type === "meta") walkAtoms(buffer, atom.start + atom.header + 4, atom.end, depth + 1, output);
    cursor = atom.end;
  }
}

function inspectMp4(buffer) {
  const atoms = [];
  walkAtoms(buffer, 0, buffer.length, 0, atoms);
  if (!atoms.length) invalid("MP4/MOV input contains no atoms.", "VIDEO_INVALID");
  const topLevel = atoms.filter((atom) => atom.start === 0 || !atoms.some((parent) => parent !== atom && atom.start >= parent.start + parent.header && atom.end <= parent.end));
  const ftyp = atoms.find((atom) => atom.type === "ftyp");
  if (!ftyp || ftyp.size - ftyp.header < 8) invalid("MP4/MOV ftyp atom is missing or truncated.", "VIDEO_INVALID");
  const payload = ftyp.start + ftyp.header;
  const majorBrand = ascii(buffer, payload, 4);
  const compatibleBrands = [];
  for (let at = payload + 8; at + 4 <= ftyp.end && compatibleBrands.length < 20; at += 4) compatibleBrands.push(ascii(buffer, at, 4));
  const mvhd = atoms.find((atom) => atom.type === "mvhd");
  let timescale = null;
  let durationSeconds = null;
  if (mvhd) {
    const at = mvhd.start + mvhd.header;
    const version = buffer[at];
    if (version === 0 && mvhd.end - at >= 20) {
      timescale = buffer.readUInt32BE(at + 12);
      const duration = buffer.readUInt32BE(at + 16);
      if (timescale > 0) durationSeconds = rounded(duration / timescale, 6);
    } else if (version === 1 && mvhd.end - at >= 28) {
      timescale = buffer.readUInt32BE(at + 20);
      const duration = buffer.readBigUInt64BE(at + 24);
      if (timescale > 0 && duration <= BigInt(Number.MAX_SAFE_INTEGER)) durationSeconds = rounded(Number(duration) / timescale, 6);
    } else invalid("MP4 mvhd atom has an unsupported version or is truncated.", "VIDEO_INVALID");
    if (!timescale) invalid("MP4 mvhd atom has a zero timescale.", "VIDEO_INVALID");
  }
  const handlers = atoms.filter((atom) => atom.type === "hdlr" && atom.size - atom.header >= 12).map((atom) => ascii(buffer, atom.start + atom.header + 8, 4)).slice(0, 20);
  const bounded = compactList(topLevel, 50);
  return {
    format: majorBrand === "qt  " ? "mov" : "mp4",
    majorBrand,
    compatibleBrands,
    durationSeconds,
    timescale,
    trackCount: atoms.filter((atom) => atom.type === "trak").length,
    handlers,
    atomCount: atoms.length,
    atoms: bounded.values.map((atom) => ({ type: atom.type, offset: atom.start, bytes: atom.size })),
    truncated: bounded.truncated || atoms.length > 1000,
    method: "bounded MP4/MOV atom, ftyp, mvhd, and hdlr inspection; no media codec was invoked",
    limitations: "Atom/header metadata only; codecs, streams, encryption, and full movie validation are not supported.",
  };
}

function readEbmlId(buffer, offset, end) {
  if (offset >= end || buffer[offset] === 0) invalid("WebM EBML identifier is invalid.", "VIDEO_INVALID");
  const first = buffer[offset];
  let length = 1;
  let mask = 0x80;
  while (length <= 4 && (first & mask) === 0) { length += 1; mask >>= 1; }
  if (length > 4 || offset + length > end) invalid("WebM EBML identifier is truncated.", "VIDEO_INVALID");
  let value = first;
  for (let index = 1; index < length; index += 1) value = value * 256 + buffer[offset + index];
  return { value, length };
}

function readEbmlSize(buffer, offset, end) {
  if (offset >= end || buffer[offset] === 0) invalid("WebM EBML size is invalid.", "VIDEO_INVALID");
  const first = buffer[offset];
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) { length += 1; mask >>= 1; }
  if (length > 8 || offset + length > end) invalid("WebM EBML size is truncated.", "VIDEO_INVALID");
  let value = BigInt(first & (0xff >> length));
  for (let index = 1; index < length; index += 1) value = value * 256n + BigInt(buffer[offset + index]);
  const unknown = value === (1n << BigInt(7 * length)) - 1n;
  if (!unknown && value > BigInt(end)) invalid("WebM EBML element exceeds the input.", "VIDEO_TOO_LARGE");
  return { value, length, unknown };
}

function ebmlUnsigned(buffer, start, end) {
  if (end - start > 8) invalid("WebM EBML integer is too wide.", "VIDEO_INVALID");
  let value = 0;
  for (let at = start; at < end; at += 1) value = value * 256 + buffer[at];
  return value;
}

function inspectWebm(buffer) {
  const id = readEbmlId(buffer, 0, buffer.length);
  if (id.value !== 0x1a45dfa3) invalid("WebM EBML header is missing.", "VIDEO_INVALID");
  const sizeAt = id.length;
  const size = readEbmlSize(buffer, sizeAt, buffer.length);
  if (size.unknown) invalid("WebM header size cannot be unknown.", "VIDEO_INVALID");
  const headerEnd = sizeAt + size.length + Number(size.value);
  if (headerEnd > buffer.length) invalid("WebM header is truncated.", "VIDEO_TOO_LARGE");
  let cursor = sizeAt + size.length;
  let docType = null;
  let ebmlVersion = null;
  let docTypeVersion = null;
  let readVersion = null;
  let elements = 0;
  while (cursor < headerEnd) {
    const childId = readEbmlId(buffer, cursor, headerEnd);
    const childSizeAt = cursor + childId.length;
    const childSize = readEbmlSize(buffer, childSizeAt, headerEnd);
    if (childSize.unknown) invalid("WebM header child has an unknown size.", "VIDEO_INVALID");
    const contentStart = childSizeAt + childSize.length;
    const contentEnd = contentStart + Number(childSize.value);
    if (contentEnd > headerEnd) invalid("WebM header child exceeds its parent.", "VIDEO_INVALID");
    if (childId.value === 0x4282) docType = buffer.toString("utf8", contentStart, contentEnd).slice(0, 32);
    else if (childId.value === 0x4286) ebmlVersion = ebmlUnsigned(buffer, contentStart, contentEnd);
    else if (childId.value === 0x4287) docTypeVersion = ebmlUnsigned(buffer, contentStart, contentEnd);
    else if (childId.value === 0x4285) readVersion = ebmlUnsigned(buffer, contentStart, contentEnd);
    cursor = contentEnd;
    elements += 1;
    if (elements > 100) invalid("WebM header has too many elements.", "VIDEO_TOO_LARGE");
  }
  let segmentPresent = false;
  if (cursor < buffer.length) {
    const segmentId = readEbmlId(buffer, cursor, buffer.length);
    segmentPresent = segmentId.value === 0x18538067;
    if (!segmentPresent) invalid("WebM has unexpected data after its header.", "VIDEO_INVALID");
  }
  return {
    format: "webm",
    docType,
    ebmlVersion,
    docTypeVersion,
    readVersion,
    headerBytes: headerEnd,
    segmentPresent,
    method: "bounded WebM EBML header inspection; Segment payload was not decoded",
    limitations: "EBML header only; tracks, clusters, codecs, and media duration are not parsed.",
  };
}

function videoMetadata(args) {
  const buffer = binaryBase64(args.video ?? args.dataBase64 ?? args.videoBase64, "video", MAX_BINARY);
  if (buffer.length < 4) invalid("Video input is empty or truncated.", "VIDEO_INVALID");
  if (buffer.readUInt32BE(0) === 0x1a45dfa3) return { ...inspectWebm(buffer), bytes: buffer.length };
  return { ...inspectMp4(buffer), bytes: buffer.length };
}

function imageDiff(args) {
  const left = decodePngBase64(args.left ?? args.leftPng ?? args.a, "left PNG");
  const right = decodePngBase64(args.right ?? args.rightPng ?? args.b, "right PNG");
  const leftMeta = { width: left.width, height: left.height, colorType: left.colorType, bytes: left.bytes };
  const rightMeta = { width: right.width, height: right.height, colorType: right.colorType, bytes: right.bytes };
  if (left.width !== right.width || left.height !== right.height) {
    return {
      format: "png-diff", comparable: false, identical: false, reason: "dimensions-differ",
      left: leftMeta, right: rightMeta, changedPixels: null, method: "decoded bounded PNG metadata; dimensions must match for pixel diff",
    };
  }
  let changedPixels = 0;
  let maxChannelDelta = 0;
  let absoluteDelta = 0;
  let minX = left.width; let minY = left.height; let maxX = -1; let maxY = -1;
  const samples = [];
  for (let pixel = 0; pixel < left.width * left.height; pixel += 1) {
    const offset = pixel * 4;
    let different = false;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(left.pixels[offset + channel] - right.pixels[offset + channel]);
      if (delta) different = true;
      maxChannelDelta = Math.max(maxChannelDelta, delta);
      absoluteDelta += delta;
    }
    if (different) {
      changedPixels += 1;
      const x = pixel % left.width; const y = Math.floor(pixel / left.width);
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      if (samples.length < 20) samples.push({ x, y, left: Array.from(left.pixels.subarray(offset, offset + 4)), right: Array.from(right.pixels.subarray(offset, offset + 4)) });
    }
  }
  const totalPixels = left.width * left.height;
  return {
    format: "png-diff", comparable: true, identical: changedPixels === 0,
    width: left.width, height: left.height, totalPixels, changedPixels,
    changedPercent: rounded((changedPixels / totalPixels) * 100, 4),
    maxChannelDelta, meanAbsoluteError: rounded(absoluteDelta / (totalPixels * 4), 6),
    boundingBox: changedPixels ? { minX, minY, maxX, maxY } : null,
    samples, left: leftMeta, right: rightMeta,
    method: "native zlib PNG decode and per-channel RGBA comparison; no image library or file output",
    limitations: "Non-interlaced 8-bit PNG only; alpha is compared without compositing.",
  };
}

function channelRanges(box) {
  const minimum = [255, 255, 255, 255];
  const maximum = [0, 0, 0, 0];
  for (const entry of box) {
    for (let channel = 0; channel < 4; channel += 1) {
      minimum[channel] = Math.min(minimum[channel], entry.pixel[channel]);
      maximum[channel] = Math.max(maximum[channel], entry.pixel[channel]);
    }
  }
  return minimum.map((value, channel) => maximum[channel] - value);
}

function medianCut(histogram, maximum) {
  let boxes = [histogram];
  while (boxes.length < maximum) {
    let selected = -1;
    let selectedScore = -1;
    let selectedRanges = null;
    for (let index = 0; index < boxes.length; index += 1) {
      const box = boxes[index];
      if (box.length < 2) continue;
      const ranges = channelRanges(box);
      const channel = ranges.indexOf(Math.max(...ranges));
      const score = ranges[channel] * box.reduce((sum, entry) => sum + entry.count, 0);
      if (score > selectedScore) { selected = index; selectedScore = score; selectedRanges = ranges; }
    }
    if (selected < 0) break;
    const box = boxes[selected];
    const ranges = selectedRanges || channelRanges(box);
    const channel = ranges.indexOf(Math.max(...ranges));
    const sorted = [...box].sort((left, right) => left.pixel[channel] - right.pixel[channel] || left.key.localeCompare(right.key));
    const midpoint = Math.max(1, Math.floor(sorted.length / 2));
    boxes.splice(selected, 1, sorted.slice(0, midpoint), sorted.slice(midpoint));
  }
  return boxes.filter((box) => box.length).map((box) => {
    const count = box.reduce((sum, entry) => sum + entry.count, 0);
    const pixel = [0, 1, 2, 3].map((channel) => Math.round(box.reduce((sum, entry) => sum + entry.pixel[channel] * entry.count, 0) / count));
    return { pixel, count };
  });
}

function colorExtract(args) {
  const image = decodePngBase64(args.png ?? args.image ?? args.dataBase64, "PNG");
  const maximum = finiteInteger(args.maxColors === undefined ? 8 : args.maxColors, "maxColors", { min: 1, max: 32 });
  const histogram = new Map();
  for (let offset = 0; offset < image.pixels.length; offset += 4) {
    const pixel = Array.from(image.pixels.subarray(offset, offset + 4));
    const key = pixel.join(",");
    const entry = histogram.get(key);
    if (entry) entry.count += 1;
    else histogram.set(key, { key, pixel, count: 1 });
  }
  const entries = [...histogram.values()];
  const colors = entries.length <= maximum ? entries : medianCut(entries, maximum);
  colors.sort((left, right) => right.count - left.count || rgbaHex(left.pixel).localeCompare(rgbaHex(right.pixel)));
  const total = image.width * image.height;
  return {
    format: "png-palette", width: image.width, height: image.height,
    uniqueColorCount: entries.length, colorCount: colors.length,
    colors: colors.map((entry) => ({ hex: rgbaHex(entry.pixel), rgb: entry.pixel.slice(0, 3), alpha: entry.pixel[3], count: entry.count, percent: rounded((entry.count / total) * 100, 4) })),
    method: "native PNG decode and deterministic exact histogram/median-cut palette; no image library",
    limitations: "Non-interlaced 8-bit PNG only; median-cut is approximate when unique colors exceed maxColors.",
  };
}

export async function executeGroup1MediaTool(name, args = {}) {
  if (name === "font.inspector") return fontInspector(args);
  if (name === "image.diff") return imageDiff(args);
  if (name === "video.metadata") return videoMetadata(args);
  if (name === "color.extract") return colorExtract(args);
  throw p2Error(`Unknown group 1 media tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
}

const binarySchema = { type: "string" };
export const GROUP1_MEDIA_TOOL_REGISTRY = [
  { name: "font.inspector", category: "developer", description: "FontInspector: inspect bounded TTF/OTF sfnt and WOFF headers, tables, and available names from supplied base64.", inputSchema: { type: "object", properties: { font: binarySchema, fontBase64: binarySchema, dataBase64: binarySchema }, anyOf: [{ required: ["font"] }, { required: ["fontBase64"] }, { required: ["dataBase64"] }] } },
  { name: "image.diff", category: "sprites", description: "ImageDiff: compare two bounded non-interlaced 8-bit PNG images using native zlib and RGBA metrics.", inputSchema: { type: "object", properties: { left: binarySchema, right: binarySchema, leftPng: binarySchema, rightPng: binarySchema, a: binarySchema, b: binarySchema }, anyOf: [{ required: ["left", "right"] }, { required: ["leftPng", "rightPng"] }, { required: ["a", "b"] }] } },
  { name: "video.metadata", category: "language", description: "VideoMetadata: inspect bounded MP4/MOV atoms and the WebM EBML header from supplied base64 without decoding media.", inputSchema: { type: "object", properties: { video: binarySchema, videoBase64: binarySchema, dataBase64: binarySchema }, anyOf: [{ required: ["video"] }, { required: ["videoBase64"] }, { required: ["dataBase64"] }] } },
  { name: "color.extract", category: "developer", description: "ColorExtract: derive a deterministic exact or median-cut palette from a bounded PNG supplied as base64.", inputSchema: { type: "object", properties: { png: binarySchema, image: binarySchema, dataBase64: binarySchema, maxColors: { type: "integer", minimum: 1, maximum: 32 } }, anyOf: [{ required: ["png"] }, { required: ["image"] }, { required: ["dataBase64"] }] } },
];

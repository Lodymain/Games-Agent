import { inflateSync } from "node:zlib";
import { p2Error } from "./p2-utils.js";
import { binaryBase64 } from "./group1-utils.js";

export const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const MAX_PNG_DIMENSION = 512;
export const MAX_PNG_PIXELS = MAX_PNG_DIMENSION * MAX_PNG_DIMENSION;
export const MAX_PNG_BASE64_BYTES = 8 * 1024 * 1024;

const CRC_TABLE = Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function invalid(message, code = "PNG_INVALID") {
  throw p2Error(message, code);
}

function paeth(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const diagonalDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= diagonalDistance) return left;
  return aboveDistance <= diagonalDistance ? above : upperLeft;
}

function channelsForColorType(colorType) {
  return { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType] || 0;
}

/**
 * Decode the bounded, non-interlaced 8-bit PNG subset used by image tools.
 * The returned pixels are always RGBA, including palette and grayscale inputs.
 */
export function decodePng(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) invalid("PNG signature is missing or invalid.");
  let offset = 8;
  let header = null;
  let palette = null;
  let ended = false;
  let chunkCount = 0;
  const idat = [];
  let compressedBytes = 0;

  while (offset < buffer.length) {
    chunkCount += 1;
    if (chunkCount > 1000) invalid("PNG contains too many chunks.", "PNG_TOO_LARGE");
    if (offset + 12 > buffer.length) invalid("PNG chunk header is truncated.");
    const length = buffer.readUInt32BE(offset);
    if (length > buffer.length - offset - 12) invalid(`PNG chunk at byte ${offset} exceeds the input.`, "PNG_TOO_LARGE");
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) invalid("PNG chunk type is invalid.");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const expectedCrc = buffer.readUInt32BE(dataEnd);
    const actualCrc = crc32(buffer.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) invalid(`PNG ${type} chunk has an invalid CRC.`);
    const data = buffer.subarray(dataStart, dataEnd);

    if (chunkCount === 1 && type !== "IHDR") invalid("PNG IHDR must be the first chunk.");
    if (type === "IHDR") {
      if (header || chunkCount !== 1 || length !== 13) invalid("PNG IHDR is invalid or duplicated.");
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      if (width < 1 || height < 1 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION || width * height > MAX_PNG_PIXELS) {
        invalid(`PNG dimensions must be between 1 and ${MAX_PNG_DIMENSION} pixels per axis.`, "PNG_TOO_LARGE");
      }
      const bitDepth = data[8];
      const colorType = data[9];
      if (bitDepth !== 8) invalid("Only 8-bit PNG samples are supported.", "PNG_UNSUPPORTED");
      if (!channelsForColorType(colorType)) invalid(`PNG color type ${colorType} is not supported.`, "PNG_UNSUPPORTED");
      if (data[10] !== 0 || data[11] !== 0) invalid("PNG compression/filter methods are unsupported.", "PNG_UNSUPPORTED");
      if (data[12] !== 0) invalid("Interlaced PNG is not supported.", "PNG_UNSUPPORTED");
      header = { width, height, bitDepth, colorType };
    } else if (type === "PLTE") {
      if (!header || header.colorType !== 3 || length === 0 || length % 3 !== 0 || length > 768) invalid("PNG palette is invalid.");
      palette = Array.from({ length: length / 3 }, (_, index) => [data[index * 3], data[index * 3 + 1], data[index * 3 + 2]]);
    } else if (type === "IDAT") {
      if (!header || ended) invalid("PNG IDAT is out of order.");
      compressedBytes += length;
      if (compressedBytes > MAX_PNG_BASE64_BYTES) invalid("PNG compressed data is too large.", "PNG_TOO_LARGE");
      idat.push(data);
    } else if (type === "IEND") {
      if (length !== 0 || !header) invalid("PNG IEND is invalid.");
      ended = true;
      offset = dataEnd + 4;
      if (offset !== buffer.length) invalid("PNG has trailing data after IEND.");
      break;
    } else if (type === "tRNS") {
      invalid("PNG tRNS transparency is not supported.", "PNG_UNSUPPORTED");
    } else if (type.charCodeAt(0) >= 65 && type.charCodeAt(0) <= 90) {
      invalid(`Unknown critical PNG chunk ${type}.`, "PNG_UNSUPPORTED");
    }
    offset = dataEnd + 4;
  }

  if (!header || !ended || idat.length === 0) invalid("PNG is missing IHDR, IDAT, or IEND.");
  if (header.colorType === 3 && !palette) invalid("Indexed PNG is missing its palette.");
  const channels = channelsForColorType(header.colorType);
  const rowBytes = header.width * channels;
  const expectedBytes = header.height * (rowBytes + 1);
  let inflated;
  try {
    inflated = inflateSync(Buffer.concat(idat), { maxOutputLength: expectedBytes + 1 });
  } catch (error) {
    if (error?.code === "ERR_BUFFER_TOO_LARGE" || /output|length/i.test(error?.message || "")) invalid("PNG decompressed data exceeds the expected size.", "PNG_TOO_LARGE");
    invalid("PNG compressed data is malformed.");
  }
  if (inflated.length !== expectedBytes) invalid("PNG decompressed data has an unexpected size.", "PNG_TOO_LARGE");

  const rows = Buffer.alloc(expectedBytes - header.height);
  const rowStride = rowBytes + 1;
  for (let y = 0; y < header.height; y += 1) {
    const sourceStart = y * rowStride;
    const filter = inflated[sourceStart];
    if (filter > 4) invalid(`PNG row ${y} uses an invalid filter.`);
    const targetStart = y * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const raw = inflated[sourceStart + 1 + x];
      const left = x >= channels ? rows[targetStart + x - channels] : 0;
      const above = y > 0 ? rows[targetStart - rowBytes + x] : 0;
      const upperLeft = y > 0 && x >= channels ? rows[targetStart - rowBytes + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = above;
      else if (filter === 3) predictor = Math.floor((left + above) / 2);
      else if (filter === 4) predictor = paeth(left, above, upperLeft);
      rows[targetStart + x] = (raw + predictor) & 0xff;
    }
  }

  const pixels = new Uint8ClampedArray(header.width * header.height * 4);
  for (let pixel = 0; pixel < header.width * header.height; pixel += 1) {
    const source = pixel * channels;
    const target = pixel * 4;
    if (header.colorType === 0) {
      const gray = rows[source]; pixels[target] = gray; pixels[target + 1] = gray; pixels[target + 2] = gray; pixels[target + 3] = 255;
    } else if (header.colorType === 2) {
      pixels[target] = rows[source]; pixels[target + 1] = rows[source + 1]; pixels[target + 2] = rows[source + 2]; pixels[target + 3] = 255;
    } else if (header.colorType === 3) {
      const index = rows[source];
      const color = palette[index];
      if (!color) invalid(`PNG palette index ${index} is out of range.`);
      pixels[target] = color[0]; pixels[target + 1] = color[1]; pixels[target + 2] = color[2]; pixels[target + 3] = 255;
    } else if (header.colorType === 4) {
      const gray = rows[source]; pixels[target] = gray; pixels[target + 1] = gray; pixels[target + 2] = gray; pixels[target + 3] = rows[source + 1];
    } else {
      pixels[target] = rows[source]; pixels[target + 1] = rows[source + 1]; pixels[target + 2] = rows[source + 2]; pixels[target + 3] = rows[source + 3];
    }
  }
  return { ...header, pixels, bytes: buffer.length };
}

export function decodePngBase64(value, label = "png", maxBytes = MAX_PNG_BASE64_BYTES) {
  return decodePng(binaryBase64(value, label, maxBytes));
}

export function rgbaHex(pixel) {
  const values = Array.from(pixel);
  const rgb = values.slice(0, 3).map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase();
  return values[3] === 255 ? `#${rgb}` : `#${rgb}${values[3].toString(16).padStart(2, "0").toUpperCase()}`;
}

import { deflateSync } from "node:zlib";

function validateDimension(value, label) {
  if (!Number.isInteger(value) || value < 1 || value > 1024) {
    throw new Error(`${label} must be an integer between 1 and 1024.`);
  }
  return value;
}

function validatePoint(point, label) {
  if (!Array.isArray(point) || point.length !== 2 || point.some((value) =>
    !Number.isFinite(Number(value)) || !Number.isInteger(Number(value)))) {
    throw new Error(`${label} must contain two finite integer coordinates.`);
  }
  return point.map(Number);
}

function clipLine(sprite, start, end) {
  const [x0, y0] = start;
  const [x1, y1] = end;
  const dx = x1 - x0;
  const dy = y1 - y0;
  let first = 0;
  let last = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0, sprite.width - 1 - x0, y0, sprite.height - 1 - y0];

  for (let index = 0; index < 4; index += 1) {
    if (p[index] === 0) {
      if (q[index] < 0) return null;
      continue;
    }
    const ratio = q[index] / p[index];
    if (p[index] < 0) {
      if (ratio > last) return null;
      if (ratio > first) first = ratio;
    } else {
      if (ratio < first) return null;
      if (ratio < last) last = ratio;
    }
  }

  const clamp = (value, maximum) => Math.max(0, Math.min(maximum, Math.round(value)));
  return [
    [clamp(x0 + first * dx, sprite.width - 1), clamp(y0 + first * dy, sprite.height - 1)],
    [clamp(x0 + last * dx, sprite.width - 1), clamp(y0 + last * dy, sprite.height - 1)],
  ];
}

export function normalizeColor(color = [0, 0, 0, 0]) {
  if (typeof color === "string") {
    const match = color.match(/^#?([0-9a-f]{6}|[0-9a-f]{8})$/i);
    if (!match) throw new Error(`Invalid color: ${color}`);
    const hex = match[1];
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255,
    ];
  }
  if (!Array.isArray(color) || color.length < 3 || color.length > 4) {
    throw new Error("A color must be a hex string or an RGB/RGBA array.");
  }
  const values = color.map((value) => Number(value));
  if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 255)) {
    throw new Error("Color channels must be between 0 and 255.");
  }
  return [...values.slice(0, 3), values.length === 4 ? values[3] : 255].map(Math.round);
}

export function createSprite(width, height, color = [0, 0, 0, 0]) {
  validateDimension(width, "Width");
  validateDimension(height, "Height");
  const rgba = normalizeColor(color);
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    pixels.set(rgba, index * 4);
  }
  return { width, height, pixels };
}

export function cloneSprite(sprite) {
  return { width: sprite.width, height: sprite.height, pixels: new Uint8ClampedArray(sprite.pixels) };
}

export function spriteFromPixels(options) {
  const width = validateDimension(Number(options.width), "Width");
  const height = validateDimension(Number(options.height), "Height");
  const sprite = createSprite(width, height);
  const pixels = options.pixels;

  if (Array.isArray(pixels) && Array.isArray(pixels[0]) && pixels.length === height) {
    if (pixels.some((row) => row.length !== width)) throw new Error("Pixel rows must match the sprite width.");
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        setPixel(sprite, x, y, pixels[y][x]);
      }
    }
    return sprite;
  }

  if (Array.isArray(pixels) && pixels.length === width * height * 4) {
    const values = pixels.map(Number);
    if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 255)) {
      throw new Error("Flat RGBA values must be finite numbers between 0 and 255.");
    }
    sprite.pixels = Uint8ClampedArray.from(values.map(Math.round));
    return sprite;
  }

  if (Array.isArray(pixels) && pixels.length === width * height && options.palette) {
    for (let index = 0; index < pixels.length; index += 1) {
      const color = options.palette[pixels[index]];
      if (!color) throw new Error(`Palette index ${pixels[index]} is not defined.`);
      setPixel(sprite, index % width, Math.floor(index / width), color);
    }
    return sprite;
  }

  throw new Error("Pixels must be rows of colors, flat RGBA values, or palette indices.");
}

export function setPixel(sprite, x, y, color) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= sprite.width || y >= sprite.height) return false;
  sprite.pixels.set(normalizeColor(color), (y * sprite.width + x) * 4);
  return true;
}

export function getPixel(sprite, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= sprite.width || y >= sprite.height) return null;
  const offset = (y * sprite.width + x) * 4;
  return Array.from(sprite.pixels.slice(offset, offset + 4));
}

export function drawLine(sprite, start, end, color) {
  const clipped = clipLine(sprite, validatePoint(start, "Line start"), validatePoint(end, "Line end"));
  if (!clipped) return sprite;
  let [x0, y0] = clipped[0];
  const [x1, y1] = clipped[1];
  const dx = Math.abs(x1 - x0);
  const sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0);
  const sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;

  while (true) {
    setPixel(sprite, x0, y0, color);
    if (x0 === x1 && y0 === y1) break;
    const doubled = 2 * error;
    if (doubled >= dy) {
      error += dy;
      x0 += sx;
    }
    if (doubled <= dx) {
      error += dx;
      y0 += sy;
    }
  }
  return sprite;
}

export function drawRect(sprite, start, end, color, filled = false) {
  const first = validatePoint(start, "Rectangle start");
  const second = validatePoint(end, "Rectangle end");
  const left = Math.min(first[0], second[0]);
  const right = Math.max(first[0], second[0]);
  const top = Math.min(first[1], second[1]);
  const bottom = Math.max(first[1], second[1]);
  if (right < 0 || left >= sprite.width || bottom < 0 || top >= sprite.height) return sprite;
  const clippedLeft = Math.max(0, left);
  const clippedRight = Math.min(sprite.width - 1, right);
  const clippedTop = Math.max(0, top);
  const clippedBottom = Math.min(sprite.height - 1, bottom);
  if (filled) {
    for (let y = clippedTop; y <= clippedBottom; y += 1) {
      for (let x = clippedLeft; x <= clippedRight; x += 1) setPixel(sprite, x, y, color);
    }
    return sprite;
  }
  drawLine(sprite, [clippedLeft, clippedTop], [clippedRight, clippedTop], color);
  drawLine(sprite, [clippedRight, clippedTop], [clippedRight, clippedBottom], color);
  drawLine(sprite, [clippedRight, clippedBottom], [clippedLeft, clippedBottom], color);
  drawLine(sprite, [clippedLeft, clippedBottom], [clippedLeft, clippedTop], color);
  return sprite;
}

export function floodFill(sprite, start, color) {
  const [startX, startY] = validatePoint(start, "Fill start");
  const target = getPixel(sprite, startX, startY);
  const replacement = normalizeColor(color);
  if (!target) return sprite;
  if (target.every((value, index) => value === replacement[index])) return sprite;
  const queue = [[startX, startY]];
  const visited = new Set();
  let cursor = 0;

  while (cursor < queue.length) {
    const [x, y] = queue[cursor];
    cursor += 1;
    const key = `${x},${y}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const current = getPixel(sprite, x, y);
    if (!current || !current.every((value, index) => value === target[index])) continue;
    setPixel(sprite, x, y, replacement);
    queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  return sprite;
}

export function scaleSprite(sprite, scale) {
  if (!Number.isInteger(scale) || scale < 1 || scale > 16) throw new Error("Scale must be an integer from 1 to 16.");
  const scaled = createSprite(sprite.width * scale, sprite.height * scale);
  for (let y = 0; y < scaled.height; y += 1) {
    for (let x = 0; x < scaled.width; x += 1) {
      const sourceX = Math.floor(x / scale);
      const sourceY = Math.floor(y / scale);
      const offset = (sourceY * sprite.width + sourceX) * 4;
      scaled.pixels.set(sprite.pixels.slice(offset, offset + 4), (y * scaled.width + x) * 4);
    }
  }
  return scaled;
}

export function flipSprite(sprite, direction = "horizontal") {
  if (!["horizontal", "vertical"].includes(direction)) {
    throw new Error("Flip direction must be horizontal or vertical.");
  }
  const flipped = createSprite(sprite.width, sprite.height);
  for (let y = 0; y < sprite.height; y += 1) {
    for (let x = 0; x < sprite.width; x += 1) {
      const sourceX = direction === "vertical" ? x : sprite.width - 1 - x;
      const sourceY = direction === "vertical" ? sprite.height - 1 - y : y;
      const sourceOffset = (sourceY * sprite.width + sourceX) * 4;
      const targetOffset = (y * sprite.width + x) * 4;
      flipped.pixels.set(sprite.pixels.slice(sourceOffset, sourceOffset + 4), targetOffset);
    }
  }
  return flipped;
}

export function rotateSprite(sprite) {
  const rotated = createSprite(sprite.height, sprite.width);
  for (let y = 0; y < sprite.height; y += 1) {
    for (let x = 0; x < sprite.width; x += 1) {
      const sourceOffset = (y * sprite.width + x) * 4;
      const targetX = sprite.height - 1 - y;
      const targetY = x;
      rotated.pixels.set(
        sprite.pixels.slice(sourceOffset, sourceOffset + 4),
        (targetY * rotated.width + targetX) * 4,
      );
    }
  }
  return rotated;
}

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

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

export function encodePng(sprite) {
  validateDimension(sprite.width, "Width");
  validateDimension(sprite.height, "Height");
  if (!sprite.pixels || sprite.pixels.length !== sprite.width * sprite.height * 4) {
    throw new Error("Sprite pixel data does not match its dimensions.");
  }
  const stride = sprite.width * 4;
  const raw = Buffer.alloc((stride + 1) * sprite.height);
  for (let y = 0; y < sprite.height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    Buffer.from(sprite.pixels.buffer, sprite.pixels.byteOffset + y * stride, stride).copy(raw, rowStart + 1);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(sprite.width, 0);
  header.writeUInt32BE(sprite.height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function createSpriteSheet(sprites, options = {}) {
  if (!Array.isArray(sprites) || !sprites.length) throw new Error("At least one sprite is required.");
  const requestedColumns = options.columns === undefined ? 4 : Number(options.columns);
  if (!Number.isInteger(requestedColumns) || requestedColumns < 1) {
    throw new Error("Sheet columns must be a positive integer.");
  }
  const columns = Math.min(sprites.length, requestedColumns);
  const spacing = options.spacing === undefined ? 0 : Number(options.spacing);
  if (!Number.isInteger(spacing) || spacing < 0) {
    throw new Error("Sheet spacing must be a non-negative integer.");
  }
  const cellWidth = Math.max(...sprites.map((sprite) => sprite.width));
  const cellHeight = Math.max(...sprites.map((sprite) => sprite.height));
  const rows = Math.ceil(sprites.length / columns);
  const sheet = createSprite(
    columns * cellWidth + (columns - 1) * spacing,
    rows * cellHeight + (rows - 1) * spacing,
  );
  const frames = [];

  sprites.forEach((sprite, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = column * (cellWidth + spacing);
    const y = row * (cellHeight + spacing);
    for (let spriteY = 0; spriteY < sprite.height; spriteY += 1) {
      for (let spriteX = 0; spriteX < sprite.width; spriteX += 1) {
        const sourceOffset = (spriteY * sprite.width + spriteX) * 4;
        const targetOffset = ((y + spriteY) * sheet.width + x + spriteX) * 4;
        sheet.pixels.set(sprite.pixels.slice(sourceOffset, sourceOffset + 4), targetOffset);
      }
    }
    frames.push({ index, x, y, width: sprite.width, height: sprite.height });
  });

  return {
    png: encodePng(sheet),
    metadata: { width: sheet.width, height: sheet.height, columns, rows, spacing, frames },
  };
}

export function spriteToJSON(sprite) {
  return {
    width: sprite.width,
    height: sprite.height,
    pixels: Array.from(sprite.pixels),
  };
}

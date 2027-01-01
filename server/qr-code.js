import { p2Error, requireEnum, requireNumber, requireText } from "./p2-utils.js";

const VERSIONS = [
  { version: 1, size: 21, total: 26, L: [[1, 19, 7]], M: [[1, 16, 10]] },
  { version: 2, size: 25, total: 44, L: [[1, 34, 10]], M: [[1, 28, 16]] },
  { version: 3, size: 29, total: 70, L: [[1, 55, 15]], M: [[1, 44, 26]] },
  { version: 4, size: 33, total: 100, L: [[1, 80, 20]], M: [[2, 32, 18]] },
];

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

function gfMultiply(left, right) {
  return left && right ? GF_EXP[GF_LOG[left] + GF_LOG[right]] : 0;
}

function generatorPolynomial(degree) {
  let polynomial = [1];
  for (let index = 0; index < degree; index += 1) {
    const next = new Array(polynomial.length + 1).fill(0);
    for (let coefficient = 0; coefficient < polynomial.length; coefficient += 1) {
      next[coefficient] ^= polynomial[coefficient];
      next[coefficient + 1] ^= gfMultiply(polynomial[coefficient], GF_EXP[index]);
    }
    polynomial = next;
  }
  return polynomial;
}

function reedSolomon(data, degree) {
  const generator = generatorPolynomial(degree);
  const remainder = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.shift();
    remainder.push(0);
    for (let index = 0; index < degree; index += 1) remainder[index] ^= gfMultiply(generator[index + 1], factor);
  }
  return remainder;
}

function dataCodewords(bytes, version, errorCorrection) {
  const definition = VERSIONS[version - 1];
  const groups = definition[errorCorrection];
  const capacity = groups.reduce((sum, [count, data]) => sum + count * data, 0) * 8;
  const bits = [];
  const push = (value, length) => {
    for (let bit = length - 1; bit >= 0; bit -= 1) bits.push((value >>> bit) & 1);
  };
  push(0b0100, 4); // Byte mode
  push(bytes.length, 8); // Versions 1–9 use an 8-bit byte count
  for (const byte of bytes) push(byte, 8);
  if (bits.length > capacity) return null;
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  const codewords = [];
  for (let index = 0; index < bits.length; index += 8) {
    let value = 0;
    for (let bit = 0; bit < 8; bit += 1) value = (value << 1) | bits[index + bit];
    codewords.push(value);
  }
  const dataLength = capacity / 8;
  for (let pad = 0xec; codewords.length < dataLength; pad = pad === 0xec ? 0x11 : 0xec) codewords.push(pad);
  return { codewords, groups, definition };
}

function interleave(codewords, groups, definition, errorCorrection) {
  const blocks = [];
  let offset = 0;
  for (const [count, dataLength, ecLength] of groups) {
    for (let block = 0; block < count; block += 1) {
      const data = codewords.slice(offset, offset + dataLength);
      offset += dataLength;
      blocks.push({ data, ec: reedSolomon(data, ecLength) });
    }
  }
  if (offset !== codewords.length) throw p2Error("QR block layout is inconsistent.", "QR_INTERNAL");
  const result = [];
  const maxData = Math.max(...blocks.map((block) => block.data.length));
  const maxEc = Math.max(...blocks.map((block) => block.ec.length));
  for (let index = 0; index < maxData; index += 1) for (const block of blocks) if (index < block.data.length) result.push(block.data[index]);
  for (let index = 0; index < maxEc; index += 1) for (const block of blocks) if (index < block.ec.length) result.push(block.ec[index]);
  if (result.length !== definition.total) throw p2Error("QR codeword count is inconsistent.", "QR_INTERNAL");
  return result;
}

function makeMatrix(size) {
  return {
    modules: Array.from({ length: size }, () => new Array(size).fill(false)),
    functions: Array.from({ length: size }, () => new Array(size).fill(false)),
  };
}

function setFunction(matrix, x, y, dark) {
  if (x < 0 || y < 0 || x >= matrix.modules.length || y >= matrix.modules.length) return;
  matrix.modules[y][x] = dark;
  matrix.functions[y][x] = true;
}

function drawFinder(matrix, left, top) {
  for (let dy = -1; dy <= 7; dy += 1) for (let dx = -1; dx <= 7; dx += 1) {
    const dark = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6
      && (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
    setFunction(matrix, left + dx, top + dy, dark);
  }
}

function drawFunctionPatterns(matrix, version) {
  const size = matrix.modules.length;
  drawFinder(matrix, 0, 0);
  drawFinder(matrix, size - 7, 0);
  drawFinder(matrix, 0, size - 7);
  for (let index = 0; index < size; index += 1) {
    if (!matrix.functions[6][index]) setFunction(matrix, index, 6, index % 2 === 0);
    if (!matrix.functions[index][6]) setFunction(matrix, 6, index, index % 2 === 0);
  }
  if (version >= 2) {
    const center = size - 7;
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
      setFunction(matrix, center + dx, center + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
}

function formatBits(errorCorrection, mask) {
  const level = errorCorrection === "L" ? 1 : 0;
  const data = (level << 3) | mask;
  let remainder = data;
  for (let index = 0; index < 10; index += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

function drawFormat(matrix, errorCorrection, mask) {
  const size = matrix.modules.length;
  const bits = formatBits(errorCorrection, mask);
  const bit = (index) => ((bits >>> index) & 1) !== 0;
  for (let index = 0; index < 15; index += 1) {
    if (index < 6) setFunction(matrix, 8, index, bit(index));
    else if (index < 8) setFunction(matrix, 8, index + 1, bit(index));
    else setFunction(matrix, 8, size - 15 + index, bit(index));
    if (index < 8) setFunction(matrix, size - 1 - index, 8, bit(index));
    else if (index === 8) setFunction(matrix, 9, 8, bit(index));
    else setFunction(matrix, 15 - index - 1, 8, bit(index));
  }
  setFunction(matrix, 8, size - 8, true);
}

function placeData(matrix, codewords) {
  const size = matrix.modules.length;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let column = 0; column < 2; column += 1) {
        const x = right - column;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vertical : vertical;
        if (!matrix.functions[y][x] && bitIndex < totalBits) {
          matrix.modules[y][x] = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) !== 0;
          bitIndex += 1;
        }
      }
    }
  }
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return false;
  }
}

function cloneMatrix(matrix) {
  return { modules: matrix.modules.map((row) => [...row]), functions: matrix.functions.map((row) => [...row]) };
}

function penalty(matrix) {
  const size = matrix.modules.length;
  let score = 0;
  const lines = [];
  for (let index = 0; index < size; index += 1) {
    lines.push(matrix.modules[index].map((value) => value ? "1" : "0").join(""));
    lines.push(matrix.modules.map((row) => row[index] ? "1" : "0").join(""));
  }
  for (const line of lines) {
    let runColor = line[0];
    let runLength = 1;
    for (let index = 1; index <= line.length; index += 1) {
      if (index < line.length && line[index] === runColor) runLength += 1;
      else {
        if (runLength >= 5) score += 3 + runLength - 5;
        runColor = line[index]; runLength = 1;
      }
    }
    for (const pattern of ["00001011101", "10111010000"]) {
      let from = 0;
      while ((from = line.indexOf(pattern, from)) >= 0) { score += 40; from += 1; }
    }
  }
  for (let y = 0; y < size - 1; y += 1) for (let x = 0; x < size - 1; x += 1) {
    const value = matrix.modules[y][x];
    if (matrix.modules[y][x + 1] === value && matrix.modules[y + 1][x] === value && matrix.modules[y + 1][x + 1] === value) score += 3;
  }
  const dark = matrix.modules.flat().filter(Boolean).length;
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

function chooseMask(base, errorCorrection) {
  let best = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = cloneMatrix(base);
    for (let y = 0; y < candidate.modules.length; y += 1) for (let x = 0; x < candidate.modules.length; x += 1) {
      if (!candidate.functions[y][x] && maskBit(mask, x, y)) candidate.modules[y][x] = !candidate.modules[y][x];
    }
    drawFormat(candidate, errorCorrection, mask);
    const score = penalty(candidate);
    if (!best || score < best.score) best = { matrix: candidate, mask, score };
  }
  return best;
}

export function generateQrMatrix(text, options = {}) {
  const value = requireText(text, "text", { max: 512, allowEmpty: true });
  const bytes = Buffer.from(value, "utf8");
  const errorCorrection = requireEnum(String(options.errorCorrection || "L").toUpperCase(), "errorCorrection", ["L", "M"]);
  const requestedVersion = options.version === undefined ? null : requireNumber(options.version, "version", { min: 1, max: 4, integer: true });
  let selected = null;
  let encoded = null;
  for (const definition of VERSIONS) {
    if (requestedVersion !== null && definition.version !== requestedVersion) continue;
    const attempt = dataCodewords(bytes, definition.version, errorCorrection);
    if (attempt) { selected = definition; encoded = attempt; break; }
  }
  if (!selected || !encoded) {
    if (requestedVersion !== null) throw p2Error(`Text does not fit QR version ${requestedVersion} at error correction ${errorCorrection}.`, "QR_PAYLOAD_TOO_LARGE", 413);
    throw p2Error("Text exceeds the bounded QR versions 1–4 capacity.", "QR_PAYLOAD_TOO_LARGE", 413);
  }
  const codewords = interleave(encoded.codewords, encoded.groups, selected, errorCorrection);
  const matrix = makeMatrix(selected.size);
  drawFunctionPatterns(matrix, selected.version);
  drawFormat(matrix, errorCorrection, 0);
  placeData(matrix, codewords);
  const chosen = chooseMask(matrix, errorCorrection);
  return {
    matrix: chosen.matrix.modules,
    version: selected.version,
    size: selected.size,
    errorCorrection,
    mask: chosen.mask,
    payloadBytes: bytes.length,
    capacityBytes: selected[errorCorrection].reduce((sum, [count, data]) => sum + count * data, 0),
  };
}

function renderText(matrix, quietZone) {
  const lines = [];
  const blank = "  ".repeat(quietZone);
  for (let y = -quietZone; y < matrix.length + quietZone; y += 1) {
    let line = blank;
    for (let x = -quietZone; x < matrix.length + quietZone; x += 1) {
      const dark = y >= 0 && x >= 0 && y < matrix.length && x < matrix.length && matrix[y][x];
      line += dark ? "##" : "  ";
    }
    lines.push(line);
  }
  return `${lines.join("\n")}\n`;
}

function renderSvg(matrix, quietZone, scale) {
  const dimension = (matrix.length + quietZone * 2) * scale;
  const commands = [];
  for (let y = 0; y < matrix.length; y += 1) for (let x = 0; x < matrix.length; x += 1) {
    if (matrix[y][x]) commands.push(`M${(x + quietZone) * scale} ${(y + quietZone) * scale}h${scale}v${scale}h${-scale}z`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${dimension}" height="${dimension}" viewBox="0 0 ${dimension} ${dimension}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="100%" height="100%" fill="#fff"/><path d="${commands.join("")}" fill="#000"/></svg>`;
}

export function qrForge(args = {}) {
  const generated = generateQrMatrix(args.text, args);
  const format = requireEnum(args.format || "both", "format", ["svg", "text", "both"]);
  const scale = requireNumber(args.scale === undefined ? 4 : args.scale, "scale", { min: 1, max: 16, integer: true });
  const quietZone = requireNumber(args.quietZone === undefined ? 4 : args.quietZone, "quietZone", { min: 0, max: 8, integer: true });
  return {
    format: format === "both" ? "svg+text" : format,
    version: generated.version,
    size: generated.size,
    errorCorrection: generated.errorCorrection,
    mask: generated.mask,
    payloadBytes: generated.payloadBytes,
    capacityCodewords: generated.capacityBytes,
    scale,
    quietZone,
    ...(format === "svg" || format === "both" ? { svg: renderSvg(generated.matrix, quietZone, scale) } : {}),
    ...(format === "text" || format === "both" ? { text: renderText(generated.matrix, quietZone) } : {}),
    method: "native QR byte-mode encoding, Reed–Solomon, masking, and SVG/text rendering; versions 1–4, EC L/M only",
    limitations: "No ECI, Kanji, structured append, micro QR, or error-correction levels Q/H.",
  };
}

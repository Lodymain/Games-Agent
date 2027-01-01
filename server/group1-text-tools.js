import { createHmac, timingSafeEqual } from "node:crypto";
import {
  compactList,
  p2Error,
  requireArray,
  requireEnum,
  requireNumber,
  requireText,
} from "./p2-utils.js";
import { qrForge } from "./qr-code.js";

const MAX_SUBTITLE_CHARACTERS = 100000;
const MAX_CUES = 500;
const MAX_CRON_SEARCH_DAYS = 8 * 366;

function invalid(message, code = "GROUP1_TEXT_INVALID", statusCode = 400) {
  throw p2Error(message, code, statusCode);
}

function timestampMilliseconds(value, label) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) > 8.64e15) invalid(`${label} must be a finite timestamp.`);
    return value;
  }
  const text = requireText(value, label, { max: 100 });
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) invalid(`${label} must be an ISO timestamp or epoch milliseconds.`);
  return parsed;
}

function parseClock(value, label) {
  const text = requireText(value, label, { max: 40 });
  const match = text.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})$/);
  if (!match) invalid(`${label} has an invalid timestamp: ${text}.`, "SUBTITLE_TIMESTAMP_INVALID");
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const milliseconds = Number(match[4]);
  if (minutes > 59 || seconds > 59 || hours > 1000) invalid(`${label} is outside the supported time range.`, "SUBTITLE_TIMESTAMP_INVALID");
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + milliseconds;
}

function formatClock(milliseconds, vtt) {
  const value = Math.max(0, Math.round(milliseconds));
  const hours = Math.floor(value / 3600000);
  const minutes = Math.floor((value % 3600000) / 60000);
  const seconds = Math.floor((value % 60000) / 1000);
  const fraction = value % 1000;
  const separator = vtt ? "." : ",";
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${separator}${String(fraction).padStart(3, "0")}`;
}

function parseSubtitle(text, declaredFormat) {
  const input = requireText(text, "text", { max: MAX_SUBTITLE_CHARACTERS, allowEmpty: true });
  if (input.includes("\0")) invalid("Subtitle text contains a null byte.", "SUBTITLE_INVALID");
  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const detected = normalized.startsWith("WEBVTT") ? "vtt" : "srt";
  const format = declaredFormat === "auto" ? detected : declaredFormat;
  if (format !== detected) invalid(`Declared ${format} does not match the supplied subtitle format.`, "SUBTITLE_FORMAT_MISMATCH");
  const lines = normalized.split("\n");
  const blocks = [];
  let current = [];
  for (const line of lines) {
    if (line.trim() === "") {
      if (current.length) { blocks.push(current); current = []; }
    } else current.push(line);
  }
  if (current.length) blocks.push(current);
  const cues = [];
  const warnings = [];
  for (const block of blocks) {
    if (block[0].startsWith("WEBVTT") || block[0].startsWith("NOTE") || block[0].startsWith("STYLE") || block[0].startsWith("REGION")) continue;
    const timestampIndex = block.findIndex((line) => line.includes("-->"));
    if (timestampIndex < 0) invalid("Subtitle block is missing a --> timestamp line.", "SUBTITLE_TIMESTAMP_INVALID");
    const identifier = timestampIndex > 0 ? block.slice(0, timestampIndex).join(" ").slice(0, 200) : String(cues.length + 1);
    const parts = block[timestampIndex].split("-->");
    if (parts.length !== 2) invalid("Subtitle timestamp line must contain one --> separator.", "SUBTITLE_TIMESTAMP_INVALID");
    const startMs = parseClock(parts[0].trim(), "cue start");
    const endParts = parts[1].trim().split(/\s+/);
    const endMs = parseClock(endParts[0], "cue end");
    if (endMs < startMs) invalid("Subtitle cue ends before it starts.", "SUBTITLE_TIME_ORDER");
    const cueText = block.slice(timestampIndex + 1).join("\n");
    if (cueText.length > 5000) invalid("Subtitle cue text exceeds 5000 characters.", "SUBTITLE_TOO_LARGE", 413);
    cues.push({ id: identifier, startMs, endMs, text: cueText, settings: format === "vtt" ? endParts.slice(1).join(" ") : "" });
    if (cues.length > MAX_CUES) invalid(`Subtitle contains more than ${MAX_CUES} cues.`, "SUBTITLE_TOO_MANY_CUES", 413);
  }
  if (!cues.length && normalized.trim() && !normalized.startsWith("WEBVTT")) invalid("No subtitle cues were found.", "SUBTITLE_INVALID");
  if (format === "srt" && normalized.startsWith("WEBVTT")) warnings.push("SRT output will discard VTT cue settings.");
  return { format: detected, cues, warnings };
}

function serializeSubtitle(cues, format) {
  const vtt = format === "vtt";
  const lines = vtt ? ["WEBVTT", ""] : [];
  cues.forEach((cue, index) => {
    if (!vtt) lines.push(String(index + 1));
    else if (cue.id) lines.push(cue.id);
    lines.push(`${formatClock(cue.startMs, vtt)} --> ${formatClock(cue.endMs, vtt)}${vtt && cue.settings ? ` ${cue.settings}` : ""}`);
    lines.push(cue.text, "");
  });
  return lines.join("\n");
}

function subtitleTools(args) {
  const action = requireEnum(args.action || "parse", "action", ["parse", "convert", "shift"]);
  const declared = requireEnum(args.from || "auto", "from", ["auto", "srt", "vtt"]);
  const parsed = parseSubtitle(args.text, declared);
  if (action === "parse") {
    const bounded = compactList(parsed.cues, 50);
    return {
      action, format: parsed.format, cueCount: parsed.cues.length,
      cues: bounded.values.map((cue) => ({ id: cue.id, start: formatClock(cue.startMs, parsed.format === "vtt"), end: formatClock(cue.endMs, parsed.format === "vtt"), text: cue.text.slice(0, 500), settings: cue.settings || "" })),
      truncated: bounded.truncated, warnings: parsed.warnings,
      method: "bounded deterministic SRT/VTT text parsing; no file or network access",
      limitations: "SRT and basic WebVTT cues only; styling, playlists, and transcription are not supported.",
    };
  }
  const target = requireEnum(args.to || parsed.format, "to", ["srt", "vtt"]);
  let cues = parsed.cues;
  if (action === "shift") {
    const offset = requireNumber(args.offsetSeconds, "offsetSeconds", { min: -86400, max: 86400 });
    cues = cues.map((cue) => ({ ...cue, startMs: cue.startMs + offset * 1000, endMs: cue.endMs + offset * 1000 }));
    if (cues.some((cue) => cue.startMs < 0 || cue.endMs < 0)) invalid("Subtitle shift would produce a negative timestamp.", "SUBTITLE_NEGATIVE_TIME");
  }
  const output = serializeSubtitle(cues, target);
  if (output.length > MAX_SUBTITLE_CHARACTERS) invalid("Converted subtitle output exceeds 100000 characters.", "SUBTITLE_TOO_LARGE", 413);
  return {
    action, format: target, cueCount: cues.length, text: output, mimeType: target === "vtt" ? "text/vtt" : "application/x-subrip",
    offsetSeconds: action === "shift" ? requireNumber(args.offsetSeconds, "offsetSeconds", { min: -86400, max: 86400 }) : 0,
    warnings: [...parsed.warnings, ...(target === "srt" && parsed.format === "vtt" ? ["VTT settings were omitted from SRT output."] : [])],
    method: "deterministic in-memory SRT/VTT parsing, conversion, and timestamp shifting; no files were read or written",
    limitations: "Text cues only; no transcription, styling engine, or asynchronous subtitle stream.",
  };
}

const MONTH_NAMES = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const DAY_NAMES = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };

function cronNumber(value, label, min, max, names) {
  const upper = String(value).toUpperCase();
  const named = names?.[upper];
  const resolved = named === undefined ? Number(value) : named;
  if (!Number.isInteger(resolved) || resolved < min || resolved > max) invalid(`${label} value ${value} is outside ${min}–${max}.`, "SCHEDULE_CRON_INVALID");
  return resolved;
}

function cronField(field, min, max, label, names) {
  if (!field || field.length > 100) invalid(`${label} cron field is empty or too large.`, "SCHEDULE_CRON_INVALID");
  const values = new Set();
  for (const part of field.split(",")) {
    if (!part) invalid(`${label} contains an empty list item.`, "SCHEDULE_CRON_INVALID");
    const pieces = part.split("/");
    if (pieces.length > 2) invalid(`${label} contains an invalid step.`, "SCHEDULE_CRON_INVALID");
    const step = pieces[1] === undefined ? 1 : cronNumber(pieces[1], `${label} step`, 1, max - min + 1);
    const base = pieces[0];
    let start = min; let end = max;
    if (base !== "*") {
      const range = base.split("-");
      if (range.length > 2 || !range[0]) invalid(`${label} contains an invalid range.`, "SCHEDULE_CRON_INVALID");
      start = cronNumber(range[0], label, min, max, names);
      end = range.length === 2 ? cronNumber(range[1], label, min, max, names) : (pieces[1] === undefined ? start : max);
      if (end < start) invalid(`${label} range is descending.`, "SCHEDULE_CRON_INVALID");
    }
    for (let value = start; value <= end; value += step) values.add(label === "dayOfWeek" && value === 7 ? 0 : value);
  }
  return { values: [...values].sort((a, b) => a - b), wildcard: field === "*" };
}

function parseCron(expression) {
  const text = requireText(expression, "expression", { max: 100 });
  const fields = text.trim().split(/\s+/);
  if (fields.length !== 5) invalid("Cron expression must contain five fields: minute hour day-of-month month day-of-week.", "SCHEDULE_CRON_INVALID");
  return {
    minute: cronField(fields[0], 0, 59, "minute"),
    hour: cronField(fields[1], 0, 23, "hour"),
    dayOfMonth: cronField(fields[2], 1, 31, "dayOfMonth"),
    month: cronField(fields[3], 1, 12, "month", MONTH_NAMES),
    dayOfWeek: cronField(fields[4], 0, 7, "dayOfWeek", DAY_NAMES),
  };
}

function scheduleEngine(args) {
  const cron = parseCron(args.expression);
  const timezone = requireEnum(args.timezone || "UTC", "timezone", ["UTC"]);
  const fromMs = timestampMilliseconds(args.from, "from");
  const count = requireNumber(args.count === undefined ? 5 : args.count, "count", { min: 1, max: 100, integer: true });
  const cursor = new Date(fromMs);
  cursor.setUTCHours(0, 0, 0, 0);
  const executions = [];
  let searches = 0;
  while (executions.length < count && searches < MAX_CRON_SEARCH_DAYS) {
    const dom = cron.dayOfMonth.values.includes(cursor.getUTCDate());
    const dow = cron.dayOfWeek.values.includes(cursor.getUTCDay());
    const dayMatches = (!cron.dayOfMonth.wildcard && !cron.dayOfWeek.wildcard)
      ? (dom || dow)
      : (dom && dow);
    if (cron.month.values.includes(cursor.getUTCMonth() + 1) && dayMatches) {
      hours: for (const hour of cron.hour.values) for (const minute of cron.minute.values) {
        const candidate = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate(), hour, minute));
        if (candidate.getTime() > fromMs) executions.push(candidate.toISOString());
        if (executions.length >= count) break hours;
      }
      if (executions.length >= count) break;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    searches += 1;
  }
  if (executions.length < count) invalid("Cron expression has no matching execution in the bounded eight-year search window.", "SCHEDULE_NO_MATCH");
  return {
    expression: args.expression, timezone, from: new Date(fromMs).toISOString(), count: executions.length,
    executions, method: "deterministic five-field UTC cron calculation; no scheduler, daemon, or persistent state",
    limitations: "UTC only; no seconds field, DST timezone database, persistent jobs, or task execution.",
  };
}

function webhookManager(args) {
  const action = requireEnum(args.action || "verify", "action", ["sign", "verify"]);
  const body = requireText(args.body, "body", { max: 100000, allowEmpty: true });
  const secret = requireText(args.secret, "secret", { max: 1000 });
  const timestamp = args.timestamp;
  const timestampMs = timestampMilliseconds(timestamp, "timestamp");
  const mode = requireEnum(args.mode || "timestamp", "mode", ["timestamp", "raw"]);
  const timestampText = typeof timestamp === "number" ? String(timestamp) : timestamp;
  const signed = mode === "timestamp" ? `${timestampText}.${body}` : body;
  const expected = createHmac("sha256", secret).update(signed, "utf8").digest();
  if (action === "sign") {
    return {
      action, signature: `sha256=${expected.toString("hex")}`, algorithm: "HMAC-SHA256", mode,
      eventId: args.eventId === undefined ? null : requireText(args.eventId, "eventId", { max: 200 }),
      timestamp: new Date(timestampMs).toISOString(),
      method: "deterministic HMAC-SHA256 calculation over the supplied body and timestamp; no network or listener",
      limitations: "The caller is responsible for transporting the signature and enforcing replay state.",
    };
  }
  const signatureInput = requireText(args.signature, "signature", { max: 512 });
  const eventId = requireText(args.eventId, "eventId", { max: 200 });
  const nowMs = timestampMilliseconds(args.now, "now");
  const toleranceSeconds = requireNumber(args.toleranceSeconds === undefined ? 300 : args.toleranceSeconds, "toleranceSeconds", { min: 0, max: 86400 });
  const seen = args.seenEventIds === undefined ? [] : requireArray(args.seenEventIds, "seenEventIds", { min: 0, max: 1000 }).map((value, index) => requireText(value, `seenEventIds[${index}]`, { max: 200 }));
  const signatureText = signatureInput.replace(/^sha256=/i, "");
  let supplied;
  if (/^[0-9a-f]{64}$/i.test(signatureText)) supplied = Buffer.from(signatureText, "hex");
  else {
    if (signatureText.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(signatureText)) invalid("signature must be 64 hexadecimal characters or base64.", "WEBHOOK_SIGNATURE_INVALID");
    supplied = Buffer.from(signatureText, "base64");
  }
  if (supplied.length !== 32) invalid("signature must decode to a 32-byte HMAC-SHA256 value.", "WEBHOOK_SIGNATURE_INVALID");
  const signatureValid = timingSafeEqual(supplied, expected);
  const withinWindow = Math.abs(nowMs - timestampMs) <= toleranceSeconds * 1000;
  const replayed = seen.includes(eventId);
  const valid = signatureValid && withinWindow && !replayed;
  const reason = !signatureValid ? "signature-mismatch" : !withinWindow ? "timestamp-outside-window" : replayed ? "replay-detected" : null;
  return {
    action, valid, reason, eventId, timestamp: new Date(timestampMs).toISOString(), withinWindow, replayed,
    algorithm: "HMAC-SHA256", mode, toleranceSeconds,
    method: "deterministic HMAC verification with timestamp window and caller-supplied replay IDs; no listener, network, or persistent replay store",
    limitations: "The caller must supply recent event IDs for replay detection; no delivery or listener is started.",
  };
}

export async function executeGroup1TextTool(name, args = {}) {
  if (name === "qr.forge") return qrForge(args);
  if (name === "subtitle.tools") return subtitleTools(args);
  if (name === "schedule.engine") return scheduleEngine(args);
  if (name === "webhook.manager") return webhookManager(args);
  throw p2Error(`Unknown group 1 text tool: ${name}`, "P2_UNKNOWN_TOOL", 404);
}

export const GROUP1_TEXT_TOOL_REGISTRY = [
  { name: "qr.forge", category: "language", description: "QRForge: generate bounded QR SVG/text from supplied text using native versions 1–4 and EC L/M.", inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 512 }, version: { type: "integer", minimum: 1, maximum: 4 }, errorCorrection: { type: "string", enum: ["L", "M"] }, format: { type: "string", enum: ["svg", "text", "both"] }, scale: { type: "integer", minimum: 1, maximum: 16 }, quietZone: { type: "integer", minimum: 0, maximum: 8 } }, required: ["text"] } },
  { name: "subtitle.tools", category: "language", description: "SubtitleTools: parse, convert, and shift bounded SRT/VTT text cues without file or network access.", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["parse", "convert", "shift"] }, text: { type: "string", maxLength: 100000 }, from: { type: "string", enum: ["auto", "srt", "vtt"] }, to: { type: "string", enum: ["srt", "vtt"] }, offsetSeconds: { type: "number", minimum: -86400, maximum: 86400 } } , required: ["text"] } },
  { name: "schedule.engine", category: "hub", description: "ScheduleEngine: calculate bounded next executions from a five-field UTC cron expression without scheduling tasks.", inputSchema: { type: "object", properties: { expression: { type: "string", maxLength: 100 }, from: { type: "string" }, count: { type: "integer", minimum: 1, maximum: 100 }, timezone: { type: "string", enum: ["UTC"] } }, required: ["expression", "from"] } },
  { name: "webhook.manager", category: "hub", description: "WebhookManager: sign and verify supplied HMAC-SHA256 payloads with a timestamp window and caller-supplied replay IDs; no listener.", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["sign", "verify"] }, body: { type: "string", maxLength: 100000 }, secret: { type: "string", maxLength: 1000 }, signature: { type: "string", maxLength: 512 }, eventId: { type: "string", maxLength: 200 }, timestamp: {}, now: {}, mode: { type: "string", enum: ["timestamp", "raw"] }, toleranceSeconds: { type: "number", minimum: 0, maximum: 86400 }, seenEventIds: { type: "array", maxItems: 1000 } }, required: ["body", "secret", "timestamp"] } },
];

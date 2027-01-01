import { createRequire } from "node:module";

let requireModule;
let meSpeak;

function getRequire() {
  if (!requireModule) requireModule = createRequire(import.meta.url);
  return requireModule;
}

const VOICE_DEFINITIONS = [
  {
    id: "en-us",
    name: "English (US)",
    language: "en",
    voiceId: "en/en-us",
    load: () => getRequire()("mespeak/voices/en/en-us.json"),
  },
  {
    id: "en",
    name: "English (default)",
    language: "en",
    voiceId: "en/en",
    load: () => getRequire()("mespeak/voices/en/en.json"),
  },
  {
    id: "pt",
    name: "Portuguese",
    language: "pt",
    voiceId: "pt",
    load: () => getRequire()("mespeak/voices/pt.json"),
  },
  {
    id: "pt-pt",
    name: "Portuguese (Portugal)",
    language: "pt",
    voiceId: "pt-pt",
    load: () => getRequire()("mespeak/voices/pt-pt.json"),
  },
  {
    id: "es",
    name: "Spanish",
    language: "es",
    voiceId: "es",
    load: () => getRequire()("mespeak/voices/es.json"),
  },
  {
    id: "fr",
    name: "French",
    language: "fr",
    voiceId: "fr",
    load: () => getRequire()("mespeak/voices/fr.json"),
  },
  {
    id: "de",
    name: "German",
    language: "de",
    voiceId: "de",
    load: () => getRequire()("mespeak/voices/de.json"),
  },
  {
    id: "it",
    name: "Italian",
    language: "it",
    voiceId: "it",
    load: () => getRequire()("mespeak/voices/it.json"),
  },
];

let configLoaded = false;
const loadedVoices = new Set();

function ensureConfig() {
  if (configLoaded) return;
  const require = getRequire();
  meSpeak = require("mespeak");
  const meSpeakConfig = require("mespeak/src/mespeak_config.json");
  meSpeak.loadConfig(meSpeakConfig);
  configLoaded = true;
}

function getVoiceDefinition(voiceId) {
  const definition = VOICE_DEFINITIONS.find((voice) => voice.id === voiceId);
  if (!definition) {
    const error = new Error(`Unknown voice: ${voiceId}`);
    error.statusCode = 400;
    throw error;
  }
  return definition;
}

function ensureVoice(voiceId) {
  ensureConfig();
  if (loadedVoices.has(voiceId)) return;
  const definition = getVoiceDefinition(voiceId);
  meSpeak.loadVoice(definition.load());
  loadedVoices.add(voiceId);
}

function numberInRange(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, number));
}

export function listVoices() {
  return VOICE_DEFINITIONS.map(({ id, name, language }) => ({ id, name, language }));
}

export function synthesizeWav(text, options = {}) {
  const voiceId = options.voice || "en-us";
  const definition = getVoiceDefinition(voiceId);
  ensureVoice(voiceId);

  const audio = meSpeak.speak(String(text), {
    rawdata: "buffer",
    voice: definition.voiceId,
    speed: numberInRange(options.speed, 175, 80, 300),
    pitch: numberInRange(options.pitch, 50, 0, 99),
    amplitude: numberInRange(options.amplitude, 100, 0, 100),
    wordgap: numberInRange(options.wordgap, 0, 0, 20),
  });

  if (!audio) throw new Error("The speech engine did not return audio.");
  return Buffer.from(audio);
}

import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { listVoices, synthesizeWav } from "../server/tts.js";
import { listVozzVoices, synthesizeVozzWav } from "../server/vozz-provider.js";
import { getProviderDefinition } from "../server/providers.js";
import { createCacheKey, DEFAULT_MP3_BITRATE, getWavMetadata, normalizeBitrate, wavToMp3 } from "../server/audio.js";
import { createSpeechPlan } from "../server/token-budget.js";
import { analyzeScript } from "../server/script-quality.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function printHelp() {
  console.log(`VoiceForge CLI

Usage:
  node cli/index.js "Text to speak" [options]
  node cli/index.js --input script.txt --format mp3
  node cli/index.js --list-voices

Options:
  --provider <id>       Speech provider: mespeak or vozz-pt (default: mespeak)
  --voice <id>          Voice ID (default: en-us, or clara for vozz-pt)
  --format <wav|mp3>    Output format (default: wav)
  --bitrate <number>    Standard MP3 CBR bitrate (default: 128)
  --speed <number>      Speed: 80-300 for mespeak, 0.5-2 for vozz-pt
  --pitch <number>      Pitch, 0-99 (default: 50)
  --amplitude <number>  Volume, 0-100 (default: 100)
  --input <file>        Read text from a file
  --output <file>       Write audio to a specific file
  --stdout              Write audio binary to stdout
  --json                Print metadata as JSON
  --no-optimize         Do not clean the input text
  --no-filler-removal   Keep conservative filler words
  --deduplicate         Remove exact duplicate sentences
  --list-voices         List available voices
  --help                Show this help`);
}

function parseArguments(argv) {
  const options = {
    format: "wav",
    bitrate: DEFAULT_MP3_BITRATE,
    provider: "mespeak",
    voice: null,
    speed: null,
    pitch: 50,
    amplitude: 100,
    optimize: true,
    removeFiller: true,
    deduplicate: false,
    json: false,
    stdout: false,
  };
  const positional = [];

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const nextValue = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${argument} requires a value.`);
      return argv[index];
    };

    if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--list-voices") options.listVoices = true;
    else if (argument === "--input") options.input = nextValue();
    else if (argument === "--output") options.output = nextValue();
    else if (argument === "--format") options.format = nextValue().toLowerCase();
    else if (argument === "--bitrate") options.bitrate = Number(nextValue());
    else if (argument === "--provider") options.provider = nextValue().toLowerCase();
    else if (argument === "--voice") options.voice = nextValue();
    else if (argument === "--speed") options.speed = Number(nextValue());
    else if (argument === "--pitch") options.pitch = Number(nextValue());
    else if (argument === "--amplitude") options.amplitude = Number(nextValue());
    else if (argument === "--json") options.json = true;
    else if (argument === "--stdout") options.stdout = true;
    else if (argument === "--no-optimize") options.optimize = false;
    else if (argument === "--no-filler-removal") options.removeFiller = false;
    else if (argument === "--deduplicate") options.deduplicate = true;
    else if (argument.startsWith("--")) throw new Error(`Unknown option: ${argument}`);
    else positional.push(argument);
  }

  if (positional.length) options.text = positional.join(" ");
  if (!["wav", "mp3"].includes(options.format)) throw new Error("Format must be wav or mp3.");
  options.bitrate = options.format === "mp3"
    ? normalizeBitrate(options.bitrate)
    : DEFAULT_MP3_BITRATE;
  if (!getProviderDefinition(options.provider)) throw new Error(`Unknown provider: ${options.provider}`);
  if (!options.voice) options.voice = options.provider === "vozz-pt" ? "clara" : "en-us";
  if (options.speed === null) options.speed = options.provider === "vozz-pt" ? 1 : 175;
  return options;
}

async function readStandardInput() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (options.listVoices) {
    console.log(JSON.stringify(options.provider === "vozz-pt" ? listVozzVoices() : listVoices(), null, 2));
    return;
  }

  let text = options.text;
  if (!text && options.input) text = await readFile(options.input, "utf8");
  if (!text && !process.stdin.isTTY) text = await readStandardInput();
  if (!text?.trim()) throw new Error("Provide text as an argument, a file, or stdin.");

  const plan = options.optimize
    ? createSpeechPlan(text, {
        removeFiller: options.removeFiller,
        deduplicate: options.deduplicate,
      })
    : { speechText: text.trim(), metrics: {} };
  const settings = {
    provider: options.provider,
    voice: options.voice,
    speed: options.speed,
    pitch: options.pitch,
    amplitude: options.amplitude,
    ...(options.format === "mp3" ? { bitrate: options.bitrate } : {}),
  };
  const wav = options.provider === "vozz-pt"
    ? await synthesizeVozzWav(plan.speechText, settings)
    : synthesizeWav(plan.speechText, settings);
  const audio = options.format === "mp3" ? await wavToMp3(wav, options.bitrate) : wav;
  const cacheKey = createCacheKey([plan.speechText, settings, options.format]);
  const outputPath =
    options.output || path.join(ROOT, "output", `${cacheKey}.${options.format}`);

  if (options.stdout) {
    process.stdout.write(audio);
    return;
  }

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, audio);
  const metadata = {
    output: outputPath,
    format: options.format,
    ...(options.format === "mp3" ? { bitrate: options.bitrate } : {}),
    provider: options.provider,
    voice: options.voice,
    bytes: audio.length,
    durationSeconds: options.format === "wav" ? getWavMetadata(wav).durationSeconds : null,
    cached: false,
    plan: plan.metrics,
    quality: analyzeScript(plan.speechText),
  };

  if (options.json) console.log(JSON.stringify(metadata, null, 2));
  else console.log(`Audio written to ${outputPath}`);
}

main().catch((error) => {
  console.error(`VoiceForge CLI error: ${error.message}`);
  process.exitCode = 1;
});

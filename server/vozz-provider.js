const VOZZ_VOICES = [
  { id: "clara", name: "Clara", language: "pt-BR", license: "Apache-2.0" },
  { id: "bruno", name: "Bruno", language: "pt-BR", license: "Apache-2.0" },
  { id: "grave", name: "Grave", language: "pt-BR", license: "Apache-2.0" },
];

let vozzModulePromise;

async function loadVozz() {
  if (!vozzModulePromise) {
    vozzModulePromise = import("@pedrobef/vozz/sintetizador").catch((error) => {
      vozzModulePromise = undefined;
      const setupError = new Error(
        "The optional Vozz provider is not installed. Install it with `npm install --ignore-scripts --no-save --package-lock=false @pedrobef/vozz@0.3.0`, then retry. The formant synthesizer is local; the ignore-scripts flag avoids its unrelated neural ONNX installer.",
        { cause: error },
      );
      setupError.statusCode = 503;
      throw setupError;
    });
  }
  return vozzModulePromise;
}

export function listVozzVoices() {
  return VOZZ_VOICES.map((voice) => ({ ...voice }));
}

export async function synthesizeVozzWav(text, options = {}) {
  const voice = String(options.voice || "clara");
  if (!VOZZ_VOICES.some((item) => item.id === voice)) {
    const error = new Error(`Unknown Vozz voice: ${voice}. Choose clara, bruno, or grave.`);
    error.statusCode = 400;
    throw error;
  }
  const speed = Number(options.speed ?? 1);
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
    const error = new Error("Vozz speed must be between 0.5 and 2.");
    error.statusCode = 400;
    throw error;
  }
  const { Sintetizador } = await loadVozz();
  const synthesizer = new Sintetizador();
  const audio = synthesizer.falar(String(text), { voz: voice, velocidade: speed });
  const wav = Buffer.from(audio.paraWav());
  if (!wav.length) throw new Error("The Vozz engine did not return audio.");
  return wav;
}

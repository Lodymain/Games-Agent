const elements = {
  text: document.querySelector("#speech-text"),
  textStats: document.querySelector("#text-stats"),
  optimizeButton: document.querySelector("#optimize-button"),
  generateButton: document.querySelector("#generate-button"),
  provider: document.querySelector("#provider-select"),
  voice: document.querySelector("#voice-select"),
  format: document.querySelector("#format-select"),
  speed: document.querySelector("#speed"),
  speedValue: document.querySelector("#speed-value"),
  pitch: document.querySelector("#pitch"),
  pitchValue: document.querySelector("#pitch-value"),
  optimizeCheckbox: document.querySelector("#optimize-checkbox"),
  player: document.querySelector("#audio-player"),
  download: document.querySelector("#download-button"),
  cacheBadge: document.querySelector("#cache-badge"),
  audioFormat: document.querySelector("#audio-format"),
  audioSize: document.querySelector("#audio-size"),
  audioDuration: document.querySelector("#audio-duration"),
  status: document.querySelector("#status-message"),
  qualityScore: document.querySelector("#quality-score"),
  qualitySummary: document.querySelector("#quality-summary"),
  qualityIssues: document.querySelector("#quality-issues"),
  originalTokens: document.querySelector("#original-tokens"),
  optimizedTokens: document.querySelector("#optimized-tokens"),
  savedTokens: document.querySelector("#saved-tokens"),
  chunkCount: document.querySelector("#chunk-count"),
  optimizedPreview: document.querySelector("#optimized-preview"),
  themeToggle: document.querySelector("#theme-toggle"),
  briefForm: document.querySelector("#brief-form"),
  briefTopic: document.querySelector("#brief-topic"),
  briefAudience: document.querySelector("#brief-audience"),
  briefTone: document.querySelector("#brief-tone"),
  briefOutput: document.querySelector("#brief-output"),
  toast: document.querySelector("#toast"),
};

let audioObjectUrl = null;
let toastTimer;

function showToast(message) {
  window.clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  toastTimer = window.setTimeout(() => elements.toast.classList.remove("visible"), 2600);
}

function setStatus(message, type = "") {
  elements.status.textContent = message;
  elements.status.className = `status-message ${type}`.trim();
}

async function apiRequest(path, options = {}) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "The request failed.");
  return data;
}

function jsonOptions(body) {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

function updateTextStats() {
  elements.textStats.textContent = `${elements.text.value.length} characters`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderAnalysis(plan, quality) {
  const metrics = plan.metrics || {};
  elements.qualityScore.textContent = quality ? String(quality.score) : "—";
  elements.qualitySummary.textContent = quality
    ? quality.issues.length
      ? quality.issues[0]
      : "The draft passes the basic clarity and variety checks."
    : "Run an analysis to check clarity, repetition, and generic phrasing.";
  elements.qualityIssues.replaceChildren();
  for (const issue of quality?.issues || []) {
    const item = document.createElement("li");
    item.textContent = issue;
    elements.qualityIssues.appendChild(item);
  }

  elements.originalTokens.textContent = metrics.originalTokens ?? "—";
  elements.optimizedTokens.textContent = metrics.optimizedTokens ?? "—";
  elements.savedTokens.textContent = metrics.savedTokens ?? "—";
  elements.chunkCount.textContent = metrics.chunkCount ?? "—";
  elements.optimizedPreview.textContent = plan.speechText || "Your optimized narration will appear here.";
}

let voiceRequestId = 0;

async function loadVoices() {
  const requestId = ++voiceRequestId;
  const provider = elements.provider.value;
  try {
    const data = await apiRequest(`/api/voices?provider=${encodeURIComponent(provider)}`);
    if (requestId !== voiceRequestId) return;
    elements.voice.replaceChildren();
    for (const voice of data.voices) {
      const option = document.createElement("option");
      option.value = voice.id;
      option.textContent = `${voice.name} (${voice.language})`;
      elements.voice.appendChild(option);
    }
  } catch (error) {
    if (requestId !== voiceRequestId) return;
    elements.voice.replaceChildren();
    const option = document.createElement("option");
    option.value = provider === "vozz-pt" ? "clara" : "en-us";
    option.textContent = provider === "vozz-pt" ? "Clara (pt-BR)" : "English (US)";
    elements.voice.appendChild(option);
    setStatus(error.message, "error");
  }
}

function configureProvider() {
  const isVozz = elements.provider.value === "vozz-pt";
  elements.speed.min = isVozz ? "0.5" : "80";
  elements.speed.max = isVozz ? "2" : "300";
  elements.speed.step = isVozz ? "0.1" : "1";
  elements.speed.value = isVozz ? "1" : "175";
  elements.speedValue.textContent = elements.speed.value;
  elements.pitch.disabled = isVozz;
  elements.pitchValue.textContent = isVozz ? "—" : elements.pitch.value;
  loadVoices();
}

async function optimizeText() {
  elements.optimizeButton.disabled = true;
  try {
    const data = await apiRequest(
      "/api/optimize",
      jsonOptions({ text: elements.text.value }),
    );
    elements.text.value = data.plan.speechText;
    updateTextStats();
    renderAnalysis(data.plan, data.quality);
    setStatus("Text optimized and analyzed.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    elements.optimizeButton.disabled = false;
  }
}

async function generateAudio() {
  elements.generateButton.disabled = true;
  setStatus("Generating audio locally…");
  try {
    const data = await apiRequest(
      "/api/synthesize",
      jsonOptions({
        text: elements.text.value,
        provider: elements.provider.value,
        voice: elements.voice.value,
        format: elements.format.value,
        speed: Number(elements.speed.value),
        pitch: Number(elements.pitch.value),
        optimize: elements.optimizeCheckbox.checked,
      }),
    );
    const audioResponse = await fetch(data.url);
    if (!audioResponse.ok) throw new Error("The generated audio could not be loaded.");
    const blob = await audioResponse.blob();
    if (audioObjectUrl) URL.revokeObjectURL(audioObjectUrl);
    audioObjectUrl = URL.createObjectURL(blob);
    elements.player.src = audioObjectUrl;
    elements.download.href = data.downloadUrl;
    elements.download.classList.remove("disabled");
    elements.download.setAttribute("aria-disabled", "false");
    elements.cacheBadge.textContent = data.cached ? "Cached" : "Generated";
    elements.audioFormat.textContent = data.format.toUpperCase();
    elements.audioSize.textContent = formatBytes(data.bytes);
    elements.audioDuration.textContent = data.durationSeconds
      ? `${data.durationSeconds.toFixed(2)}s`
      : "—";
    renderAnalysis(data.plan, data.quality);
    setStatus(
      data.cached
        ? "Audio loaded from the local cache."
        : "Audio generated. Use the player or download it.",
      "success",
    );
    showToast("Audio is ready.");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    elements.generateButton.disabled = false;
  }
}

async function buildBrief(event) {
  event.preventDefault();
  const button = elements.briefForm.querySelector("button[type='submit']");
  button.disabled = true;
  try {
    const data = await apiRequest(
      "/api/brief",
      jsonOptions({
        topic: elements.briefTopic.value,
        audience: elements.briefAudience.value,
        tone: elements.briefTone.value,
      }),
    );
    const brief = data.brief;
    elements.briefOutput.textContent = [
      brief.title,
      "",
      brief.agentPrompt,
      "",
      "STRUCTURE",
      ...brief.structure.map((item) => `${item.section}: ${item.goal}`),
      "",
      "QUALITY CHECKLIST",
      ...brief.qualityChecklist.map((item) => `- ${item}`),
    ].join("\n");
    showToast("Creative brief ready.");
  } catch (error) {
    elements.briefOutput.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text);
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("Copy failed.");
}

document.querySelectorAll("[data-copy-target]").forEach((button) => {
  button.addEventListener("click", async () => {
    const target = document.getElementById(button.dataset.copyTarget);
    try {
      await copyText(target.textContent);
      showToast("Example copied.");
    } catch {
      showToast("Could not copy. Select the example manually.");
    }
  });
});

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  elements.themeToggle.innerHTML = theme === "dark" ? '<span aria-hidden="true">☀</span>' : '<span aria-hidden="true">☾</span>';
  elements.themeToggle.setAttribute("aria-label", theme === "dark" ? "Switch to light theme" : "Switch to dark theme");
  try {
    localStorage.setItem("voiceforge-theme", theme);
  } catch {
    // The theme still works without local storage.
  }
}

let initialTheme = "dark";
try {
  initialTheme = localStorage.getItem("voiceforge-theme") || "dark";
} catch {
  // Use the dark theme by default.
}
setTheme(initialTheme);

elements.themeToggle.addEventListener("click", () => {
  setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
});
elements.text.addEventListener("input", updateTextStats);
elements.speed.addEventListener("input", () => {
  elements.speedValue.textContent = elements.speed.value;
});
elements.pitch.addEventListener("input", () => {
  elements.pitchValue.textContent = elements.pitch.value;
});
elements.provider.addEventListener("change", configureProvider);
elements.optimizeButton.addEventListener("click", optimizeText);
elements.generateButton.addEventListener("click", generateAudio);
elements.briefForm.addEventListener("submit", buildBrief);
elements.download.addEventListener("click", (event) => {
  if (elements.download.classList.contains("disabled")) event.preventDefault();
});

updateTextStats();
configureProvider();
optimizeText();

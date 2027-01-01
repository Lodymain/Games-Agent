const DEFAULT_INSTRUCTION =
  "Write natural, specific narration. Return only the final spoken text.";

export function estimateTokens(value) {
  const text = String(value ?? "").trim();
  return text ? Math.max(1, Math.ceil(text.length / 4)) : 0;
}

export function normalizeSpeechText(value) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

export function splitSentences(text) {
  const normalized = normalizeSpeechText(text);
  if (!normalized) return [];
  const matches = normalized.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [normalized];
  return matches.map((sentence) => sentence.trim()).filter(Boolean);
}

export function deduplicateSentences(text) {
  const seen = new Set();
  const sentences = splitSentences(text).filter((sentence) => {
    const key = sentence.toLocaleLowerCase("en").replace(/\s+/g, " ");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return sentences.join(" ");
}

export function removeConservativeFiller(text) {
  return normalizeSpeechText(text)
    .replace(/(^|[.!?]\s+)(?:well|actually|basically|literally|um|uh|er),\s+([a-z])/gim, (match, prefix, letter) => `${prefix}${letter.toUpperCase()}`)
    .replace(/\s*,\s*(?:um|uh|er)\s*,\s*/g, ", ")
    .replace(/\s+(?:um|uh|er)\s+/g, " ");
}

function splitLongSentence(sentence, maxCharacters) {
  if (sentence.length <= maxCharacters) return [sentence];

  const words = sentence.split(/\s+/).filter(Boolean);
  const pieces = [];
  let current = "";

  for (const word of words) {
    if (word.length > maxCharacters) {
      if (current) {
        pieces.push(current);
        current = "";
      }
      for (let index = 0; index < word.length; index += maxCharacters) {
        pieces.push(word.slice(index, index + maxCharacters));
      }
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxCharacters && current) {
      pieces.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }

  if (current) pieces.push(current);
  return pieces;
}

export function chunkText(text, maxCharacters = 1200) {
  const safeLimit = Math.max(20, Number(maxCharacters) || 1200);
  const sentences = splitSentences(text);
  const chunks = [];
  let current = "";

  for (const sentence of sentences) {
    const pieces = splitLongSentence(sentence, safeLimit);
    for (const piece of pieces) {
      const candidate = current ? `${current} ${piece}` : piece;
      if (current && candidate.length > safeLimit) {
        chunks.push(current);
        current = piece;
      } else {
        current = candidate;
      }
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

export function createSpeechPlan(input, options = {}) {
  const originalText = normalizeSpeechText(input);
  if (!originalText) throw new Error("Text is required.");

  const maxChunkCharacters = Number(options.maxChunkCharacters) || 1200;
  const deduplicate = options.deduplicate === true;
  const removeFiller = options.removeFiller !== false;

  let speechText = originalText;
  if (deduplicate) speechText = deduplicateSentences(speechText);
  if (removeFiller) speechText = removeConservativeFiller(speechText);
  speechText = normalizeSpeechText(speechText);

  const chunks = chunkText(speechText, maxChunkCharacters);
  const instruction = options.instruction || DEFAULT_INSTRUCTION;
  const naivePrompt = `${instruction}\n\nFull input:\n${originalText}`;
  const optimizedPrompt = `${instruction}\n\nInput:\n${speechText}`;
  const chunkPrompts = chunks.map((chunk, index) => ({
    index: index + 1,
    text: chunk,
    prompt: `${instruction}\n\nChunk ${index + 1} of ${chunks.length}:\n${chunk}`,
  }));

  const originalTokens = estimateTokens(originalText);
  const optimizedTokens = estimateTokens(speechText);
  const savedTokens = Math.max(0, originalTokens - optimizedTokens);
  const naivePromptTokens = estimateTokens(naivePrompt);
  const optimizedPromptTokens = estimateTokens(optimizedPrompt);
  const promptSavedTokens = Math.max(0, naivePromptTokens - optimizedPromptTokens);

  return {
    originalText,
    speechText,
    chunks,
    chunkPrompts,
    metrics: {
      originalTokens,
      optimizedTokens,
      savedTokens,
      savedPercent: originalTokens
        ? Math.round((savedTokens / originalTokens) * 100)
        : 0,
      naivePromptTokens,
      optimizedPromptTokens,
      promptSavedTokens,
      chunkCount: chunks.length,
      cachePrefix: instruction,
      note: "Token counts are character-based estimates, not provider billing.",
    },
  };
}

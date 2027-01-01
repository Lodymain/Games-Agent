import { normalizeSpeechText, splitSentences } from "./token-budget.js";

const GENERIC_PHRASES = [
  "in today's world",
  "as you know",
  "let me tell you",
  "you know",
  "stuff like that",
  "things like that",
  "very important",
  "game changer",
  "at the end of the day",
];

const FILLER_WORDS = ["um", "uh", "er", "actually", "basically", "literally"];

function countMatches(text, phrases) {
  const lowerText = text.toLocaleLowerCase("en");
  return phrases.filter((phrase) => lowerText.includes(phrase));
}

export function analyzeScript(input) {
  const text = normalizeSpeechText(input);
  const words = text ? text.split(/\s+/).filter(Boolean) : [];
  const sentences = splitSentences(text);
  const wordCount = words.length;
  const sentenceCount = sentences.length || (wordCount ? 1 : 0);
  const averageSentenceLength = sentenceCount
    ? wordCount / sentenceCount
    : 0;
  const normalizedWords = words.map((word) =>
    word.toLocaleLowerCase("en").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""),
  );
  const uniqueWords = new Set(normalizedWords.filter(Boolean)).size;
  const uniqueWordRatio = wordCount ? uniqueWords / wordCount : 0;
  const genericPhrases = countMatches(text, GENERIC_PHRASES);
  const fillerCount = countMatches(text, FILLER_WORDS).length;

  let score = 100;
  if (wordCount < 20) score -= 20;
  else if (wordCount < 50) score -= 8;
  if (averageSentenceLength > 28) score -= 15;
  else if (averageSentenceLength > 20) score -= 8;
  if (wordCount > 0 && uniqueWordRatio < 0.55) score -= 10;
  score -= Math.min(25, genericPhrases.length * 8);
  score -= Math.min(15, fillerCount * 3);
  if (sentenceCount === 1 && wordCount > 80) score -= 10;
  score = Math.max(0, Math.min(100, score));

  const issues = [];
  const suggestions = [];
  if (wordCount < 20) {
    issues.push("The script is too short to sound developed.");
    suggestions.push("Add a specific problem, example, or result.");
  }
  if (averageSentenceLength > 28) {
    issues.push("Some sentences are too long for natural speech.");
    suggestions.push("Split long sentences at natural pauses.");
  }
  if (wordCount > 0 && uniqueWordRatio < 0.55) {
    issues.push("The wording is highly repetitive.");
    suggestions.push("Replace repeated phrases with concrete details.");
  }
  if (genericPhrases.length) {
    issues.push(`Generic phrases found: ${genericPhrases.join(", ")}.`);
    suggestions.push("Replace generic phrasing with a specific example.");
  }
  if (fillerCount) {
    issues.push("Filler words may make the narration less precise.");
    suggestions.push("Remove filler words unless they are intentional.");
  }
  if (!issues.length) {
    suggestions.push("The draft passes the basic clarity and variety checks.");
  }

  return {
    score,
    wordCount,
    sentenceCount,
    averageSentenceLength: Number(averageSentenceLength.toFixed(1)),
    uniqueWordRatio: Number(uniqueWordRatio.toFixed(2)),
    genericPhrases,
    fillerCount,
    issues,
    suggestions,
  };
}

export function buildCreativeBrief(options = {}) {
  const topic = normalizeSpeechText(options.topic);
  if (!topic) throw new Error("A topic is required.");

  const audience = normalizeSpeechText(options.audience) || "general audience";
  const tone = normalizeSpeechText(options.tone) || "clear and natural";
  const style = normalizeSpeechText(options.style) || "practical guide";

  return {
    topic,
    title: `${topic}: a practical narration brief`,
    objective: `Create a specific, useful narration for ${audience}.`,
    audience,
    tone,
    style,
    structure: [
      {
        section: "Hook",
        goal: "Open with a concrete problem, surprising detail, or specific mistake.",
      },
      {
        section: "Context",
        goal: "Explain only the context the audience needs to understand the idea.",
      },
      {
        section: "Insight",
        goal: "Present one original observation instead of generic advice.",
      },
      {
        section: "Example",
        goal: "Include a concrete example, result, or before-and-after comparison.",
      },
      {
        section: "Takeaway",
        goal: "End with a clear action the audience can apply immediately.",
      },
    ],
    agentPrompt: `Write a natural narration about "${topic}" for ${audience}. Use a ${tone} tone and a ${style} structure. Include a specific hook, one original insight, a concrete example, and a useful takeaway. Do not use generic filler, do not repeat the same idea, and do not add claims you cannot support. Return only the final script.`,
    qualityChecklist: [
      "Is the hook specific rather than generic?",
      "Does the script include a concrete example?",
      "Are sentences easy to say aloud?",
      "Is every claim supported or clearly framed as an opinion?",
      "Does the ending give the audience a useful next step?",
    ],
  };
}

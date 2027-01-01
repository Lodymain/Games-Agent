import {
  deduplicateSentences,
  estimateTokens,
  normalizeSpeechText,
  removeConservativeFiller,
  splitSentences,
} from "./token-budget.js";

const MAX_INPUT_CHARACTERS = 200000;
const MAX_ITEMS = 500;
const MAX_TOKENS = 100000;
const MAX_DIFF_LINES = 1200;
const MAX_DIFF_OUTPUT_LINES = 200;
const OMIT = Symbol("omit");
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "is", "it",
  "of", "on", "or", "that", "the", "this", "to", "with", "o", "a", "os", "as", "de",
  "da", "do", "das", "dos", "e", "em", "para", "com", "um", "uma", "uns", "umas", "que",
]);

function fail(message, code = "CONTEXT_INVALID_INPUT", statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  throw error;
}

function requireText(value, label = "text", allowEmpty = false) {
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) {
    fail(`${label} must be a non-empty string.`);
  }
  if (value.length > MAX_INPUT_CHARACTERS) {
    fail(`${label} must be ${MAX_INPUT_CHARACTERS} characters or fewer.`);
  }
  return value;
}

function optionalText(value, label, fallback = "") {
  if (value === undefined) return fallback;
  return requireText(value, label, true);
}

function requireArray(value, label, maximum = MAX_ITEMS) {
  if (!Array.isArray(value) || value.length > maximum) {
    fail(`${label} must be an array with at most ${maximum} items.`);
  }
  return value;
}

function tokenLimit(value, fallback = 500) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > MAX_TOKENS) {
    fail(`maxTokens must be an integer between 1 and ${MAX_TOKENS}.`);
  }
  return number;
}

function itemLimit(value, fallback = 5, maximum = 50) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > maximum) {
    fail(`maxItems must be an integer between 1 and ${maximum}.`);
  }
  return number;
}

function asTokenInput(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) || "";
  } catch {
    return String(value);
  }
}

function tokens(value) {
  return estimateTokens(asTokenInput(value));
}

function words(value) {
  return (String(value).toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
}

function makeResult(tool, input, payload, warnings = [], output = payload) {
  const inputTokens = tokens(input);
  const outputTokens = tokens(output);
  const savedTokens = Math.max(0, inputTokens - outputTokens);
  return {
    tool,
    ...payload,
    metrics: {
      inputTokens,
      outputTokens,
      savedTokens,
      savedPercent: inputTokens ? Math.round((savedTokens / inputTokens) * 100) : 0,
      note: "Character-based estimates, not provider billing.",
    },
    quality: {
      status: warnings.length ? "review" : "ok",
      reviewRequired: warnings.length > 0,
      warnings,
    },
  };
}

function fitText(value, maxTokens) {
  const text = normalizeSpeechText(value);
  if (!text || maxTokens <= 0) return { text: "", truncated: Boolean(text) };
  if (tokens(text) <= maxTokens) return { text, truncated: false };
  const fitted = text.slice(0, Math.max(1, maxTokens * 4)).trimEnd();
  return { text: fitted, truncated: fitted.length < text.length };
}

function sentenceScore(sentence, focusWords) {
  const lower = sentence.toLocaleLowerCase();
  const sentenceWords = new Set(words(sentence));
  let score = 0;
  for (const word of focusWords) if (sentenceWords.has(word)) score += 3;
  for (const marker of ["decision", "decide", "instruction", "must", "important", "critical", "risk", "error", "goal", "result", "decisão", "instrução", "importante", "risco", "erro", "objetivo"]) {
    if (lower.includes(marker)) score += 2;
  }
  if (/^[A-Z][^.!?]*[.!?]$/.test(sentence)) score += 0.25;
  return score;
}

function compactText(value, maxTokens, options = {}) {
  const original = requireText(value, options.label || "text");
  const budget = tokenLimit(maxTokens, 500);
  let working = removeConservativeFiller(original);
  if (options.deduplicate === true) working = deduplicateSentences(working);
  working = normalizeSpeechText(working);
  if (!working) return { text: "", omittedSentences: 0, truncated: false, removedFiller: true };
  if (tokens(working) <= budget) {
    return { text: working, omittedSentences: 0, truncated: false, removedFiller: working !== original };
  }

  const sentences = splitSentences(working);
  if (sentences.length <= 1) {
    const fitted = fitText(working, budget);
    return { ...fitted, omittedSentences: 0, removedFiller: working !== original };
  }

  const focusWords = new Set(words(options.focus || ""));
  const ranked = sentences.map((sentence, index) => ({
    sentence,
    index,
    score: sentenceScore(sentence, focusWords),
  })).sort((left, right) => right.score - left.score || left.index - right.index);
  const selected = [];
  let used = 0;
  for (const candidate of ranked) {
    const candidateTokens = tokens(candidate.sentence);
    if (used + candidateTokens <= budget) {
      selected.push(candidate);
      used += candidateTokens;
    }
  }
  if (!selected.length) {
    const fitted = fitText(sentences[0], budget);
    return {
      text: fitted.text,
      omittedSentences: Math.max(0, sentences.length - 1),
      truncated: fitted.truncated,
      removedFiller: working !== original,
    };
  }
  selected.sort((left, right) => left.index - right.index);
  let text = selected.map((candidate) => candidate.sentence).join(" ");
  let truncated = false;
  if (tokens(text) > budget) {
    const fitted = fitText(text, budget);
    text = fitted.text;
    truncated = fitted.truncated;
  }
  return {
    text,
    omittedSentences: Math.max(0, sentences.length - selected.length),
    truncated,
    removedFiller: working !== original,
  };
}

function lineArray(value) {
  return value.split(/\r\n|\r|\n/);
}

function fallbackDiff(beforeLines, afterLines) {
  let prefix = 0;
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) suffix += 1;
  const before = beforeLines.slice(prefix, beforeLines.length - suffix);
  const after = afterLines.slice(prefix, afterLines.length - suffix);
  if (!before.length && !after.length) return { changes: [], truncated: false };
  return {
    changes: [{ beforeStart: prefix + 1, afterStart: prefix + 1, before, after }],
    truncated: true,
  };
}

function diffLines(before, after) {
  const beforeLines = lineArray(before);
  const afterLines = lineArray(after);
  if (beforeLines.length > MAX_DIFF_LINES || afterLines.length > MAX_DIFF_LINES) {
    return fallbackDiff(beforeLines, afterLines);
  }

  const table = Array.from({ length: beforeLines.length + 1 }, () => new Uint16Array(afterLines.length + 1));
  for (let left = beforeLines.length - 1; left >= 0; left -= 1) {
    for (let right = afterLines.length - 1; right >= 0; right -= 1) {
      table[left][right] = beforeLines[left] === afterLines[right]
        ? table[left + 1][right + 1] + 1
        : Math.max(table[left + 1][right], table[left][right + 1]);
    }
  }

  const operations = [];
  let left = 0;
  let right = 0;
  while (left < beforeLines.length || right < afterLines.length) {
    if (left < beforeLines.length && right < afterLines.length && beforeLines[left] === afterLines[right]) {
      operations.push({ type: "equal", left, right });
      left += 1;
      right += 1;
    } else if (right >= afterLines.length || (left < beforeLines.length && table[left + 1][right] >= table[left][right + 1])) {
      operations.push({ type: "delete", left, right });
      left += 1;
    } else {
      operations.push({ type: "insert", left, right });
      right += 1;
    }
  }

  const changes = [];
  let current = null;
  const flush = () => {
    if (current) changes.push(current);
    current = null;
  };
  for (const operation of operations) {
    if (operation.type === "equal") {
      flush();
      continue;
    }
    if (!current) current = { beforeStart: operation.left + 1, afterStart: operation.right + 1, before: [], after: [] };
    if (operation.type === "delete") current.before.push(beforeLines[operation.left]);
    else current.after.push(afterLines[operation.right]);
  }
  flush();

  let outputLines = 0;
  let truncated = changes.length > 50;
  const limitedChanges = changes.slice(0, 50).map((change) => {
    const before = change.before.slice(0, Math.max(0, MAX_DIFF_OUTPUT_LINES - outputLines));
    outputLines += before.length;
    const after = change.after.slice(0, Math.max(0, MAX_DIFF_OUTPUT_LINES - outputLines));
    outputLines += after.length;
    if (before.length !== change.before.length || after.length !== change.after.length) truncated = true;
    return { ...change, before, after };
  });
  return { changes: limitedChanges, truncated };
}

function lexicalSimilarity(before, after) {
  const left = String(before).toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
  const right = String(after).toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
  if (!left.length && !right.length) return 1;
  if (!left.length || !right.length) return 0;
  const rightCounts = new Map();
  for (const word of right) rightCounts.set(word, (rightCounts.get(word) || 0) + 1);
  let intersection = 0;
  for (const word of left) {
    const count = rightCounts.get(word) || 0;
    if (count) {
      intersection += 1;
      rightCounts.set(word, count - 1);
    }
  }
  return (2 * intersection) / (left.length + right.length);
}

function profileText(value, label) {
  const text = normalizeSpeechText(value);
  const sentences = splitSentences(text);
  const seen = new Set();
  const repeatedSentences = [];
  for (const sentence of sentences) {
    const key = sentence.toLocaleLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) repeatedSentences.push(sentence.slice(0, 160));
    seen.add(key);
  }
  const frequencies = new Map();
  for (const word of words(text)) frequencies.set(word, (frequencies.get(word) || 0) + 1);
  const repeatedWords = [...frequencies.entries()]
    .filter(([, count]) => count > 1)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 8)
    .map(([word, count]) => ({ word, count }));
  const suggestions = [];
  if (repeatedSentences.length) suggestions.push("Remove exact duplicate sentences.");
  if (/(?:\bwell\b|\bactually\b|\bbasically\b|\bliterally\b|\bum\b|\buh\b|\ber\b)/i.test(text)) {
    suggestions.push("Remove conservative filler words.");
  }
  if (sentences.some((sentence) => sentence.split(/\s+/).length > 45)) {
    suggestions.push("Split very long sentences.");
  }
  if (!suggestions.length) suggestions.push("No obvious redundancy detected; review manually.");
  return {
    label,
    estimatedTokens: tokens(text),
    characters: text.length,
    repeatedSentences: repeatedSentences.slice(0, 5),
    repeatedWords,
    suggestions: suggestions.slice(0, 5),
  };
}

function shrinkJson(value, removeEmpty, sortKeys, seen = new Set()) {
  if (value === undefined || (value === null && removeEmpty) || (value === "" && removeEmpty)) return OMIT;
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) fail("value must not contain circular references.", "CONTEXT_INVALID_JSON");
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    result = value.map((entry) => shrinkJson(entry, removeEmpty, sortKeys, seen)).filter((entry) => entry !== OMIT);
    if (removeEmpty && !result.length) result = OMIT;
  } else {
    result = {};
    const keys = Object.keys(value);
    if (sortKeys) keys.sort();
    for (const key of keys) {
      const shrunk = shrinkJson(value[key], removeEmpty, sortKeys, seen);
      if (shrunk !== OMIT) result[key] = shrunk;
    }
    if (removeEmpty && !Object.keys(result).length) result = OMIT;
  }
  seen.delete(value);
  return result;
}

function stableValue(value, seen = new Set()) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) fail("items must not contain circular references.", "CONTEXT_INVALID_JSON");
  seen.add(value);
  let result;
  if (Array.isArray(value)) result = value.map((entry) => stableValue(entry, seen));
  else {
    result = {};
    for (const key of Object.keys(value).sort()) result[key] = stableValue(value[key], seen);
  }
  seen.delete(value);
  return result;
}

function textFromSections(value, label) {
  if (value === undefined) return "";
  if (typeof value === "string") return requireText(value, label, true);
  if (Array.isArray(value)) {
    requireArray(value, label);
    return value.map((entry, index) => requireText(entry, `${label}[${index}]`, true)).join("\n");
  }
  fail(`${label} must be a string or an array of strings.`);
}

export function executeContextTool(name, args = {}) {
  switch (name) {
    case "context.smart_context": {
      const text = requireText(args.text);
      const compact = compactText(text, args.maxTokens, { focus: args.focus, label: "text" });
      const warnings = [];
      if (compact.omittedSentences || compact.truncated) warnings.push("Some context was omitted or truncated; review quality.warnings.");
      return makeResult(name, text, {
        context: compact.text,
        omittedSentences: compact.omittedSentences,
        truncated: compact.truncated,
        method: "extractive importance heuristics",
      }, warnings, compact.text);
    }
    case "context.diff_answer": {
      const before = requireText(args.before, "before", true);
      const after = requireText(args.after, "after", true);
      const diff = diffLines(before, after);
      const warnings = diff.truncated ? ["Diff was capped; request a smaller document for a complete diff."] : [];
      return makeResult(name, `${before}\n${after}`, {
        changed: diff.changes.length > 0,
        changes: diff.changes,
        method: "line-based diff",
      }, warnings, diff.changes);
    }
    case "context.recall": {
      const query = requireText(args.query, "query");
      const memories = requireArray(args.memories, "memories");
      const queryWords = new Set(words(query));
      const ranked = memories.map((memory, index) => {
        const value = typeof memory === "string" ? memory : memory?.text || memory?.content;
        if (typeof value !== "string") fail(`memories[${index}] must contain text or content.`);
        requireText(value, `memories[${index}]`);
        const memoryWords = new Set(words(value));
        let overlap = 0;
        for (const word of queryWords) if (memoryWords.has(word)) overlap += 1;
        const score = overlap + (value.toLocaleLowerCase().includes(query.toLocaleLowerCase()) ? 2 : 0);
        return { memory, index, value, score, id: typeof memory === "object" && memory.id !== undefined ? String(memory.id).slice(0, 100) : String(index + 1) };
      }).filter((entry) => entry.score > 0).sort((left, right) => right.score - left.score || left.index - right.index);
      const limit = itemLimit(args.maxItems, 5, 20);
      const selected = ranked.slice(0, limit);
      const warnings = selected.length ? [] : ["No lexical overlap was found; semantic retrieval is not implemented."];
      return makeResult(name, query, {
        query,
        results: selected.map((entry) => ({ id: entry.id, text: entry.value.slice(0, 1000), score: entry.score })),
        method: "keyword overlap; semantic retrieval requires an embedding index",
      }, warnings, selected.map((entry) => entry.value));
    }
    case "context.tool_router": {
      const task = requireText(args.task, "task");
      const tools = requireArray(args.tools, "tools", 100);
      if (!tools.length) fail("tools must contain at least one tool.");
      const taskWords = new Set(words(task));
      const ranked = tools.map((tool, index) => {
        if (!tool || typeof tool.name !== "string") fail(`tools[${index}].name must be a string.`);
        const description = typeof tool.description === "string" ? tool.description : "";
        const candidateWords = new Set(words(`${tool.name} ${description} ${tool.category || ""}`));
        let score = 0;
        for (const word of taskWords) if (candidateWords.has(word)) score += 1;
        return { tool, index, score };
      }).sort((left, right) => right.score - left.score || left.index - right.index);
      const summarize = (entry) => ({
        name: entry.tool.name,
        category: entry.tool.category,
        description: typeof entry.tool.description === "string" ? entry.tool.description.slice(0, 240) : undefined,
        score: entry.score,
      });
      const recommended = ranked[0];
      return makeResult(name, task, {
        recommended: summarize(recommended),
        alternatives: ranked.slice(1, 4).map(summarize),
        executed: false,
        method: "keyword routing; validate the recommendation before execution",
      }, recommended.score === 0 ? ["No keyword match was found; choose a tool manually."] : [], recommended.tool.name);
    }
    case "context.json_shrink": {
      if (!Object.hasOwn(args, "value")) fail("value is required.");
      const input = asTokenInput(args.value);
      if (input.length > MAX_INPUT_CHARACTERS) fail(`value must be ${MAX_INPUT_CHARACTERS} characters or fewer when serialized.`);
      const removeEmpty = args.removeEmpty === true;
      const sortKeys = args.sortKeys === true;
      const shrunkValue = shrinkJson(args.value, removeEmpty, sortKeys);
      const value = shrunkValue === OMIT ? null : shrunkValue;
      const json = JSON.stringify(value);
      if (json.length > MAX_INPUT_CHARACTERS) fail("The shrunk JSON is still too large.", "CONTEXT_OUTPUT_TOO_LARGE");
      const payload = { value, bytes: Buffer.byteLength(json) };
      if (args.includeJson === true) payload.json = json;
      return makeResult(name, input, payload, [], args.includeJson === true ? json : value);
    }
    case "context.token_profiler": {
      const text = requireText(args.text);
      const response = optionalText(args.response, "response");
      const optimizedText = optionalText(args.optimizedText, "optimizedText");
      const profiles = [profileText(text, "prompt")];
      if (response) profiles.push(profileText(response, "response"));
      const payload = { profiles };
      if (optimizedText) {
        payload.beforeAfter = {
          beforeTokens: tokens(text),
          afterTokens: tokens(optimizedText),
          savedTokens: Math.max(0, tokens(text) - tokens(optimizedText)),
        };
      }
      const warnings = profiles.some((profile) => profile.repeatedSentences.length || profile.repeatedWords.length)
        ? ["Repetition was detected; review the suggested optimizations."] : [];
      return makeResult(name, text, payload, warnings, profiles);
    }
    case "context.prompt_compiler": {
      const instructions = textFromSections(args.instructions, "instructions");
      const sectionInput = args.sections === undefined ? {} : args.sections;
      if (!sectionInput || typeof sectionInput !== "object" || Array.isArray(sectionInput)) fail("sections must be an object.");
      const sectionText = Object.entries(sectionInput).map(([section, value]) => `## ${section}\n${textFromSections(value, `sections.${section}`)}`).join("\n\n");
      let prompt = [instructions, sectionText].filter(Boolean).join("\n\n");
      if (!prompt.trim()) fail("instructions or sections must contain content.");
      if (prompt.length > MAX_INPUT_CHARACTERS) fail("Compiled prompt is too large.");
      const variables = args.variables === undefined ? {} : args.variables;
      if (!variables || typeof variables !== "object" || Array.isArray(variables)) fail("variables must be an object.");
      const missingVariables = [];
      const usedVariables = new Set();
      prompt = prompt.replace(/\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g, (match, key) => {
        usedVariables.add(key);
        if (!Object.hasOwn(variables, key)) {
          missingVariables.push(key);
          return match;
        }
        const replacement = variables[key];
        if (replacement === null || typeof replacement === "object") fail(`Variable ${key} must be a scalar value.`);
        return String(replacement).slice(0, 2000);
      });
      const validate = args.validate !== false;
      const warnings = [...new Set(missingVariables)].map((key) => `Missing variable: ${key}.`);
      return makeResult(name, prompt, {
        prompt,
        usedVariables: [...usedVariables],
        missingVariables: [...new Set(missingVariables)],
        valid: !validate || missingVariables.length === 0,
      }, warnings, prompt);
    }
    case "context.context_budget": {
      const totalTokens = Number(args.totalTokens);
      if (!Number.isInteger(totalTokens) || totalTokens < 1 || totalTokens > MAX_TOKENS) fail(`totalTokens must be an integer between 1 and ${MAX_TOKENS}.`);
      const instructions = textFromSections(args.instructions, "instructions");
      const context = textFromSections(args.context, "context");
      const resultText = textFromSections(args.result, "result");
      const instructionBudget = Math.min(tokens(instructions), Math.floor(totalTokens * 0.2));
      const resultBudget = Math.min(tokens(resultText), Math.floor(totalTokens * 0.2));
      const contextBudget = Math.max(0, totalTokens - instructionBudget - resultBudget);
      const fittedInstructions = fitText(instructions, instructionBudget);
      const fittedResult = fitText(resultText, resultBudget);
      const fittedContext = contextBudget > 0 && context ? compactText(context, contextBudget, { label: "context" }) : { text: "", omittedSentences: 0, truncated: Boolean(context) };
      const allocations = { instructions: instructionBudget, context: contextBudget, result: resultBudget };
      const warnings = [];
      if (fittedInstructions.truncated || fittedResult.truncated || fittedContext.truncated || fittedContext.omittedSentences) warnings.push("The budget required omission or truncation.");
      return makeResult(name, { instructions, context, result: resultText }, {
        allocations,
        selected: { instructions: fittedInstructions.text, context: fittedContext.text, result: fittedResult.text },
        withinBudget: Object.values(allocations).reduce((sum, value) => sum + value, 0) <= totalTokens,
        method: "deterministic budget allocation; 20% reserved for instructions and results when needed",
      }, warnings, fittedInstructions.text + fittedContext.text + fittedResult.text);
    }
    case "context.semantic_diff": {
      const before = requireText(args.before, "before", true);
      const after = requireText(args.after, "after", true);
      const similarity = lexicalSimilarity(before, after);
      const diff = diffLines(before, after);
      return makeResult(name, `${before}\n${after}`, {
        changed: before !== after,
        exact: before === after,
        similarity: Math.round(similarity * 1000) / 1000,
        changes: diff.changes.slice(0, 10),
        method: "lexical similarity heuristic; not model-based semantic equivalence",
        reviewRequired: before !== after,
      }, before === after ? [] : ["Lexical similarity is not proof of semantic equivalence; review the changed text."], diff.changes);
    }
    case "context.response_compressor": {
      const text = requireText(args.text);
      const compact = compactText(text, args.maxTokens, { focus: args.focus, label: "text" });
      const warnings = compact.omittedSentences || compact.truncated ? ["Essential information may have been omitted; review before use."] : [];
      return makeResult(name, text, {
        response: compact.text,
        omittedSentences: compact.omittedSentences,
        truncated: compact.truncated,
        method: "extractive compression",
      }, warnings, compact.text);
    }
    case "context.prompt_optimizer": {
      const prompt = requireText(args.prompt ?? args.instructions, "prompt");
      let optimized = removeConservativeFiller(prompt);
      optimized = deduplicateSentences(optimized);
      optimized = normalizeSpeechText(optimized);
      const suggestions = [];
      if (optimized !== prompt) suggestions.push("Removed conservative filler and exact duplicate sentences.");
      if (args.maxTokens !== undefined) {
        const compact = compactText(optimized, args.maxTokens, { label: "prompt" });
        optimized = compact.text;
        if (compact.omittedSentences || compact.truncated) suggestions.push("The token budget required omission; review before use.");
      }
      if (!suggestions.length) suggestions.push("No safe automatic reduction was found; manual review is still recommended.");
      return makeResult(name, prompt, {
        optimizedPrompt: optimized,
        suggestions,
        beforeAfter: { beforeTokens: tokens(prompt), afterTokens: tokens(optimized) },
      }, [], optimized);
    }
    case "context.deduplicator": {
      let values;
      let isText = false;
      if (args.items !== undefined) {
        values = requireArray(args.items, "items").map((value, index) => {
          if (typeof value !== "string" && (!value || typeof value !== "object")) fail(`items[${index}] must be a string or object.`);
          return value;
        });
      } else {
        values = splitSentences(requireText(args.text));
        isText = true;
      }
      const seen = new Set();
      const kept = [];
      let removedCount = 0;
      for (const value of values) {
        const key = typeof value === "string"
          ? normalizeSpeechText(value).toLocaleLowerCase()
          : JSON.stringify(stableValue(value));
        if (seen.has(key)) removedCount += 1;
        else {
          seen.add(key);
          kept.push(value);
        }
      }
      const payload = isText ? { text: kept.join("\n"), removedCount } : { items: kept, removedCount };
      return makeResult(name, isText ? values.join("\n") : values, payload, [], payload);
    }
    case "context.summarizer": {
      const text = requireText(args.text);
      const summary = compactText(text, args.maxTokens, { focus: args.focus, label: "text" });
      const warnings = summary.omittedSentences || summary.truncated ? ["Extractive summary omits source detail; review against the original."] : [];
      return makeResult(name, text, {
        summary: summary.text,
        omittedSentences: summary.omittedSentences,
        truncated: summary.truncated,
        method: "extractive summary; no generative model is called",
      }, warnings, summary.text);
    }
    case "context.manager": {
      if (!args.sections || typeof args.sections !== "object" || Array.isArray(args.sections)) fail("sections must be an object.");
      const maxTokens = tokenLimit(args.maxTokens, 1000);
      const priorities = args.priorities && typeof args.priorities === "object" ? args.priorities : {};
      const entries = Object.entries(args.sections).map(([section, value], index) => ({
        section,
        text: textFromSections(value, `sections.${section}`),
        priority: Number(priorities[section] ?? 0),
        index,
      })).sort((left, right) => right.priority - left.priority || left.index - right.index);
      const selected = {};
      const omitted = [];
      let remaining = maxTokens;
      for (const entry of entries) {
        if (remaining <= 0) {
          omitted.push({ section: entry.section, reason: "budget exhausted" });
          continue;
        }
        const needed = tokens(entry.text);
        if (needed <= remaining) {
          selected[entry.section] = normalizeSpeechText(entry.text);
          remaining -= needed;
        } else {
          const compact = compactText(entry.text, remaining, { label: `sections.${entry.section}` });
          selected[entry.section] = compact.text;
          omitted.push({ section: entry.section, reason: "compacted to fit budget", omittedSentences: compact.omittedSentences });
          remaining = Math.max(0, remaining - tokens(compact.text));
        }
      }
      const warnings = omitted.length ? ["Some sections were omitted or compacted; review before use."] : [];
      return makeResult(name, args.sections, { selected, omitted, remainingTokens: remaining }, warnings, selected);
    }
    default:
      fail(`Unknown context tool: ${name}`, "CONTEXT_UNKNOWN_TOOL", 404);
  }
}

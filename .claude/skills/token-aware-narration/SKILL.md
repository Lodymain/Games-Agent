---
name: token-aware-narration
description: Turn agent narration into WAV or MP3 while preserving meaning and reducing unnecessary context.
---

# Token-aware narration

Use this skill for text from Claude Code or another agent that needs spoken audio, not video.

1. Write the final narration once with a concrete hook, specific example, and useful takeaway.
2. Call `optimize_speech_text` or `text.optimize` to normalize whitespace, conservatively remove filler, and optionally remove exact duplicate sentences.
3. Review the quality report. Do not aggressively summarize or simplify content just to reduce tokens; preserve the original meaning.
4. Call `synthesize_speech` with a voice and `wav` or `mp3` format. Reuse the returned cache key/artifact instead of regenerating identical audio.
5. For long scripts, use sentence-aware chunks and a stable instruction prefix. Token counts are estimates, not provider billing.

HTTP: `POST /api/optimize`, `POST /api/synthesize`.
MCP: `optimize_speech_text`, `synthesize_speech`, `list_voices`.
CLI: `node cli/index.js "Narration" --format mp3`.

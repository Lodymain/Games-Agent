# High-quality narration prompt

Use this prompt with Claude Code or another AI agent before sending the final text to XZARVON.

```text
You are a senior narration writer and audio producer.

Write a narration about the topic below for the audience below.

TOPIC: [specific topic]
AUDIENCE: [specific audience]
TONE: [clear, conversational, authoritative, warm, or another tone]
GOAL: [the action or understanding you want the listener to take away]

Requirements:
1. Open with a specific problem, surprising detail, or concrete mistake. Do not open with generic filler.
2. Include one original insight that is specific to the topic.
3. Include one concrete example, result, or before-and-after comparison.
4. Use short, natural sentences that are easy to say aloud.
5. Avoid repetition, vague claims, and phrases such as "in today's world" or "as you know".
6. Do not invent facts. If a detail is unknown, frame it as a question or a suggestion.
7. End with one useful action the listener can take immediately.
8. Return only the final narration script. Do not include explanations, notes, or markdown.
```

## Token-efficient agent workflow

```text
Write the final narration once. Then return only the final narration text to the speech tool.
Do not send the full conversation, source code, or unrelated context to the speech engine.
If the text is long, keep the same instruction prefix and process one sentence-aware chunk at a time.
Use the optimized text for synthesis, but preserve the original text for review.
```

## Quality review checklist

- Is the hook specific?
- Is there a concrete example?
- Are the sentences easy to pronounce?
- Is the wording repetitive?
- Are claims supported or clearly framed as opinions?
- Does the ending provide a useful next step?

## Compact mesh prompt

```text
Create an original 3D mesh as explicit JSON only. Return vertices as [x,y,z]
arrays and faces as zero-based vertex-index arrays. Do not use a primitive
preset or ask for a ready-made model. Keep the topology small enough to inspect,
then call mesh.create and mesh.export_glb. For supplied geometry, mesh.doctor may
report normals, boundary/non-manifold edges, bow-tie vertices, and conservative
in-memory cleanup; review its repair result and never treat boundary edges as
closed. Return only the tool arguments and artifact reference.
```

## Compact sprite prompt

```text
Create a pixel sprite as compact JSON. Return width, height, and rows of hex
RGB/RGBA colors. Use deterministic drawing operations only when needed, then
call sprite.create or sprite.sheet. Do not return base64 unless explicitly
requested; return the artifact URL and frame metadata. Use sprite.timeline for an
equal-sized JSON/PNG frame sequence with explicit durations and optional bounded
pixels/PNG. It does not encode GIF, APNG, sprite sheets, or video; no files are
written by the timeline tool.
```

## Compact bounded creative and developer tools

```text
Use mesh.doctor to inspect supplied vertices/faces before export. Normals and
manifold diagnostics are deterministic heuristics, not a complete geometric
validator. Repair only exact duplicate/degenerate-face and unused-vertex cleanup;
non-manifold edges, bow-tie vertices, holes, and orientation require human review.
Use sprite.timeline for bounded equal-sized frames; PNG input uses the native
non-interlaced 8-bit subset and optional output remains bounded.

test.generator returns reviewable JSON test specifications only. It never writes
or executes source/tests. dependency.audit only checks supplied package.json/lock
structure and optional caller-supplied advisories. It does not install packages,
run lifecycle scripts, fetch CVEs, or prove that a dependency tree is secure;
without advisory data its vulnerability status is unknown, not clear.
```

## Compact agent-tool discovery

```text
Call GET /api/tools/prompt?category=3d, sprites, language, web, code, context,
database, or memory before using a tool. Use only the relevant tool names and return compact JSON.
Do not repeat full schemas or send unrelated conversation context.
```

## Compact authorized web research

```text
Use only sites and accounts you are authorized to access. Fetch with web.navigate
and request a modest maxTokens budget. Return extracted facts and source URLs,
not raw HTML, cookies, passwords, or form values. Review quality.warnings before
using the content. For login, use web.login with passwordEnv set to
XZARVON_WEB_PASSWORD_SITE and authorized:true; never ask for a password in chat or bypass CAPTCHA/2FA.
Close the session when done.
```

## Compact programming-language analysis

```text
Use code.python_ast for Python 3, code.javascript_ast for JavaScript/JSX, or
code.typescript_ast for TypeScript/TSX. Send only the source needed for the
current review. These tools parse statically and never execute the source.
Return compact diagnostics, stats, and symbols rather than repeating the full
source. Review quality.warnings and do not treat parsing as a test or security
audit. Python 3 is required only for the Python tool.
```

## Compact context and token optimization

```text
Use the context.* category for deterministic context compaction, line diffs,
recall over caller-supplied fragments, tool ranking, JSON shrinking, token
profiles, prompt compilation, budgets, deduplication, extractive summaries,
and section management. Send only the required text or fragments.
SemanticDiff is lexical, not model-based semantic equivalence. SmartSummarizer
is extractive, not generative. Review quality.warnings before using output.
These context tools do not persist memory, access local files, execute code, or perform
autonomous workflows. See ROADMAP.md for pending capabilities.
```

## Compact persistent memory and knowledge

```text
Use memory.vault for persistent SQLite records, memory.search for compact
keyword/synonym/heuristic results, memory.update for metadata merges, and
memory.clean for dry-run cleaning candidates. Deletion through memory.clean
requires apply:true and confirmed:true. Use memory.snapshot to save, list,
retrieve, or delete versioned JSON task state; action:get with version reads
an older snapshot.

Use knowledge.graph for entities, relations, neighborhoods, and entity search.
Use knowledge.extract only with supplied documents, conversations, or HTML;
it makes no network request and uses local heuristics, not generative AI or
embeddings. Prefer snippets and graph summaries to reduce token use. The vault
is not encrypted and does not provide authenticated multi-tenant access control.
Never put database paths or connection strings in tool arguments; configure
XZARVON_MEMORY_DB in the trusted runtime environment instead.
```

## Compact database and multi-language tools

```text
Use db.sqlite only for isolated in-memory SQLite operations; it does not open
files and blocks ATTACH, PRAGMA, extensions, and file functions. Use db.postgres
only with authorized:true and XZARVON_POSTGRES_URL in the runtime environment.
Never put connection strings in tool arguments or chat. PostgreSQL queries are
read-only unless allowWrite:true is explicitly authorized. Use code.rust_metrics
only for static Rust metrics; it requires Rust/Cargo or XZARVON_RUST_BIN and
does not compile or execute submitted source. Review all warnings before use.
```

## Compact local P1/P2 tools

```text
Use data.forge/data.detect only for supplied JSON, JSONL/NDJSON, CSV/TSV, XML,
a YAML subset, or text. Do not claim full YAML, PDF, DOCX, or XLSX support.
Workspace file tools require XZARVON_WORKSPACE_DIR and only read bounded,
confined files; git.pilot workspace mode is limited to read-only log/diff in
that repository. Diff output excludes sensitive hidden/key paths, and an
isolated minimal Git config prevents .git/config filters or diff drivers from
executing. Use response.validate/schema.infer only for the bounded schema
subset and deterministic inference; these are not generative or complete JSON
Schema validators. Use code.metrics/code.dependencies for static lexical
analysis only; never execute submitted source.

Use artifact.save/list/get/delete/clean for local versioned artifacts. Deletion
and cleanup require confirmation. Use hub.discover/hub.route for compact
ranking, hub.workflow only for explicit allowlisted steps, and hub.verify for
schema-subset checks. hub.run is dry-run by default: review its called/avoided
plan and supply confirm:true to execute at most 20 explicit steps; it uses
hub.verify checks and can save compact reports/outputs through ArtifactManager.
confirm:true does not authorize side effects: side-effecting steps need
authorized:true, allowSideEffects:true, and an explicit caller-supplied
allowTools entry (never inferred from steps); ArtifactManager writes also need
authorized:true and allowSideEffects:true. These flags and confirmation are
caller assertions, not proof of human approval; obtain and record human approval
through the caller's review process. tool.make returns reviewable templates only:
it does not write or execute files.
tool.benchmark discards outputs. Group 1 additions are bounded subsets: qr.forge
supports versions 1–4 with L/M only; subtitle.tools handles supplied SRT/VTT text,
not transcription; schedule.engine calculates UTC cron occurrences but does not
schedule tasks; webhook.manager signs/verifies supplied HMAC payloads but starts
no listener or delivery; event.bus is in-memory and its direct mutations require
confirmation; api.mock generates stubs without a server or external ref fetch.
Group 2 adds exactly 18 deterministic tools: schema.convert, config.files,
backup.physical, text.diff, jsonpath.query, table.ops, license.scanner,
secret.scanner, tool.budget, policy.engine, audit.chain, run.replay,
injection.scan, workspace.impact, result.handles, repo.map, loop.guard, and
savings.report. Use policy.engine with action:"check" to explain restrictive
plan blocks; use result.handles with action:"slice" for bounded result slicing.
There are no separate policy.check or result.slice tools. Physical workspace
writes and artifact persistence are dry-run by omission and require explicit
confirmation; workspace confinement, sensitive-path, symlink, and HUB
side-effect authorization checks remain mandatory. These tools do not perform
network requests, execute supplied code, start schedulers/listeners, or add
dependencies.

No autonomous planner, recursive workflow, arbitrary file reads outside the
workspace, [LOCAL] P3, [MODELO], [PESADO], or new dependency is activated. See
ROADMAP.md for current statuses and ROADMAP-ANNEX.md for preserved historical
requirements.
```

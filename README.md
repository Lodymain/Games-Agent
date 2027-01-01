# XZARVON

<img src="assets/xzarvon-icon.png" alt="XZARVON official icon" width="128" height="128" />

XZARVON is an English, agent-ready creative studio for Claude Code and other AI agents. It turns agent narration into downloadable **WAV** and **MP3** audio, provides original tools for explicit 3D mesh data and pixel sprites, offers authorized web navigation with compact, token-aware extraction, provides static analysis tools for Python, JavaScript, and TypeScript, includes deterministic context/token optimization tools, and adds persistent SQLite-backed memory and knowledge tools. Video generation is not part of this project.

The repository includes a browser studio, an HTTP API, two CLIs, an MCP stdio server, token-aware narration, web and context planning, quality checks, creative briefs, reusable recipes, and Claude Code skills. The application code and documentation are in English. See [ROADMAP.md](ROADMAP.md) for the complete requested capability list and its implementation status.

## Features

### Audio and language

- Local text-to-speech synthesis with no API key;
- WAV and MP3 export;
- Eight meSpeak voice definitions across English, Portuguese, Spanish, French, German, and Italian;
- An optional, separately installed Apache-2.0 Vozz formant provider for Brazilian Portuguese;
- Speed, pitch, amplitude, and provider-specific voice controls;
- Browser audio preview and download;
- HTTP JSON API, CLI, and MCP server for AI agents;
- Sentence-aware text chunking;
- Conservative filler removal and optional exact-duplicate removal;
- Estimated token savings and prompt metrics;
- Script quality analysis for repetition, generic phrases, filler, and sentence length;
- Structured creative briefs for better agent prompts;
- Content-addressed local audio cache.

### Original 3D and sprite tools

- Create arbitrary meshes from explicit `vertices` and `faces`; there are no ready-made cube, sphere, cylinder, or other primitive presets;
- Build quad grids from agent-supplied points;
- Translate, rotate, and scale meshes;
- Inspect vertex counts, triangle counts, bounds, and degenerate faces;
- Export Wavefront OBJ and binary glTF 2.0 (GLB);
- Create pixel sprites from hex colors, flat RGBA values, or palette indices;
- Draw lines and rectangles, flood fill, scale, flip, and rotate sprites;
- Combine frames into a PNG sprite sheet with frame metadata;
- Paint directly in the browser workshop and download PNG files.

### Authorized web tools

- `web.navigate`, `web.extract`, `web.click`, `web.submit`, `web.login`, and `web.close` are available through the shared agent-tool registry;
- HTTP(S) navigation keeps cookies only in an expiring in-memory session; raw HTML and cookies are not returned, and known submitted values/passwords are redacted from the payload;
- Server-rendered POST login forms preserve hidden fields such as CSRF tokens and read passwords from a runtime environment variable;
- Compact extraction removes scripts/styles, deduplicates links, limits metadata, and reports estimated token savings plus review warnings;
- Sensitive URL query values are redacted in returned URLs and links;
- Only use sites and accounts you own or are authorized to access. CAPTCHA/2FA bypass and JavaScript-only rendering are not claimed; use a reviewed browser adapter for those cases.

### Programming-language tools

- `code.python_ast` parses Python 3 with the standard-library AST; Python source is never executed;
- `code.javascript_ast` parses JavaScript and JSX with the TypeScript compiler API;
- `code.typescript_ast` parses TypeScript and TSX without type-checking or executing the source;
- Results include compact syntax diagnostics, function/class/import counts, up to 80 symbols, and estimated token savings;
- Source is limited to 200,000 characters, filenames are reduced to logical basenames, and diagnostics/symbols are capped to avoid flooding the agent context;
- These are static analysis tools, not arbitrary code execution, project builders, or security scanners.

### Multi-language runtime adapters

- `db.sqlite` uses Python's standard-library SQLite engine in memory; it does not open database files and blocks file/extension escape operations;
- `db.postgres` is implemented in TypeScript with `pg` and `tsx`; it requires `authorized:true` and the runtime-only `XZARVON_POSTGRES_URL`, with read-only queries by default;
- `code.rust_metrics` uses the dependency-free crate in `rust/`; install Rust/Cargo or set `XZARVON_RUST_BIN` to run it, and submitted Rust source is never compiled or executed;
- TypeScript adapter checks run with `npm run typecheck`; tests use `pg-mem` for PostgreSQL-compatible local validation without external credentials.

### Context and token tools

- Fourteen `context.*` tools cover SmartContext, DiffAnswer, ContextRecall, ToolRouter, JSONShrink, TokenProfiler, PromptCompiler, ContextBudget, SemanticDiff, ResponseCompressor, PromptOptimizer, ContextDeduplicator, SmartSummarizer, and ContextManager;
- These phase-one tools are deterministic and stateless; semantic similarity and summaries are explicitly heuristic/extractive, not generative AI or proof of meaning preservation;
- The context tools themselves do not persist memory, access local files, execute code, or call external services; review `quality.warnings` before using compressed output;
- The current Portuguese roadmap and its preserved historical requirements are tracked in [ROADMAP.md](ROADMAP.md) and [ROADMAP-ANNEX.md](ROADMAP-ANNEX.md).

### Persistent memory and knowledge tools

- Seven `memory.*`/`knowledge.*` tools cover MemoryVault, MemorySearch, MemoryUpdater, MemoryCleaner, StateSnapshot, KnowledgeGraph, and KnowledgeExtractor;
- `memory.vault` persists records in SQLite, deduplicates exact normalized text, returns compact list/search results, and supports optional namespace scoping;
- `memory.search` uses local keyword/synonym/vector-like heuristics rather than an external embedding model; `knowledge.extract` processes supplied text/HTML without making network requests;
- `memory.clean` is a dry-run by default and deletion requires both `apply:true` and `confirmed:true`; `memory.snapshot` supports latest and historical JSON state versions;
- The default database is `output/xzarvon/memory.sqlite`; set `XZARVON_MEMORY_DB` in the trusted server environment to choose another location. Tool arguments cannot provide paths or connection strings;
- These tools do not provide encryption, authenticated multi-tenant access control, generative extraction, automatic retention policies, or real PostgreSQL-backed memory storage. See [ROADMAP.md](ROADMAP.md) for the remaining limits.

### Local P1/P2 data, developer, artifact, HUB, and workspace tools

- `data.forge` and `data.detect` provide bounded conversion/detection for supplied JSON, JSONL/NDJSON, CSV/TSV, XML, a YAML subset, and text; full YAML and PDF/DOCX/XLSX are not included. DataForge itself does not read files; the optional workspace adapter below is confined to a trusted directory;
- `response.validate` and `schema.infer` provide a bounded JSON Schema subset and deterministic structure inference, not generative or complete JSON Schema validation;
- `code.metrics` and `code.dependencies` add lexical metrics and static import/require/use mapping without executing source or reading project files;
- `artifact.save`, `artifact.list`, `artifact.get`, `artifact.delete`, and `artifact.clean` provide local IDs, versions, metadata, registered downloads, and confirmed cleanup through `XZARVON_ARTIFACT_DIR` or `output/`;
- `hub.discover`, `hub.route`, `hub.workflow`, `hub.run`, `hub.verify`, `tool.make`, and `tool.benchmark` provide explicit discovery, ranking, sequential workflows, bounded plan execution, result checks, reviewable templates, and local benchmarks. They do not provide autonomous planning or recursive workflows;
- `hub.run` is a dry-run by default and requires `confirm:true` before calling any planned tool. It accepts at most 20 explicit steps, reports `called` and `avoided` tools with reasons, supports data references and the same bounded `hub.verify` checks, and enforces input, output, step, and token limits. A confirmed run requests a compact JSON report through ArtifactManager by default; use `saveArtifact:false` to disable that request, or `saveOutputs:true`/step `save:true` to request successful outputs too. `saveArtifacts:true` enables both;
- For confirmed execution, every side-effecting step requires independent `authorized:true`, `allowSideEffects:true`, and an explicit caller-supplied `allowTools` entry containing that tool; the allowlist is never inferred from `steps`. ArtifactManager report/output writes also require `authorized:true` and `allowSideEffects:true` (otherwise they are reported as blocked). `confirm:true` and the authorization/allowlist flags are caller assertions, not proof of human approval; the caller must obtain and record human approval through its own review process;
- `[LOCAL] P3`, `[MODELO]`, `[PESADO]`, generative capabilities, heavyweight integrations, and new dependencies remain pending. See [ROADMAP.md](ROADMAP.md) for exact statuses and limitations.

### Confined workspace files and read-only Git

- Set `XZARVON_WORKSPACE_DIR` in the trusted server environment to a directory you own. Without it, the six original workspace tools return an explicit `enabled:false`/`disabled:true` payload rather than reading arbitrary paths. Artifacts are stored separately through `XZARVON_ARTIFACT_DIR` or `output/`;
- The original `files` category tools are `file.search`, `file.reader`, `file.preview`, `file.watcher`, `file.convert`, and `local.index`; Group 2 adds `config.files` and `workspace.impact` to that category. Reads are limited to bounded regular files and safe in-workspace symlinks; traversal, sensitive hidden/key paths, escaping symlinks, and output/size limits are enforced. `file.watcher` is a one-shot snapshot/diff, not a daemon. `file.convert` uses `dryRun:true` to prevent writing and otherwise saves through ArtifactManager;
- `git.pilot` also accepts `action:"log"` or `action:"diff"` in workspace mode. It supports only a conventional in-workspace `.git` directory, literal confined paths, and read-only Git log/diff. Sensitive hidden/key paths are excluded from diffs (with a `sensitiveExcluded` count), and Git runs with an isolated minimal config so `.git/config` cannot execute clean/smudge filters, external diff drivers, or textconv commands. Deleted and missing paths are bounded; parent-repository discovery, other Git commands, pathspec magic, and external Git directories are not supported.

### Local deterministic P2 tools

The original 20 tools below, the 14 Group 1 tools described after that table, and the 18 deterministic Group 2 tools described below bring the P2 registry to **52 tools**. Every tool has an input schema, bounded validation, compact JSON output, tests, and dispatcher/MCP/HTTP/CLI dispatch. Most use only caller-supplied arguments; `batch.processor`, `git.pilot`, and the Group 2 workspace-aware tools also accept the confined workspace inputs described above. They do not provide arbitrary reads outside that workspace, network requests, submitted-code execution, a scheduler, or webhook delivery. Existing tools remain available for compatibility; broader capabilities that need those effects remain pending or partial in [ROADMAP.md](ROADMAP.md).

| Tool | Purpose and boundary |
| --- | --- |
| `regex.genius` | Build, test, and explain conservative regex patterns; unsafe/nested quantifiers are rejected. |
| `diagram.forge` | Generate bounded Mermaid flowchart text from supplied nodes/edges; no renderer. |
| `data.deduplicator` | Deduplicate supplied JSON records or lines with canonical keys and normalization; no large-file streaming. |
| `error.doctor` | Classify supplied error messages heuristically; no code execution or stack trace. |
| `query.optimizer` | Inspect SQL lexically and suggest review improvements; no database connection or execution. |
| `color.lab` | Calculate supplied-color palettes and WCAG contrast; general image color extraction remains pending, while `color.extract` supports bounded PNG input below. |
| `config.manager` | Validate, merge, flatten, and diff supplied JSON configuration in memory; no config files/environment access. |
| `cache.inspector` | Inspect supplied cache metadata, expiry, size, and hits; no cache or disk read. |
| `decision.engine` | Rank supplied alternatives with deterministic criterion weights and risk summaries; review required. |
| `api.inspector` | Inspect supplied OpenAPI/Swagger JSON endpoints and warnings; no HTTP requests. |
| `task.decomposer` | Topologically decompose supplied task graphs without executing tasks or scheduling. |
| `batch.processor` | Apply fixed trim/case/deduplicate/sort/filter/take/map operations to supplied JSON batches or bounded safe workspace files; no arbitrary functions. |
| `backup.engine` | Create and verify SHA-256 manifests for supplied content; no physical backup file I/O. |
| `universal.clipboard` | Search/deduplicate supplied clipboard entries statelessly; no OS clipboard or persistent history. |
| `local.search` | Rank lexical matches in supplied documents; no filesystem index or network search. |
| `fact.checker` | Compare supplied claims with labelled evidence heuristically; no web verification or semantic proof. |
| `git.pilot` | Summarize supplied diff/log text, or run confined read-only workspace Git log/diff; no other Git commands. |
| `code.architect` | Build a lexical module/dependency graph from supplied source; no project reads or source execution. |
| `audio.splitter` | Segment supplied 16-bit PCM WAV base64 or numeric samples; optional audio output is bounded to 24 KiB. |
| `waveform.generator` | Generate deterministic SVG/JSON waveforms from supplied samples or sine parameters; no audio file output. |

### Group 1 of 2: bounded creative, media, and automation tools

These 14 additional tools are registered through the same dispatcher, MCP, HTTP, and CLI paths. They are deterministic and bounded, but several are deliberately **partial** implementations; the table below and [ROADMAP.md](ROADMAP.md) define the actual limits.

| Tool | Implemented subset and remaining boundary |
| --- | --- |
| `qr.forge` | QR SVG/text in byte mode, versions 1–4 with L/M error correction; Q/H, ECI, Kanji, micro QR, and structured append remain unsupported. |
| `font.inspector` | Bounded TTF/OTF/WOFF headers, tables, and available names; WOFF2, glyph rendering/shaping, and complete font validation remain unsupported. |
| `image.diff` | RGBA comparison of bounded non-interlaced 8-bit PNGs; other image formats and PNG interlacing remain unsupported. |
| `video.metadata` | Bounded MP4/MOV atoms and WebM EBML headers; codecs, clusters, streams, and full media duration/decoding remain unsupported. |
| `event.bus` | Bounded in-memory pub/sub with confirmation and isolated `hub.run` buses; no persistent, distributed bus, or daemon. |
| `schedule.engine` | Next executions for five-field UTC cron expressions; no persistent scheduler, seconds field, non-UTC timezone, or DST database. |
| `webhook.manager` | HMAC-SHA256 signing/verification with timestamp and caller-supplied replay IDs; no listener, network delivery, or persistent replay store. |
| `subtitle.tools` | Parse, convert, and shift bounded SRT/VTT cues; transcription, styling, and asynchronous streams remain unsupported. |
| `api.mock` | Deterministic OpenAPI/Swagger stubs with bounded local refs; external refs are not fetched and no HTTP server/listener is started. |
| `color.extract` | Exact or approximate median-cut palettes from bounded non-interlaced 8-bit PNG input; no general image decoder. |
| `mesh.doctor` | Normals, manifold diagnostics, and conservative in-memory cleanup; no automatic hole filling, orientation rewriting, or complete geometric repair. |
| `sprite.timeline` | Equal-sized JSON/PNG frames with durations, hashes, and optional bounded pixels/PNG; no GIF, APNG, sprite-sheet, or video encoding. |
| `test.generator` | Reviewable structured test specifications from supplied/static analysis data; no test source execution, test execution, or file writes. |
| `dependency.audit` | Static manifest/lock consistency and optional caller-supplied advisory matching; no install, lifecycle execution, CVE fetch, or security clearance. |

### Group 2 of 2: deterministic data, safety, state, and reporting tools

These **18 additional tools** are registered through the same dispatcher, MCP, HTTP, and CLI paths. `policy.engine` has a `check` **action**, not a separate `policy.check` tool; `result.handles` has a `slice` **action**, not a separate `result.slice` tool. No aliases were added.

| Tool | Implemented subset and boundary |
| --- | --- |
| `schema.convert` | Convert supplied data or a bounded JSON Schema to JSON Schema, TypeScript, or SQL DDL; generated text is never executed. |
| `config.files` | Confined workspace JSON read/validate/merge/diff/write. Writes are dry-run by omission and require explicit confirmation; traversal, sensitive paths, and escaping symlinks are blocked. |
| `backup.physical` | Confined workspace backup to ArtifactManager with per-file and manifest SHA-256 hashes. Create is dry-run by default; verify is read-only and reports incomplete scans as invalid. |
| `text.diff` | Bounded in-memory line diff and verified unified-patch application; no files or commands are accessed. |
| `jsonpath.query` | Documented dot, bracket index/property, and wildcard subset over supplied JSON; no scripts, filters, recursive descent, or external references. |
| `table.ops` | Bounded join, group, and pivot with fixed aggregates over supplied rows; no arbitrary expressions or external data source. |
| `license.scanner` | Static license metadata from a supplied npm package-lock object; no lockfile path, network, install, lifecycle script, or legal clearance. |
| `secret.scanner` | Regex and entropy heuristics with redacted output and bounded findings; false positives/negatives remain possible. |
| `tool.budget` | Deterministic character-based estimates for the current or supplied catalog, with `core`, `dev`, `dados`, `criativo`, and `seguro` profiles; no tool is called and estimates are not billing. |
| `policy.engine` | Restrictive policy validation/check with per-step explanations; it never executes a plan or grants authorization. |
| `audit.chain` | Bounded process-local SHA-256 chain over secret-scanned/redacted events with append/verify/list; no trusted timestamp or persistent audit log. |
| `run.replay` | Record, compare, and replay explicit `hub.run` plans with dry-run by default; recursive workflows remain blocked and side-effect authorization is independent. |
| `injection.scan` | Bounded heuristic prompt-injection and unsafe-command indicators; text is scanned, never executed, and heuristics are documented as fallible. |
| `workspace.impact` | Lexical read/write path, sensitive-path, side-effect, and authorization impact report; it does not access the filesystem or prove authorization. |
| `result.handles` | Bounded process-local result storage, slicing, listing, and deletion with optional ArtifactManager persistence; state is isolated per run bus. |
| `repo.map` | Bounded lexical repository/dependency mapping from supplied source or confined workspace files under token/file budgets; no source execution or network. |
| `loop.guard` | Bounded process-local exact-call repeat/max-call detection with record/check/reset; no semantic loop proof, scheduler, or listener. |
| `savings.report` | Deterministic token-savings measurement and JSON/Markdown reports from supplied values; optional ArtifactManager persistence is dry-run by default. |

Physical workspace operations require a trusted `XZARVON_WORKSPACE_DIR`; artifact persistence uses `XZARVON_ARTIFACT_DIR` or `output/`. These tools do not activate `[LOCAL] P3`, `[MODELO]`, or `[PESADO]`, perform network requests, execute supplied code, start schedulers/listeners, or add dependencies. See [ROADMAP.md](ROADMAP.md) for detailed limits and real token measurements.

Example compact CLI call:

```bash
node cli/tools.js call regex.genius '{"action":"test","pattern":"^\\d+$","text":"123"}'
node cli/tools.js call waveform.generator '{"durationSeconds":0.01,"sampleRate":8000,"frequency":440}'
node cli/tools.js call mesh.doctor '{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]]}'
node cli/tools.js call sprite.timeline '{"frames":[{"width":1,"height":1,"color":"#ffffff"}]}'
# Dry-run: no tool is called; add "confirm":true only after reviewing the plan.
# Side-effecting steps and ArtifactManager writes also require explicit authorization.
# Authorization flags are caller assertions, not proof of human approval.
node cli/tools.js call hub.run '{"objective":"detect data","steps":[{"tool":"data.detect","args":{"data":"a: 1"}}],"saveArtifact":false}'
```

The same names work through `POST /api/tools/call` and MCP `tools/call`. Use `list_agent_tools` for compact name/category/description summaries without schemas; request full schemas through `tools/list` or `GET /api/tools` when needed.

### Agent workflows

- **125 MCP tools (120 dispatcher/CLI tools plus five MCP utilities)** covering audio, mesh, sprites, language, authorized web workflows, multi-language analysis, SQLite/PostgreSQL adapters, context optimization, persistent memory/knowledge, local data/developer/artifact/HUB tools, confined workspace files and Git, all **52 deterministic P2 tools** above (including the 18 Group 2 tools), tool discovery, and compact agent prompts;
- A generic creative-tools CLI for calling any registered tool with JSON;
- Compact tool prompts and category discovery that avoid repeatedly sending full schemas;
- Stable artifact URLs and local file paths instead of forcing base64 through an agent context;
- Reusable JSON recipes and Claude Code skills under `recipes/` and `.claude/skills/`;
- Responsive dark and light themes and automated tests.

## Quick start

Requirements: Node.js 20.19 or newer (the secure HTML parser dependency requires this Node release). Python 3 is required for `code.python_ast`, `db.sqlite`, and the persistent `memory.*`/`knowledge.*` tools; JavaScript and TypeScript analysis use the bundled npm parser. The TypeScript PostgreSQL adapter uses the installed `tsx` runtime. Rust/Cargo or `XZARVON_RUST_BIN` is required only for `code.rust_metrics`; PostgreSQL requires `XZARVON_POSTGRES_URL` only for `db.postgres`. Workspace file tools and Group 2 physical workspace operations additionally require a trusted `XZARVON_WORKSPACE_DIR`; workspace Git mode requires the `git` executable and a conventional repository at that root. See [ROADMAP.md](ROADMAP.md) for the remaining phased capabilities.

```bash
npm install
npm start
```

The server listens on `127.0.0.1:8000` by default, so it is not remotely exposed unless the operator explicitly sets `HOST=0.0.0.0` (or another host). Open the XZARVON preview in the workspace or visit the address shown in the terminal. Loopback does not add authentication; remote exposure should only be enabled behind a reviewed authentication/proxy layer.

Run the tests:

```bash
npm test
```

The browser studio contains four workspaces:

1. **Voice workspace:** write, optimize, preview, and download narration;
2. **Quality & token insight:** inspect deterministic quality and estimated token metrics;
3. **Mesh & sprite workshop:** edit explicit mesh JSON, drag the wireframe, paint pixels, and export artifacts;
4. **Creative brief:** build a structured prompt for another agent.

## Audio CLI

Generate WAV audio from an argument:

```bash
node cli/index.js "Hello from XZARVON" --voice en-us --format wav
```

Generate MP3 audio from a text file (the optional bitrate defaults to 128 kbps):

```bash
node cli/index.js --input script.txt --format mp3 --bitrate 160 --output output/narration.mp3
```

Read text from standard input and write audio binary to standard output:

```bash
printf "Hello from a pipe" | node cli/index.js --stdout --format wav > output/pipe.wav
```

List available voices:

```bash
node cli/index.js --list-voices
```

Use `node cli/index.js --help` for all options. The default provider is `mespeak`; see the optional provider section below for `vozz-pt`.

## Creative-tools CLI

List registered mesh, sprite, language, web, code, context, database, memory, data, developer, artifact, HUB, and workspace file tools:

```bash
node cli/tools.js tools
node cli/tools.js tools --category sprites
node cli/tools.js tools --category web
node cli/tools.js tools --category code
node cli/tools.js tools --category context
node cli/tools.js tools --category database
node cli/tools.js tools --category memory
node cli/tools.js prompt --category 3d
```

Call a tool with a compact JSON argument:

```bash
node cli/tools.js call mesh.create '{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]]}'
```

Export an explicit mesh as GLB:

```bash
node cli/tools.js call mesh.export_glb '{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]]}' --output output/custom.glb
```

Create a PNG sprite:

```bash
node cli/tools.js call sprite.create '{"width":8,"height":8,"color":"#b5f36a"}' --output output/pixel.png
```

Extract a public page once without retaining a session:

```bash
node cli/tools.js call web.extract '{"url":"https://example.com","maxTokens":800}'
```

Analyze TypeScript without executing it:

```bash
node cli/tools.js call code.typescript_ast '{"source":"interface User { name: string }"}'
```

Analyze Python with the same compact JSON approach (Python 3 required):

```bash
node cli/tools.js call code.python_ast '{"source":"def greet(name):\n    return name\n"}'
```

Compact a JSON value without executing it:

```bash
node cli/tools.js call context.json_shrink '{"value":{"empty":null,"keep":42},"removeEmpty":true}'
```

Create and query an isolated in-memory SQLite database:

```bash
node cli/tools.js call db.sqlite '{"operations":[{"sql":"create table notes(id integer primary key, body text)"},{"sql":"insert into notes(body) values (?)","params":["hello"]},{"sql":"select * from notes"}]}'
```

Persist and search a memory (Python 3 required; the database path comes only from `XZARVON_MEMORY_DB` or the default output directory):

```bash
node cli/tools.js call memory.vault '{"action":"put","namespace":"demo","text":"SQLite stores agent memory."}'
node cli/tools.js call memory.search '{"namespace":"demo","query":"base de dados","limit":5}'
```

Extract supplied HTML without fetching a URL:

```bash
node cli/tools.js call knowledge.extract '{"namespace":"demo","documents":[{"title":"Decision","html":"<p>Important: use SQLite for memory.</p>"}]}'
```

For a multi-step login session, use the MCP or HTTP server so the in-memory session ID remains available between calls. `web.login` also accepts `url` for a one-shot CLI request. The `call` command reads JSON from an argument, `--input`, or stdin. Without `--output`, it prints compact metadata; binary data is not printed into the terminal. See `recipes/README.md` for ready-to-use inputs.

## HTTP API

### Health, providers, and voices

```text
GET /api/health
GET /api/providers
GET /api/voices
GET /api/voices?provider=vozz-pt
```

`/api/providers` describes the default provider and the optional Apache-2.0 provider without loading either engine.

### Optimize and analyze text

```bash
curl -X POST http://localhost:8000/api/optimize \
  -H 'Content-Type: application/json' \
  -d '{"text":"Well, this is a test. Um, this is a test."}'
```

The response includes optimized speech text, sentence-aware chunks, estimated token metrics, and a quality report.

### Synthesize audio

```bash
curl -X POST http://localhost:8000/api/synthesize \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello from an AI agent.","voice":"en-us","format":"mp3"}'
```

The JSON response contains an audio URL, download URL, file size, duration, cache status, provider, speech plan, and quality report. For MP3, `bitrate` accepts standard CBR values from 8 to 320 kbps (default: 128), subject to the audio sample rate, and is included in the cache key.

For raw audio bytes, use `?raw=1` or send an `Accept: audio/*` header:

```bash
curl -X POST 'http://localhost:8000/api/synthesize?raw=1' \
  -H 'Content-Type: application/json' \
  -H 'Accept: audio/wav' \
  -d '{"text":"Raw audio response.","format":"wav"}' \
  --output output/raw.wav
```

Download a generated audio file:

```text
GET /api/audio/<filename>
GET /api/audio/<filename>?download=1
```

### Mesh tools

Create and inspect an arbitrary mesh:

```bash
curl -X POST http://localhost:8000/api/mesh \
  -H 'Content-Type: application/json' \
  -d '{"operation":"create","vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]]}'
```

Export GLB directly from the same explicit data:

```bash
curl -X POST http://localhost:8000/api/mesh \
  -H 'Content-Type: application/json' \
  -d '{"operation":"export_glb","vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]]}' \
  --output output/response.json
```

Add `?raw=1` to receive the GLB bytes instead of JSON. The JSON response also includes a stable `/api/artifacts/<filename>` URL. Other operations are `stats`, `transform`, and `export_obj`.

### Sprite tools

Create a sprite from rows of hex colors:

```bash
curl -X POST http://localhost:8000/api/sprite \
  -H 'Content-Type: application/json' \
  -d '{"width":2,"height":2,"pixels":[["#ff0000","#00ff00"],["#0000ff","#ffffff"]]}'
```

Create a sprite sheet:

```bash
curl -X POST http://localhost:8000/api/sprite/sheet \
  -H 'Content-Type: application/json' \
  -d '{"sprites":[{"width":1,"height":1,"color":"#ff0000"},{"width":1,"height":1,"color":"#00ff00"}],"columns":2}'
```

Add `?raw=1` or send `Accept: image/png` for PNG bytes. JSON responses include dimensions, frame metadata when applicable, byte count, and an artifact URL.

### Generic agent tool calls

Discover tools without loading every schema:

```text
GET /api/tools?category=3d&compact=1
GET /api/tools/prompt?category=sprites
```

Omit `compact=1` to include full input schemas. The MCP `list_agent_tools` tool always returns compact summaries.

Call any registered tool through one endpoint:

```bash
curl -X POST http://localhost:8000/api/tools/call \
  -H 'Content-Type: application/json' \
  -d '{"name":"mesh.stats","arguments":{"vertices":[[0,0,0],[1,0,0],[0,1,0]],"faces":[[0,1,2]]}}'
```

Use `includeData: true` only when a caller explicitly needs base64 in JSON. For sprite chaining, use `includePixels: true` to receive updated hex pixel rows; otherwise use the returned artifact URL or local path.

### Authorized web tools

Discover the compact web category without loading every schema:

```text
GET /api/tools?category=web&compact=1
```

Navigate and extract a page through the generic tool endpoint:

```bash
curl -X POST http://localhost:8000/api/tools/call \
  -H 'Content-Type: application/json' \
  -d '{"name":"web.navigate","arguments":{"url":"https://example.com","maxTokens":800}}'
```

The response contains a `sessionId`, compact text, links, form metadata, token metrics, and quality warnings. Use that ID with `web.click`, `web.submit`, `web.extract`, or `web.close`. Sessions and cookies expire after 30 minutes in memory and are never written to disk.

For an authorized server-rendered login, set the password in the **server process environment**, not in the HTTP request:

```bash
export XZARVON_WEB_PASSWORD_SITE='replace-with-a-runtime-secret'
```

Then call `web.login` with `passwordEnv: "XZARVON_WEB_PASSWORD_SITE"`, `username`, `authorized: true`, and the current `sessionId`. Hidden form fields are submitted internally; known passwords and submitted values are redacted from the response. Review any remote page content before sharing it. `followupUrl` can be used to verify a protected page; a successful HTTP response is not proof that authentication succeeded.

Only use this with sites and accounts you are authorized to access. The tool does not bypass CAPTCHA, 2FA, or JavaScript-only authentication. Local/private addresses require an explicit `allowPrivateNetwork: true` and are intended for local tests.

### Programming-language analysis

Call the static analyzers through the same generic tool endpoint:

```bash
curl -X POST http://localhost:8000/api/tools/call \
  -H 'Content-Type: application/json' \
  -d '{"name":"code.typescript_ast","arguments":{"source":"const answer: number = 42;"}}'
```

Use `code.javascript_ast` for JavaScript/JSX and `code.python_ast` for Python 3. The response contains compact diagnostics, stats, symbols, token metrics, and quality warnings. Source code is parsed but never executed; these tools do not replace tests, type-checking, or a security review.

Context tools use the same generic endpoint and never perform external actions:

```bash
curl -X POST http://localhost:8000/api/tools/call \
  -H 'Content-Type: application/json' \
  -d '{"name":"context.token_profiler","arguments":{"text":"Repeat this. Repeat this."}}'
```

See [ROADMAP.md](ROADMAP.md) for the full capability plan and the limits of each heuristic.

Database tools use the same endpoint. `db.sqlite` is memory-only; `db.postgres` requires `authorized:true` and the runtime environment variable `XZARVON_POSTGRES_URL`, and never accepts a connection string in tool arguments.

Persistent memory uses the same generic endpoint and the Python bridge:

```bash
curl -X POST http://localhost:8000/api/tools/call \
  -H 'Content-Type: application/json' \
  -d '{"name":"memory.vault","arguments":{"action":"put","namespace":"demo","text":"Persistent agent memory."}}'
```

List/search return compact snippets; request full text explicitly with `memory.vault` `action:get`. Memory database paths and connection strings are not accepted in tool arguments. Review the roadmap before treating the vault as an encrypted or authenticated multi-tenant store.

### Creative brief

```bash
curl -X POST http://localhost:8000/api/brief \
  -H 'Content-Type: application/json' \
  -d '{"topic":"focused coding sessions","audience":"developers","tone":"clear and natural"}'
```

## MCP server

Start the stdio server:

```bash
npm run mcp
```

Example client configuration:

```json
{
  "mcpServers": {
    "xzarvon": {
      "command": "node",
      "args": ["/absolute/path/to/XZARVON/mcp/server.js"]
    }
  }
}
```

The server exposes:

- `synthesize_speech`, `optimize_speech_text`, and `list_voices` for narration (including provider-specific speed, pitch, amplitude, word gap, and MP3 bitrate settings);
- `mesh.create`, `mesh.grid`, `mesh.transform`, `mesh.stats`, `mesh.export_obj`, and `mesh.export_glb`;
- `sprite.create`, `sprite.operations`, and `sprite.sheet`;
- `text.optimize` and `text.quality`;
- `web.navigate`, `web.extract`, `web.click`, `web.submit`, `web.login`, and `web.close` for authorized compact web workflows;
- `code.python_ast`, `code.javascript_ast`, `code.typescript_ast`, `code.rust_metrics`, `code.metrics`, and `code.dependencies` for static source analysis and lexical/dependency metrics;
- `db.sqlite` and `db.postgres` for isolated SQLite and authorized PostgreSQL workflows;
- `data.forge`/`data.detect`, `response.validate`/`schema.infer`, `artifact.*`, and `hub.*`/`tool.*` for the local P1/P2 capabilities described above;
- The 20 original deterministic P2 tools listed above, the 14 Group 1 tools, and the 18 Group 2 tools described in their tables (52 P2 tools in total);
- Fourteen `context.*` tools for deterministic context compaction, diffing, recall over supplied fragments, routing, JSON shrinking, profiling, prompt compilation, budgeting, deduplication, summarization, and section management;
- Seven `memory.*`/`knowledge.*` tools for persistent SQLite memory, heuristic search/update/cleaning, versioned snapshots, knowledge graphs, and local extraction;
- `list_agent_tools` and `get_agent_prompt` for compact discovery (categories: `3d`, `sprites`, `language`, `web`, `code`, `context`, `database`, `memory`, `data`, `developer`, `artifacts`, `hub`, and `files`).

Binary creative artifacts are returned as local paths, URIs, and metadata rather than large base64 strings. See `mcp/server.js` for the JSON-RPC schemas.

## Token-efficient workflow

The project uses a **selective context + chunked planning + stable cache prefix** approach:

1. Let the AI agent write the final narration once.
2. Send only that final text to the speech engine, not the full conversation or codebase.
3. Normalize whitespace and optionally remove conservative filler words.
4. Split long narration into sentence-aware chunks.
5. Reuse a stable instruction prefix so agents can process chunks without repeatedly sending unrelated context.
6. Cache generated audio using a hash of the speech text, provider, voice settings, and format.

For creative tools, discover only the relevant category and return compact JSON plus artifact references. Do not send full schemas or base64 through the model context unless necessary.

For web research, fetch once and return extracted text plus only the links/forms needed for the next action. The web tools remove non-content elements, collapse whitespace, deduplicate links, cap metadata, and mark truncation instead of silently losing content. `maxTokens` budgets extracted text; metadata is additional. Review the `quality.warnings` field before using the result in a project.

For programming-language tools, send source only to the relevant static parser and return diagnostics plus a small symbol summary. Do not paste the full source back into the agent context unless a specific review requires it. The code tools cap symbols and diagnostics and explicitly report syntax review needs.

For context tools, send only the text or supplied fragments needed for the current task. Return compact output plus `quality.warnings`; do not treat lexical similarity as semantic proof or an extractive summary as a generative summary. For memory, prefer `memory.search` snippets and graph summaries instead of repeatedly returning full records; use `memory.vault` `action:get` only when the full record is needed. The full roadmap distinguishes implemented tools from pending capabilities.

Token counts are character-based estimates, not provider billing. Actual savings depend on the model, provider, cache behavior, and workflow. The project does not promise a fixed percentage or require simplistic output. Compact context is a way to preserve useful detail with less noise, not a substitute for reviewing sources.

## Content quality

The quality module checks for very short scripts, overly long sentences, repetitive wording, generic phrases, and filler words.

The creative brief endpoint returns a structured agent prompt with a specific hook, original insight, concrete example, and useful takeaway. It does not claim to make generic text automatically brilliant. Give the agent concrete details and review the output before synthesis.

See [PROMPTS.md](PROMPTS.md) for a reusable high-quality narration prompt and `.claude/skills/` for executable-tool skills.

## Optional Apache-2.0 speech provider

The default `mespeak` engine is GPL-licensed. An optional local alternative is available through the Vozz formant synthesizer:

```bash
npm install --ignore-scripts --no-save --package-lock=false @pedrobef/vozz@0.3.0
node cli/index.js "Portuguese narration text" --provider vozz-pt --voice clara --format wav
```

The adapter supports `clara`, `bruno`, and `grave`, Brazilian Portuguese text, and WAV or MP3 output through the existing audio pipeline. Replace the English placeholder in the command with the narration you want to speak. The `--ignore-scripts` flag is intentional: it avoids the package's unrelated neural ONNX installer, which attempted a GPU download in this environment. Only the pure-JavaScript formant synthesizer is used; neural Piper/Kokoro models are not bundled or claimed as tested.

This provider is not installed by the main `npm install`, is Portuguese-only, and does not replace the eight multilingual meSpeak voices. If it is not installed, requests fail with an explicit setup message rather than silently falling back.

## Licenses and compliance

Original XZARVON application code is distributed under **GNU General Public License version 3 only** (`GPL-3.0-only`) in `LICENSE`.

Third-party dependencies retain their own licenses:

- `mespeak` 2.0.2 — GPL; see `THIRD_PARTY_NOTICES.md` and `licenses/mespeak-GPL-3.0.txt`;
- `@breezystack/lamejs` 1.2.7 — LGPL-3.0; see `THIRD_PARTY_NOTICES.md` and the files in `licenses/`;
- `node-html-parser` 9.1.0 — MIT; see `THIRD_PARTY_NOTICES.md` and `licenses/node-html-parser-MIT.txt`. Its transitive dependencies retain their own licenses;
- `typescript` 5.9.3 — Apache-2.0; see `THIRD_PARTY_NOTICES.md` and `licenses/typescript-Apache-2.0.txt`;
- `pg` 8.23.1, `tsx` 4.23.18, and development-only `pg-mem` 3.0.14 / `@types/*` — MIT; see `THIRD_PARTY_NOTICES.md` and the corresponding files in `licenses/`.

**The original application code is GPL-3.0-only; third-party dependencies are not relicensed by XZARVON.** The combined distribution still contains GPL, LGPL, Apache-2.0, and MIT components, each with its own notices and obligations. GPL dependencies do not automatically relicense the original code, but combining or redistributing software can trigger copyleft and source-availability obligations that require review. The optional Vozz adapter is Apache-2.0 and is installed separately. If you need a strictly non-GPL or permissive-only redistribution, review or remove the affected dependencies and select a reviewed MP3 encoder; do not rely on the package name alone as a license determination.

XZARVON does not relicense third-party works. If you redistribute a combined package, comply with the applicable copyright notices, license texts, modification notices, and source-availability requirements. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [LICENSE_POLICY.md](LICENSE_POLICY.md).

## Project structure

```text
server/       HTTP server, audio providers, mesh/sprite engines, web/code/context/database/memory/data/developer/artifact/HUB adapters, planning, and shared tools
rust/         Dependency-free Rust static metrics core and Cargo configuration
cli/          Narration CLI and generic creative-tools CLI
mcp/          Model Context Protocol stdio server
tsconfig.json TypeScript adapter type-checking configuration
recipes/      Compact explicit mesh and sprite inputs
.claude/      Claude Code skills for narration, mesh, sprites, web research, code analysis, and context optimization
ROADMAP.md    Current Portuguese capability list and implementation status
ROADMAP-ANNEX.md  Preserved historical requirements and phase decisions
assets/       Original XZARVON icon, preserved byte-for-byte
public files  index.html, styles.css, script.js, and creative.js
tests/        Node test runner tests
licenses/     Third-party license texts
```

## Limitations

- The included speech engines are synthetic, not a voice cloning service.
- The optional Vozz provider is Brazilian Portuguese only and is not neural.
- MP3 encoding currently uses the included JavaScript dependency; FFmpeg is not required.
- GLB export triangulates polygon faces with a fan and does not attempt automatic repair of invalid geometry.
- Long or complex scripts may need editing for natural pronunciation.
- Web tools support HTTP(S) and server-rendered forms, not a full JavaScript browser. JavaScript-only pages, CAPTCHA, and 2FA require a separate reviewed integration and user completion.
- Web sessions are in memory only; closing a session does not log out the remote site. Keep session IDs private and use a trusted local/server deployment.
- Code tools perform static parsing only. They do not execute source, type-check projects, run tests, or replace security review; `code.python_ast` requires Python 3.
- Context tools are deterministic heuristics. SemanticDiff is lexical rather than model-based semantic equivalence, and SmartSummarizer is extractive rather than generative; review warnings before relying on either.
- `db.sqlite` is memory-only. The separate memory bridge provides file-backed SQLite persistence; general file-backed database administration and a live PostgreSQL deployment still require separate configuration and review. `code.rust_metrics` needs a Rust toolchain or compiled binary, and its function count is lexical rather than a full parser.
- Memory search/extraction are local heuristics, not embeddings or generative AI. The vault is not encrypted and does not provide authenticated multi-tenant access control. General code execution, autonomous browser control, arbitrary file access outside the trusted workspace, autonomous planning, and the complete autonomous XZARVON HUB remain pending. Workspace files and confined read-only Git log/diff are implemented within the limits above; the 52 P2 tools are otherwise bounded to supplied arguments or the confined workspace described above. Bounded workspace backup through `backup.physical` is implemented; OS clipboard access, broader repository inspection, web fact-checking, general image decoding/full video metadata, persistent scheduling/webhook delivery, and generative decisions remain pending. Explicit `hub.workflow` and confirmed `hub.run` plans require review/authorization as described in [ROADMAP.md](ROADMAP.md).
- Token metrics are estimates and should be verified with the provider you use.

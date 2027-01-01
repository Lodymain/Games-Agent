# Anexo — requisitos e decisões anteriores (histórico)

Este anexo preserva o roadmap anterior sem o tratar como estado atual. O documento canónico e atualizado é [ROADMAP.md](ROADMAP.md). As secções abaixo preservam requisitos, limites e decisões das fases anteriores; quando um estado mudou, prevalece o estado atual do roadmap canónico.

> **Nota de estado atual (Grupo 2, PR #5 em preparação):** as secções abaixo preservam requisitos e decisões históricas; quando um estado mudou, prevalece [ROADMAP.md](ROADMAP.md). O Grupo 1 anterior adicionou seis tools `files` confinadas, modo workspace somente leitura para `git.pilot`, `hub.run` determinístico e 34 tools P2 locais. O Grupo 2 adiciona exatamente 18 tools determinísticas, levando o total P2 para **52**, o dispatcher/CLI para **120** e o MCP para **125**. `policy.engine` tem ação `check` e `result.handles` tem ação `slice`; não há aliases `policy.check` ou `result.slice`. As escritas físicas do Grupo 2 são dry-run por omissão, exigem confirmação e ficam confinadas ao workspace/ArtifactManager, sem afrouxar sensitive-path, symlink ou authorization checks. Passos com efeitos colaterais exigem `allowTools` explícito, nunca inferido dos passos; as flags não comprovam aprovação humana. O workspace usa apenas `XZARVON_WORKSPACE_DIR`. Não há activation de `[LOCAL] P3`, `[MODELO]` ou `[PESADO]`, rede, execução de código supplied, scheduler/listeners ou dependências novas. Os subconjuntos heurísticos/parciais permanecem identificados no roadmap; o planeamento autónomo e o HUB completo continuam pendentes.

---

# XZARVON master roadmap and implementation status

This document records the complete requested roadmap without treating planned capabilities as finished. The current implementation is phased. “Implemented” means the named tool exists through the shared HTTP/MCP/CLI registry. “Partial” means related functionality exists but does not provide the full requested capability.

## Runtime and safety decisions for this phase

- The existing Node.js application and its TypeScript compiler API are used for JavaScript/TypeScript static parsing. The PostgreSQL adapter is also implemented in TypeScript with `pg` and `tsx`, and passes `tsc --noEmit` plus `pg-mem` tests.
- Python 3 is used by the isolated static Python AST helper, the in-memory SQLite bridge, and the persistent memory bridge. Submitted Python source for AST analysis is not executed; `db.sqlite` SQL runs only against `:memory:` with file/extension escape operations blocked.
- Phase-two memory and knowledge tools use a separate SQLite file, defaulting to `output/xzarvon/memory.sqlite`; the trusted runtime can override it with `XZARVON_MEMORY_DB`. Tool arguments cannot supply database paths or connection strings. This persistence is separate from the isolated `db.sqlite` adapter.
- Memory search and knowledge extraction are deterministic local heuristics. They do not call an embedding model, generative model, or network service; extraction accepts supplied text/HTML rather than fetching URLs itself.
- A dependency-free Rust crate and `code.rust_metrics` adapter have been added. Cargo is not installed in this environment and the official download host is unreachable, so Rust compilation remains unverified until Cargo or `XZARVON_RUST_BIN` is available.
- PostgreSQL requires `authorized:true` and runtime-only `XZARVON_POSTGRES_URL`; no connection string is accepted in tool arguments. Queries are read-only by default and writes require explicit `allowWrite:true`.
- No general CodeRunner, autonomous browser control, local-file search, scheduler, webhook executor, or arbitrary code-generation tool is activated by this phase.
- Context tools are deterministic, stateless heuristics. They do not call a generative model, provide embeddings, or prove semantic equivalence.
- Token values are character-based estimates, not provider billing measurements.

Legend: **Implemented** = available and tested; **Partial** = related functionality exists but is not the complete requested feature; **Pending** = not implemented in this phase.

## 1. Token optimization and context management

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| SmartContext | Implemented | `context.smart_context`; extractive importance heuristics with review warnings. |
| DiffAnswer | Implemented | `context.diff_answer`; line-based changed hunks, capped for large documents. |
| ContextRecall | Partial | `context.recall` searches fragments supplied by the caller; `memory.search` adds persistent heuristic search, but neither provides embeddings. |
| ToolRouter | Partial | `context.tool_router` ranks supplied descriptions and never executes the selected tool. |
| JSONShrink | Implemented | `context.json_shrink`; optional empty-value removal and key sorting. |
| TokenProfiler | Implemented | `context.token_profiler`; estimates and heuristic redundancy suggestions. |
| PromptCompiler | Implemented | `context.prompt_compiler`; reusable sections and scalar `{{variable}}` substitution. |
| ContextBudget | Implemented | `context.context_budget`; deterministic allocation with truncation warnings. |
| SemanticDiff | Partial | `context.semantic_diff`; lexical similarity is explicitly not model-based semantic equivalence. |
| ResponseCompressor | Implemented | `context.response_compressor`; extractive compression with information-loss warnings. |
| PromptOptimizer | Implemented | `context.prompt_optimizer`; conservative filler/duplicate removal and suggestions. |
| ContextDeduplicator | Implemented | `context.deduplicator`; exact sentence or normalized JSON-item deduplication. |
| SmartSummarizer | Partial | `context.summarizer`; extractive summary only, not generative summarization. |
| ContextManager | Implemented | `context.manager`; priority-ordered, budgeted named sections. |

## 2. Memory and knowledge management

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| MemoryVault | Implemented | `memory.vault` persists memories in SQLite with deduplication, compact list results, deletion, and optional namespace scoping. Encryption and identity-based access control remain pending; opaque IDs are not an authorization system. |
| KnowledgeGraph | Implemented | `knowledge.graph` stores entities/relations, upserts graphs, queries neighborhoods/search, and deletes entities. Extraction is heuristic, not model-based knowledge inference. |
| KnowledgeExtractor | Implemented | `knowledge.extract` extracts supplied documents, conversations, and HTML without network requests. It is not a general PDF/DOCX parser or generative extractor. |
| MemorySearch | Implemented | `memory.search` searches persistent memories with local keyword, synonym, and vector-like heuristic scoring; no external embedding model is used. |
| MemoryUpdater | Implemented | `memory.update` updates text/metadata, merges metadata, and guards against exact duplicates. |
| MemoryCleaner | Implemented | `memory.clean` reports duplicate, old, archived, and non-positive-importance candidates; deletion requires `apply:true` and `confirmed:true`. Automatic retention policies remain pending. |
| StateSnapshot | Implemented | `memory.snapshot` saves versioned JSON task state, retrieves latest/historical versions, lists, and deletes snapshots. Automatic workflow checkpointing remains pending. |

Phase-two core tools are implemented and tested. Vault encryption, authenticated multi-tenant access control, generative extraction, real PostgreSQL-backed memory storage, and automatic retention/workflow policies are not claimed as complete.

## 3. AI superpowers and external capabilities

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| WebPilot | Partial | Authorized `web.*` HTTP(S) navigation/form tools exist; no full JavaScript browser or autonomous control. |
| BrowserExtract | Partial | `web.extract` extracts server-rendered content; no JavaScript-only rendering. |
| DocMaster | Pending | PDF/DOCX/XLSX reading, creation, conversion, and editing are not implemented. |
| AudioMind | Pending | Transcription, language identification, and conversation summaries are not implemented; local TTS is separate. |
| VisionExtract | Pending | OCR and structured image extraction are not implemented. |
| CodeRunner | Pending | Existing `code.*` tools parse statically only; they do not execute submitted source. |
| APIForge | Pending | Dynamic API-to-tool generation and execution are not implemented. |
| UniversalPreview | Pending | Compact previews for all requested file types are not implemented. |
| MultiFormatReader | Pending | Automatic format detection and readers are not implemented. |
| UniversalConverter | Pending | General file conversion is not implemented. |
| LocalSearch | Pending | Indexed local-content search is not implemented. |
| FileSearch | Pending | Multi-file content search is not implemented. |
| CapabilityDiscovery | Partial | `list_agent_tools` and `get_agent_prompt` discover registered tools; dynamic tool generation is not implemented. |

## 4. Workflow and automation

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| WorkflowEngine | Pending | Multi-tool workflows are not orchestrated automatically. |
| TaskDecomposer | Pending | Dependency-aware task decomposition is not implemented. |
| ScheduleEngine | Pending | Scheduled tasks are not implemented. |
| WebhookManager | Pending | Webhook creation and delivery are not implemented. |
| EventBus | Pending | Inter-tool event communication is not implemented. |
| BatchProcessor | Pending | Large batch-file processing is not implemented. |
| ToolMaker | Pending | AI-described module/schema/test generation is not implemented. |
| ToolBenchmark | Pending | Speed, memory, and performance benchmarking is not implemented. |
| ResultVerifier | Pending | Automatic verification of tool outputs is not implemented. |
| ArtifactManager | Pending | Internal artifact saving exists, but central IDs, versions, metadata, downloads, and cleanup are not a general manager. |

## 5. Programming and developer tools

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| GitPilot | Pending | Repository/commits/change analysis is not implemented as a tool. |
| ErrorDoctor | Pending | Error-cause and fix analysis is not implemented. |
| DependencyMapper | Pending | Project dependency mapping is not implemented; static symbol counts are separate. |
| TestGenerator | Pending | Unit-test generation is not implemented. |
| CodeArchitect | Pending | Project architecture mapping is not implemented. |
| QueryOptimizer | Pending | SQL analysis and optimization suggestions are not implemented. |
| APIInspector | Pending | OpenAPI endpoint/parameter/response inspection is not implemented. |
| CodeMetrics | Partial | Static parsers and the Rust metrics core report basic counts; complexity, duplication, and quality metrics are not complete. Rust compilation requires Cargo or `XZARVON_RUST_BIN`. |
| RegexGenius | Pending | Regex creation, testing, and explanation are not implemented. |
| DiagramForge | Pending | Mermaid/flowchart generation is not implemented. |
| SchemaInfer | Pending | Unknown-file schema inference is not implemented. |
| ResponseValidator | Pending | General schema/format/rule response validation is not implemented. |

## 6. Data processing and database tools

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| DataForge | Pending | CSV/JSON/XML/YAML transformation is not implemented. |
| DataDeduplicator | Pending | Large-record deduplication is not implemented; context deduplication is a separate small-text utility. |
| SQLiteManager | Partial | `db.sqlite` implements isolated in-memory create/insert/query operations through Python. The separate `memory.vault` bridge provides file-backed persistent memory; general file-backed database administration, backups, and a full SQLite manager remain pending. |
| PostgreSQLManager | Partial | `db.postgres` implements authorized TypeScript/`pg` queries with runtime-only configuration and read-only defaults. A live external server was not available for integration testing; `pg-mem` tests cover the adapter. |
| ConfigManager | Pending | Project configuration management is not implemented. |
| CacheInspector | Pending | A general cache inspector is not implemented; the audio cache is internal. |
| BackupEngine | Pending | Backup creation and verification are not implemented. |
| UniversalClipboard | Pending | Searchable smart clipboard/history is not implemented. |

## 7. Multimedia and audio tools

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| AutoSubtitle | Pending | Audio transcription to SRT/VTT is not implemented. |
| AudioCleaner | Pending | Noise reduction is not implemented. |
| AudioSplitter | Pending | Audio segmentation is not implemented. |
| WaveformGenerator | Pending | Visual waveform generation is not implemented. |
| VideoFrames | Pending | Video frame extraction is not implemented. |
| VideoMetadata | Pending | Video metadata reading is not implemented. |
| ImageUpscaler | Pending | Image resolution enhancement is not implemented. |
| ImageDiff | Pending | Image comparison is not implemented. |
| BackgroundRemover | Pending | Background removal is not implemented. |
| QRForge | Pending | QR code creation/reading is not implemented. |
| FontInspector | Pending | Font feature inspection is not implemented. |
| ColorLab | Pending | Palette extraction and accessible color combinations are not implemented. |
| Screenshot2Code | Pending | Screenshot-to-frontend conversion is not implemented. |

## 8. 3D, sprites, and creative tools

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| SpriteAnimator | Partial | Sprite sheets exist; animation timeline and GIF export are not implemented. |
| MeshDoctor | Partial | Basic mesh stats exist; normals, full geometry validation, and repair are not implemented. |

## 9. Web and information tools

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| FactChecker | Pending | Evidence gathering and contradiction checking are not implemented. |
| BrowserExtract | Partial | See section 3; server-rendered extraction only. |
| WebPilot | Partial | See section 3; authorized HTTP(S) tools only. |
| APIInspector | Pending | See section 5. |

## 10. Intelligence and decision tools

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| DecisionEngine | Pending | Structured alternative/criteria/risk decision support is not implemented. |
| FactChecker | Pending | See section 9. |
| KnowledgeGraph | Pending | See section 2. |
| SmartSummarizer | Partial | See section 1; extractive only. |
| TaskDecomposer | Pending | See section 4. |
| SemanticDiff | Partial | See section 1; lexical heuristic only. |

## 11. File and artifact management

| Requested capability | Current status | Implementation / limitation |
| --- | --- | --- |
| ArtifactManager | Pending | See section 4. |
| FileWatcher | Pending | Directory change detection is not implemented. |
| FileSearch | Pending | See section 3. |
| UniversalPreview | Pending | See section 3. |
| MultiFormatReader | Pending | See section 3. |
| UniversalConverter | Pending | See section 3. |

## 12. XZARVON HUB — central tool system

**Pending as a complete orchestrator.** The current registry, discovery prompts, generic HTTP/MCP dispatch, and CLI provide a foundation, but the requested ten-step hub is not complete:

1. Receive an agent objective.
2. Identify required tools.
3. Select appropriate tools.
4. Organize an execution sequence.
5. Execute operations.
6. Verify results.
7. Return only relevant results.
8. Save produced files through a central artifact manager.
9. Avoid unnecessary calls.
10. Control token consumption.

No autonomous sequence execution is enabled by the context or memory phases. Tool routing only ranks supplied descriptions and returns `executed: false`; memory snapshots do not automatically resume workflows.

## 13. Final objective

The requested objective remains a universal, extensible AI tool platform with:

- expanded AI capabilities;
- lower token waste without losing extraction or project quality;
- fewer unnecessary calls;
- automation of complex tasks;
- access to external tools;
- multi-format file processing;
- better agent efficiency;
- complete workflows;
- MCP access;
- integration with different agents and models;
- an extensible tool ecosystem.

**XZARVON — MORE CAPABILITIES. LESS TOKEN WASTE. MORE POWER FOR AI.**

The roadmap is a delivery plan, not a claim that every capability is already implemented.

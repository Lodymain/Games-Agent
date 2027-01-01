# XZARVON — roadmap canónico em português

Escopo desta fase: **`[LOCAL] P1/P2`**. `[LOCAL] P3`, `[MODELO]` e `[PESADO]` não foram ativados. Não foram adicionadas dependências.

**Implementado** = ferramenta local disponível e testada. **Parcial** = existe capacidade relacionada, mas falta parte do pedido. **Pendente** = não foi implementada nesta fase.

Os requisitos e decisões das fases anteriores são preservados em [ROADMAP-ANNEX.md](ROADMAP-ANNEX.md). Este documento mostra o estado atual; o anexo é histórico.

## Limites desta fase

- Apenas capacidades locais determinísticas foram adicionadas, sem modelo generativo e sem execução autónoma de código fornecido.
- `DataForge` aceita JSON, JSONL/NDJSON, CSV/TSV, XML, um subconjunto de YAML e texto fornecido. Não processa PDF/DOCX/XLSX. XML bloqueia DOCTYPE/ENTITIES; YAML não suporta âncoras, tags ou escalares de bloco. A leitura opcional de ficheiros é feita apenas pelo adaptador de workspace confinado, com limites de tamanho e caminhos;
- O workspace requer `XZARVON_WORKSPACE_DIR` num diretório confiado pelo operador. Sem essa configuração, as seis tools `files` devolvem um payload `disabled:true`. Travessias, caminhos sensíveis, symlinks que escapam e ficheiros fora dos limites são recusados; `file.watcher` é uma operação instantânea (one-shot), sem daemon;
- `git.pilot` em modo workspace executa apenas `git log` e `git diff` somente leitura dentro de um `.git` convencional contido no workspace. Não pesquisa repositórios pais, não aceita pathspec magic nem gitdirs externos. O diff exclui caminhos sensíveis hidden/key (com contagem `sensitiveExcluded`) e usa um gitdir temporário com configuração mínima, impedindo que filtros clean/smudge, diff externo ou textconv definidos em `.git/config` sejam executados; os caminhos eliminados ou inexistentes são tratados dentro dos limites;
- `hub.run` é um executor determinístico de planos explícitos, não um planeador autónomo. É dry-run por omissão e exige `confirm:true` para chamar tools; limita-se a 20 passos, reporta `called`/`avoided`, usa `hub.verify` e guarda relatórios compactos/opcionais através do ArtifactManager. Recursão e chamadas duplicadas exatas são evitadas;
- Para execução confirmada, cada passo com efeitos colaterais exige `authorized:true`, `allowSideEffects:true` e uma entrada explícita em `allowTools`, fornecida pelo chamador e nunca inferida de `steps`. Gravações de relatórios/outputs também exigem os dois flags e são reportadas como bloqueadas quando faltam. `confirm:true` e as flags de autorização/allowlist são asserções do chamador, não comprovam aprovação humana; a aprovação humana deve ser obtida e registada pelo processo de revisão do chamador.
- `ResponseValidator` usa um subconjunto limitado de JSON Schema e regex conservadores. Não é um validador completo nem uma verificação semântica por modelo.
- `CodeMetrics` e `DependencyMapper` fazem análise estática lexical. Código fornecido nunca é executado. `tool.make` apenas gera modelos para revisão, sem escrever ou executar ficheiros.
- `ArtifactManager` usa `output/` por omissão ou `XZARVON_ARTIFACT_DIR`. IDs, versões, metadados, descarregamentos e limpeza são locais; não há encriptação, autenticação multi-inquilino ou armazenamento remoto.
- A memória persistente usa SQLite em `output/xzarvon/memory.sqlite` por omissão, com a variável `XZARVON_MEMORY_DB`. Continua sem encriptação, autenticação multi-inquilino, modelos de embedding ou extração generativa.
- `db.postgres` exige `authorized:true` e `XZARVON_POSTGRES_URL` apenas em tempo de execução. Consultas são somente leitura por omissão; escritas exigem `allowWrite:true`. Não há integração PostgreSQL real validada; os testes usam `pg-mem`.
- `code.rust_metrics` exige Rust/Cargo ou `XZARVON_RUST_BIN`. A cadeia de ferramentas não está disponível e a compilação Rust não está validada.
- Tokens são estimativas por caracteres, não faturação. As heurísticas não fornecem modelos de embedding nem equivalência semântica garantida.
- HTTP, MCP e CLI partilham o dispatcher. O registro MCP tem 93 ferramentas: 88 no dispatcher e cinco utilitários MCP (`synthesize_speech`, `optimize_speech_text`, `list_voices`, `list_agent_tools` e `get_agent_prompt`).
- A fase atual adiciona 20 tools locais determinísticas, seis tools de workspace confinado e o executor explícito `hub.run`. Recebem argumentos JSON com schemas e limites de entrada/saída e estão disponíveis por dispatcher, MCP, HTTP e CLI. As tools de workspace só leem dentro de `XZARVON_WORKSPACE_DIR`; não executam código fornecido, não fazem rede, agendamento ou webhooks.
- Quando uma capability pedida já tinha implementação, não foi criado um alias duplicado. As implementações antigas continuam por compatibilidade; as capabilities parciais não completadas ficam identificadas abaixo e as 20 tools novas usam capacidades locais pendentes ou complementam `DataDeduplicator`.

## Nova fase P2 — 20 tools locais

| Tool | Capacidade | Estado da tool e limite principal |
| --- | --- | --- |
| `regex.genius` | RegexGenius | Implementado: criação, teste limitado e explicação estática; regex inseguro é recusado |
| `diagram.forge` | DiagramForge | Implementado: texto Mermaid; não renderiza imagens |
| `data.deduplicator` | DataDeduplicator | Implementado com limites: JSON/linhas fornecidos; streaming de ficheiros grandes fica pendente |
| `error.doctor` | ErrorDoctor | Implementado: classificação heurística; não executa código nem devolve stack trace |
| `query.optimizer` | QueryOptimizer | Implementado: análise lexical SQL; não liga nem executa uma base de dados |
| `color.lab` | ColorLab | Implementado para cores fornecidos: paleta e WCAG; extração de cores de imagens fica pendente |
| `config.manager` | ConfigManager | Implementado para JSON em memória; gestão de ficheiros de configuração fica pendente |
| `cache.inspector` | CacheInspector | Implementado para metadados fornecidos; inspeção geral de cache/disco fica pendente |
| `decision.engine` | DecisionEngine | Implementado: pesos e riscos determinísticos; a decisão requer revisão humana |
| `api.inspector` | APIInspector | Implementado para OpenAPI/Swagger JSON fornecido; não faz pedidos HTTP |
| `task.decomposer` | TaskDecomposer | Implementado para grafos de tarefas fornecidos; planeamento autónomo/agendador fica pendente |
| `batch.processor` | BatchProcessor | Implementado para lotes JSON e ficheiros limitados do workspace; código arbitrário e ficheiros fora do workspace ficam pendentes |
| `backup.engine` | BackupEngine | Implementado: manifests SHA-256 em memória; backups físicos ficam pendentes |
| `universal.clipboard` | UniversalClipboard | Implementado para entradas fornecidas; clipboard do SO e histórico persistente ficam pendentes |
| `local.search` | LocalSearch | Implementado para documentos fornecidos e `local.index` para workspace limitado; índice persistente/fora do workspace fica pendente |
| `fact.checker` | FactChecker | Implementado como comparação lexical de factos/evidências fornecidos; verificação web fica pendente |
| `git.pilot` | GitPilot | Implementado para diff/log fornecidos e log/diff somente leitura confinado no workspace; outros comandos Git ficam pendentes |
| `code.architect` | CodeArchitect | Implementado para fonte fornecido; leitura de projeto e execução de código ficam pendentes |
| `audio.splitter` | AudioSplitter | Implementado para PCM WAV base64/amostras; áudio opcional limitado a 24 KiB |
| `waveform.generator` | WaveformGenerator | Implementado: SVG/JSON de amostras ou senoide; não grava ficheiros de áudio |

## 1. Tokens e contexto

| Capacidade | Estado | Referência |
| --- | --- | --- |
| SmartContext | Implementado | `context.smart_context` |
| DiffAnswer | Implementado | `context.diff_answer` |
| ContextRecall | Parcial | `context.recall` e `memory.search`; sem modelos de embedding |
| ToolRouter | Parcial | `context.tool_router` e `hub.route`; apenas classificação |
| JSONShrink | Implementado | `context.json_shrink` |
| TokenProfiler | Implementado | `context.token_profiler` |
| PromptCompiler | Implementado | `context.prompt_compiler` |
| ContextBudget | Implementado | `context.context_budget` |
| SemanticDiff | Parcial | `context.semantic_diff`; similaridade lexical |
| ResponseCompressor | Implementado | `context.response_compressor`; compressão extrativa |
| PromptOptimizer | Implementado | `context.prompt_optimizer` |
| ContextDeduplicator | Implementado | `context.deduplicator` |
| SmartSummarizer | Parcial | `context.summarizer`; resumo extrativo |
| ContextManager | Implementado | `context.manager` |

## 2. Memória e conhecimento

| Capacidade | Estado | Referência |
| --- | --- | --- |
| MemoryVault | Implementado | `memory.vault`; sem encriptação ou multi-tenancy autenticado |
| KnowledgeGraph | Implementado | `knowledge.graph`; extração por heurísticas |
| KnowledgeExtractor | Implementado | `knowledge.extract`; texto/HTML fornecido, sem rede |
| MemorySearch | Implementado | `memory.search`; pesquisa local, sem embedding externo |
| MemoryUpdater | Implementado | `memory.update` |
| MemoryCleaner | Implementado | `memory.clean`; remoção confirmada |
| StateSnapshot | Implementado | `memory.snapshot`; pontos de verificação automáticos pendentes |

Não há armazenamento PostgreSQL real para a memória nem políticas automáticas de retenção.

## 3. Capacidades de IA e externas

| Capacidade | Estado | Referência |
| --- | --- | --- |
| WebPilot | Parcial | `web.*`; HTTP(S) autorizado, sem navegador autónomo |
| BrowserExtract | Parcial | `web.extract`; apenas conteúdo renderizado pelo servidor |
| DocMaster | Pendente | PDF/DOCX/XLSX não suportados |
| AudioMind | Pendente | Transcrição e identificação de língua não suportadas |
| VisionExtract | Pendente | OCR e extração de imagens não estão disponíveis |
| CodeRunner | Pendente | Código fornecido não é executado |
| APIForge | Pendente | Geração/execução dinâmica de API não suportada |
| UniversalPreview | Implementado (limitado) | `file.preview`; metadados e pré-visualização limitada de ficheiros seguros do workspace |
| MultiFormatReader | Implementado (limitado) | `file.reader`; formatos DataForge dentro do workspace confinado, sem ficheiros arbitrários |
| UniversalConverter | Implementado (limitado) | `file.convert`; conversões DataForge com dry-run e ArtifactManager |
| LocalSearch | Implementado (limitado) | `local.search` para documentos fornecidos e `local.index` para workspace em memória |
| FileSearch | Implementado (limitado) | `file.search`; pesquisa literal limitada em ficheiros seguros do workspace |
| CapabilityDiscovery | Implementado (registro local) | `hub.discover`, `list_agent_tools`, `get_agent_prompt` |

## 4. Fluxos de trabalho e automação

| Capacidade | Estado | Referência |
| --- | --- | --- |
| WorkflowEngine | Implementado (limitado) | `hub.workflow` e `hub.run`; planos explícitos, confirmação e sem recursão/autonomia |
| TaskDecomposer | Parcial | `task.decomposer`; grafos fornecidos, sem planeamento autónomo ou scheduler |
| ScheduleEngine | Pendente | Tarefas agendadas não suportadas |
| WebhookManager | Pendente | Webhooks não suportados |
| EventBus | Pendente | Eventos entre ferramentas não suportados |
| BatchProcessor | Implementado (limitado) | `batch.processor`; operações fixas em JSON e ficheiros limitados do workspace, sem autonomia |
| ToolMaker | Parcial | `tool.make`; apenas modelos para revisão |
| ToolBenchmark | Implementado (local) | `tool.benchmark`; duração e memória locais |
| ResultVerifier | Implementado (subconjunto) | `hub.verify` e `hub.run`; subconjunto de esquema e igualdade profunda |
| ArtifactManager | Implementado (local) | `artifact.save/list/get/delete/clean`; `hub.run` guarda relatórios e outputs opcionais somente com autorização explícita de efeitos colaterais |

### Os dez passos do HUB

| Passo | Estado atual |
| --- | --- |
| Receber objetivo | Implementado — objetivo/task explícito |
| Identificar ferramentas | Parcial — descoberta/classificação lexical; o plano é fornecido, não descoberto autonomamente |
| Selecionar ferramentas | Implementado para planos explícitos; `allowTools` é opcional para reads, mas obrigatório e explícito para passos com efeitos colaterais |
| Organizar sequência | Implementado para até 20 passos explícitos, sem planeador autónomo |
| Executar operações | Implementado após `confirm:true`; dry-run não chama tools e efeitos colaterais exigem autorização independente |
| Verificar resultados | Implementado (subconjunto) — `hub.verify`, schema e valor esperado |
| Retornar resultados relevantes | Implementado — resultados compactos, `called`/`avoided` e referências de artefactos |
| Guardar ficheiros centralmente | Implementado (local) — relatório de `hub.run` e outputs opcionais através do ArtifactManager, com `authorized:true` e `allowSideEffects:true` |
| Evitar chamadas desnecessárias | Implementado para dry-run, allowlist e chamadas duplicadas exatas |
| Controlar tokens | Implementado — resultados compactos, limites de entrada/saída e `maxTokens` |

O HUB continua **parcial** como orquestrador autónomo completo; `hub.run` executa apenas planos explícitos confirmados e não concede autorização de efeitos colaterais por confirmação.

## 5. Programação e ferramentas de desenvolvimento

| Capacidade | Estado | Referência |
| --- | --- | --- |
| GitPilot | Implementado (limitado) | `git.pilot`; diff/log fornecidos ou log/diff somente leitura confinado no workspace; outros comandos Git pendentes |
| ErrorDoctor | Implementado (local) | `error.doctor`; diagnóstico heurístico de erros supplied, sem execução de código |
| DependencyMapper | Parcial | `code.dependencies`; importações estáticas de fontes fornecidos |
| TestGenerator | Parcial | `tool.make`; apenas modelos de teste |
| CodeArchitect | Parcial | `code.architect`; grafo lexical de fonte supplied, sem leitura de projeto |
| QueryOptimizer | Parcial | `query.optimizer`; sugestões lexicais SQL, sem conexão/execução de base de dados |
| APIInspector | Implementado (local) | `api.inspector`; inspeção de OpenAPI/Swagger JSON supplied, sem rede |
| CodeMetrics | Parcial | `code.metrics`; métricas lexicais e heurísticas |
| RegexGenius | Implementado (local) | `regex.genius`; criação/teste/explicação bounded, sem constructs unsafe |
| DiagramForge | Implementado (local) | `diagram.forge`; gerar texto Mermaid, sem renderização |
| SchemaInfer | Parcial | `schema.infer`; inferência de dados/formatos fornecidos |
| ResponseValidator | Parcial | `response.validate`; subconjunto de esquema |

## 6. Dados e bases de dados

| Capacidade | Estado | Referência |
| --- | --- | --- |
| DataForge | Parcial | `data.forge`; formatos limitados e subconjunto YAML |
| DataDeduplicator | Implementado (local) | `data.deduplicator`; JSON/linhas supplied com limites; streaming de registos grandes pendente |
| SQLiteManager | Parcial | `db.sqlite` em memória isolada; administração de ficheiros pendente |
| PostgreSQLManager | Parcial | `db.postgres`; URL em tempo de execução e leitura por omissão |
| ConfigManager | Parcial | `config.manager`; JSON supplied em memória, sem ficheiros de configuração |
| CacheInspector | Parcial | `cache.inspector`; metadados supplied, sem inspeção geral de cache/disco |
| BackupEngine | Parcial | `backup.engine`; manifests SHA-256 supplied, sem backups físicos |
| UniversalClipboard | Parcial | `universal.clipboard`; entradas supplied, sem clipboard do SO ou histórico persistente |

## 7. Multimédia e áudio

| Capacidade | Estado | Referência |
| --- | --- | --- |
| AutoSubtitle | Pendente | Transcrição para SRT/VTT não suportada |
| AudioCleaner | Pendente | Redução de ruído não suportada |
| AudioSplitter | Implementado (local) | `audio.splitter`; segmentação de PCM WAV base64/amostras supplied, sem leitura de ficheiros arbitrários |
| WaveformGenerator | Implementado (local) | `waveform.generator`; SVG/JSON de amostras ou senoide supplied |
| VideoFrames | Pendente | Extração de fotogramas não suportada |
| VideoMetadata | Pendente | Metadados de vídeo não suportados |
| ImageUpscaler | Pendente | Melhoria de resolução não suportada |
| ImageDiff | Pendente | Comparação de imagens não suportada |
| BackgroundRemover | Pendente | Remoção de fundo não suportada |
| QRForge | Pendente | Códigos QR não suportados |
| FontInspector | Pendente | Inspeção de fontes não suportada |
| ColorLab | Parcial | `color.lab`; paletas/WCAG para cores supplied, sem extração de imagens |
| Screenshot2Code | Pendente | Conversão de captura de ecrã para interface não suportada |

## 8. 3D, sprites e ferramentas criativas

| Capacidade | Estado | Referência |
| --- | --- | --- |
| SpriteAnimator | Parcial | folhas de sprites; linha temporal/GIF pendentes |
| MeshDoctor | Parcial | estatísticas básicas de malla; normais/validação/reparação pendentes |

## 9. Web e informação

| Capacidade | Estado | Referência |
| --- | --- | --- |
| FactChecker | Parcial | `fact.checker`; comparar factos com evidências supplied, sem verificação web |
| BrowserExtract | Parcial | Ver secção 3 |
| WebPilot | Parcial | Ver secção 3 |
| APIInspector | Implementado (local) | Ver secção 5; `api.inspector` não faz rede |

## 10. Inteligência e decisão

| Capacidade | Estado | Referência |
| --- | --- | --- |
| DecisionEngine | Implementado (local) | `decision.engine`; pesos/riscos determinísticos com revisão humana |
| FactChecker | Parcial | Ver secção 9; `fact.checker` não faz verificação web |
| KnowledgeGraph | Implementado | Ver secção 2 |
| SmartSummarizer | Parcial | Ver secção 1 |
| TaskDecomposer | Parcial | Ver secção 4; `task.decomposer` não executa tarefas |
| SemanticDiff | Parcial | Ver secção 1 |

## 11. Ficheiros e artefactos

| Capacidade | Estado | Referência |
| --- | --- | --- |
| ArtifactManager | Implementado (local) | Ver secção 4 |
| FileWatcher | Implementado (one-shot) | `file.watcher`; snapshots/diffs instantâneos, sem daemon |
| FileSearch | Implementado (limitado) | `file.search`; pesquisa literal limitada no workspace |
| UniversalPreview | Implementado (limitado) | `file.preview`; apenas ficheiros seguros do workspace |
| MultiFormatReader | Implementado (limitado) | `file.reader`; apenas formatos DataForge suportados |
| UniversalConverter | Implementado (limitado) | `file.convert`; conversões DataForge com dry-run/ArtifactManager |

## 12. Objetivo final

A plataforma universal, com menos desperdício de tokens, menos chamadas, automação, ferramentas externas, ficheiros multi-formato, fluxos completos, MCP e integração com agentes/modelos, **continua incompleta**. `[LOCAL] P3`, `[MODELO]`, `[PESADO]`, modelos generativos, execução de código fornecido, navegador autónomo, ferramentas arbitrárias de ficheiros, agendador/webhooks e integrações pesadas ficam pendentes.

**XZARVON — MAIS CAPACIDADES. MENOS DESPERDÍCIO DE TOKENS. MAIS POTÊNCIA PARA IA.**

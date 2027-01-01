# XZARVON — roadmap canónico em português

Escopo desta fase: **`[LOCAL] P1/P2`**. `[LOCAL] P3`, `[MODELO]` e `[PESADO]` não foram ativados. Não foram adicionadas dependências.

**Implementado** = ferramenta local disponível e testada. **Parcial** = existe capacidade relacionada, mas falta parte do pedido. **Pendente** = não foi implementada nesta fase.

Os requisitos e decisões das fases anteriores são preservados em [ROADMAP-ANNEX.md](ROADMAP-ANNEX.md). Este documento mostra o estado atual; o anexo é histórico.

## Limites desta fase

- O servidor HTTP escuta `127.0.0.1:8000` por omissão. `HOST=0.0.0.0` é um override explícito para preview/remoto e não acrescenta autenticação; exposição remota deve usar uma camada de autenticação/proxy revisada.

- Apenas capacidades locais determinísticas foram adicionadas, sem modelo generativo e sem execução autónoma de código fornecido.
- `DataForge` aceita JSON, JSONL/NDJSON, CSV/TSV, XML, um subconjunto de YAML e texto fornecido. Não processa PDF/DOCX/XLSX. XML bloqueia DOCTYPE/ENTITIES; YAML não suporta âncoras, tags ou escalares de bloco. A leitura opcional de ficheiros é feita apenas pelo adaptador de workspace confinado, com limites de tamanho e caminhos;
- O workspace requer `XZARVON_WORKSPACE_DIR` num diretório confiado pelo operador. Sem essa configuração, as seis tools `files` originais devolvem um payload `disabled:true`; os novos tools com acesso físico ao workspace aplicam o mesmo confinement. Travessias, caminhos sensíveis, symlinks que escapam e ficheiros fora dos limites são recusados; `file.watcher` é uma operação instantânea (one-shot), sem daemon;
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
- HTTP, MCP e CLI partilham o dispatcher. O registro MCP tem **125 ferramentas: 120 no dispatcher/CLI e cinco utilitários MCP** (`synthesize_speech`, `optimize_speech_text`, `list_voices`, `list_agent_tools` e `get_agent_prompt`).
- A fase atual tem **52 tools P2 locais determinísticas** (as 20 originais, as 14 do Grupo 1 de 2 e as 18 do Grupo 2), seis tools originais de workspace confinado e o executor explícito `hub.run`. Recebem argumentos JSON com schemas e limites de entrada/saída e estão disponíveis por dispatcher, MCP, HTTP e CLI. As tools de workspace só leem dentro de `XZARVON_WORKSPACE_DIR`; as tools dos Grupos 1 e 2 não executam código fornecido, não fazem rede, não iniciam daemons/listeners e não têm scheduler ou entrega persistente de webhooks. As escritas físicas do Grupo 2 estão confinadas ao workspace/ArtifactManager e mantêm dry-run por omissão e confirmação explícita.
- Quando uma capability pedida já tinha implementação, não foi criado um alias duplicado. As implementações antigas continuam por compatibilidade; as capabilities parciais não completadas ficam identificadas abaixo. As 14 tools do Grupo 1 e as 18 do Grupo 2 complementam implementações existentes e têm estados e limites próprios nas tabelas seguintes. `check` e `slice` são ações de `policy.engine` e `result.handles`, respetivamente; `policy.check` e `result.slice` não são tools adicionais.

## Nova fase P2 — 20 tools locais

| Tool | Capacidade | Estado da tool e limite principal |
| --- | --- | --- |
| `regex.genius` | RegexGenius | Implementado: criação, teste limitado e explicação estática; regex inseguro é recusado |
| `diagram.forge` | DiagramForge | Implementado: texto Mermaid; não renderiza imagens |
| `data.deduplicator` | DataDeduplicator | Implementado com limites: JSON/linhas fornecidos; streaming de ficheiros grandes fica pendente |
| `error.doctor` | ErrorDoctor | Implementado: classificação heurística; não executa código nem devolve stack trace |
| `query.optimizer` | QueryOptimizer | Implementado: análise lexical SQL; não liga nem executa uma base de dados |
| `color.lab` | ColorLab | Implementado para cores fornecidos: paleta e WCAG; extração geral de imagens fica pendente, com `color.extract` limitado a PNG bounded descrito abaixo |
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

## Grupo 1 de 2 — 14 tools locais determinísticas

Estas tools foram adicionadas nesta PR e estão registadas no dispatcher, MCP, HTTP e CLI. **Implementado** significa que o subconjunto descrito está disponível e testado; **Parcial** significa que a capability completa pedida ainda não está concluída. Nenhuma tool nova usa modelo generativo, rede, execução de código supplied ou daemon.

| Tool | Estado | Implementação e limites reais |
| --- | --- | --- |
| `qr.forge` | Parcial | QR nativo em SVG/texto, byte mode, versions 1–4 e níveis L/M; sem ECI, Kanji, structured append, micro QR ou níveis Q/H. |
| `font.inspector` | Parcial | Headers e tables TTF/OTF/WOFF e nomes disponíveis a partir de base64 bounded; sem WOFF2, renderização, glyph shaping ou validação completa da fonte. |
| `image.diff` | Parcial | Comparação RGBA de PNG não interlaced 8-bit com zlib nativo; outros formatos, PNG interlaced e composição alfa não são suportados. |
| `video.metadata` | Parcial | Atoms MP4/MOV e header EBML WebM bounded; tracks, clusters, codecs, duração completa e decodificação de media ficam pendentes. |
| `event.bus` | Parcial | Pub/sub em memória bounded, com confirmação standalone e bus isolado por `hub.run`; sem bus persistente, distribuído ou daemon. |
| `schedule.engine` | Parcial | Calcula até 100 próximas execuções de cron de cinco campos em UTC, com pesquisa bounded de oito anos; sem scheduler, tarefas persistentes, segundos ou fusos/DST. |
| `webhook.manager` | Parcial | Assina e verifica HMAC-SHA256 com janela temporal e IDs de replay supplied; sem listener, delivery, rede ou armazenamento persistente de replay. |
| `subtitle.tools` | Parcial | Parse, conversão e shift de SRT/VTT supplied bounded; transcrição, styling engine e streams assíncronos ficam pendentes. |
| `api.mock` | Parcial | Stubs determinísticos de OpenAPI/Swagger JSON com refs locais bounded; refs externas não são fetched e não há listener/servidor. |
| `color.extract` | Parcial | Paleta exata ou median-cut de PNG bounded; PNG não interlaced 8-bit apenas e median-cut é aproximado. |
| `mesh.doctor` | Parcial | Normals, edge/vertex-link manifold checks e repair conservador em memória; sem fecho automático de buracos, orientação/rewrite completo ou validação geométrica plena. |
| `sprite.timeline` | Parcial | Sequência JSON de frames supplied, com durações, hashes e pixels/PNG opcional bounded; frames devem ter dimensões iguais e não há GIF/APNG/video. |
| `test.generator` | Parcial | Especificações JSON de testes a partir de `code.metrics`/`code.architect` ou análise lexical supplied; testes não são escritos nem executados e requerem revisão. |
| `dependency.audit` | Parcial | Consistência estática de `package.json`/lock e advisories opcionalmente supplied; sem base CVE, install, execução de lifecycle scripts ou garantia de ausência de vulnerabilidades. |

Limites globais novos incluem entrada JSON de 1.000.000 caracteres e saída de 100.000 caracteres no dispatcher P2, binários bounded a 8 MiB nos inspetores de mídia, e os limites específicos de cada tabela acima. Escritas continuam restritas ao workspace confinado/ArtifactManager; as tools deste grupo devolvem resultados em memória e não escrevem ficheiros.

## Grupo 2 de 2 — 18 tools locais determinísticas

Estas tools foram registadas no dispatcher, MCP, HTTP e CLI sem aliases adicionais. `policy.engine` expõe a ação `check`; `result.handles` expõe a ação `slice`. **Não** foram criados `policy.check` ou `result.slice` como tools separadas. As implementações são determinísticas e bounded; os subconjuntos e limites abaixo são parte do contrato, não capacidades ocultas.

| Tool | Estado | Implementação e limites reais |
| --- | --- | --- |
| `schema.convert` | Implementado (subconjunto) | Converte data/schema supplied para JSON Schema, TypeScript ou SQL DDL bounded; texto gerado nunca é executado. |
| `config.files` | Implementado | JSON confined no workspace para read/validate/merge/diff/write; escrita é dry-run por omissão e requer confirmação, com traversal, sensitive paths e symlinks bloqueados. |
| `backup.physical` | Implementado (bounded) | Backup workspace→ArtifactManager com SHA-256 por ficheiro e manifest; create é dry-run por omissão, verify é somente leitura e scans incompletos não são válidos. |
| `text.diff` | Implementado (subconjunto) | Diff de linhas e aplicação verificada de unified patch em memória; não lê/escreve ficheiros nem executa comandos. |
| `jsonpath.query` | Parcial | Subconjunto documentado de properties, indexes, brackets e wildcards; sem filters, scripts, recursive descent ou references externas. |
| `table.ops` | Implementado (bounded) | Join/group/pivot com aggregates fixos sobre rows supplied; sem expressões arbitrárias ou fontes externas. |
| `license.scanner` | Parcial | Extrai metadados de license de package-lock supplied; sem path, rede, install, lifecycle scripts, advisories ou clearance legal. |
| `secret.scanner` | Parcial | Regex + entropia com redaction e findings bounded; heurísticas podem ter falsos positivos/negativos. |
| `tool.budget` | Implementado | Mede catálogo atual ou supplied e profiles `core`, `dev`, `dados`, `criativo`, `seguro`; não executa tools e tokens são estimativas, não faturação. |
| `policy.engine` | Implementado (lexical) | Valida/check policies restritivas e explica blocos por passo; não executa planos nem concede autorização. |
| `audit.chain` | Parcial | SHA-256 encadeado e eventos passados por `secret.scanner`; estado process-local, sem timestamp confiável ou log persistente. |
| `run.replay` | Implementado | Record/compare/replay de planos explícitos `hub.run`, dry-run por omissão; recursão permanece bloqueada e side-effects exigem autorização independente. |
| `injection.scan` | Parcial | Heurísticas bounded de injection/comandos inseguros; texto nunca é executado e falsos positivos/negativos são documentados. |
| `workspace.impact` | Implementado (lexical) | Relata paths lidos/escritos, sensitive paths, side-effects e autorizações de um plano; não acede ao filesystem nem prova autorização. |
| `result.handles` | Parcial | Store/slice/get/list/delete bounded process-local com resumo/handle e persistência opcional via ArtifactManager; isolamento por run bus. |
| `repo.map` | Parcial | Mapa lexical supplied ou workspace confinado com budgets de tokens/ficheiros; sem execução de fonte ou rede. |
| `loop.guard` | Parcial | Record/check/reset de chamadas exatas para repeat/max-call; sem deteção semântica, scheduler ou listener. |
| `savings.report` | Implementado | Measure/report determinísticos de tokens supplied em JSON/Markdown; persistência opcional via ArtifactManager é dry-run por omissão. |

Limites globais incluem entrada JSON de 1.000.000 caracteres e saída de 100.000 caracteres no dispatcher P2, além dos limites específicos de linhas, findings, caminhos, artifacts e estados. Escritas físicas usam apenas `XZARVON_WORKSPACE_DIR` e ArtifactManager (`XZARVON_ARTIFACT_DIR` ou `output/`); não afrouxam confinement, sensitive-path, symlink ou authorization checks. Não há activation de `[LOCAL] P3`, `[MODELO]` ou `[PESADO]`, rede, execução de código supplied, scheduler/listeners ou dependências novas.

### Medições reais (2027-01-01)

Foram executadas através do dispatcher, sem rede e sem escrita física:

- `tool.budget {action:"measure",maxTokens:100000}` sobre o catálogo atual: **120 tools**, **50 returned**, **17.019 tokens estimados**, **82.981 restantes**, `withinBudget:true`, `truncated:true`.
- `tool.budget {action:"profiles"}`: `core` 37 tools/5.887 tokens (limite 12.000); `dev` 29/3.478 (16.000); `dados` 27/2.965 (20.000); `criativo` 20/3.227 (24.000); `seguro` 39/6.130 (32.000).
- `savings.report {action:"measure"}` com o conteúdo real de `package.json` (874 caracteres) antes e `text.optimize(...).plan.speechText` depois (791 caracteres): **219 tokens originais**, **198 otimizados**, **21 tokens poupados (10%)**.

Estes números são medições determinísticas por caracteres, não faturação nem promessa de poupança para outro provider/modelo.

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
| ScheduleEngine | Parcial | `schedule.engine`; próximos cron UTC em memória, sem scheduler persistente |
| WebhookManager | Parcial | `webhook.manager`; assinatura/verificação HMAC supplied, sem listener ou delivery |
| EventBus | Parcial | `event.bus`; pub/sub em memória bounded e isolado por `hub.run`, sem bus persistente/distribuído |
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
| DependencyMapper | Parcial | `code.dependencies`; importações estáticas de fontes fornecidos; `dependency.audit` faz verificação estrutural parcial de manifests/lock e advisories supplied |
| TestGenerator | Parcial | `test.generator` e `tool.make`; gera especificações/modelos para revisão, sem escrever ou executar testes |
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
| AutoSubtitle | Parcial | `subtitle.tools`; SRT/VTT supplied convertido e shifted, sem transcrição/styling |
| AudioCleaner | Pendente | Redução de ruído não suportada |
| AudioSplitter | Implementado (limitado) | `audio.splitter`; segmentação de PCM WAV base64/amostras supplied, sem leitura de ficheiros arbitrários |
| WaveformGenerator | Implementado (limitado) | `waveform.generator`; SVG/JSON de amostras ou senoide supplied |
| VideoFrames | Pendente | Extração de fotogramas não suportada |
| VideoMetadata | Parcial | `video.metadata`; atoms MP4/MOV e cabeçalho EBML WebM bounded, sem decodificação/duração completa |
| ImageUpscaler | Pendente | Melhoria de resolução não suportada |
| ImageDiff | Parcial | `image.diff`; comparação RGBA de PNG não interlaced 8-bit, não outros formatos |
| BackgroundRemover | Pendente | Remoção de fundo não suportada |
| QRForge | Parcial | `qr.forge`; SVG/texto QR byte mode, versions 1–4 L/M; sem levels Q/H ou resources avançados |
| FontInspector | Parcial | `font.inspector`; headers/names TTF/OTF/WOFF bounded, sem WOFF2, shaping ou renderização |
| ColorLab | Parcial | `color.lab`; paletas/WCAG para cores supplied e `color.extract` para paleta de PNG bounded, sem descodificador geral de imagem |
| Screenshot2Code | Pendente | Conversão de captura de ecrã para interface não suportada |

## 8. 3D, sprites e ferramentas criativas

| Capacidade | Estado | Referência |
| --- | --- | --- |
| SpriteAnimator | Parcial | `sprite.sheet` e `sprite.timeline`; linha temporal JSON de frames supplied com pixels/PNG bounded, sem GIF/APNG/video |
| MeshDoctor | Parcial | `mesh.doctor`; normais, análise manifold e repair conservador em memória, sem fecho automático de buracos |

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

A plataforma universal, com menos desperdício de tokens, menos chamadas, automação, ferramentas externas, ficheiros multi-formato, fluxos completos, MCP e integração com agentes/modelos, **continua incompleta**. `[LOCAL] P3`, `[MODELO]`, `[PESADO]`, modelos generativos, execução de código fornecido, navegador autónomo, ferramentas arbitrárias de ficheiros, scheduler/webhook delivery persistente e integrações pesadas ficam pendentes. Os subconjuntos parcialmente implementados não são apresentados como capabilities completas.

**XZARVON — MAIS CAPACIDADES. MENOS DESPERDÍCIO DE TOKENS. MAIS POTÊNCIA PARA IA.**

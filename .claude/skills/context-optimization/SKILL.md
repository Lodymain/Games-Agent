---
name: context-optimization
description: Use deterministic context and token optimization tools without external side effects.
---

# Compact context optimization

Use this skill when an agent needs to reduce context without losing important decisions, instructions, or review warnings.

1. Choose the relevant `context.*` tool from `node cli/tools.js tools --category context` or MCP `list_agent_tools`.
2. Send only the text, supplied memories, or tool descriptions needed for the current task.
3. Review `quality.warnings`, `method`, and `metrics` before using compressed output.
4. Treat `context.semantic_diff` as a lexical heuristic, not proof of semantic equivalence. Treat `context.summarizer` as extractive, not generative.
5. Do not use these stateless tools as persistent MemoryVault, autonomous CodeRunner, local-file search, or XZARVON HUB execution.

HTTP: `POST /api/tools/call` with a registered `context.*` name.
MCP: call the registered `context.*` tools or discover them with `list_agent_tools`.
CLI: `node cli/tools.js call context.json_shrink '{"value":{"empty":null,"keep":42},"removeEmpty":true}'`.

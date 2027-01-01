---
name: code-analysis
description: Analyze Python, JavaScript, and TypeScript statically with compact context and no code execution.
---

# Compact programming-language analysis

Use this skill when an agent needs syntax diagnostics or a compact map of a source file, not when it needs to execute a project.

1. Choose `code.python_ast` for Python 3, `code.javascript_ast` for JavaScript/JSX, or `code.typescript_ast` for TypeScript/TSX.
2. Send only the source needed for the current review. Source is limited to 200,000 characters and is parsed statically, never executed.
3. Review `valid`, `diagnostics`, and `quality.warnings` before using the result. Parsing is not type-checking, testing, or a security audit.
4. Return compact stats and symbols instead of repeating the full source. Symbols and diagnostics are capped to save context.
5. For Python, ensure Python 3 is installed. JavaScript and TypeScript analysis use the bundled TypeScript parser.

HTTP: `POST /api/tools/call` with a registered `code.*` name.
MCP: call `code.python_ast`, `code.javascript_ast`, or `code.typescript_ast`.
CLI: `node cli/tools.js call code.typescript_ast '{"source":"const answer: number = 42;"}'`.

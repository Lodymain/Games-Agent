---
name: sprite-creator
description: Create pixel sprites and sprite sheets from compact color data and deterministic operations.
---

# Sprite creator

Use this skill for pixel art, icons, game sprites, and sprite sheets. No external image service is needed.

1. Provide `width`, `height`, and either `pixels` rows of hex RGB/RGBA colors, flat RGBA values, or palette indices with a `palette`.
2. Call `sprite.create` for a PNG. Use `sprite.operations` for lines, rectangles, flood fill, integer scaling, flipping, and rotation.
3. Call `sprite.sheet` with an array of sprites, optional `columns`, and optional `spacing`; use the returned frame metadata for animation.
4. Return compact JSON plus the artifact URL/path. Use `includePixels: true` when another tool needs the updated pixel rows; do not send base64 through the agent context unless the caller explicitly requests it.

HTTP: `POST /api/sprite` or `POST /api/sprite/sheet`.
MCP: call `sprite.create`, `sprite.operations`, or `sprite.sheet`.
CLI: `node cli/tools.js call sprite.create '<json>' --output output/pixel.png`.

The browser workshop at `#creative` also provides direct pixel painting and PNG download.

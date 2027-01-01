# Reusable agent recipes

These JSON files contain compact, explicit inputs for the executable tools. They are examples, not primitive-shape presets or external asset packs.

- `mesh.explicit.json`: arbitrary vertices and faces for `mesh.export_glb`.
- `sprite.pixels.json`: rows of hex RGBA colors for `sprite.create`.

To use a recipe with the CLI, extract its `input` object and pass it as JSON:

```bash
node cli/tools.js call mesh.export_glb "$(node -e 'console.log(JSON.stringify(require("./recipes/mesh.explicit.json").input))')" --output output/mesh.glb
```

The same inputs work through `POST /api/tools/call` and the corresponding MCP tools. Keep requests compact; do not include full tool schemas in every agent turn.

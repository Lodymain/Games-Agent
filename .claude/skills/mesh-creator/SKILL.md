---
name: mesh-creator
description: Create original explicit 3D mesh data and export OBJ or GLB without primitive presets.
---

# Mesh creator

Use this skill when an agent needs a custom 3D mesh. The project does not generate a cube, sphere, cylinder, or other ready-made primitive.

1. Ask for or derive explicit `vertices` as `[x, y, z]` arrays and `faces` as zero-based index arrays.
2. Call `mesh.create` to validate topology and inspect bounds, triangle count, and degenerate faces.
3. Call `mesh.export_obj` or `mesh.export_glb` to write an artifact. Use `mesh.transform` for translation, rotation, and scale.
4. Return only the tool name, compact arguments, artifact URL/path, and relevant stats. Do not repeat the full schema.

HTTP: `POST /api/mesh` with `operation: "create"`, or `POST /api/tools/call` with `name: "mesh.create"`.
MCP: call `mesh.create`, `mesh.export_glb`, or `mesh.export_obj`.
CLI: `node cli/tools.js call mesh.export_glb '<json>' --output output/custom.glb`.

Example input:
```json
{"vertices":[[0,0,0],[1.2,0.1,0],[0.2,1.1,0.3],[0.5,0.4,1.4]],"faces":[[0,1,2],[0,2,3],[1,3,2]]}
```

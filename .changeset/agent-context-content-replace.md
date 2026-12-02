---
"pixiboardjs": minor
---

Agents can understand a board without reading it first, and change content in place (ADR 0021).

- `canvas.read` adds `type: "map"`: a compact text map with one line per node (id, type, name, position, size), groups of connected nodes, connections, counts, bounds and a free spot. `focus` centres it on some nodes (plus connected and nearest ones), `area` limits it to a rectangle, and `budget` caps its length; when not everything fits, `complete` is false and the text says how to read more. `overview` is unchanged.
- `pixiboardjs/agent-tools` exports the pure functions behind it — `selectMapNodes`, `formatCanvasMap` — and `buildCanvasContext`, which turns a snapshot into one block for an Agent message: header, host sections (rules, preferences), selected nodes with position, size, host annotations and full text, then a map of the rest, all within a character budget. Labels come in `en` and `zh-CN`.
- `canvas.write` `update` accepts `edits: [{ old, new, replaceAll? }]` to change part of a node's text in place. Each `old` must appear exactly once unless `replaceAll`; otherwise the call fails with `details.path`, the number of occurrences and the nearest match.
- Node types can declare `textContent` (a prop, or the primary asset's text body) and `assetKinds`. `resolveTextContent` keeps the `props.text` convention for undeclared `text` types. `capabilities.nodeTypes.describe(type)` exposes both to generic tools, and an optional `readText` service (`capabilities.assets.readText`) lets `edits` work on file-backed text.
- `createCanvasSchemas` and `createPixiBoardAgentTools` accept `reads` and `sources` so a host lists only the reads and import sources it supports, and can say what a file `path` means. Undeclared ones are left out of the schema and rejected at runtime with `details.available`.
- Write results report `replaced: [{ id, from, to }]` when a node's content is swapped.

Behaviour change: replacing a node's content (`update` with `source`, or a direct `asset`) keeps the node's corner and width and lets the height follow the new asset's aspect ratio; give `width` and `height` to keep a fixed box. A node type that declares `assetKinds` rejects assets of other kinds, both when created and when replaced.

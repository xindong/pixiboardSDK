---
"pixiboardjs": minor
---

Agent tools write a whole result in one call (ADR 0018). `canvas.write` accepts `ref` (a name for a node within the call), `near` (place beside another node) and batch-level `connections`; nodes given without `x`/`y` are auto-placed beside an existing node they connect to, otherwise right of existing content, never overlapping, with connected batch nodes layered left to right. `delete` takes `connectionIds`, and `nodeIds` becomes optional. `canvas.read` adds `type: "overview"` (every node's geometry, all connections, bounds and `nextFreeSpot`), and `type: "nodes"` results include related connections. Every schema parameter is documented; `createCanvasSchemas({ nodeTypes })` and `createPixiBoardAgentTools(capabilities, { nodeTypes, autoPlace })` turn registered types into an enum and error hints. Errors carry `details.path` (for example `nodes[1].type`) and, for unknown types, `details.available`.

Breaking for agent callers: write results are compact — each node's `position`, `size` and `ref`, created `connections` and `warnings` (such as overlaps) — and no longer include `changeSet` or `changed`. A text node's `content` is now its text (`props.text`) instead of an imported file; use `source: { type: "content" }` to import text as a file. Auto-placement is on by default; pass `autoPlace: false` to keep the previous `(0, 0)` default.

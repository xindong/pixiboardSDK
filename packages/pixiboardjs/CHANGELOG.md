# Changelog

## 0.1.0-alpha.15

### Patch Changes

- Connection drags treat the empty interior of a container that cannot accept the connection as empty canvas: the preview no longer shows the error state there, and releasing calls `onDropOnEmpty` with the new optional `containerId`, so hosts can create the next node inside that container. Containers that accept the connection remain normal targets.

## 0.1.0-alpha.14

### Minor Changes

- Add workflow-ready canvas primitives (ADR 0023):
  - Logical container hierarchy (`BoardNode.parentId`, `NodeTypeDefinition.isContainer` / `containerPadding`, `childrenOf`, `descendantsOf`, `ancestorsOf`, `reparent`, `expandContainerToFit`, `remove(id, { cascade })`) with flat two-tier PixiJS rendering and `MoveSession` container integration (parent-child dedup, descendant move, ancestor snap exclusion, auto-expand & atomic cancel).
  - Connection validation hooks (`canStartConnection`, `canConnect`, `defaultKind`), persisted `BoardConnection.kind`, and ephemeral per-edge visual/running flow state (`setEdgeVisual`, `setEdgeVisuals`, `clearEdgeVisuals`) with zero document writes and reduced-motion support.
  - Lazy spatial grid `nodes.hitTest` / `nodes.queryBounds`, zero-revision `board.invalidateNode(nodeId)`, and single-transaction `board.cloneSubgraph(...)`.

## 0.1.0-alpha.13

### Minor Changes

- Extend `BoardCoreOptions.idFactory` to accept optional `BoardIdContext` (`{ kind: "node"; nodeType } | { kind: "connection"; source; target } | { kind: "transaction" }`) in a backwards-compatible way, expose `BoardCore.nextId(context?)` and `BoardCapabilities.createId(context?)`, and route `agent-tools` `ref` node creation through `capabilities.createId` instead of hardcoded `crypto.randomUUID()`.

## 0.1.0-alpha.12

### Minor Changes

- Sticky-note & plain text node redesign with PixiJS v8 native rendering, auto-fit font sizing, handle-aware resize and inline editing (ADR 0022).

  - `@pixi-board/core` (`pixiboardjs` / `pixiboardjs/core`): adds `createTextNodeDefinition`, `layoutTextNode`, `wrapTextLines`, `resolveTextVariant`, `resolveTextTone`, `resolveTextNoteColors`, `defaultMeasureText`, `TEXT_NOTE_DEFAULTS`, `TEXT_NOTE_PALETTES`, and `TEXT_NOTE_TONES`. Sticky notes (`variant: "note"`) default to auto-fit font sizing across `[44, 36, 28, 22, 18]` and expand height once text exceeds the 18px readability floor.
  - `ResizeInput` now includes optional `handle?: ResizeHandle` so custom `ResizePolicy` implementations can distinguish side reflow from corner scaling.
  - Built-in Pixi `text` renderer draws native `Graphics` rounded sticky-note backdrops, keeps independent text zoom tiers (`[0.2, 0.5, 1, 2, 4]`) to upgrade `PIXI.Text.resolution` up to a 2048px texture cap, switches zoomed-out sticky notes (`fontSize * scale < 5px`) to skeleton bars, and exposes `board.text.{getTheme,setTheme,setEditingNode}` plus `renderer.textTheme`.
  - `pixiboardjs/browser` exports `attachTextEditor` for zero-ghosting inline `<textarea>` editing projected 1:1 in the node's rotated world frame with IME protection, live height growth, and single-step undo coalescing.

## 0.1.0-alpha.11

### Minor Changes

- Agents can understand a board without reading it first, and change content in place (ADR 0021).

  - `canvas.read` adds `type: "map"`: a compact text map with one line per node (id, type, name, position, size), groups of connected nodes, connections, counts, bounds and a free spot. `focus` centres it on some nodes (plus connected and nearest ones), `area` limits it to a rectangle, and `budget` caps its length; when not everything fits, `complete` is false and the text says how to read more. `overview` is unchanged.
  - `pixiboardjs/agent-tools` exports the pure functions behind it — `selectMapNodes`, `formatCanvasMap` — and `buildCanvasContext`, which turns a snapshot into one block for an Agent message: header, host sections (rules, preferences), selected nodes with position, size, host annotations and full text, then a map of the rest, all within a character budget. Labels come in `en` and `zh-CN`.
  - `canvas.write` `update` accepts `edits: [{ old, new, replaceAll? }]` to change part of a node's text in place. Each `old` must appear exactly once unless `replaceAll`; otherwise the call fails with `details.path`, the number of occurrences and the nearest match.
  - Node types can declare `textContent` (a prop, or the primary asset's text body) and `assetKinds`. `resolveTextContent` keeps the `props.text` convention for undeclared `text` types. `capabilities.nodeTypes.describe(type)` exposes both to generic tools, and an optional `readText` service (`capabilities.assets.readText`) lets `edits` work on file-backed text.
  - `createCanvasSchemas` and `createPixiBoardAgentTools` accept `reads` and `sources` so a host lists only the reads and import sources it supports, and can say what a file `path` means. Undeclared ones are left out of the schema and rejected at runtime with `details.available`.
  - Write results report `replaced: [{ id, from, to }]` when a node's content is swapped.

  Behaviour change: replacing a node's content (`update` with `source`, or a direct `asset`) keeps the node's corner and width and lets the height follow the new asset's aspect ratio; give `width` and `height` to keep a fixed box. A node type that declares `assetKinds` rejects assets of other kinds, both when created and when replaced.

## 0.1.0-alpha.10

### Minor Changes

- eb895b6: Move sessions and snapping (ADR 0019): `board.transform.beginMove(nodeIds?)` returns a `MoveSession` — `update(totalDeltaWorld, { snap })` / `commit()` / `cancel()` — that moves the selection (skipping locked nodes) as one undo step, mirroring resize sessions. `board.snapping.configure({ mode: "bounds" | "grid" | "none", threshold, gridSize })` snaps move and resize gestures: `"bounds"` aligns edges and centre lines with nearby nodes, `"grid"` rounds to the grid level shown at the current zoom. Snapping is off by default, so existing hosts behave as before. Resize snaps only the dragged edges and keeps the aspect ratio exact; `attachDomTransformer` bypasses it while Alt is held (⌘/Ctrl still toggles the ratio). Live guides are published as the `snap:guides` event.

  New pure helpers: `collectSnapTargets`, `snapBounds`, `snapBoundsToGrid`, `gridSizeAt` and `GRID_DEFAULTS`. New page-layer helpers in `pixiboardjs/browser`: `attachSnapGuides(board, { container })` draws the guides as pooled 1px DOM lines (`--pixiboard-snap-guide-color`), and `attachGrid(board, { container, mode: "dots" | "lines" | "none" })` paints a dot or line grid as the container's CSS background (`--pixiboard-grid-dot-color`, `--pixiboard-grid-line-color`), using the same levels as grid snapping.

  Motion preference (ADR 0020): `createPixiBoard({ motion })` and `board.motion` (`get`, `set`, `reduced`, `onChange`, plus the `motion:change` event) accept `"system"` (default), `"full"` or `"reduce"`. Overlay exit copies, connection reveal/retract and `viewport.animateTo` now follow `board.motion.reduced()` instead of querying the OS setting directly.

## 0.1.0-alpha.9

### Minor Changes

- 70b340d: Agent tools write a whole result in one call (ADR 0018). `canvas.write` accepts `ref` (a name for a node within the call), `near` (place beside another node) and batch-level `connections`; nodes given without `x`/`y` are auto-placed beside an existing node they connect to, otherwise right of existing content, never overlapping, with connected batch nodes layered left to right. `delete` takes `connectionIds`, and `nodeIds` becomes optional. `canvas.read` adds `type: "overview"` (every node's geometry, all connections, bounds and `nextFreeSpot`), and `type: "nodes"` results include related connections. Every schema parameter is documented; `createCanvasSchemas({ nodeTypes })` and `createPixiBoardAgentTools(capabilities, { nodeTypes, autoPlace })` turn registered types into an enum and error hints. Errors carry `details.path` (for example `nodes[1].type`) and, for unknown types, `details.available`.

  Breaking for agent callers: write results are compact — each node's `position`, `size` and `ref`, created `connections` and `warnings` (such as overlaps) — and no longer include `changeSet` or `changed`. A text node's `content` is now its text (`props.text`) instead of an imported file; use `source: { type: "content" }` to import text as a file. Auto-placement is on by default; pass `autoPlace: false` to keep the previous `(0, 0)` default.

- 70b340d: Connections are first-class document data (ADR 0017): `BoardCore.connections` and `board.connections` (`list`, `get`, `incoming`, `outgoing`, `create`, `remove`) validate endpoints, skip same-direction duplicates and join transactions and undo history; storage stays `metadata.connections`, so existing boards need no migration. Capabilities add `connections.read / create / delete`, and `nodes.create / nodes.update` accept `connections`, a per-node `placement: { near, side, gap }` and (create) `autoPlace`, all applied in the same transaction. `attachConnections` now writes through core.

  New layout helpers shared by agents and host UI: `estimateTextSize`, `placeNear`, `arrangeGroup`, `layoutLayered`, `connectedComponents`, `placeGroup`, `rectsOverlap`, `rectsBounds`, `DEFAULT_LAYOUT_SPACING` and `TEXT_DEFAULTS`. Node types may declare `autoSize`; text without a size is measured from its content, and media given only a width (or height) keeps the asset's aspect ratio. The built-in text renderer sets `fontSize` explicitly to `TEXT_DEFAULTS.fontSize` (26, the previous Pixi default, so rendering is unchanged).

  Motion: `attachConnections({ animation: { reveal, retract } })` reveals connections created after load along their path and retracts removed ones (loading never animates); `attachSelectionOverlay`, `attachDomTransformer`, `attachOverlayLayer` and `attachConnections` accept `exitDuration`, leaving a `data-state="leaving"` copy of removed elements for CSS exit transitions; `board.viewport.animateTo(target, { duration, easing, signal })` animates the viewport and yields as soon as anything else moves it. All motion is skipped when the user prefers reduced motion. `NodeTypeNotRegisteredError` now lists the registered types.

## 0.1.0-alpha.8

### Patch Changes

- 8866ba4: Add `onDropOnEmpty` to `attachConnections`: called with the source node and release point (world and client coordinates) when a connection drag ends on empty canvas, so hosts can open a menu or create nodes and then connect them. Port clicks without movement, releases over nodes, outside the surface, or over host UI do not trigger it.

## 0.1.0-alpha.7

### Minor Changes

- b9344de: Add `PreviewRenderer` and `PreviewRendererRegistry`: previews are produced by registered renderers, one per format, with no built-in renderers in core. Remove the format-specific `isDocumentPreviewType`, `isPreviewNodeType` and the ZIP special case in `previewStatusLabel`; re-export the registry from `pixiboardjs` (the two removed helpers are no longer exported there either); add `defaultHeight` to `PreviewSpecOptions` in place of the hard-coded model height.
- fdfb4a4: `pixiboardjs` is now the only published package. Core, capabilities, agent tools and the plugin contract move to subpaths: `pixiboardjs/core`, `pixiboardjs/capabilities`, `pixiboardjs/agent-tools` (schemas at `pixiboardjs/agent-tools/schemas`) and `pixiboardjs/plugin`, with exactly the same exports as `@pixi-board/core`, `@pixi-board/capabilities`, `@pixi-board/agent-tools` and `@pixi-board/plugin-sdk`. Every entry now shares one bundled copy of core and capabilities, so `instanceof` checks and registries behave consistently across entries. The old package names get one final release that forwards to these subpaths and are then deprecated.

## 0.1.0-alpha.6

### Patch Changes

- Preserve original media resources, fit imported content to its natural dimensions, and provide Node media preparation for reliable image, video, and audio previews. Support non-history media updates and safer asset import contracts.

## 0.1.0-alpha.5

### Patch Changes

- Add native directed connections, bounded node-agent context, reversible metadata transactions, in-place node conversion, and public browser host runtime exports. Relationships use only metadata.connections.

## 0.1.0-alpha.4

### Patch Changes

- Fix lost variant index entries during concurrent BrowserPersistenceAdapter writes by serializing writes for the same asset.

  Merge NativeIndexedDB variant updates within a transaction so concurrent writes preserve all variant index entries.

## 0.1.0-alpha.3

### Patch Changes

- Fix the official site generic host import dispatch so imported assets are routed through the configured host preview flow.

  Keep local model content-addressed variants in isolated copies so preview variant updates do not mutate shared asset data.

## 0.1.0-alpha.2

### Minor Changes

- Add validated content-addressed preview variants, shared preview state and stable viewport/reset sizing helpers, and a host-configurable preview lifecycle in the site. The site accepts arbitrary files, classifies ZIP model archives by their directory, preserves preview state, and guards stale texture decodes. Hosts can supply preview jobs without coupling the SDK to a transport or renderer service.

## 0.1.0-alpha.1

### Minor Changes

- 955e863: Publish `@pixi-board/capabilities` and `@pixi-board/agent-tools`; remove `@pixi-board/mcp-host`.

  A third-party agent project can now embed the canvas and drive it from its own
  agent layer without taking the renderer: install `@pixi-board/core` +
  `@pixi-board/capabilities` (+ optionally `@pixi-board/agent-tools`) and run
  headless. Both packages externalize their dependencies, so there is exactly one
  `capabilities` implementation on npm.

  `agent-tools` keeps its `./schemas` subpath so the `canvas.read` / `canvas.write`
  JSON Schemas can be registered directly with an agent framework's tool registry.

  `mcp-host` is deleted. It only implemented `tools/call` — no `initialize` or
  `tools/list` handshake — so it could not be attached to a real MCP client, and it
  was never published. Transport (MCP, HTTP, in-process) is now explicitly the
  integrator's concern; the SDK ships the tool contract and its schemas.

  `CapabilityError` now carries a `brand` field, and `isCapabilityError()` is
  exported. `pixiboardjs` inlines capabilities into its bundle, so an error thrown
  by a board is not an `instanceof` the class a separately installed consumer
  imports; the brand makes that identification work across copies. Error mapping in
  `capabilities` and `agent-tools` uses it, which also fixes the pre-existing case
  where such an error was flattened to `INTERNAL_ERROR`.

- 199a6e4: Implement selection resize end to end and connect the previously inert `ResizePolicy`.

  - core: `resolveResize()` / `resolveResizeSize()` turn one handle drag into a patch through the node type's policy (`free`, `aspect-ratio`, `fixed`, `custom`), resolving the delta in a rotated node's own frame and anchoring the edges the handle does not own. `nodes.resize()` commits it; a refused resize produces no revision. Policies are now validated at registration instead of failing silently at runtime.
  - core: `TransactionOptions.coalesceKey` merges a per-frame pointer gesture into one history entry, compacting the repeated replace patches so a long drag does not leave thousands of them on a single undo step.
  - pixiboardjs: `board.transform` drives resize gestures for the current selection — handle placement with rotation-aware cursors, single-node and group bounds, and `begin`/`update`/`commit`/`cancel` sessions. Group resize scales the selection as one unit while each node's size still passes through its own policy.
  - pixiboardjs/browser: `attachDomTransformer()` renders the eight control points as real, grabbable DOM elements and drives the gesture from their pointer events.

- 955e863: Connect viewport virtualization to the main package and give node renderers level-of-detail tiers.

  - core: `viewport.visibleWorldBounds(padding?)` projects the current surface back into world coordinates, and `viewport.getScreenSize()` reads it back. Both return/report nothing useful until a host has actually measured the surface — the 1x1 constructor default is a placeholder, and `visibleWorldBounds()` returns `undefined` rather than culling everything against it.
  - pixiboardjs: `createPixiBoard()` now drives the renderer's visible bounds on mount, on `viewport:change`, and on container resize, so live render objects track visible content instead of document size. Previously `PixiBoardRenderer.setVisibleBounds()` existed and was tested but nothing on the facade path ever called it, leaving every SDK consumer fully retained. Configurable through `virtualization: { enabled?, padding? }` (default on, 256 world units of margin); `RuntimeRenderer.setVisibleBounds` is optional, so a renderer that retains everything stays valid.
  - renderer-pixi: `setVisibleBounds(bounds, scale?)` resolves a level-of-detail tier from the viewport scale (`lod: { thresholds }`, default `[0.25, 0.5, 1]`) and exposes it as `context.lod`, which was previously always an empty object. Views retained across a tier change are re-updated once so a node renderer can draw itself more cheaply when zoomed out — the case culling cannot help with, because every node is legitimately on screen. The tier also travels to `acquireTexture` as `lodLevel`/`lodScale` so a host can resolve a lower-resolution asset variant.

### Patch Changes

- 7febced: Make selection resizing proportional by default, with Command/Ctrl unlocking freeform resizing in the site transformer.
- 9415656: Prepare reproducible JavaScript and declaration artifacts, formal package exports, API reporting, and release-size gates for the P6 publishability workflow.

All notable changes to `pixiboardjs` will be documented here.

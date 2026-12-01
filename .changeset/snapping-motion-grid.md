---
"pixiboardjs": minor
---

Move sessions and snapping (ADR 0019): `board.transform.beginMove(nodeIds?)` returns a `MoveSession` — `update(totalDeltaWorld, { snap })` / `commit()` / `cancel()` — that moves the selection (skipping locked nodes) as one undo step, mirroring resize sessions. `board.snapping.configure({ mode: "bounds" | "grid" | "none", threshold, gridSize })` snaps move and resize gestures: `"bounds"` aligns edges and centre lines with nearby nodes, `"grid"` rounds to the grid level shown at the current zoom. Snapping is off by default, so existing hosts behave as before. Resize snaps only the dragged edges and keeps the aspect ratio exact; `attachDomTransformer` bypasses it while Alt is held (⌘/Ctrl still toggles the ratio). Live guides are published as the `snap:guides` event.

New pure helpers: `collectSnapTargets`, `snapBounds`, `snapBoundsToGrid`, `gridSizeAt` and `GRID_DEFAULTS`. New page-layer helpers in `pixiboardjs/browser`: `attachSnapGuides(board, { container })` draws the guides as pooled 1px DOM lines (`--pixiboard-snap-guide-color`), and `attachGrid(board, { container, mode: "dots" | "lines" | "none" })` paints a dot or line grid as the container's CSS background (`--pixiboard-grid-dot-color`, `--pixiboard-grid-line-color`), using the same levels as grid snapping.

Motion preference (ADR 0020): `createPixiBoard({ motion })` and `board.motion` (`get`, `set`, `reduced`, `onChange`, plus the `motion:change` event) accept `"system"` (default), `"full"` or `"reduce"`. Overlay exit copies, connection reveal/retract and `viewport.animateTo` now follow `board.motion.reduced()` instead of querying the OS setting directly.

---
"pixiboardjs": minor
---

Sticky-note & plain text node redesign with PixiJS v8 native rendering, auto-fit font sizing, handle-aware resize and inline editing (ADR 0022).

- `@pixi-board/core` (`pixiboardjs` / `pixiboardjs/core`): adds `createTextNodeDefinition`, `layoutTextNode`, `wrapTextLines`, `resolveTextVariant`, `resolveTextTone`, `resolveTextNoteColors`, `defaultMeasureText`, `TEXT_NOTE_DEFAULTS`, `TEXT_NOTE_PALETTES`, and `TEXT_NOTE_TONES`. Sticky notes (`variant: "note"`) default to auto-fit font sizing across `[44, 36, 28, 22, 18]` and expand height once text exceeds the 18px readability floor.
- `ResizeInput` now includes optional `handle?: ResizeHandle` so custom `ResizePolicy` implementations can distinguish side reflow from corner scaling.
- Built-in Pixi `text` renderer draws native `Graphics` rounded sticky-note backdrops, keeps independent text zoom tiers (`[0.2, 0.5, 1, 2, 4]`) to upgrade `PIXI.Text.resolution` up to a 2048px texture cap, switches zoomed-out sticky notes (`fontSize * scale < 5px`) to skeleton bars, and exposes `board.text.{getTheme,setTheme,setEditingNode}` plus `renderer.textTheme`.
- `pixiboardjs/browser` exports `attachTextEditor` for zero-ghosting inline `<textarea>` editing projected 1:1 in the node's rotated world frame with IME protection, live height growth, and single-step undo coalescing.

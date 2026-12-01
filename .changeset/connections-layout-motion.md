---
"pixiboardjs": minor
---

Connections are first-class document data (ADR 0017): `BoardCore.connections` and `board.connections` (`list`, `get`, `incoming`, `outgoing`, `create`, `remove`) validate endpoints, skip same-direction duplicates and join transactions and undo history; storage stays `metadata.connections`, so existing boards need no migration. Capabilities add `connections.read / create / delete`, and `nodes.create / nodes.update` accept `connections`, a per-node `placement: { near, side, gap }` and (create) `autoPlace`, all applied in the same transaction. `attachConnections` now writes through core.

New layout helpers shared by agents and host UI: `estimateTextSize`, `placeNear`, `arrangeGroup`, `layoutLayered`, `connectedComponents`, `placeGroup`, `rectsOverlap`, `rectsBounds`, `DEFAULT_LAYOUT_SPACING` and `TEXT_DEFAULTS`. Node types may declare `autoSize`; text without a size is measured from its content, and media given only a width (or height) keeps the asset's aspect ratio. The built-in text renderer sets `fontSize` explicitly to `TEXT_DEFAULTS.fontSize` (26, the previous Pixi default, so rendering is unchanged).

Motion: `attachConnections({ animation: { reveal, retract } })` reveals connections created after load along their path and retracts removed ones (loading never animates); `attachSelectionOverlay`, `attachDomTransformer`, `attachOverlayLayer` and `attachConnections` accept `exitDuration`, leaving a `data-state="leaving"` copy of removed elements for CSS exit transitions; `board.viewport.animateTo(target, { duration, easing, signal })` animates the viewport and yields as soon as anything else moves it. All motion is skipped when the user prefers reduced motion. `NodeTypeNotRegisteredError` now lists the registered types.

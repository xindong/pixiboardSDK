---
"pixiboardjs": patch
---

Add `onDropOnEmpty` to `attachConnections`: called with the source node and release point (world and client coordinates) when a connection drag ends on empty canvas, so hosts can open a menu or create nodes and then connect them. Port clicks without movement, releases over nodes, outside the surface, or over host UI do not trigger it.

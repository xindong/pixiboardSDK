---
"pixiboardjs": minor
---

Add workflow-ready canvas primitives (ADR 0023):
- Logical container hierarchy (`BoardNode.parentId`, `NodeTypeDefinition.isContainer` / `containerPadding`, `childrenOf`, `descendantsOf`, `ancestorsOf`, `reparent`, `expandContainerToFit`, `remove(id, { cascade })`) with flat two-tier PixiJS rendering and `MoveSession` container integration (parent-child dedup, descendant move, ancestor snap exclusion, auto-expand & atomic cancel).
- Connection validation hooks (`canStartConnection`, `canConnect`, `defaultKind`), persisted `BoardConnection.kind`, and ephemeral per-edge visual/running flow state (`setEdgeVisual`, `setEdgeVisuals`, `clearEdgeVisuals`) with zero document writes and reduced-motion support.
- Lazy spatial grid `nodes.hitTest` / `nodes.queryBounds`, zero-revision `board.invalidateNode(nodeId)`, and single-transaction `board.cloneSubgraph(...)`.

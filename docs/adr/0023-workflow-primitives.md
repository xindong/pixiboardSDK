# ADR 0023：工作流画布通用原语（逻辑容器、连线运行态与空间命中）

- 状态：已采纳
- 日期：2026-12-18
- 相关：[ADR 0001](0001-flat-document-model.md)、[ADR 0017](0017-connections-first-class.md)、[ADR 0019](0019-move-sessions-and-snapping.md)、[ADR 0020](0020-motion-preference.md)

## 背景

在无限画布上构建可视化工作流 / 创作流时，宿主需要：

1. 将一组节点收编为结构封闭的容器，支持拖动容器联动子节点、拖子节点触边自动撑大容器、区分“解组”与“级联删除”；
2. 为连线增加连接规则校验（防跨容器、防成环、容器本身不可连线）及运行态逐边视觉/流光反馈；
3. 在 500+ 节点下保持高性能命中测试、框选过滤，以及在不写文档的前提下刷新单节点临时运行视图；
4. 原子克隆包含父子归属与内部连线的局部子图。

## 决策

在保持 **扁平文档模型（ADR 0001）与独立视口虚拟化裁剪** 不变的前提下，SDK 下沉以下通用画布原语（不引入任何 AIGC 或 DAG 业务逻辑）：

1. **逻辑父子归属（`parentId`）与扁平渲染**：
   - `BoardNode` 新增可选 `parentId?: string`；`NodeTypeDefinition` 新增可选 `isContainer?: boolean` 与 `containerPadding`。
   - 节点数组保持扁平，禁止自引用与成环；渲染层保持扁平节点与独立视口裁剪，容器通过两段层级排序恒位于连线层（`-1_000_000`）与内容节点之下（`-2_000_000 + depth * 1000 + zIndex`）。
   - `nodes` 提供 `childrenOf`、`descendantsOf`、`ancestorsOf`、`reparent`、`expandContainerToFit`、`isContainer` 与 `remove(id, { cascade })`（默认 `cascade: false` 仅解组保留子节点）。
   - `MoveSession`（`transform.beginMove`）原生联动：选区同时含父子时去重防双倍位移、拖容器联动后代、拖子节点自动排除祖先容器出吸附目标并在同一 `coalesceKey` 事务中撑大父容器，`cancel()` 原子回滚。
2. **连线校验与瞬态逐边视觉**：
   - `BoardConnection` 新增可选 `kind?: string`。
   - `attachConnections` 新增 `canStartConnection`、`canConnect` 与 `defaultKind`，并在 `pasteWithin` 中保留 `kind`。
   - `ConnectionLayer` 新增瞬态 API `setEdgeVisual`、`setEdgeVisuals`、`clearEdgeVisuals`（不写文档、不递增 `revision`），支持 `idle | pending | running | cached | error` 与样式覆盖；`running` 流光仅对视口可见运行边驱动且尊重 `board.motion.reduced()`。
3. **懒空间命中索引与单节点按需刷新**：
   - `BoardCore` 维护懒初始化的网格空间索引（首次调用 `hitTest`/`queryBounds` 时构建，后续事务增量维护，零影响 100k 写路径基准）。
   - `nodes.hitTest` 精确反算旋转矩形并默认优先命中非容器/子节点；`nodes.queryBounds` 支持 `excludeContainers`。
   - `PixiBoard.invalidateNode(nodeId)` 原地刷新单个活跃视图，不触发文档变更或历史记录。
4. **容器感知子图克隆**：
   - `cloneSubgraph(nodeIds, { offset, targetParentId, includeDescendants, copyConnections })` 单事务克隆节点、重映射内部 `parentId` 与内部连线（含 `kind`）。

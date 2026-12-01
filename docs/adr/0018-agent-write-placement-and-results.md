# ADR 0018：Agent 写入的摆放语义与结果契约

- Status: Accepted
- Date: 2026-12-01
- Amends: [ADR 0012](0012-public-capabilities-agent-tools.md) 中 `agent-tools` 的写入契约

## Context

在无界画布插件里实测 `canvas.write`：

- 不给坐标时所有节点都放在 (0,0)，文字节点固定 100×100；Agent 只能自己算坐标、写入、再读回来检查，一件事要多轮调用。
- 读写都看不到连线（见 ADR 0017）。
- 返回整包 `changeSet`（含事务 id、时间戳），对 Agent 是噪音；错误只有一句「Node not found」，不指出是第几项、可用值是什么。
- JSON Schema 的参数没有说明和枚举，宿主只能自己补。

目标是让 Agent **想好之后一次写到位**：一次调用表达「放什么、放在哪、和谁相连」，返回结果直接说明落点和问题，一般不需要读回来检查。

## Decision

### 摆放（core 纯几何模块 + capabilities 同一事务执行）

- core 新增公开的布局模块：节点尺寸估算、`near` 摆放、整组布局（组内有连线时按连线方向分层，来源在左、目标在右；否则一行或网格；挂在已有节点上时竖排）、找空位、重叠检测。UI 的「整理」与 Agent 摆放共用这一套。
- 节点类型可声明 `autoSize`，SDK 内置文字节点按内容估算尺寸（与渲染默认字号一致）；媒体节点没给高度时按素材比例计算。
- capabilities 的 `nodes.create / nodes.update` 接受可选的 `placement`：节点级 `near`，以及「没给坐标的节点自动摆放」开关。摆放与连线在**同一个事务**里完成，原子性不变。默认关闭，现有调用方行为不变。

### agent-tools 契约

- 写入新增：节点 `ref`（批内名字）、`near`；批级 `connections`；删除支持 `connectionIds`、`nodeIds` 可选。agent-tools 默认开启自动摆放。
- 读取新增 `type: "overview"`（全画布节点位置大小、连线、范围、建议落点）；`type: "nodes"` 结果带相关连线。
- 一次调用是一个整体：任何一项失败整批不生效。错误在 `details` 里给出 `path`（如 `nodes[2].type`）和可用值。
- 写入结果改为精简结构：每个节点的最终位置大小（带 `ref`）、新建连线、删除数量、`warnings`（重叠等）。**不再返回 `changeSet`**。
- Schema 的每个参数都带说明；节点类型枚举由注册表生成（`createCanvasSchemas({ nodeTypes })`），静态导出的 Schema 仍保留以兼容。

### 版本

按 ADR 0012，Schema 与结果结构的变更对下游 Agent 是破坏性的：去掉 `changeSet`、默认开启自动摆放会改变现有调用方看到的结果。当前处于 `0.1.0-alpha` 预发布阶段，作为预发布的破坏性变更在 changeset 中注明。

## Consequences

- 收益：Agent 一次调用完成「建节点 + 摆放 + 连线」，结果自带落点和问题，减少读回检查。
- 代价：agent-tools 依赖 core 的布局模块，布局算法的调整会改变 Agent 写入的落点，需要用契约测试固定关键行为（来源在左、不重叠、竖排分支）。
- 带动画的事务（节点位置补间）不在本 ADR 范围，见 `docs/12-risks-open-decisions.md`。

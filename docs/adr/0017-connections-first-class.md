# ADR 0017：连线成为 core 的一等数据

- Status: Accepted
- Date: 2026-12-01

## Context

连线（节点之间的有向关系）最早由浏览器层 `attachConnections` 约定，存在文档的 `metadata.connections` 里（`{ id, source, target }` 数组）。core 只在删节点时顺带清理它，此外不认识连线：

- 不校验端点是否存在、是否自连、是否重复；
- `capabilities` 和 `agent-tools` 读写不到连线，Agent 看不见关系，也表达不了关系；
- 宿主（如无界画布插件）只能自己读写这份元数据，绕过了「单一写入通道」（ADR 0004）。

Agent 优先的画布需要关系是可读、可写、可校验的一等数据。

## Decision

- **存储不变**：仍是 `metadata.connections`，元素为 `{ id, source, target }`。不改文档格式，现有画布无需迁移（与 ADR 0011「只支持新格式」不冲突：这份元数据本来就在新格式里）。
- **core 新增 `BoardCore.connections` 控制器**：`list / get / create / remove / incoming / outgoing`。
  - `create` 校验两端节点存在、不能自连；同向重复连线返回已有的那条，不再新建。
  - 所有写入走 `patchMetadata`，因此天然进入事务、撤销历史和 change 事件。
  - 删节点级联删除其连线（沿用现有行为）。
  - 读取时忽略不合法的元素（字段缺失、端点不存在），不抛错。
- **capabilities 新增 `connections` 能力**：`read / create / delete`，与节点写入一样带 origin、可取消、错误映射为 `CapabilityError`。`nodes.create / nodes.update` 接受同一事务里的 `connections`。
- **浏览器 `attachConnections` 改为调用 core 的控制器**，不再自己拼元数据。
- 扁平文档模型（ADR 0001）不变：连线是和节点并列的扁平记录，不引入层级。

## Consequences

- 收益：Agent、插件、UI 经同一个受控入口读写关系；端点校验和去重只有一处实现。
- 代价：`metadata.connections` 这个键从约定变成 SDK 保留键，宿主不应再写入其他结构到这个键。
- 未来如需把连线移到文档顶层字段（例如需要连线自身的属性、样式），需要新 ADR 和格式版本升级，见 `docs/12-risks-open-decisions.md`。

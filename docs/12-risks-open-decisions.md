# 风险与已决事项

## 风险登记

| 风险 | 概率 | 影响 | 预防措施 | 触发信号 | 降级方案 |
|---|---:|---:|---|---|---|
| Public Node API 过早冻结 | 中 | 高 | alpha 先内部使用；API report | NodeHandle 不断增加 escape hatch | 缩小 stable API，其余 experimental |
| 内置媒体行为接入回归 | 中 | 高 | parity 清单、新格式 fixture、分阶段 desktop 接入 | preview/playback/import 行为不同 | 暂保留旧应用路径，不把其数据接入 SDK |
| Web 资产持久化复杂度超期 | 高 | 高 | IndexedDB+OPFS 分层、fallback、quota/GC 测试 | quota/Blob 恢复策略反复变化 | 降级到 IndexedDB Blob 或 remote adapter |
| 自定义 renderer 破坏性能 | 高 | 中高 | renderer context、diagnostics、资源 lease | active view/texture 不回落 | 标记 unsafe renderer，提供禁用/隔离策略 |
| 多实例输入串台 | 中 | 高 | focus scope 和 E2E | 两个实例同时响应快捷键 | 默认仅 focused board 开启 keyboard/clipboard |
| Plugin API 与 SDK API 重复 | 中 | 中高 | capabilities 为唯一新插件边界 | 两套 DTO/写入语义开始漂移 | 只保留新插件 API，废弃旧插件 |
| Persistence 与内存 commit 不一致 | 中 | 高 | dirty/error/flush 状态机 | 保存失败后 UI 仍显示 saved | 明确 dirty 状态，切换/退出前强制处理 |
| 未注册 node type 数据丢失 | 低 | 极高 | raw JSON 保留和 placeholder | load 后 unknown node 数量减少 | 阻断保存并保留原文件 |
| 包数量过多 | 中 | 中 | 先三个物理包，稳定后再拆 | 跨包改动和版本升级成本增加 | 合并内部 capabilities/adapters 到主包 |
| 性能营销缺乏证据 | 中 | 高 | 固定 benchmark 与 Konva 对照 | 只能展示 FPS 截图 | 只宣传架构特性，不发布比较结论 |
| TS/Rust schema 漂移 | 中 | 高 | TS canonical schema、fixture shared | 同一项目两端解释不同 | Rust 只负责 IO，schema 解析收口 TS |
| 长任务取消后迟到写入 | 中 | 高 | AbortSignal/generation token | 切换项目后旧任务写入新实例 | runtime instance ID 校验并拒绝提交 |
| 无障碍树"可用性"无法自动验证 | 高 | 中高 | axe-core 查静态违规；NVDA/JAWS/VoiceOver 人工过一遍并记录版本 | 静态检查全绿但真人无法完成导航任务 | 不宣称合规，只声明"提供无障碍树"，在 README 标注已验证的 AT 组合 |
| 演示站与 DSH 宿主的节点提示词默认值漂移 | 中 | 中 | 2026-11-26 演示站已精简节点消息（`nodeGuidance` 缩短、JSON 不缩进且省略空值与默认值、默认不附带位置尺寸和资源引用）；宿主侧待同步 | 同一节点在两端生成的消息内容或长度明显不同；导出的提示词备份导入另一端后效果不同 | 宿主未同步前，两端各自保持自洽；导入备份时节点说明与格式仍以本端默认值为准 |

## 待定事项

| 事项 | 现状 | 需要决定 | 触发条件 |
|---|---|---|---|
| 带动画的事务（节点位置补间） | 未实现。宿主可逐帧写不进历史的事务再一次性提交最终位置（无界画布插件的做法），代价是每帧写文档、触发同步；减少动画时应直接到位（见 ADR 0020 `board.motion`） | 中间帧是否只进渲染层（「显示几何」），覆盖层（选中框、标签、连线）改读显示几何而不是文档几何 | 有第二个宿主需要节点动画，或逐帧写文档出现性能问题 |
| 连线移到文档顶层字段 | 存在 `metadata.connections`（ADR 0017） | 连线需要自身属性（样式、标签、类型）时，是否升级文档格式把连线移出 metadata | 出现连线属性需求 |
| 交互套件（指针手势） | 拖动已有会话（ADR 0019），但命中、框选、平移、空格拖动、滚轮缩放（触控板 / 鼠标习惯）仍由每个宿主自己写 | 是否提供 `attachPointerInteractions(board, { surface, wheel })` 一类的完整交互套件，以及修饰键约定（多选、临时关闭吸附、比例开关）如何统一 | 第二个宿主重写同一套指针循环，或修饰键约定在宿主之间出现冲突 |
| 等间距与间距标注 | 吸附只对齐边与中线（ADR 0019） | 是否在 core 吸附模块里加入等间距检测与间距数值，参考线层是否画标注 | 用户反馈需要等距排列 |
| 文字默认字号 | 渲染沿用 Pixi 默认 26px，SDK 已把它固化为文字节点的显式默认值 | 是否改成更常见的 14–16px；会改变现有画布里未指定字号的文字外观 | 宿主反馈默认文字过大 |

## 已确定默认决策

- 文档保持扁平，不做通用场景树。
- 文档是事实，Pixi Scene 是缓存。
- 内置节点和用户节点走同一 registry。
- 对普通用户只有一个主包 `pixiboardjs`。
- Plugin、Agent 和 UI 经 BoardCapabilities 写入。
- MCP 是 transport，不属于 core。
- Desktop/Web 共用 renderer；真正原生 renderer 不在 v1。
- 现有 desktop 采用渐进迁移，不做大爆炸重写。
- PixiBoardJS 只支持自身新 `BoardDocument` 格式；旧数据由旧应用管理，SDK 明确拒绝旧格式且不实现 legacy adapter。

## 已冻结实现决策

### Document 结构

- `nodes` 序列化使用数组，运行时使用 Map/index。
- 节点使用可选命名 `assetRefs`；输入必须直接符合该结构，不转换旧 `assetId`。
- zIndex 允许重复，以序列化数组顺序稳定决胜；reorder API 负责规范化。
- selection 不进入 BoardDocument，只属于 session state。

### Core History

- History 使用可序列化 forward/inverse patches，不保存任意闭包 command。
- drag/resize 手势按帧提交正式 transaction，靠 `coalesceKey` 在 history 合并为单个 undo step；不引入 `interaction:preview` 这类脱离 document 的临时几何通道（见 ADR 0006）。

### Renderer

- v1 正式支持 WebGL；WebGPU 在 1.0 后作为 experimental backend。
- 主包锁定单一 PixiJS 版本，普通用户不需要额外安装 renderer/Pixi。
- 不公开全局 Stage/Application escape hatch，只开放 custom node renderer context 和只读 diagnostics。
- Renderer 内不设 overlay container；selection 轮廓、标签、handle 和无障碍树全部走 DOM overlay 层。因此 `capture()` 的输出只包含内容，不包含这些 chrome。

### DOM Overlay 与无障碍

- Overlay 与无障碍树都是文档的派生视图，不进 `BoardDocument`，可随时销毁重建。
- 视觉 overlay 按**视口**虚拟化；无障碍树按**焦点**虚拟化。两套窗口不合并——屏幕阅读器用户没有视口，按视口裁剪会让文档其余部分对他们不可达。
- 无障碍树用 `aria-setsize` / `aria-posinset` 表达完整文档规模，DOM 内只保留焦点邻域的滑动窗口。
- 节点的无障碍标签由 `NodeTypeDefinition.getAccessibleLabel()` 提供，与 `getBounds()` 同属"节点类型自己描述自己"；未实现时回退 `name ?? type`。
- 拖拽过程中不向辅助技术播报中间状态，只在 commit 后播报一次结果。

### Browser Storage

- IndexedDB 存 document、metadata、索引；OPFS 存原始媒体和 derivatives，缺失时回退 IndexedDB Blob。
- 导入资产默认复制进入管理存储；大文件外部引用作为 experimental。
- Asset GC roots 包括 document、history、jobs 和 leases；默认 quarantine 24 小时。
- Remote URL 默认缓存 metadata/preview，原始离线缓存需显式开启。

### Plugin

- 现有官方/内部插件不做迁移，随旧应用插件体系直接废弃。
- SDK 只定义面向未来新插件的 Plugin API v3，不提供 v2 兼容 adapter。
- v1 交付面向新插件的 Desktop zip loader；Web ESM loader 后续交付。
- 自定义 Pixi node renderer 需要显式 `renderer:trusted` 权限。

### Public Release

- 只公开 `pixiboardjs`；core、capabilities、agent-tools、plugin 以子路径提供，旧包名发布一版转发后弃用（[ADR 0016](adr/0016-single-public-package-subpaths.md)）。
- 插件契约版本以 `PLUGIN_API_VERSION` 表达，随主包发布。
- v1 只提供 Vanilla 示例，React/Vue wrappers 后续交付。
- 2026-08-07 registry 查询显示 `pixiboardjs` 未被占用；实际发布预留版本后才算锁定。

## 决策流程

- 改变已接受架构原则必须新增 ADR。
- API 小节的实现细节可以在 milestone 内确认并更新对应规范文档。
- 性能阈值只能根据固定 benchmark 基线调整，并记录环境和理由。
- 如果决定扩大到场景树、协作或原生 renderer，应视为新产品阶段，不插入当前 v1 路线。

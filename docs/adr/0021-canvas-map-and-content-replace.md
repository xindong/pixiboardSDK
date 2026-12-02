# ADR 0021：Agent 上下文与内容修改的通用能力

- Status: Accepted
- Date: 2026-12-02
- Amends: [ADR 0018](0018-agent-write-placement-and-results.md)（`agent-tools` 读写契约）
- Relates: 无界画布插件 ADR 0019（第一个接入方）

## Context

目标是让 Agent 少读少写：一开始就了解画布，改动一次写到位。宿主有三种把画布交给 Agent 的时机：

1. 用户从画布发消息；
2. 用户在普通对话里提到画布；
3. Agent 自己读画布。

前两种需要宿主在消息里附一份画布资料，第三种需要更省 token 的读取。现状的缺口：

- `overview` 是 JSON，每个节点一个对象，节点多时开销大，没有分组；不能按节点周边或区域读取。
- 没有通用的「把画布整理成一段给 Agent 的资料」的函数。测试页的 `buildNodeAgentPrompt` 直接输出 JSON 快照，没有预算控制，也依赖浏览器端 `PixiBoard`，宿主后台用不了。
- 改长文本必须整篇重写。SDK 也不知道某种节点的文字存在哪里：`text` 节点在 `props.text`，Markdown、HTML 等由宿主注册的类型在原件里。
- 带 `source` 更新节点时可以替换内容（`importedUpdatePatch`），但节点框保持原样，换成比例不同的素材会留白；换进类型不符的素材时没有定义行为。
- 宿主支持哪些导入来源、`path` 指什么，Schema 里写死了（「Absolute host-local path」）。宿主只能在生成 Schema 后再手工删改。

本 ADR 的所有能力都与具体宿主无关：只依赖文档快照、连线和可选的宿主服务；宿主特有的信息（本机路径、附图说明、规则、偏好）通过回调和段落参数传入。

## Decision

### 1. 节点类型声明文字和素材的位置（core）

`NodeTypeDefinition` 新增两个可选字段：

```ts
textContent?: { source: "prop"; key: string } | { source: "asset"; role?: "primary" };
assetKinds?: readonly string[];
```

- `textContent`：这种节点可编辑的文字在哪里。SDK 没有内置 `text` 节点定义，`resolveTextContent(type, definition)` 对未声明的 `"text"` 类型沿用 `props.text` 的既有约定，其他未声明类型没有文字。
- `assetKinds`：这种节点接受的素材类型。

两者都可选，未声明时行为不变。下面的简表摘要、资料全文、`edits` 和类型校验都只依赖这两个声明，不写死节点类型名。agent-tools 只拿得到 `BoardCapabilities`，所以 capabilities 新增只读的 `nodeTypes.list()` / `nodeTypes.describe(type)`，宿主不用额外传。

### 2. 读取文本简表：`type: "map"`（agent-tools）

```ts
{ type: "map"; focus?: string[]; area?: { x; y; width; height }; budget?: number }
→ { type: "map", revision, map: string, complete: boolean }
```

- **格式**：每个节点一行：`id｜类型｜名称或文字前 24 字｜x,y 宽×高`。之后是：
  - 按连线连通分量分的组（「组 1：a、b、c」，孤立节点不列）；
  - 连线（`a→b`）；
  - 按类型计数、范围、建议落点。
- **范围**：
  - 都不传时为全画布；
  - `focus`：这些节点、直接相连的节点，以及离它们最近的节点；
  - `area`：落在矩形内的节点。
- **预算**：`budget` 是字符上限，默认 16000。超出时按优先级收缩，`complete: false`，并在文本末尾说明怎么继续读（`focus` / `area` / `nodes`）。
- **导出的纯函数**：`selectMapNodes`、`formatCanvasMap`，供宿主组装消息时复用，保证消息里的格式与工具读出来的一致。
- **语言**：标签文字内置 `en`、`zh-CN`，通过 `locale` 选择（工具用 `createPixiBoardAgentTools` 的 `locale` 选项），默认 `en`。英文行用 ` | ` 分隔，中文用 `｜`。
- **连线含义**：SDK 只写「from → to」，不规定连线的业务含义；含义由宿主在自己的规则里说明。
- **`overview`**：保留，结构不变；Schema 说明推荐优先用 `map`。

### 3. 组装画布资料：`buildCanvasContext`（agent-tools，纯函数）

```ts
buildCanvasContext({
  revision, nodes, connections, selection?, viewport?, budget?, textBudget?, mapThreshold?, locale?,
  textContent?(type): NodeTextContent | undefined, // 默认只认 "text" 约定；宿主传 capabilities.nodeTypes.describe
  readText?(node): string | undefined,   // 宿主提供原件文字（同步，宿主预先取好）
  annotate?(node): string[],             // 宿主给选中节点追加的行（本机路径、附图说明……）
  sections?: Array<{ title: string; text: string; placement?: "start" | "end" }>, // 宿主段落（规则、偏好……）
}) → { text: string; complete: boolean; truncated: string[]; listedIds: string[] }
```

- **输出顺序**：头部（画布、版本、计数、范围、建议落点，并说明这是快照、写入基于最新状态）→ `start` 段落 → 选中节点详情（位置大小、`annotate` 行、按 `textContent` 取到的全文）→ 其他节点的简表（节点数 ≤ `mapThreshold`（默认 80）时全量，否则以选中节点为 `focus`、再补视野内和最近的节点）→ `end` 段落。
- **预算**：默认 32000。宿主段落最先保证；选中节点的全文合计默认 12000，短的先拿够，长的均分剩余，超出时截断并注明；剩余给简表。
- **文字是数据**：节点里的文字原样作为数据放进资料。
- **调用方**：宿主可以用它组装消息附带的资料，也可以用在每轮对话前附加的资料里。测试页（`apps/site`）的节点消息仍走它自己的旧工具协议和可配置的 JSON 上下文，不在本次改动范围；通用性由 agent-tools 中不依赖宿主的单元测试保证。

### 4. 替换节点内容（capabilities）

节点分为**节点壳**（id、位置、名称、连线、用户设的属性）和**内容**（`textContent` 指向的文字，或 `assetRefs.primary` 引用的原件）。替换内容只换后者，沿用现有的 `update` + `source` / `content`。补充以下规则：

- **尺寸**：未给尺寸时，保持左上角和宽度，高度按新素材比例计算；只给一边时另一边按比例计算（与新建一致）。按内容估算尺寸（`autoSize`）的类型规则不变。
- **类型校验**：节点类型声明了 `assetKinds` 时，新素材类型必须在列表内，否则整批不生效，错误给出 `details.path`、节点类型和素材类型。
- **结果**：capabilities 的写入结果给出 `replaced: [{ nodeId, from?, to }]`（素材 id），agent-tools 转为 `replaced: [{ id, from?, to }]`。旧素材怎么保留由宿主决定。不记录节点级历史版本，恢复靠撤销。
- 类型校验同样适用于新建时直接带 `asset` 或 `source` 的节点。

**使用边界**（写进 Schema 说明）：

- 修改图片、视频、3D 等素材时，**新建变体节点并从原节点连线**，不替换原节点。
- 替换内容只用于三种情况：
  - 文字修订；
  - 以后的占位生成节点（先建占位，生成完成后替换内容；占位节点本身不在本 ADR 范围）；
  - 用户明确要求更新同一个文件。

### 5. 文字局部修改：`edits`（agent-tools + capabilities 服务）

```ts
{ type: "update", nodes: [{ id, edits: [{ old: string; new: string; replaceAll?: boolean }] }] }
```

- **规则**：与常见文件编辑工具一致，按顺序应用；`old` 必须恰好出现一次（`replaceAll` 时至少一次）。找不到或不唯一时整批不生效，错误给出 `details.path`（如 `nodes[0].edits[1].old`）、出现次数和最接近处的上下文片段。
- **互斥**：`edits` 与 `content`、`source` 不能同时传。
- **按 `textContent` 处理**：
  - `prop`：直接在属性上应用；
  - `asset`：通过新增的可选宿主服务 `readText(assetId, options) => Promise<string>`（`BoardCapabilityServices`，对外为 `capabilities.assets.readText`）取得当前文本，应用后按第 4 节以文本内容替换。宿主没有提供时返回 `CAPABILITY_UNAVAILABLE`，并提示用 `content` 整篇替换。
- **适用范围**：没有声明 `textContent` 的节点传 `edits` 返回 `INVALID_INPUT`。
- **原地修订的边界**：适合「改这段」「修错字」；用户要「另写一版」时新建节点并连线（写进 Schema 说明）。

### 6. Schema 由宿主声明能力（agent-tools）

`createCanvasSchemas` 新增选项，宿主不必再生成后手工删改：

```ts
createCanvasSchemas({
  nodeTypes,
  reads?: Array<"overview" | "map" | "nodes" | "assets" | "preview">,
  sources?: { content?: boolean; url?: boolean | { description?: string }; file?: boolean | { description?: string } },
})
```

- `sources.file: false` 时不出现 `source.type:"file"`、节点层 `path` 和 `rootPath`；`url`、`content` 同理。
- 宿主用 `description` 写明 `path` / `url` 的含义，例如「相对于任务工作目录的路径」。
- `reads` 省略某类读取（例如没有画面服务的宿主去掉 `preview`）。
- `createPixiBoardAgentTools` 接受同样的 `reads`、`sources`：生成的 Schema 与之一致，未声明的读取类型和来源在运行时也会被拒绝，错误给出 `details.available`。
- 不传新选项时，来源和读取类型与现在相同，另含本次新增的 `map` 读取和 `edits` 字段。

### 版本

除第 4 节的尺寸规则外都是新增能力。尺寸规则会改变替换内容后的结果，作为预发布行为变更写入 changeset。功能、changeset 和版本号放在同一个 PR 里发布 `0.1.0-alpha.11`。

## Consequences

- **收益**：
  - 任何宿主都能用同一套函数给 Agent 准备画布资料，`map` 读取与资料格式一致；
  - 普通对话进来的 Agent 读一次 `map` 就能掌握全局；
  - 改长文本只传改动片段；
  - 替换内容的尺寸和类型行为可预期；
  - 宿主不再手工改 Schema。
- **代价**：
  - `map` 和 `buildCanvasContext` 的文本格式成为契约，要用契约测试固定行格式、预算收缩顺序和 `complete` 标记；
  - `asset` 类文字的 `edits` 依赖宿主实现 `readText`；
  - 节点类型多了两个可选声明，宿主要为自己的类型补上才能用到 `edits` 和类型校验。

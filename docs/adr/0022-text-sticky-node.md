# ADR 0022：纯文字与便签节点（Pixi 原生渲染、自动适配字号与原位编辑）

- Status: Accepted
- Date: 2026-12-04
- Relates: [ADR 0013](0013-in-place-node-conversion.md)（原地内容转换）、[ADR 0018](0018-agent-write-placement-and-results.md)（文本自动尺寸与布局）、[ADR 0021](0021-canvas-map-and-content-replace.md)（`textContent` 声明与局部文本替换）

## Context

文档类节点（如 Markdown、PDF）按纸张或固定宽版面光栅化，适合承载长文和结构化资产；但当画布上只需要放一句结论、分组标题、Prompt 或短批注时，固定纸张比例会导致文字占比过小、缩远后看不清，且无法双击随手改字。

早期的内置 `text` 节点直接把文本交给固定分辨率的 `PIXI.Text`，存在以下显示与交互缺陷：

1. **缩放发虚**：`PIXI.Text` 分辨率不随相机缩放升级，且默认 LOD 最高档位止步于 `1x`，放大后字形模糊。
2. **载体缺失**：裸字飘在画布上，空白区难点击命中，在复杂素材旁边可读性弱。
3. **中英混排断行与尺寸脱节**：`PIXI.Text` 的 `wordWrap`/`breakWords` 在中文按字断行与英文按词断行间无法兼得，且与 `estimateTextSize` 计算的高度不一致，导致文字溢出选框或底部留白过大。
4. **Resize 语义单一**：`ResizePolicy` 未收到拖拽手柄方向，无法区分“拖左右边改宽重排”与“拖四角等比缩放”。
5. **编辑态跳动**：双击切入 DOM `<textarea>` 时，字体、行高（小数倍率在 Canvas 与 CSS 间基线不同）、内边距与底层文字对不齐，且底层文字会产生虚影。

## Decision

保留扁平文档模型与 `type: "text"` 标识，以 **PixiJS v8 原生场景树渲染为主、仅编辑态挂载透明对齐 `<textarea>`** 的方式重新设计纯文字与便签节点，分层落在 `@pixi-board/core`、`@pixi-board/renderer-pixi` 与 `pixiboardjs`：

### 1. 便签优先的双形态数据模型（`@pixi-board/core`）

- `TextNodeProps` 定义：
  - `text: string`：纯文本内容。
  - `variant?: "note" | "plain"`：`"note"` 为便签卡片风格（带柔和底色、圆角、细描边与舒适内边距），`"plain"` 为无底板自由文字/标题。
  - `tone?: "yellow" | "blue" | "green" | "pink" | "purple" | "neutral"`：语义色板，不写死 hex，由主题解析器随明暗主题映射。
  - `align?: "left" | "center" | "right"`：水平对齐，默认 `"left"`。
  - `autoFit?: boolean`：自动适配字号开关；便签模式在未显式指定 `style.fontSize` 时默认开启。
  - `style?: TextNodeStyle`：可选样式覆写（`fontSize`、`lineHeight`、`fontWeight`、`fontStyle`、`fontFamily`、`fill`、`backgroundColor`、`borderColor`、`borderRadius`、`padding`）。
- 提供 `createTextNodeDefinition(options?)` 作为 SDK 标准 `NodeTypeDefinition<TextNodeProps>`：
  - 默认 `variant: "note"`、`tone: "yellow"`、`autoFit: true`、`align: "left"`；
  - 声明 `textContent: { source: "prop", key: "text" }`，直接接入 ADR 0021 的画布简表与局部文本替换；
  - 提供 `autoSize`（短文本默认给出紧凑易读的便签尺寸 `260×220` 起步，超长内容向下自然撑高）。
- **向后兼容**：历史文档里仅含 `{ text, style }` 且未声明 `variant`、`tone`、`autoFit` 的旧 `text` 节点，在渲染器侧仍按无底板 `"plain"` 解析并尊重其显式 `style.fontSize`，不破坏旧画布与既有测试。

### 2. 统一中英混排断行与自动适配字号（`@pixi-board/core`）

- 新增纯函数排版与度量模块 `wrapTextLines` / `layoutTextNode`：
  - **断行规则**：CJK 字符按单字可断，ASCII/拉丁词优先按空白边界断行，仅单个词超过行宽时按字符强断；浏览器端使用离屏 Canvas2D `measureText` 精确测量，无 DOM 环境（Node/Agent）回退到启发式字符宽。
  - **自动适配字号（Auto-fit）**：便签模式开启 `autoFit` 且未锁定 `style.fontSize` 时，从预设阶梯 `[44, 36, 28, 22, 18]` 从大到小尝试，选取能在当前便签内框中完整容纳全部文本的最大字号；如果最小可读字号（`18px`）下内容仍超出当前高度，则**不再继续缩小字号**，而是以 `18px` 自动撑高便签内容高度，确保缩远依然清晰可读。
  - **整数像素行高**：排版结果统一输出整数 `lineHeightPx = Math.round(fontSize * lineHeight)`，供 Pixi 渲染器与编辑态 `<textarea>` 共用。

### 3. Resize 手柄语义分离（`@pixi-board/core`）

- 为 `ResizeInput` 增补可选字段 `handle?: ResizeHandle`（完全向后兼容），在 `resolveResizeSize` 中透传给 `policy.resize`。
- `createTextNodeDefinition()` 的 `resize` 策略按手柄区分：
  - **左右边（`e` / `w`）**：修改宽度并按新宽重新排版；开启 `autoFit` 时字号随新宽高自适应，内容超过高度时自动撑高。
  - **上下边（`n` / `s`）**：调整便签高度（不小于最小内容高度），`autoFit` 下字号随新高度自适应。
  - **四个角（`nw` / `ne` / `sw` / `se`）**：等比调整节点尺寸；若锁定了显式 `style.fontSize`，按比例同步缩放字号（限制在 `12–160px`）；若开启 `autoFit`，则保持 `autoFit` 由新尺寸自动升降字号阶梯。

### 4. PixiJS v8 原生渲染与分档动态分辨率（`@pixi-board/renderer-pixi`）

- 内置 `text` 渲染器使用原生 Pixi 三层结构：
  - `bg`（`Graphics`）：便签模式绘制柔和底色、圆角矩形、细描边与轻微底边层次；无底模式绘制 `alpha = 0` 命中矩形，保证文字缝隙也可稳定点击。
  - `text`（`PIXI.Text`）：直接使用 `layoutTextNode` 产出的显式 `\n` 换行文本与整数 `lineHeight`；
  - `skeleton`（`Graphics`）：极远景降级骨架线条。
- **动态分辨率 LOD**：
  - 保留通用媒体 LOD 默认阈值 `[0.25, 0.5, 1]` 不变，为内置 `text` 视图维护独立的缩放分档 `[0.2, 0.5, 1, 2, 4]`，跨档位时仅定向刷新活动中的文字视图，不扰动媒体节点。
  - 跨 LOD 档位时按 `dpr * scale` 量化到离散倍率（`1 / 2 / 3 / 4`），并受单边最大纹理尺寸 `2048px` 限制，避免爆显存；缩放过程中不每帧重栅格。
- **极远景降级**：当便签模式屏幕等效字号 `fontSize * scale < 5px` 时，隐藏 `PIXI.Text` 并显示柔和语义色骨架条，减少微缩文字噪点；超大号标题只要屏幕等效字号 `>= 5px` 依然直接展示文字。
- **主题解析与编辑态协调**：
  - `PixiBoardRendererOptions` 增加可选 `textTheme` 解析函数与 `editingTextNodeId` 控制（通过渲染器实例方法 `setEditingTextNode(nodeId)` 隐藏对应节点的 `PIXI.Text` 文本层，同时保留便签底板不动），彻底消除编辑虚影。
  - `PixiViewFactory` 增补可选 `createGraphics?()`，缺省或测试桩下回退到 `createRect`。

### 5. 开箱即用的原位编辑控制器（`pixiboardjs/browser`）

- 新增 `attachTextEditor(board, options)`：
  - 挂载背景完全透明、无边框的 `<textarea>`，使用与 Pixi 渲染器同源的 `layoutTextNode` 计算字号、整数像素 `lineHeight`、内边距与对齐；
  - 通过 CSS `transform: translate3d(x, y, 0) rotate(rad) scale(scale)` 按世界坐标 1:1 投射，旋转或缩放画布时同步贴合；
  - 正确处理中文 IME 组合输入（`compositionstart`/`compositionend`）、`Escape` 取消、`Cmd/Ctrl+Enter` 或失焦提交、输入时实时按自动字号与内容高度同步卡片尺寸，最终合并为单次撤销事务。

### 6. 与 Markdown 文档节点的分工

- `text` 节点专注画布空间内的短文本、便签、标题与评注（建议 500 字以内）；长文、报告、代码及带表格/多图的结构化资产继续使用 `markdown` 节点。
- 宿主可结合 ADR 0013 提供「便签 ↔ Markdown 文档」原地转换，既保证短文字一目了然、随手可改，又不牺牲长内容的可导出性。

## Consequences

- **收益**：
  - 全部显示与层级、旋转、`board.capture()` 导出保持在 Pixi 原生场景树内，不引入常驻 DOM Overlay 的遮挡穿插和截图丢失问题；
  - 短文字在便签风格与自动字号下，即便缩远也能一眼看清，编辑与展示像素级一致；
  - 宿主接入成本大幅降低：直接复用 `createTextNodeDefinition()` 与 `attachTextEditor()` 即可获得完整便签/纯文字能力。
- **代价**：
  - `ResizeInput`、`PixiViewFactory`、`PixiBoardRendererOptions` 和 `pixiboardjs/browser` 增补新导出与可选字段，均为向后兼容增量，需同步刷新 API Extractor 报告与检查打包体积预算；
  - 常态展示不提供鼠标直接划选局部字符，需双击进入编辑态或整卡复制。

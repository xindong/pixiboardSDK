# ADR 0020：动画策略

- Status: Accepted
- Date: 2026-12-01
- Relates: [ADR 0018](0018-agent-write-placement-and-results.md)（连线蔓延、离场副本、视角动画）

## Context

SDK 的三类动画（覆盖层离场副本、连线蔓延与回缩、`viewport.animateTo`）各自查询系统的 `prefers-reduced-motion`。宿主想提供「动画：跟随系统 / 完整 / 减少」的设置时，没有办法覆盖：无界画布插件只能在页面里替换这条媒体查询的结果，属于临时绕路。

## Decision

- `createPixiBoard({ motion })` 与 `board.motion`：偏好为 `"system"`（默认，跟随系统）、`"full"`、`"reduce"`；`board.motion.set()` 随时修改，`board.motion.reduced()` 返回当前是否减少动画，`board.motion.onChange()` 在实际结果变化时通知（包括「跟随系统」下系统设置变化）。
- SDK 内部所有动画只看 `board.motion.reduced()`，不再直接查询媒体查询。减少动画时：离场副本不留、连线直接出现或消失、视角直接到位。
- 宿主自己的 CSS / JS 动画可以订阅 `board.motion.onChange()` 保持一致，SDK 不替宿主改样式。

## Consequences

- 收益：宿主设置与 SDK 动画一致，不再需要替换浏览器 API。
- 代价：公共 API 新增 `motion`；默认值与此前行为相同（跟随系统），现有宿主不受影响。

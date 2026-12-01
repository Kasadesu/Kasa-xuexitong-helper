# fix: 修复智慧树切集死循环、拟真点击静默失效与弹题不关闭

## 概要

修复知到智慧树刷课时的一系列问题，核心是三个独立缺陷叠加导致的
「切集失败 → 反复重试 → 被踢回首页 → 丢进度」死循环。

改动限于本地自动化层，不改动任何平台接口、不涉及风控绕过，
所有判定仍以页面真实状态为准。

## 修复的缺陷

### 1. 拟真点击链路静默失效（最关键的隐性 bug）

`MouseEvent` 的 `view` 字段用的是裸 `window`：

```ts
view: typeof window !== 'undefined' ? window : null
```

油猴在有 `@grant` 时会启用沙箱，沙箱里的 `window` 是代理对象而非
真正的 `Window` 实例。传给构造器会抛：

```
TypeError: Failed to construct 'MouseEvent': member view is not of type Window.
```

该异常被 `dispatchMouse` 的 try/catch 吞掉并返回 false，
导致 `dispatchedCount === 0`，整条事件链一个事件都没发出去，
最终静默降级为 `fallback-nodom`。

**表现**：日志里 `方式=human` 与 `判定=拟真链路` 同时出现，
但点击毫无效果——两处判据自相矛盾，极难定位。

**修复**：`view` 改为取元素所属的真实 Window（与构造器来源一致）。

### 2. 兜底标题污染完成记录

`recordSessionCompletedLesson` 的排除条件：

```ts
if ((clean && clean !== '智慧树视频课程') || key) {
```

`getLessonCompareKey('智慧树视频课程')` 返回非空字符串，`|| key` 恒真，
**排除条件从未生效**。兜底标题被写入「已完成」集合后，
会让完成判定泛化到整门课，并污染可点击候选的过滤。

**修复**：前置 `isFallbackLessonTitle()` 排除，兜底文案提为常量复用。

### 3. 切集死循环

`isCurrentVideoFinished()` 原先只要当前 active 项带 ✓ 就返回 true，
不看视频实际状态。切集后左侧高亮更新滞后于播放器加载，
active 仍指向已完成的上一节（带 ✓），判定恒为 true，
于是每次重新初始化后 2 秒就报「已学完」，形成无限切集。

**修复**：

- 以 `video.ended` / `currentTime >= duration - 1` 作为权威判据；
- 目录标记降级为代理信号，在「进度未知或 <80%」时不予采信；
- 增加 90s 宽限，避免视频卡在 0 时永久压制而漏判真完播；
- 切集后主动重绑播放器节点（平台常复用 `<video>` 仅换 src）。

### 4. 弹题提交后不关闭

选项已选中、日志显示「已点击【提交作答】」，但弹窗不关，
最终触发「未能自动关闭」熔断。

**修复**：新增 `clickWithVerify()` 分级点击，以「弹窗是否真的消失」
作为生效判据，未生效则原生 click 兜底。

### 5. 反复重试加剧风控

失败后无限重试，形成异常操作节奏，被平台延迟数秒踢回首页。

**修复**：同一小节仅自动尝试一次，连续失败 2 次即自动停课，
用户点【开始刷课】时清除自停状态。

## 新增能力

- **拟真点击层**（`src/core/human-input.ts`）：补齐
  `pointerover → pointerenter → mouseover → mousemove → pointerdown →
  mousedown → pointerup → mouseup → click` 完整事件链，
  使用元素真实矩形内的随机落点，替代原生 `el.click()` 的单事件、(0,0) 坐标。
- **节奏预算**（`src/core/pacing.ts`）：动作间最短间隔 +
  对数正态采样 + 连续动作长停顿。
- **诊断日志**：`[切集诊断]` `[目标诊断]` `[环境诊断]` `[完成判定]`
  `[点击取证]` `[点击回退]`，可在面板直接定位问题环节。

## 关于 isTrusted

`event.isTrusted` 由浏览器内核写入，网页 JS **无法伪造**，
本 PR 不试图伪造它。拟真事件链改善的是 `isTrusted` 之外的
行为指纹（事件链完整性、坐标、按压时长、操作节奏）。

实测表明：在当前场景下，平台并未因 `isTrusted=false` 拒绝点击，
切集可正常完成。

## 测试

- 现有测试全量通过：**163/163**
- 新增验证（临时脚本，未入库）：
  - 沙箱环境（`MouseEvent` 校验 view 必须为真 Window）下，
    修复前派发 0 事件、降级 1 次；修复后派发 9 事件、降级 0 次
  - 兜底标题不再进入完成记录
  - `clickWithVerify` 三种场景（组件响应 / 忽略合成事件 / 完全无响应）判定正确
- 每个提交单独 checkout 后 `tsc --noEmit` 均通过，无坏版本

## 兼容性

- 非真实浏览器环境（单测 mock）自动降级为原生 `el.click()`，
  行为与改动前完全一致
- 单测的点击次数与时序属断言契约，分级校验与额外延时仅在真实浏览器启用

## 备注

产物 `Kasa-xuexitong-helper.user.js` 与 `chrome-extension/content.js`
已按仓库既有约定一并重建提交（`dist/` 在 .gitignore 中）。

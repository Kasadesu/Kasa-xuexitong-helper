# 切后台不再被暂停：页面可见性伪造

## 问题现象

切到别的标签页后，视频被反复暂停，运行日志呈现稳定约 10 秒一轮的循环：

```
[00:46:26] 检测到智慧树视频被暂停，将在 3.9 秒后自动恢复播放
[00:46:37] 检测到智慧树视频被暂停，将在 3.0 秒后自动恢复播放
[00:46:47] 检测到智慧树视频被暂停，将在 4.1 秒后自动恢复播放
[00:46:59] 检测到智慧树视频被暂停，将在 4.2 秒后自动恢复播放
```

节奏是「暂停 → 脚本等约 3 秒 → `play()` → 播几秒 → 又被暂停」。

视频停在 98.6%（12:13 / 12:23）附近，可能永远到不了 100%，导致本节不算完成 —— 这与之前反馈的「视频跑完但圆圈没变勾」现象吻合。

## 根因

已定位到乐视播放器 SDK `bcloud.js` 的实现：

```js
["webkit","moz","o","ms"].forEach(function (a) {
  "undefined" != typeof document[a + "Hidden"] && (d = a)
});
UiTool.addEvent(document, d + "visibilitychange", function () {
  "hidden"  == document[d + "VisibilityState"] && a.facade.dispatchEvent(PlayerEvent.VPH);
  "visible" == document[d + "VisibilityState"] && a.facade.dispatchEvent(PlayerEvent.VPS);
});
```

**仅凭 `document.visibilityState` 判定前台/后台**，再通过 `VPH` / `VPS` 广播给播放器，上层收到 VPH 即暂停播放。

## 修法

新增 `src/core/visibility-spoof.ts`，覆盖 `Document.prototype` 上的只读访问器：

| 属性 | 处理后 |
|---|---|
| `hidden` | 恒 `false` |
| `visibilityState` | 恒 `'visible'` |
| `webkitHidden` | 恒 `false` |
| `webkitVisibilityState` | 恒 `'visible'` |
| `hasFocus()` | 恒 `true` |

### 为什么这个能改，而 isTrusted 不能

| | 定义位置 | 可覆盖性 |
|---|---|---|
| `Event.isTrusted` | 事件**实例自身**，`configurable: false` | ❌ 只能 Proxy 包事件 |
| `Document.prototype.hidden` | 原型上的普通 getter | ✅ 可直接重定义 |
| `Document.prototype.visibilityState` | 同上 | ✅ |
| `Document.prototype.hasFocus` | 普通方法 | ✅ |

## 刻意设计：本脚本仍能读到真实值

如果全部改用伪造 getter，`isPageHidden()` 会永远返回「前台」，**日志与后台保护逻辑随之失真**，反而掩盖真实原因。

因此模块保留了原始描述符，另导出 `getRealPageHidden()` 供内部诊断使用。

测试里有专门断言：

```ts
// 伪造生效后，脚本自身仍必须读到真实状态
assert.equal(getRealPageHidden(doc), true,
  'getRealPageHidden 必须读到真实的后台状态（否则日志与保护逻辑全部失真）');
```

## 配套改动

| 文件 | 改动 |
|---|---|
| `src/core/visibility-spoof.ts` | 新增模块 |
| `src/types/index.ts` | 新增 `spoofVisibility?: boolean` |
| `src/store/index.ts` | 默认 `false` |
| `src/main.ts` | 模块顶层、`init()` 之前安装（播放器初始化时即读取状态，晚了无效） |
| `src/ui/floating-card.ts` | 面板开关 + 保存逻辑 + 风险说明 |
| `tests/quiz_adapter.test.ts` | 新增 25.23 |

getter 的 `toString` 也伪装为 `[native code]`，降低特征比对命中概率。

## 已知局限

1. **不解除浏览器对后台标签页的定时器节流** —— `setInterval` 仍被限制到约 1 次/分钟，心跳会变慢、响应变钝。所以「检测不到」≠「表现完全正常」。
2. **服务端仍可能推断** —— 若平台按心跳时间戳计算上报间隔，服务端能从「60 秒一次」推断出页面在后台。客户端伪造解决不了。
3. **需刷新页面才生效** —— 播放器初始化时已经读过一次真实状态。

这三点已写入代码注释与面板文案，不做隐瞒。

## 与已合并的 isTrusted 伪造的关系

两者是**独立开关**，可分别启用：

| 开关 | 解决的问题 |
|---|---|
| `spoofIsTrusted` | 平台 capture 阶段拦截合成点击（弹题选项点不中、3 秒后被踢） |
| `spoofVisibility` | 播放器依据 `visibilityState` 判定后台并暂停 |

需要说明的是：`spoofIsTrusted` 在实测中反馈「被检测更快」，目前保持默认关闭；本次的可见性伪造性质不同（伪造的是"页面可见"，而真人确实常把窗口拖到后台），但仍建议实测确认副作用。

## 验证

```
tsc --noEmit   零错误
npm test       170 passed / 0 failed
```

新增 25.23 覆盖：伪造前读到后台、安装成功、三属性均被覆盖、伪造后恒读到前台（含真实状态变化后仍为 visible）、`getRealPageHidden` 仍返回真实值、重复安装幂等、getter `toString` 伪装为 native。

## 实测建议

开启后切到别的标签页，观察那个 10 秒循环是否消失：

- **消失** → 确认根因就是可见性判定
- **仍在** → 说明平台还有别的暂停来源，需继续排查

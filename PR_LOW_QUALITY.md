## 概要

每节视频开始播放时，自动把画质切换到最低可用档位，降低带宽占用与卡顿概率。

实现采用 **HLS 码率直切**，而非模拟点击画质菜单。

## 为什么不用模拟点击

对比过两种方案后选择码率直切：

| 维度 | HLS 码率直切 | 模拟点击菜单 |
|---|---|---|
| 产生 DOM 事件 | 否 | 是（涉及 `isTrusted`） |
| 依赖 UI 结构 | 否 | 是（画质按钮改版即失效） |
| 生效速度 | 即时 | 需等菜单渲染 |
| 风控风险 | 无 | 有 |

## 实现

### 核心逻辑（`src/core/video-quality.ts`）

```js
player.tech().hls.currentLevel = lowestIndex
player.tech().hls.autoLevelEnabled = false   // 防止播放器重新升档
```

关键设计：

- **取 `videojs` 从元素所属 window**：与 `MouseEvent` 构造器的同源策略保持一致（此前 `view` 用沙箱代理导致整条链路静默失效的教训）
- **兼容多种实例来源**：`videojs.getPlayer()` / `videojs.players` / `video.__player`
- **兼容两种内核**：`tech.hls`（VHS）与 `tech.vhs`（hls.js）
- **选档策略**：优先按 `height` 比较，缺失时退化到 `bitrate`
- **关闭自动升档**：`autoLevelEnabled = false`，否则播放器会因带宽判断重新升档

### 接入位置

均在「视频开始播放」的那一刻触发：

- `src/adapters/zhihuishu-video.ts` — 知到智慧树
- `src/adapters/video.ts` — 超星学习通

```ts
try {
  switchToLowestQuality(videoElement);
} catch {}
```

## 健壮性

- **幂等**：按 `<video>` 节点记录，同一节不重复切换
- **失败静默**：无播放器实例 / 无码率列表时跳过并只记录一次日志，**绝不影响正常播放与学时统计**
- **非浏览器环境直接返回**：单测 mock 不产生任何副作用

失败的日志形如：

```
[画质] 未取得播放器实例，已跳过自动切换
[画质] 未取得码率列表，已跳过自动切换
```

成功的日志形如：

```
[画质] 已切换至最低画质（360P，共 3 档可选）
```

## 附加

`describeQualityCapability()` 供排障时查看当前播放器的码率能力：

```
player=yes hls=yes levels=3[720,360,1080] current=1
```

## 测试

- 现有测试全量通过：**163/163**
- 画质逻辑专项验证（6 个场景）：

| 场景 | 结果 |
|---|---|
| 三档码率(720/360/1080) | 切到 360，`autoLevelEnabled=false` ✅ |
| 同节点重复调用 | 返回「本节已处理过」，不重复切换 ✅ |
| 无播放器实例 | 静默跳过，不抛异常 ✅ |
| 空码率列表 | 静默跳过 ✅ |
| 仅码率无分辨率 | 按码率选最低 ✅ |
| 能力诊断 | `levels=2[720,480]` ✅ |

## 说明

本 PR 基于 `test` 分支（即 PR #1 的 head），因此 diff 只包含画质功能的改动。

合并顺序：先合并 PR #1，本 PR 会自动变为面向 `main`。

## 待实测确认

真实页面能否取到 videojs 实例尚未验证。若日志出现
`[画质] 未取得播放器实例`，说明平台实现与假设不符，需要补充探测路径
（例如从跨域 iframe 内获取，或改用其他入口）。

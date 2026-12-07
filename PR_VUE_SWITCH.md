feat(zhihuishu): switch lessons via Vue method to bypass isTrusted detection

## 问题

切集时的合成点击被平台识别，导致「检测到异常脚本」弹窗、播放暂停，
并在数秒后把页面踢回课程页。日志中的直接证据：

  [黑匣子] 切集点击取证 | isTrusted=false 坐标=(1320,400) 事件链=完整 按压=160ms 后台=false
  [黑匣子] 页面即将离开 (beforeunload/pagehide) | https://studyvideoh5.zhihuishu.com/stuStudy?...

注意 `后台=false`：与可见性无关，纯粹因为事件来源是脚本。

## 根因（已从平台源码完整还原）

课程页是 Vue 2 应用。目录项点击最终落到组件的 `videoClick`，其**第一行**
就是可信性检查：

```js
'videoClick': function (chapter, chapterIdx, lesson, lessonIdx, _a, _b, ev) {
  if ([...arguments][arguments.length - 1] instanceof PointerEvent
      && false === [...arguments][arguments.length - 1]['isTrusted']) {
    this['notTrustScript']();          // ← 方法名直译：不可信脚本
  } else {
    // 正常切集：先 saveDdsjkTimeInWhileFn 保存当前节进度，再加载目标节
  }
}
```

模板绑定（解码自 stuStudy.*.js 第 7258039 字节处）：

```js
'click': function (e) {
  return vm.videoClick(chapterObj, chapterIndex, lessonObj, lessonIndex, null, null, e);
}                                                                  // ↑ 第 7 位
```

第 7 个参数专门用于识别脚本派发的点击。

## 修法：不传第 7 个参数

```js
vm.videoClick(chapter, chapterIdx, lesson, lessonIdx, null, null);
//                                                            ↑ 省略
```

此时 `arguments[length-1]` 是 `null`，`null instanceof PointerEvent` 为 false，
**完全跳过 `notTrustScript()`**，直接走官方切集分支。

### 附带修复：进度可能丢失

官方分支在切集前会调用 `saveDdsjkTimeInWhileFn(...)` 保存当前小节学习进度。
此前的路径是「合成点击 → 由播放器自行上报」，中间存在丢进度的窗口；
走官方方法反而更完整。这可能与"视频播完但圆圈没变勾"的现象相关。

## 实现

新增 `src/core/vue-switch.ts`：

| 函数 | 作用 |
|---|---|
| `findZhihuishuVueComponent` | 从 `.chapterScrollbar` 等节点向上最多 4 层，找带 `videoClick` 的组件实例 |
| `collectLessons` | 从 `videoList` 提取全部小节（跳过 `ishaveChildrenLesson>0` 的分组节点） |
| `findCurrentIndex` | 按 `videoDetail.id` 定位当前节，失败退化到 `lessonId`/`smallLessonId` |
| `tryVueSwitchToNextLesson` | 先向后、再向前找未完成小节并切换 |
| `describeVueSwitchCapability` | 诊断信息 |

切集流程改为**首选 Vue 方法，失败回退 DOM 点击**：

```ts
const vueDecision = tryVueSwitchToNextLesson(doc);
if (vueDecision.switched) {
  store.addLog(`[Vue切集] 已通过组件方法切至：${vueDecision.target}（零 DOM 点击，不触发脚本检测）`, 'success');
} 
const nextItem = vueSwitchAttempted ? null : await findOrExpandNextZhihuishuVideoItem(...);
```

保留回退是必要的：平台改版后 Vue 内部结构可能变化，不能让切集整个失效。

## 测试

新增 25.24，核心断言：

- 只传 **6 个参数**（第 7 位是平台检测位）
- `notTrustCalled === 0`（不触发 `notTrustScript`）
- 参数语义正确（chapter / chapterIdx / lesson / lessonIdx 各就其位）
- **对照实验**：传了 `isTrusted=false` 的 `PointerEvent` 时确实被拦下
  —— 证明"省略第 7 参"是有效手段，而非检测逻辑本身失效
- 找不到组件时返回未切换，安全回退
- 全部已完成时不重复切同一节

```
tsc --noEmit   零错误
npm test       170 passed / 0 failed
```

## 与其它分支的关系

本 PR 独立于 #6（页面可见性伪造），两者都从 `main` 分出，无相互依赖。

## 实测建议

重新导入产物后让一节视频自然播完，日志应出现：

```
[Vue切集] 已通过组件方法切至：XXXX (章节N-小节M)（零 DOM 点击，不触发脚本检测）
```

且**不应再出现** `切集点击取证 | isTrusted=false`。

若看到 `[Vue切集] 跳过：...，回退到 DOM 点击`，说明组件未取到，日志会给出具体原因。

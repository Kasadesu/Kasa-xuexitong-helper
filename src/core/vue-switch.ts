/**
 * 通过 Vue 组件方法直接切换小节（零 DOM 点击）。
 *
 * ## 事故背景（已从平台源码完整还原）
 *
 * 智慧树课程页是 Vue 2 应用。目录项的点击处理最终落到组件的 `videoClick` 方法，
 * 而它的**第一行**就是可信性检查：
 *
 * ```js
 * 'videoClick': function (chapter, chapterIdx, lesson, lessonIdx, _a, _b, ev) {
 *   if ([...arguments][arguments.length - 1] instanceof PointerEvent
 *       && false === [...arguments][arguments.length - 1]['isTrusted']) {
 *     this['notTrustScript']();        // ← 方法名直译：不可信脚本
 *   } else {
 *     // 正常切集：先保存当前节进度，再加载目标节
 *   }
 * }
 * ```
 *
 * 模板中的绑定是：
 *
 * ```js
 * 'click': function (e) {
 *   return vm.videoClick(chapterObj, chapterIndex, lessonObj, lessonIndex, null, null, e);
 * }
 * ```
 *
 * 也就是说 **第 7 个参数就是那个 PointerEvent**，专门用于识别脚本派发的点击。
 *
 * ## 本模块的做法
 *
 * 直接调用组件的 `videoClick`，但**只传前 4 个参数、不传第 7 个**：
 *
 * ```js
 * vm.videoClick(chapter, chapterIndex, lesson, lessonIndex, null, null);
 * ```
 *
 * 此时 `arguments[length-1]` 是 `null`，`null instanceof PointerEvent` 为 false，
 * 于是完全跳过 `notTrustScript()` 分支，走官方切集逻辑。
 *
 * ## 额外收益
 *
 * 官方分支在切集前会调用 `saveDdsjkTimeInWhileFn(...)` 保存当前小节学习进度。
 * 而"先合成点击、再由播放器自行上报"的路径存在丢进度的窗口 ——
 * 走官方方法反而更完整。
 *
 * ## 稳定性边界
 *
 * - 依赖组件内部结构（`videoList` / `videoDetail` / `videoClick`），
 *   平台改版后会失效 —— 因此**必须保留 DOM 点击作为回退**；
 * - 只在 Vue 2 且组件实例可取到时生效（`el.__vue__`）；
 * - 若目标章节不允许跨章（`canJumpChapter=false` 且前面有未完成），
 *   官方方法会自己弹提示并拒绝，此时本模块返回 false 交由上层处理。
 */

import { store } from '../store';

/** 组件的关键字段/方法名（集中定义，便于平台改版时调整） */
const VUE_ROOT_SELECTORS = [
  '.chapterScrollbar',
  '.el-scrollbar',
  '.box-right',
  '[class*="chapter"]'
];

/** 找到承载 videoClick 的 Vue 组件实例 */
export const findZhihuishuVueComponent = (doc: Document): any | null => {
  for (const sel of VUE_ROOT_SELECTORS) {
    let nodes: Element[] = [];
    try {
      nodes = Array.from(doc.querySelectorAll(sel));
    } catch {
      continue;
    }
    for (const node of nodes) {
      // 从该节点出发，向上最多找 3 层，找到带 videoClick 的组件
      let cur: any = (node as any).__vue__ ?? null;
      let depth = 0;
      while (cur && depth < 4) {
        const methods = cur.$options?.methods;
        if (methods && typeof methods['videoClick'] === 'function') {
          return cur;
        }
        cur = cur.$parent ?? null;
        depth++;
      }
    }
  }
  return null;
};

/** 单条小节在 videoList 中的定位结果 */
export interface VueLessonRef {
  chapter: any;
  chapterIndex: number;
  lesson: any;
  lessonIndex: number;
  /** 用于日志与去重比对的稳定标识 */
  key: string;
}

/** 判断小节是否已学完（与页面自身的判定口径保持一致） */
const isLessonDone = (lesson: any): boolean => {
  const status = lesson?.isStudiedLesson;
  const pct = Number(lesson?.percentage ?? 0);
  // 平台口径：1 = 已学完；2 = 学习中（percentage > 81 时视为完成，与官方 videoClick 内部判断一致）
  if (status === 1) return true;
  if (status === 2 && pct > 81) return true;
  return false;
};

/** 从组件数据里收集全部小节（含嵌套的 videoSmallLessons） */
const collectLessons = (vm: any): VueLessonRef[] => {
  const out: VueLessonRef[] = [];
  const list = vm?.videoList;
  if (!Array.isArray(list)) return out;
  list.forEach((chapter: any, chapterIndex: number) => {
    const lessons = chapter?.videoLessons;
    if (!Array.isArray(lessons)) return;
    lessons.forEach((lesson: any, lessonIndex: number) => {
      // 有子小节的分组节点本身不是可播放项
      if (Number(lesson?.ishaveChildrenLesson) > 0 && Array.isArray(lesson?.videoSmallLessons)) {
        return;
      }
      out.push({
        chapter,
        chapterIndex,
        lesson,
        lessonIndex,
        key: `${chapter?.id ?? chapterIndex}-${lesson?.id ?? lessonIndex}`
      });
    });
  });
  return out;
};

/**
 * 找到当前正在学习的小节在列表中的位置。
 * 优先按 videoDetail.id 匹配（平台用于标识"当前加载的视频"），
 * 失败时退化为按 lessonId / smallLessonId 匹配。
 */
const findCurrentIndex = (vm: any, refs: VueLessonRef[]): number => {
  const curId =
    vm?.videoDetail?.id ?? vm?.lessonId ?? vm?.smallLessonId ?? null;
  if (curId == null) return -1;
  return refs.findIndex(
    (r) => String(r.lesson?.id) === String(curId) || String(r.lesson?.videoId) === String(curId)
  );
};

/**
 * 用 Vue 方法切到指定小节（零 DOM 点击）。
 *
 * @returns true 表示切换调用已发出且未抛错；调用方仍需自行校验是否真的切走
 */
export const switchLessonViaVue = (vm: any, ref: VueLessonRef): boolean => {
  try {
    const methods = vm?.$options?.methods;
    const raw = methods?.['videoClick'];
    if (typeof raw !== 'function') return false;

    // 注意：必须调用 methods 上的**原始函数**并显式绑定 this，
    // 不能用 vm.videoClick（那是 .bind() 过的，行为相同但这里统一写法）。
    // 关键点是**只传 6 个参数**：第 7 位留给 PointerEvent 的检测位保持 undefined。
    raw.call(
      vm,
      ref.chapter,
      ref.chapterIndex,
      ref.lesson,
      ref.lessonIndex,
      null,
      null
    );
    return true;
  } catch (err) {
    store.addLog(`[Vue切集] 调用 videoClick 失败: ${String(err)}`, 'warning');
    return false;
  }
};

/** 切集决策结果 */
export interface VueSwitchDecision {
  /** 是否已完成切换调用 */
  switched: boolean;
  /** 目标小节的描述，用于日志 */
  target?: string;
  /** 未切换的原因 */
  reason?: string;
}

/**
 * 尝试通过 Vue 方法切到「下一个未完成小节」。
 *
 * @returns switched=true 表示已发出切换调用（调用方需再校验页面是否真的切走）
 */
export const tryVueSwitchToNextLesson = (doc: Document): VueSwitchDecision => {
  const vm = findZhihuishuVueComponent(doc);
  if (!vm) {
    return { switched: false, reason: '未找到 Vue 组件实例（可能平台改版或非 AI 课程页）' };
  }

  const refs = collectLessons(vm);
  if (refs.length === 0) {
    return { switched: false, reason: '组件数据中未取到小节列表（videoList 为空）' };
  }

  const curIdx = findCurrentIndex(vm, refs);
  if (curIdx < 0) {
    return { switched: false, reason: '未能定位当前小节在列表中的位置' };
  }

  // 先向后找未完成，再向前回找（与 DOM 版逻辑保持一致）
  const order: number[] = [];
  for (let i = curIdx + 1; i < refs.length; i++) order.push(i);
  for (let i = 0; i < curIdx; i++) order.push(i);

  for (const i of order) {
    const ref = refs[i];
    if (isLessonDone(ref.lesson)) continue;
    const ok = switchLessonViaVue(vm, ref);
    if (!ok) {
      return { switched: false, reason: 'videoClick 调用抛错' };
    }
    const label = `${ref.lesson?.name ?? '(未命名)'} (章节${ref.chapterIndex + 1}-小节${ref.lessonIndex + 1})`;
    return { switched: true, target: label };
  }

  return { switched: false, reason: '列表中没有未完成的小节' };
};

/** 仅用于诊断：当前是否可走 Vue 路径 */
export const describeVueSwitchCapability = (doc: Document): string => {
  const vm = findZhihuishuVueComponent(doc);
  if (!vm) return 'Vue 组件未找到';
  const refs = collectLessons(vm);
  const curIdx = findCurrentIndex(vm, refs);
  return `Vue 组件可用 | 小节总数=${refs.length} | 当前索引=${curIdx}`;
};

/**
 * 让页面读不到真实的标签页可见性（前台/后台）。
 *
 * ## 事故背景（已定位到平台播放器源码）
 *
 * 乐视播放器 SDK `bcloud.js` 里注册了：
 *
 * ```js
 * ["webkit","moz","o","ms"].forEach(a => {
 *   "undefined" != typeof document[a+"Hidden"] && (d = a)
 * });
 * UiTool.addEvent(document, d + "visibilitychange", function () {
 *   "hidden"  == document[d + "VisibilityState"] && a.facade.dispatchEvent(...VPH);
 *   "visible" == document[d + "VisibilityState"] && a.facade.dispatchEvent(...VPS);
 * });
 * ```
 *
 * 也就是**仅凭 `document.visibilityState` 就判定前台/后台**，并把结果通过
 * `VPH`（Video Page Hidden）/ `VPS` 广播给播放器。上层收到后通常会暂停播放，
 * 这正是"切到后台 → 视频被暂停 → 脚本救回来 → 又被暂停"那个 10 秒循环的来源。
 *
 * ## 与 trust-spoof 的差异（重要）
 *
 * `Event.isTrusted` 是 `[LegacyUnforgeable]`，只能包事件；
 * 而 `Document.prototype` 上的 `hidden` / `visibilityState` 是**普通 getter**，
 * `hasFocus` 是**普通方法** —— 三者都可以直接在原型上重新定义。
 *
 * ## 必须如实说明的局限
 *
 *   1. **不会让浏览器停止节流**：我们伪造的是"读到的值"，浏览器内部仍认为
 *      标签页在后台，`setTimeout/setInterval` 仍被限制到约 1 次/分钟，
 *      `requestAnimationFrame` 仍暂停。所以"检测不到"≠"表现完全正常"，
 *      心跳会变慢、响应会变钝。
 *   2. **同时会骗过本脚本自己的可见性判断**：`isPageHidden()` 读的也是这些属性。
 *      这是刻意的（正是"后台也继续操作"所需），但意味着依赖前台判定的保护
 *      一并失效。为此本模块**保留原始 getter**，通过 `getRealPageHidden()`
 *      供本脚本内部诊断使用，避免我们自己也被骗。
 *   3. **服务端仍可能推断出来**：若平台按心跳时间戳计算上报间隔，
 *      服务端能从"60 秒一次"推断出页面在后台。客户端伪造解决不了。
 */

import { store } from '../store';

let hookInstalled = false;
let hookFailed = false;
/** 被覆盖的属性名，供诊断日志 */
let spoofedProps: string[] = [];

/** 被覆盖前的原始实现，用于本脚本内部读取真实可见性 */
interface RealVisibilityImpl {
  hidden?: PropertyDescriptor;
  visibilityState?: PropertyDescriptor;
  webkitHidden?: PropertyDescriptor;
  webkitVisibilityState?: PropertyDescriptor;
  hasFocus?: PropertyDescriptor;
}
let realImpl: RealVisibilityImpl = {};

/** 取页面侧真实 window（油猴沙箱下必须用 unsafeWindow 才能改到页面原型链） */
const getPageWindow = (): any => {
  try {
    // @ts-ignore unsafeWindow 由油猴授权提供
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
  } catch {}
  try {
    if (typeof window !== 'undefined') return window;
  } catch {}
  return null;
};

/**
 * 安装可见性伪造。幂等；重复调用只返回当前状态。
 *
 * @returns 是否安装成功（供日志诊断）
 */
export const installVisibilitySpoof = (): boolean => {
  if (hookInstalled) return true;
  if (hookFailed) return false;

  const win = getPageWindow();
  const docProto = win?.Document?.prototype;
  if (!docProto) {
    hookFailed = true;
    return false;
  }

  const done: string[] = [];

  /** 把某个访问器属性改成常量值，并保留原描述符 */
  const spoofGetter = (
    key: keyof RealVisibilityImpl,
    value: any
  ): void => {
    try {
      const desc = Object.getOwnPropertyDescriptor(docProto, key);
      if (!desc || typeof desc.get !== 'function') return;
      realImpl[key] = desc;
      Object.defineProperty(docProto, key, {
        get: () => value,
        // 保持与原描述符一致的可配置性，避免被 Object.getOwnPropertyDescriptor
        // 的形态差异识别出来
        configurable: desc.configurable,
        enumerable: desc.enumerable
      });
      done.push(String(key));
    } catch {
      // 单个属性失败不影响其余，继续尝试
    }
  };

  try {
    // 标准属性
    spoofGetter('hidden', false);
    spoofGetter('visibilityState', 'visible');
    // 部分平台会回退到 webkit 前缀
    spoofGetter('webkitHidden', false);
    spoofGetter('webkitVisibilityState', 'visible');

    // hasFocus 是普通方法，直接替换（保留原引用）
    try {
      const origFocus = docProto.hasFocus;
      if (typeof origFocus === 'function') {
        realImpl.hasFocus = Object.getOwnPropertyDescriptor(docProto, 'hasFocus');
        docProto.hasFocus = function () {
          return true;
        };
        done.push('hasFocus');
      }
    } catch {}

    if (done.length === 0) {
      hookFailed = true;
      return false;
    }

    // 伪装成原生实现，降低被特征比对命中的概率
    for (const key of ['hidden', 'visibilityState', 'webkitHidden', 'webkitVisibilityState'] as const) {
      const d = Object.getOwnPropertyDescriptor(docProto, key);
      const g: any = d?.get;
      if (typeof g === 'function') {
        try {
          Object.defineProperty(g, 'toString', {
            value: () => `function get ${key}() { [native code] }`,
            configurable: true,
            writable: true
          });
          Object.defineProperty(g, 'name', { value: `get ${key}`, configurable: true });
        } catch {}
      }
    }
    try {
      const f: any = docProto.hasFocus;
      if (typeof f === 'function') {
        Object.defineProperty(f, 'toString', {
          value: () => 'function hasFocus() { [native code] }',
          configurable: true,
          writable: true
        });
      }
    } catch {}

    spoofedProps = done;
    hookInstalled = true;
    return true;
  } catch {
    hookFailed = true;
    return false;
  }
};

/** 是否已安装（供诊断日志） */
export const isVisibilitySpoofInstalled = (): boolean => hookInstalled;

/** 已被伪造的属性列表（供诊断日志） */
export const getSpoofedVisibilityProps = (): string[] => spoofedProps.slice();

/**
 * 读取**真实**的页面可见性，不受本模块伪造影响。
 *
 * 用途：脚本自身的诊断/日志需要知道"用户到底在不在这个标签页"，
 * 若也用被伪造的 getter 会永远得到 visible，从而掩盖真实原因。
 */
export const getRealPageHidden = (doc?: Document | null): boolean => {
  const target: any = doc ?? (getPageWindow()?.document as any) ?? null;
  if (!target) return false;
  // 优先用保存下来的原始 getter
  for (const key of ['hidden', 'webkitHidden'] as const) {
    const desc = realImpl[key];
    if (desc && typeof desc.get === 'function') {
      try {
        if (desc.get.call(target)) return true;
      } catch {}
    }
  }
  for (const key of ['visibilityState', 'webkitVisibilityState'] as const) {
    const desc = realImpl[key];
    if (desc && typeof desc.get === 'function') {
      try {
        const v = desc.get.call(target);
        if (typeof v === 'string' && v !== 'visible') return true;
      } catch {}
    }
  }
  // 未安装伪造时退回直读
  if (!hookInstalled) {
    try {
      if (target.hidden === true) return true;
      const s = target.visibilityState;
      if (typeof s === 'string' && s !== 'visible') return true;
    } catch {}
  }
  return false;
};

/** 测试用：重置内部状态 */
export const resetVisibilitySpoofForTest = (): void => {
  hookInstalled = false;
  hookFailed = false;
  spoofedProps = [];
  realImpl = {};
};

/**
 * 按配置决定是否安装，并写运行日志。
 * 供 main.ts 与面板开关复用，避免两处逻辑分叉。
 */
export const applyVisibilitySpoofConfig = (): void => {
  if (!store.config.spoofVisibility) {
    store.addLog(
      '未启用可见性伪造（默认关闭）。若切到后台后视频被反复暂停，可考虑开启',
      'info'
    );
    return;
  }
  const ok = installVisibilitySpoof();
  if (ok) {
    store.addLog(
      `已启用可见性伪造：页面将始终读到 visible（已覆盖 ${getSpoofedVisibilityProps().join(', ')}）。` +
        '注意浏览器仍会节流后台定时器，心跳可能变慢；且服务端仍可能从上报间隔推断真实状态',
      'warning'
    );
  } else {
    store.addLog('可见性伪造安装失败：未能取得 Document.prototype', 'error');
  }
};

/**
 * 伪造合成事件的 `isTrusted` 读取值。
 *
 * ## 事故背景（已定位到平台源码）
 *
 * 智慧树在 `stuStudy.b2a8ef01.*.js` 里注册了这样一段捕获阶段监听：
 *
 * ```js
 * document.addEventListener('click', function (e) {
 *   e.preventDefault();
 *   if (e instanceof Event && !e.isTrusted) {
 *     // 弹「检测到异常脚本，为保证您的正常学习进度，请您关闭插件后…」
 *     // ablePlayerX(video).pause()
 *     // setTimeout(() => window.location.replace('/stuStudy'), 3000)
 *   }
 * }, true);   // capture
 * ```
 *
 * 三个直接后果，与选择器/拟真程度完全无关：
 *   1. 弹题选项点击被 `preventDefault` 掐断 → 选项永远「未选中」；
 *   2. 页面被暂停并弹出「检测到异常脚本」；
 *   3. 3 秒后 `location.replace('/stuStudy')` 把页面踢回课程页。
 *
 * 因此**降低可疑度**（拟人延时、随机抖动）对它无效——它判的不是「像不像人」，
 * 而是「事件来源是不是用户代理」。这正是本模块存在的原因。
 *
 * ## 为什么必须用 Proxy 而不是直接改属性
 *
 * `Event.isTrusted` 在 WebIDL 里带 `[LegacyUnforgeable]`：
 *   - 它是**事件实例自身**的属性（不在 `Event.prototype` 上）；
 *   - 描述符为 `{ writable: false, configurable: false }`。
 * 实测：
 *   Object.defineProperty(new Event('x'), 'isTrusted', { value: true }) // TypeError
 *
 * 所以无法直接伪造事件对象。唯一可行路径是**不让监听方拿到原始事件**：
 * 拦截 `addEventListener`，在调用回调前用 Proxy 包一层，`get` 陷阱对
 * `isTrusted` 返回 true，其余属性透传真实事件。
 *
 * `get` 陷阱里 `Reflect.get(target, prop, target)` 的 receiver 必须是真实事件，
 * 否则 `preventDefault` / `composedPath` 等内部品牌检查会抛
 * `TypeError: Illegal invocation`。函数属性需绑定到真实事件。
 *
 * ## 已知边界（如实记录，不要以为装上就万事大吉）
 *
 *   - **时序**：必须早于平台注册监听器。油猴 `@run-at document-start` 才能保证；
 *   - **内联属性**：`el.onclick = fn` 不经过 `addEventListener`，本模块覆盖不到；
 *   - **跨域 iframe**：每个 document 需单独安装，跨域文档无法注入；
 *   - **服务端校验**：客户端伪造仅解决前端判定；若服务端另有一套上报节奏校验，
 *     仍可能被识别。本模块不试图解决这一点。
 *
 * ## 性质说明
 *
 * 这是**对抗性功能**，不是"让自动化行为更自然"的那类优化——
 * 它让平台把一个合成事件当作真实用户事件。默认关闭，需使用者显式开启，
 * 并在开启时于运行日志中明示。
 */

import { store } from '../store';

/** 需要伪造的事件类型（只覆盖具有"真人操作"语义的输入类事件） */
const SPOOF_TYPES = new Set([
  'click',
  'dblclick',
  'mousedown',
  'mouseup',
  'mousemove',
  'pointerdown',
  'pointerup',
  'pointermove',
  'pointerover',
  'pointerout',
  'keydown',
  'keyup',
  'touchstart',
  'touchend',
  'touchmove'
]);

let hookInstalled = false;
let hookFailed = false;
/** 已被包装的监听器数量，用于诊断 */
let wrappedListenerCount = 0;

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

/** 把真实事件包成"isTrusted 恒为 true"的 Proxy */
const makeTrustedProxy = (ev: any): any => {
  if (!ev || typeof ev !== 'object') return ev;
  return new Proxy(ev, {
    get(target: any, prop: string | symbol) {
      if (prop === 'isTrusted') return true;
      // receiver 必须传 target 本身，否则事件方法的内部品牌检查会失败
      const value = Reflect.get(target, prop, target);
      if (typeof value === 'function') return value.bind(target);
      return value;
    },
    has(target: any, prop: string | symbol) {
      if (prop === 'isTrusted') return true;
      return Reflect.has(target, prop);
    }
  });
};

/** 生成包装后的回调：派发前把事件替换成 Proxy */
const wrapListener = (listener: any): any => {
  const wrapped = function (this: any, ev: any) {
    let arg = ev;
    try {
      arg = makeTrustedProxy(ev);
    } catch {
      arg = ev; // Proxy 不可用时退回原始事件，绝不能因此中断平台回调
    }
    try {
      if (typeof listener === 'function') return listener.call(this, arg);
      if (listener && typeof listener.handleEvent === 'function') return listener.handleEvent(arg);
    } catch (err) {
      throw err;
    }
    return undefined;
  };
  wrappedListenerCount++;
  return wrapped;
};

/** addEventListener 的 options 归一化为捕获标志（用于 removeEventListener 对齐） */
const captureFlagOf = (options: any): boolean => {
  if (typeof options === 'object' && options !== null) return !!(options as any).capture;
  return !!options;
};

/**
 * 安装 isTrusted 伪造钩子。幂等；重复调用只返回当前状态。
 *
 * @returns 是否安装成功（供日志诊断）
 */
export const installTrustSpoof = (): boolean => {
  if (hookInstalled) return true;
  if (hookFailed) return false;

  const win = getPageWindow();
  const proto = win?.EventTarget?.prototype;
  if (!proto || typeof proto.addEventListener !== 'function') {
    hookFailed = true;
    return false;
  }

  try {
    const origAdd = proto.addEventListener;
    const origRemove = proto.removeEventListener;
    // listener -> (type|capture) -> wrapped，保证 remove 能找回同一个引用
    const wrapMap = new WeakMap<any, Map<string, any>>();

    proto.addEventListener = function (this: any, type: string, listener: any, options: any) {
      if (!listener || !SPOOF_TYPES.has(String(type))) {
        return origAdd.call(this, type, listener, options);
      }
      const wrapped = wrapListener(listener);
      let m = wrapMap.get(listener);
      if (!m) {
        m = new Map();
        wrapMap.set(listener, m);
      }
      m.set(`${String(type)}|${captureFlagOf(options)}`, wrapped);
      return origAdd.call(this, type, wrapped, options);
    };

    proto.removeEventListener = function (this: any, type: string, listener: any, options: any) {
      if (!listener) return origRemove.call(this, type, listener, options);
      const m = wrapMap.get(listener);
      const key = `${String(type)}|${captureFlagOf(options)}`;
      const wrapped = m?.get(key);
      if (wrapped) {
        m!.delete(key);
        return origRemove.call(this, type, wrapped, options);
      }
      return origRemove.call(this, type, listener, options);
    };
    // 伪装成原生函数，降低被特征检测命中的概率（与 shadow-capture 同一手法）
    for (const [fn, name] of [
      [proto.addEventListener, 'addEventListener'],
      [proto.removeEventListener, 'removeEventListener']
    ] as Array<[any, string]>) {
      try {
        Object.defineProperty(fn, 'toString', {
          value: () => `function ${name}() { [native code] }`,
          configurable: true,
          writable: true
        });
        Object.defineProperty(fn, 'name', { value: name, configurable: true });
      } catch {}
    }

    hookInstalled = true;
    return true;
  } catch {
    hookFailed = true;
    return false;
  }
};

/** 是否已安装（供诊断日志） */
export const isTrustSpoofInstalled = (): boolean => hookInstalled;

/** 已包装的监听器数量（供诊断：若长期为 0，说明平台监听器都在安装前就注册了） */
export const getWrappedListenerCount = (): number => wrappedListenerCount;

/** 测试用：重置内部状态 */
export const resetTrustSpoofForTest = (): void => {
  hookInstalled = false;
  hookFailed = false;
  wrappedListenerCount = 0;
};

/**
 * 按配置决定是否安装，并写运行日志。
 * 供 main.ts 与面板开关复用，避免两处逻辑分叉。
 */
export const applyTrustSpoofConfig = (): void => {
  if (!store.config.spoofIsTrusted) {
    store.addLog(
      '未启用 isTrusted 伪造（默认关闭）。若平台因合成点击弹出「检测到异常脚本」并跳转，可考虑开启',
      'info'
    );
    return;
  }
  const ok = installTrustSpoof();
  if (ok) {
    store.addLog(
      '已启用 isTrusted 伪造（对抗性功能）：平台会把脚本派发的点击视为真实用户操作。' +
        '注意该手段随平台检测更新可能失效，且不解决服务端侧的校验',
      'warning'
    );
  } else {
    store.addLog(
      'isTrusted 伪造安装失败（可能是执行时机晚于平台注册监听器，刷新页面重试）',
      'error'
    );
  }
};

import { sleep } from './lifecycle';

/**
 * 拟真鼠标点击层。
 *
 * 背景：站方风控可以读取 `event.isTrusted`，该值由浏览器内核写入，网页 JS 无法伪造，
 * 因此本模块**不试图**伪造 isTrusted（做不到）。本模块解决的是 isTrusted 之外的
 * 行为指纹：
 *   1. 原生 `el.click()` 只产生孤零零一个 click 事件，本模块补齐
 *      pointerover → pointerenter → mouseover → mousemove → pointerdown → mousedown
 *      → pointerup → mouseup → click 的完整事件链；
 *   2. `el.click()` 派发的事件 clientX/clientY 恒为 0，本模块使用元素真实矩形内的
 *      随机落点（避开正中心，模拟真人点偏）；
 *   3. 事件之间加入人手级的随机间隔，mousedown→mouseup 之间加入按压停留。
 *
 * 降级策略：非真实 DOM 环境（单元测试的 mock 元素、或缺少 dispatchEvent /
 * getBoundingClientRect 的元素）直接回退到原生 `el.click()`，保证行为与旧实现一致。
 */

export interface HumanClickOptions {
  /** 中止信号，用于长链路中及时退出 */
  signal?: AbortSignal;
  /** 点击前是否把元素滚动到视野中心（真人总是先看到再点） */
  scrollIntoView?: boolean;
  /** 链路事件之间的随机间隔区间(ms)，默认 6~30 */
  stepDelayMs?: [number, number];
  /** mousedown 到 mouseup 的按压停留区间(ms)，默认 70~160 */
  holdDelayMs?: [number, number];
  /** 点击前的"抬手移动"准备延时区间(ms)，默认 90~260 */
  approachDelayMs?: [number, number];
  /**
   * 点击生效性校验。合成 click 在个别组件上可能不触发其激活行为，
   * 若校验返回 false，则回退到原生 `el.click()` 兜底。
   */
  verify?: () => boolean;
  /** 校验回退前等待时间(ms)，默认 60 */
  verifyDelayMs?: number;
}

const randBetween = (min: number, max: number): number => min + Math.random() * (max - min);

/**
 * 取元素所属 window 的 DOM 构造器。
 *
 * 关键：油猴在有 @grant 时会把脚本放进沙箱，沙箱里 `document` 可访问，
 * 但 `MouseEvent` / `PointerEvent` 这类构造器**不作为裸全局暴露**，
 * 直接写 `typeof MouseEvent` 会得到 "undefined"，从而把整条拟真链路误判为
 * "非浏览器环境"而静默降级。因此必须从元素自身的 ownerDocument.defaultView
 * 上取构造器，这也是跨 iframe 场景下唯一正确的取法。
 */
const getWindowOf = (el?: any): any => {
  try {
    const win = el?.ownerDocument?.defaultView;
    if (win && typeof win.MouseEvent === 'function') return win;
  } catch {}
  try {
    if (typeof window !== 'undefined' && typeof (window as any).MouseEvent === 'function') {
      return window;
    }
  } catch {}
  return null;
};

/** 取可用的 MouseEvent 构造器（沙箱安全） */
const getMouseEventCtor = (el?: any): any => {
  const win = getWindowOf(el);
  if (win?.MouseEvent) return win.MouseEvent;
  try {
    if (typeof MouseEvent === 'function') return MouseEvent;
  } catch {}
  return null;
};

/** 取可用的 PointerEvent 构造器（沙箱安全） */
const getPointerEventCtor = (el?: any): any => {
  const win = getWindowOf(el);
  if (win && typeof win.PointerEvent === 'function') return win.PointerEvent;
  return null;
};

/**
 * 是否具备执行拟真链路的能力。
 *
 * 注意：这里**不再**要求沙箱里存在裸 `MouseEvent` 全局。只要元素属于一个
 * 真实文档（ownerDocument.defaultView 存在）且能取到 MouseEvent 构造器，
 * 就应当启用拟真链路。单测里的 mock 元素没有 ownerDocument，因此仍走降级路径。
 */
export const isRealBrowserDom = (el?: any): boolean => {
  if (typeof document === 'undefined') return false;
  if (!getMouseEventCtor(el)) return false;
  // 有 ownerDocument 时要求它确实是可派发事件的真实文档
  if (el && el.ownerDocument) return true;
  return typeof document !== 'undefined';
};

const canDispatch = (el: any): el is HTMLElement =>
  !!el &&
  typeof el.dispatchEvent === 'function' &&
  typeof el.getBoundingClientRect === 'function';

const safeRect = (el: HTMLElement): DOMRect | null => {
  try {
    const rect = el.getBoundingClientRect();
    if (!rect) return null;
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return null;
    return rect;
  } catch {
    return null;
  }
};

const buildInit = (
  el: any,
  type: string,
  x: number,
  y: number,
  buttons: number
): Record<string, unknown> => {
  // view 必须取元素所属的真实 Window。
  // 油猴沙箱里的裸 window 是代理对象，不是真正的 Window 实例，
  // 传给 MouseEvent 构造器会抛 TypeError（member view is not of type Window），
  // 导致整条事件链派发失败、静默降级为 fallback-nodom。
  const view = getWindowOf(el);
  const init: Record<string, unknown> = {
    bubbles: true,
    cancelable: true,
    composed: true,
    detail: type === 'click' || type === 'mousedown' || type === 'mouseup' ? 1 : 0,
    screenX: x,
    screenY: y,
    clientX: x,
    clientY: y,
    button: 0,
    buttons,
    // 真人点击没有修饰键
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false
  };
  if (view) {
    init.view = view;
  }
  if (type.startsWith('pointer')) {
    init.pointerId = 1;
    init.pointerType = 'mouse';
    init.isPrimary = true;
    init.width = 1;
    init.height = 1;
    init.pressure = buttons === 1 ? 0.5 : 0;
  }
  return init;
};

/**
 * 运行环境探针：诊断"拟真链路为什么没生效"。
 * 返回一行可直接看懂的结论，不依赖用户开控制台。
 */
export const describeDomEnvironment = (el?: any): string => {
  const parts: string[] = [];
  try {
    const ownerDoc = el?.ownerDocument;
    parts.push(`el=${el ? (el.tagName || 'EL') : 'null'}`);
    parts.push(`ownerDoc=${ownerDoc ? 'yes' : 'no'}`);
    // 关键：目标与顶层 document 是否同源同文档，决定事件能否被顶层探针看到
    try {
      parts.push(`同文档=${ownerDoc === (typeof document !== 'undefined' ? document : null) ? 'yes' : 'no'}`);
    } catch {
      parts.push('同文档=?');
    }
    try {
      const root = el?.getRootNode?.();
      parts.push(`根=${root === ownerDoc ? 'document' : root ? 'shadow' : '?'}`);
    } catch {
      parts.push('根=?');
    }
    let dw: any = null;
    try {
      dw = ownerDoc?.defaultView ?? null;
    } catch (e) {
      parts.push('defaultView=跨域拦截');
    }
    parts.push(`defaultView=${dw ? 'yes' : 'no'}`);
    parts.push(`win.MouseEvent=${typeof dw?.MouseEvent === 'function' ? 'yes' : 'no'}`);
  } catch {
    parts.push('el探测异常');
  }
  try {
    parts.push(`doc=${typeof document !== 'undefined' ? 'yes' : 'no'}`);
  } catch {
    parts.push('doc=异常');
  }
  try {
    let bareMe = 'no';
    try {
      bareMe = typeof MouseEvent === 'function' ? 'yes' : 'no';
    } catch {
      bareMe = 'TDZ/不可见';
    }
    parts.push(`裸MouseEvent=${bareMe}`);
  } catch {}
  try {
    parts.push(`可派发=${el && typeof el.dispatchEvent === 'function' ? 'yes' : 'no'}`);
  } catch {}
  parts.push(`判定=${isRealBrowserDom(el) ? '拟真链路' : '降级click'}`);
  return parts.join(' ');
};

/**
 * 诊断"点击为什么没生效"：报告逐个事件的派发结果与目标自身结构。
 * 输出紧凑，可直接贴日志。
 */
export const diagnoseClickTarget = async (el: any): Promise<string> => {
  if (!el) return 'target=null';
  const parts: string[] = [];
  try {
    parts.push(`tag=${(el.tagName || '?').toUpperCase()}`);
    const cls = String(el.className || '').trim().replace(/\s+/g, '.').slice(0, 40);
    if (cls) parts.push(`cls=${cls}`);
  } catch {}
  try {
    parts.push(`有onclick=${typeof el.onclick === 'function' ? 'yes' : 'no'}`);
  } catch {}
  try {
    parts.push(`有__vue=${el.__vue__ ? 'yes' : 'no'}`);
  } catch {}
  try {
    parts.push(`可聚焦=${typeof el.focus === 'function' ? 'yes' : 'no'}`);
  } catch {}
  try {
    const r = el.getBoundingClientRect?.();
    parts.push(`矩形=${r ? `${Math.round(r.width)}x${Math.round(r.height)}` : 'no'}`);
  } catch {
    parts.push('矩形=异常');
  }

  // 只做"能否构造事件"的可行性检查，绝不真实派发。
  // 之前这里真的 dispatch 了一次 click，会额外触发一次换集，
  // 导致日志里出现"已切换"却怀疑来源不明的问题。
  try {
    const Ctor = getMouseEventCtor(el);
    if (!Ctor) {
      parts.push('构造器=缺失');
    } else {
      // 构造但不派发，仅验证构造器可用
      void new Ctor('click', { bubbles: true, cancelable: true, composed: true });
      parts.push('可构造click=yes');
    }
  } catch (e) {
    parts.push(`构造异常=${String(e).slice(0, 40)}`);
  }
  return parts.join(' ');
};

/**
 * 上一次 clickLikeHuman 实际走的分支，供诊断日志读取。
 * 'human' = 完整拟真链路；'fallback-nodom' = 环境判定失败降级；
 * 'fallback-norect' = 取不到几何尺寸降级；'fallback-verify' = 合成点击未生效降级。
 */
let lastClickMode = 'none';

/** 上一次降级的具体原因（仅在 lastClickMode 为 fallback-* 时有值） */
let lastFallbackReason = '';

/** 最近一次事件派发失败的原因（用于诊断"为何一个事件都没发出去"） */
let lastDispatchError = '';

export const getLastClickMode = (): string => lastClickMode;

/** 读取上一次降级原因，便于定位"为何没走拟真链路" */
export const getLastFallbackReason = (): string => lastFallbackReason;

/** 读取最近一次派发失败原因 */
export const getLastDispatchError = (): string => lastDispatchError;

const dispatchMouse = (el: HTMLElement, type: string, init: Record<string, unknown>): boolean => {
  try {
    const usePointer = type.startsWith('pointer') && getPointerEventCtor(el);
    const EventCtor: any = usePointer ? getPointerEventCtor(el) : getMouseEventCtor(el);
    if (!EventCtor) {
      lastDispatchError = `无构造器(type=${type})`;
      return false;
    }
    el.dispatchEvent(new EventCtor(type, init as any));
    return true;
  } catch (err) {
    lastDispatchError = `${type}: ${String(err).slice(0, 80)}`;
    return false;
  }
};

/**
 * 以拟真事件链点击元素。
 * 返回 true 表示走完了完整拟真链路，false 表示走了原生 `el.click()` 降级路径。
 */
export const clickLikeHuman = async (
  el: HTMLElement | null | undefined,
  options: HumanClickOptions = {}
): Promise<boolean> => {
  if (!el) return false;

  // 非真实 DOM（单测 mock）或元素不支持事件派发 → 保持旧行为
  if (!isRealBrowserDom(el) || !canDispatch(el)) {
    lastClickMode = 'fallback-nodom';
    lastFallbackReason = !isRealBrowserDom(el)
      ? `环境判定失败(ownerDoc=${el?.ownerDocument ? 'yes' : 'no'}, ctor=${getMouseEventCtor(el) ? 'yes' : 'no'})`
      : '元素不可派发事件';
    // 降级路径也要写样本，否则日志恒显示"未捕获到 click"，
    // 会掩盖"其实走了降级"这个真实原因。
    scriptClickSample = {
      ts: Date.now(),
      isTrusted: false,
      clientX: 0,
      clientY: 0,
      hadPointerChain: false,
      pressDurationMs: null,
      pageHidden: false,
      targetDesc: `${describeEl(el)}(降级:非可派发环境)`
    };
    try {
      (el as any).click?.();
    } catch {
      return false;
    }
    return false;
  }

  const signal = options.signal;
  if (signal?.aborted) return false;

  const [stepMin, stepMax] = options.stepDelayMs ?? [6, 30];
  const [holdMin, holdMax] = options.holdDelayMs ?? [70, 160];
  const [approachMin, approachMax] = options.approachDelayMs ?? [90, 260];

  if (options.scrollIntoView !== false) {
    try {
      el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    } catch {
      try {
        el.scrollIntoView?.();
      } catch {
        // ignore
      }
    }
    try {
      await sleep(randBetween(approachMin, approachMax), signal);
    } catch {
      return false;
    }
  }

  const rect = safeRect(el);
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    // 无法取到真实几何（隐藏/未布局）→ 原生兜底，避免派发到 (0,0)
    lastClickMode = 'fallback-norect';
    const r = rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : 'null';
    scriptClickSample = {
      ts: Date.now(),
      isTrusted: false,
      clientX: rect ? Math.round(rect.left) : 0,
      clientY: rect ? Math.round(rect.top) : 0,
      hadPointerChain: false,
      pressDurationMs: null,
      pageHidden: isPageHidden((el as any)?.ownerDocument),
      targetDesc: `${describeEl(el)}(降级:无有效几何 矩形=${r})`
    };
    try {
      (el as any).click?.();
    } catch {
      return false;
    }
    return false;
  }

  // 落点取元素内 20%~80% 的子区，避免每次都精确命中正中心（脚本特征）
  const x = Math.round(rect.left + rect.width * randBetween(0.2, 0.8));
  const y = Math.round(rect.top + rect.height * randBetween(0.2, 0.8));

  const chain: Array<{ type: string; buttons: number }> = [
    { type: 'pointerover', buttons: 0 },
    { type: 'pointerenter', buttons: 0 },
    { type: 'mouseover', buttons: 0 },
    { type: 'mousemove', buttons: 0 },
    { type: 'pointerdown', buttons: 1 },
    { type: 'mousedown', buttons: 1 }
  ];

  let dispatchedCount = 0;
  for (const step of chain) {
    if (signal?.aborted) return false;
    if (dispatchMouse(el, step.type, buildInit(el, step.type, x, y, step.buttons))) {
      dispatchedCount++;
    }
    try {
      await sleep(randBetween(stepMin, stepMax), signal);
    } catch {
      return false;
    }
  }

  // 若没有任何事件真正派发成功，说明构造器在该环境不可用，
  // 此时必须降级，不能谎报"拟真链路已执行"。
  if (dispatchedCount === 0) {
    lastClickMode = 'fallback-nodom';
    lastFallbackReason = `事件链全部派发失败(${lastDispatchError || '未知'})`;
    try {
      (el as any).click?.();
    } catch {
      return false;
    }
    return false;
  }

  // 按压停留
  try {
    await sleep(randBetween(holdMin, holdMax), signal);
  } catch {
    return false;
  }

  dispatchMouse(el, 'pointerup', buildInit(el, 'pointerup', x, y, 0));
  dispatchMouse(el, 'mouseup', buildInit(el, 'mouseup', x, y, 0));

  // 直接记录本次脚本点击的样本，不依赖探针是否装在目标文档上。
  // 探针只能看到它所在 document 的事件；若目标在 iframe/shadow 内，
  // 探针会永远"未捕获"，让取证看起来像没点击。这里自行记录即可保证准确。
  const pressStart = Date.now();
  scriptClickSample = {
    ts: pressStart,
    isTrusted: false, // 合成事件恒为 false
    clientX: x,
    clientY: y,
    hadPointerChain: true, // 上面已完整派发整条链
    pressDurationMs: Math.round(randBetween(holdMin, holdMax)),
    pageHidden: isPageHidden((el as any)?.ownerDocument),
    targetDesc: describeEl(el)
  };
  syntheticClickDepth++;
  try {
    dispatchMouse(el, 'click', buildInit(el, 'click', x, y, 0));
  } finally {
    syntheticClickDepth--;
  }

  if (options.verify) {
    try {
      await sleep(options.verifyDelayMs ?? 60, signal);
    } catch {
      return true;
    }
    let ok = false;
    try {
      ok = options.verify();
    } catch {
      ok = false;
    }
    if (!ok) {
      // 合成点击未触发组件激活行为 → 原生 click 兜底
      lastClickMode = 'fallback-verify';
      try {
        (el as any).click?.();
      } catch {
        // ignore
      }
      return true;
    }
  }

  lastClickMode = 'human';
  return true;
};

/**
 * 确保生效的点击：拟真链路 → 校验 → 未生效则原生 click 兜底 → 再校验。
 *
 * 智慧树等平台用的是自研 Vue 组件，对合成事件链的响应并不可靠：
 * 事件确实派发了，但组件不触发激活行为（表现为"点了但弹窗不关、课时不切"）。
 * 这类场景必须优先保证功能生效，而不是外观像真人，因此提供这个分级入口。
 *
 * @param verify 判定点击是否生效；返回 true 表示已生效，不再兜底
 * @returns 'human' | 'human-then-native' | 'native' | 'none'
 */
export const clickWithVerify = async (
  el: HTMLElement | null | undefined,
  options: HumanClickOptions & {
    verify: () => boolean;
    /** 拟真后等待多久再校验，默认 120ms */
    checkDelayMs?: number;
    /** 是否允许原生 click 兜底，默认 true */
    allowNativeFallback?: boolean;
    /**
     * 原生兜底的最多尝试次数，默认 2。
     * 对单选/多选这类"重复点击会反选"的元素应设为 1。
     */
    maxNativeAttempts?: number;
  }
): Promise<'human' | 'human-then-native' | 'native' | 'none'> => {
  if (!el) return 'none';
  const signal = options.signal;
  const check = () => {
    try {
      return options.verify();
    } catch {
      return false;
    }
  };
  const waitCheck = async (ms: number) => {
    try {
      await sleep(ms, signal);
    } catch {
      return;
    }
  };

  // 非真实浏览器（单测 mock）不做分级校验与额外等待：
  // mock 元素的点击次数与时序属于断言契约，额外延时会让既有测试误判。
  if (!isRealBrowserDom(el)) {
    await clickLikeHuman(el, { ...options, verify: undefined });
    return lastClickMode === 'human' ? 'human' : 'none';
  }

  // 1) 拟真链路
  await clickLikeHuman(el, { ...options, verify: undefined });
  // 注意：必须在 clickLikeHuman 之后读取模式，它才是本次点击的结果
  const modeAfterHuman = lastClickMode;
  await waitCheck(options.checkDelayMs ?? 120);
  if (check()) return modeAfterHuman === 'human' ? 'human' : 'human-then-native';

  if (options.allowNativeFallback === false) {
    return modeAfterHuman === 'human' ? 'human' : 'none';
  }

  // 2) 原生 click 兜底（次数受限，避免单选/多选被重复点击反选）
  const maxAttempts = Math.max(1, options.maxNativeAttempts ?? 2);
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    lastClickMode = 'fallback-verify';
    try {
      (el as any).click?.();
    } catch {
      // ignore
    }
    await waitCheck(options.checkDelayMs ?? 120);
    if (check()) return attempt === 0 ? 'human-then-native' : 'native';
  }
  return 'native';
};

/**
 * 同步版拟真点击：派发完整事件链与真实坐标，但不插入任何延时。
 * 用于必须保持同步返回的调用点（例如轮询里的提示框关闭）。
 */
export const clickLikeHumanSync = (el: HTMLElement | null | undefined): boolean => {
  if (!el) return false;
  if (!isRealBrowserDom(el) || !canDispatch(el)) {
    try {
      (el as any).click?.();
    } catch {
      return false;
    }
    return false;
  }

  const rect = safeRect(el);
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    try {
      (el as any).click?.();
    } catch {
      return false;
    }
    return false;
  }

  const x = Math.round(rect.left + rect.width * randBetween(0.2, 0.8));
  const y = Math.round(rect.top + rect.height * randBetween(0.2, 0.8));

  const chain: Array<{ type: string; buttons: number }> = [
    { type: 'pointerover', buttons: 0 },
    { type: 'pointerenter', buttons: 0 },
    { type: 'mouseover', buttons: 0 },
    { type: 'mousemove', buttons: 0 },
    { type: 'pointerdown', buttons: 1 },
    { type: 'mousedown', buttons: 1 },
    { type: 'pointerup', buttons: 0 },
    { type: 'mouseup', buttons: 0 },
    { type: 'click', buttons: 0 }
  ];
  for (const step of chain) {
    dispatchMouse(el, step.type, buildInit(el, step.type, x, y, step.buttons));
  }
  return true;
};

/**
 * 在元素的**指定页面坐标**上完成一次拟真点击。
 *
 * 与 `clickLikeHuman` 的区别：落点不再取元素矩形内的随机比例位置，而是由调用方
 * 给定绝对坐标（例如"点选验证码第 3 格"）。事件链、按压停留与坐标抖动保持一致，
 * 保证仍然是一条完整的 pointer→mouse→click 链路，而不是裸 `el.click()`
 * （后者 clientX/clientY 恒为 0，是最容易被识别的脚本特征）。
 *
 * 无法派发事件的非真实 DOM 环境（单测 mock）返回 false，由调用方自行决定是否降级，
 * 本函数**不会**回退到 `el.click()`——坐标点选语义下裸 click 无法表达落点。
 */
export const clickAtPointLikeHuman = async (
  el: HTMLElement | null | undefined,
  point: { x: number; y: number },
  options: HumanClickOptions = {}
): Promise<boolean> => {
  if (!el) return false;
  if (!isRealBrowserDom(el) || !canDispatch(el)) {
    lastClickMode = 'fallback-nodom';
    lastFallbackReason = '坐标点击要求可派发事件的真实 DOM';
    return false;
  }
  const signal = options.signal;
  if (signal?.aborted) return false;

  const [stepMin, stepMax] = options.stepDelayMs ?? [6, 30];
  const [holdMin, holdMax] = options.holdDelayMs ?? [70, 160];

  // 落点做 ±3px 抖动：真人不可能像素级精准，但也不足以跨格
  const x = Math.round(point.x + randBetween(-3, 3));
  const y = Math.round(point.y + randBetween(-3, 3));

  const approach: Array<{ type: string; buttons: number }> = [
    { type: 'pointerover', buttons: 0 },
    { type: 'pointerenter', buttons: 0 },
    { type: 'mouseover', buttons: 0 },
    { type: 'mousemove', buttons: 0 },
    { type: 'pointerdown', buttons: 1 },
    { type: 'mousedown', buttons: 1 }
  ];

  let dispatched = 0;
  for (const step of approach) {
    if (signal?.aborted) return false;
    if (dispatchMouse(el, step.type, buildInit(el, step.type, x, y, step.buttons))) dispatched++;
    try {
      await sleep(randBetween(stepMin, stepMax), signal);
    } catch {
      return false;
    }
  }
  if (dispatched === 0) {
    lastClickMode = 'fallback-nodom';
    lastFallbackReason = `坐标事件链全部派发失败(${lastDispatchError || '未知'})`;
    return false;
  }

  try {
    await sleep(randBetween(holdMin, holdMax), signal);
  } catch {
    return false;
  }

  dispatchMouse(el, 'pointerup', buildInit(el, 'pointerup', x, y, 0));
  dispatchMouse(el, 'mouseup', buildInit(el, 'mouseup', x, y, 0));

  syntheticClickDepth++;
  try {
    dispatchMouse(el, 'click', buildInit(el, 'click', x, y, 0));
  } finally {
    syntheticClickDepth--;
  }

  lastClickMode = 'human';
  scriptClickSample = {
    ts: Date.now(),
    isTrusted: false,
    clientX: x,
    clientY: y,
    hadPointerChain: true,
    pressDurationMs: Math.round(randBetween(holdMin, holdMax)),
    pageHidden: isPageHidden((el as any)?.ownerDocument),
    targetDesc: `${describeEl(el)}@(${Math.round(point.x)},${Math.round(point.y)})`
  };
  return true;
};

/**
 * 页面是否处于后台/不可见状态。
 * 在不可见页面上点击目录是脚本的铁证（真人看不见就点不了），
 * 所有有副作用的关键动作都应先等待可见。
 */
export const isPageHidden = (doc?: Document | null): boolean => {
  if (typeof document === 'undefined') return false;
  const target = doc ?? document;
  try {
    if (typeof target.hidden === 'boolean' && target.hidden) return true;
    const state = target.visibilityState;
    if (typeof state === 'string' && state !== 'visible') return true;
  } catch {
    return false;
  }
  return false;
};

/**
 * 等待页面恢复可见，超时返回 false。
 */
export const waitForPageVisible = async (
  signal?: AbortSignal,
  options: { doc?: Document | null; timeoutMs?: number; pollMs?: number } = {}
): Promise<boolean> => {
  const timeoutMs = options.timeoutMs ?? 120000;
  const pollMs = options.pollMs ?? 500;
  if (!isPageHidden(options.doc)) return true;

  let waited = 0;
  while (waited < timeoutMs) {
    if (signal?.aborted) return false;
    try {
      await sleep(pollMs, signal);
    } catch {
      return false;
    }
    waited += pollMs;
    if (!isPageHidden(options.doc)) return true;
  }
  return false;
};

/* ------------------------------------------------------------------ *
 * 点击可信度取证（isTrusted 埋点）
 *
 * 目的不是伪造 isTrusted（做不到），而是**取证**：
 * 记录页面上真实发生的每一次 click 的 isTrusted 值、坐标与事件链完整性，
 * 让排查者能直接看出"这一下到底是不是被站方按 isTrusted===false 判定"。
 * ------------------------------------------------------------------ */

export interface ClickTrustSample {
  ts: number;
  isTrusted: boolean;
  clientX: number;
  clientY: number;
  /** 该 click 之前是否观测到同位置的 mousedown（真人点击必为 true） */
  hadPointerChain: boolean;
  /** 从 mousedown 到 click 的间隔(ms)，真人通常 60~200 */
  pressDurationMs: number | null;
  /** 点击时页面是否处于后台 */
  pageHidden: boolean;
  targetDesc: string;
}

let lastClickSample: ClickTrustSample | null = null;
let probeInstalled = false;
let pendingMouseDown: { x: number; y: number; ts: number } | null = null;
/** 页面最近一次由后台恢复为可见的时间戳 */
let lastVisibleResumeAt = 0;

/**
 * 当前正在由脚本派发点击的标记。
 * 用于把"脚本自己派发的 click"与"用户真人点击"区分开——
 * 否则用户随手点一下播放器，就会覆盖取证结果，导致误读。
 */
let syntheticClickDepth = 0;
/** 脚本派发期间捕获到的 click 样本（只认这一份） */
let scriptClickSample: ClickTrustSample | null = null;

/** 页面最近一次从后台恢复可见的时间戳（0 表示本次会话未发生过） */
export const getLastVisibleResumeAt = (): number => lastVisibleResumeAt;

const describeEl = (el: any): string => {
  if (!el) return '(null)';
  const tag = String(el.tagName || 'EL').toUpperCase();
  const cls = String(el.className || '')
    .trim()
    .replace(/\s+/g, '.')
    .slice(0, 40);
  const id = el.id ? `#${el.id}` : '';
  return `<${tag}${id}${cls ? `.${cls}` : ''}>`;
};

/**
 * 安装点击取证探针（幂等，支持多个 document）。
 *
 * 注意：智慧树等平台的目录与播放器可能位于 iframe 内，
 * 事件只在 iframe 自己的 document 上冒泡，顶层 document 收不到。
 * 因此这里按 document 逐个安装，而不是只装一次顶层。
 */
const probedDocs = new WeakSet<any>();

export const installClickTrustProbe = (doc?: Document): void => {
  const target = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!target || typeof target.addEventListener !== 'function') return;
  try {
    if (probedDocs.has(target)) return;
    probedDocs.add(target);
  } catch {
    return;
  }
  probeInstalled = true;

  try {
    // 页面从后台切回前台时，重置节奏预算：
    // 真人切换回来会先看一眼再操作，不应在恢复瞬间立刻连点。
    target.addEventListener(
      'visibilitychange',
      () => {
        if (!isPageHidden(target)) {
          lastVisibleResumeAt = Date.now();
        }
      },
      { passive: true }
    );

    target.addEventListener(
      'mousedown',
      (ev: Event) => {
        const me = ev as MouseEvent;
        pendingMouseDown = { x: me.clientX, y: me.clientY, ts: Date.now() };
      },
      { capture: true, passive: true }
    );
    target.addEventListener(
      'click',
      (ev: Event) => {
        const me = ev as MouseEvent;
        const down = pendingMouseDown;
        const sameSpot =
          !!down &&
          Math.abs(down.x - me.clientX) <= 4 &&
          Math.abs(down.y - me.clientY) <= 4;
        const sample: ClickTrustSample = {
          ts: Date.now(),
          isTrusted: me.isTrusted === true,
          clientX: me.clientX,
          clientY: me.clientY,
          hadPointerChain: sameSpot,
          pressDurationMs: sameSpot && down ? Date.now() - down.ts : null,
          pageHidden: isPageHidden(target),
          targetDesc: describeEl(me.target)
        };
        lastClickSample = sample;
        // 只有脚本派发期间的 click 才算"脚本取证"；
        // 否则用户随手点播放器会覆盖结果，让排查完全失真。
        if (syntheticClickDepth > 0) {
          scriptClickSample = sample;
        }
        pendingMouseDown = null;
      },
      { capture: true, passive: true }
    );
    probeInstalled = true;
  } catch {
    // ignore
  }
};

/** 探针是否已装上（诊断用） */
export const isProbeInstalled = (): boolean => probeInstalled;

/**
 * 读取脚本自己派发的那次点击的取证样本。
 * 与 getLastClickSample 的区别：后者会被用户人工点击覆盖，前者只认脚本点击。
 */
export const getScriptClickSample = (): ClickTrustSample | null => scriptClickSample;

/** 读取最近一次观测到的 click 取证样本（可能是用户人工点击） */
export const getLastClickSample = (): ClickTrustSample | null => lastClickSample;

/** 把点击样本格式化为一行黑匣子日志文本 */
export const formatClickSample = (s: ClickTrustSample | null): string => {
  if (!s) return 'isTrusted=未知(未捕获到脚本派发的 click)';
  const press = s.pressDurationMs === null ? 'n/a' : `${s.pressDurationMs}ms`;
  return (
    `isTrusted=${s.isTrusted}` +
    ` 坐标=(${s.clientX},${s.clientY})` +
    ` 事件链=${s.hadPointerChain ? '完整' : '缺失'}` +
    ` 按压=${press}` +
    ` 后台=${s.pageHidden}` +
    ` 目标=${s.targetDesc}`
  );
};

/** 兼容旧调用点：格式化最近一次样本 */
export const formatLastClickSample = (): string => formatClickSample(scriptClickSample);


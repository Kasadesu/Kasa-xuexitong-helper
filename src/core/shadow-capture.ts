/**
 * 捕获 closed shadow root。
 * * 事故背景（线上实拍）：
 *   [安全验证DOM] <div id="captchaYidun"></div>
 *   [安全验证指纹] 尺寸=1238x0 文本=""
 *
 * 网易易盾（Yidun）等验证码把整个弹窗渲染进 **mode: 'closed' 的 shadow root**：
 *   - host 元素的 outerHTML 是空的（影子内容不参与序列化）
 *   - `host.shadowRoot` 恒为 null（closed 模式对外永远不可见）
 *   - host 自身高度常为 0（影子内容绝对定位）
 * 于是页面侧 `querySelectorAll` 查不到 canvas / img / 指令文字，
 * 取图与取指令全部拿到空值——这正是"识别不到点选类验证"的根因，
 * 与选择器、正则、嵌套层级都无关。
 *
 * 唯一可行的突破点：**在影子根创建的那一刻接住它**。
 * `Element.prototype.attachShadow` 返回的 ShadowRoot 对象本身是真实存在的，
 * 只是 closed 模式下浏览器不再对外暴露引用；我们在调用返回时留一份引用即可。
 *
 * 边界与克制：
 *   - 只**读**取到的影子根（查询 canvas/img/文字），绝不修改其内容或样式；
 *   - 包装函数保持透明：原样透传参数与返回值，异常行为与原生一致；
 *   - `toString` 伪装成 native，降低被特征检测命中的概率；
 *   - 必须在 document-start 尽早安装，否则验证码先于我们创建影子根就抓不到。
 */

import { store } from '../store';

/** 已捕获的影子根（保留最近若干个，避免长会话无限增长） */
const capturedRoots: any[] = [];
const MAX_ROOTS = 40;

let hookInstalled = false;
let hookFailed = false;

/** 取页面侧真实 window（油猴沙箱下要用 unsafeWindow 才能改到页面原型链） */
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
 * 安装 attachShadow 钩子。幂等；重复调用无副作用。
 * @returns 是否安装成功（用于日志诊断）
 */
export const installShadowRootCapture = (): boolean => {
  if (hookInstalled) return true;
  if (hookFailed) return false;

  const win = getPageWindow();
  const proto = win?.Element?.prototype;
  if (!proto || typeof proto.attachShadow !== 'function') {
    hookFailed = true;
    return false;
  }

  try {
    const original = proto.attachShadow;
    const wrapper = function (this: any, init: any) {
      const root = original.call(this, init);
      try {
        if (root) {
          capturedRoots.push(root);
          if (capturedRoots.length > MAX_ROOTS) capturedRoots.shift();
        }
      } catch {
        // 记账失败绝不影响页面本身
      }
      return root;
    };
    try {
      // 伪装成原生函数，降低 attachShadow 被特征检测识别的概率
      Object.defineProperty(wrapper, 'toString', {
        value: () => 'function attachShadow() { [native code] }',
        configurable: true,
        writable: true
      });
    } catch {}
    proto.attachShadow = wrapper;
    hookInstalled = true;
    return true;
  } catch {
    hookFailed = true;
    return false;
  }
};

/** 是否已成功安装钩子（供诊断日志） */
export const isShadowRootCaptureInstalled = (): boolean => hookInstalled;

/** 取全部已捕获的影子根（拷贝，调用方不可污染内部状态） */
export const getCapturedShadowRoots = (): any[] => capturedRoots.slice();

/** 测试/切换课程时清空，避免把上一次的残留当成当前验证 */
export const clearCapturedShadowRoots = (): void => {
  capturedRoots.length = 0;
};

/** 判断一个 host/元素是否属于脚本自己的面板（绝不能把面板当成验证弹窗） */
const isHelperOwned = (el: any): boolean => {
  try {
    if (!el) return false;
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'kasa-helper-panel') return true;
    if (typeof el.closest === 'function' && el.closest('kasa-helper-panel, .kasa-card')) return true;
    const id = String(el.id || '');
    const cls = String(el.className || '');
    if (/kasa-|kasaHelper|helper-panel/i.test(`${id} ${cls}`)) return true;
  } catch {}
  return false;
};

/**
 * 找出与给定验证容器相关的影子根。
 *
 * 优先按 host 归属关系筛选（host === 容器 / 容器含 host / host 含容器）。
 *
 * 重要修复：**必须排除脚本自己面板的影子根**。
 * 线上实拍日志暴露过这个问题——`kasa-helper-panel` 自己是 Web Component，
 * 它的影子根也会被 attachShadow 钩子捕获；随后取文本时从面板影子根里
 * 读到了「等待安全验证 / 00:00 0%」这类状态文字，被当成验证指令，
 * 于是日志出现 `指令="智慧树视频课程 已暂停 等待安全验证..."` 这种荒谬结果。
 */
export const getRelatedShadowRoots = (dialog: any): any[] => {
  const all = getCapturedShadowRoots().filter((root) => !isHelperOwned(root?.host));
  if (!dialog || all.length === 0) return [];

  const related: any[] = [];
  for (const root of all) {
    const host: any = root?.host;
    if (!host) continue;
    try {
      if (
        host === dialog ||
        (typeof dialog.contains === 'function' && dialog.contains(host)) ||
        (typeof host.contains === 'function' && host.contains(dialog))
      ) {
        related.push(root);
      }
    } catch {
      // 跨边界访问异常，忽略该 root
    }
  }
  if (related.length > 0) return related;

  // 空壳兜底：容器没有可视子节点时，验证图可能在其他影子根里
  const looksEmpty =
    (() => {
      try {
        const childCount = dialog.children?.length ?? 0;
        const r = dialog.getBoundingClientRect?.();
        const hasArea = Boolean(r && r.width >= 32 && r.height >= 32);
        return childCount === 0 || !hasArea;
      } catch {
        return true;
      }
    })();
  return looksEmpty ? all : [];
};

/** 供诊断：已捕获的影子根里有多少是脚本自己的（正常情况下应被排除） */
export const countHelperShadowRoots = (): number =>
  getCapturedShadowRoots().filter((root) => isHelperOwned(root?.host)).length;

/**
 * 诊断：验证容器里的内容到底在哪。
 *
 * 线上实拍日志（`文本长度=0 shadowRoot=none 捕获影子根数=1`）说明验证图既不在
 * 页面 DOM、也不在 open shadow、也不在我们捕获到的影子根里。剩下的可能只有两种：
 *   ① 验证码用 **iframe** 渲染（易盾经典做法，主体在 cstaticdun.126.net）；
 *   ② 影子根在脚本装入之前就建好了，钩子错过。
 * 这个函数把结论直接写进日志，省得再靠猜。
 */
export const describeCaptchaContentSource = (dialog: any): string => {
  const parts: string[] = [];
  try {
    const childCount = dialog?.children?.length ?? 0;
    parts.push(`子节点=${childCount}`);
  } catch {
    parts.push('子节点=?');
  }
  try {
    parts.push(`openShadowRoot=${dialog?.shadowRoot ? 'yes' : 'no'}`);
  } catch {
    parts.push('openShadowRoot=?');
  }
  try {
    const roots = getRelatedShadowRoots(dialog);
    parts.push(`关联影子根=${roots.length}`);
  } catch {
    parts.push('关联影子根=?');
  }
  try {
    const frames = typeof dialog?.querySelectorAll === 'function'
      ? Array.from(dialog.querySelectorAll('iframe'))
      : [];
    parts.push(`对话框内iframe=${frames.length}`);
    for (const f of frames as any[]) {
      let srcHost = '';
      try {
        srcHost = new URL(String(f.src || '')).host;
      } catch {
        srcHost = String(f.src || '').slice(0, 40);
      }
      let sameOrigin = false;
      try {
        sameOrigin = Boolean(f.contentDocument);
      } catch {
        sameOrigin = false;
      }
      parts.push(`[${srcHost || 'about:blank'}${sameOrigin ? '/同源可读' : '/跨域不可读'}]`);
    }
  } catch {
    parts.push('对话框内iframe=?');
  }

  // 关键：验证 iframe 往往追加在 body 层，不在 dialog 内部
  try {
    const doc = dialog?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    const pageHit = findCaptchaFrameInDocument(doc);
    if (pageHit) {
      let host = '';
      try {
        host = new URL(pageHit.src).host;
      } catch {
        host = pageHit.src.slice(0, 40);
      }
      parts.push(
        `全页验证iframe=[${host}${pageHit.sameOrigin ? '/同源' : '/跨域'} ` +
          `${Math.round(pageHit.rect.width)}x${Math.round(pageHit.rect.height)}]`
      );
    } else {
      parts.push('全页验证iframe=无');
    }
  } catch {
    parts.push('全页验证iframe=?');
  }
  try {
    const r = dialog?.getBoundingClientRect?.();
    if (r) parts.push(`尺寸=${Math.round(r.width)}x${Math.round(r.height)}`);
  } catch {}
  return parts.join(' ');
};

/**
 * 收集验证容器内所有 iframe 的文档（仅同源可读的）。
 * 跨域 iframe 的 contentDocument 为 null，由调用方按"仅截屏可用"处理。
 */
export const collectSameOriginFrameDocs = (dialog: any, maxDepth = 2): Document[] => {
  const out: Document[] = [];
  const walk = (el: any, depth: number) => {
    if (!el || depth > maxDepth) return;
    try {
      const frames = typeof el.querySelectorAll === 'function' ? Array.from(el.querySelectorAll('iframe')) : [];
      for (const f of frames as any[]) {
        try {
          const doc = f.contentDocument;
          if (doc && typeof doc.querySelectorAll === 'function') {
            out.push(doc);
            walk(doc.documentElement, depth + 1);
          }
        } catch {
          // 跨域，跳过
        }
      }
    } catch {}
  };
  walk(dialog, 0);
  return out;
};

export interface FrameHit {
  el: any;
  rect: { left: number; top: number; width: number; height: number };
  src: string;
  sameOrigin: boolean;
}

/** 视为验证码 iframe 的域名/路径特征 */
const CAPTCHA_FRAME_SRC_RE =
  /cstaticdun|yidun|necaptcha|geetest|captcha|verify|aliyun|tencentcloud|captcha\.qq|nocaptcha|turing|gtimg|drag_ele|cap_union/i;

/**
 * 离屏 iframe 的提示只打印一次。
 *
 * 线上实拍：同一毫秒内刷了 3 条「仅发现离屏预加载 iframe」。
 * 原因是检测器每次轮询都会走到这里，而无条件写日志会把面板刷满，
 * 把真正有用的信息挤出视野。按内容去重即可（内容相同就不再重复）。
 */
const loggedOffscreenKeys = new Set<string>();
const shouldLogOffscreenOnce = (key: string): boolean => {
  if (loggedOffscreenKeys.has(key)) return false;
  loggedOffscreenKeys.add(key);
  if (loggedOffscreenKeys.size > 20) {
    const first = loggedOffscreenKeys.values().next().value;
    if (first !== undefined) loggedOffscreenKeys.delete(first);
  }
  return true;
};

/** 供测试与切换课程时重置 */
export const clearOffscreenLogKeys = (): void => {
  loggedOffscreenKeys.clear();
};

/**
 * 判断 iframe 是否"真的显示在屏幕上"。
 *
 * 线上实拍事故：
 *   <iframe id="tcptcha_iframe_dy" src=".../drag_ele.html">
 *   尺寸=300x150@(0,-100000)
 * 腾讯防水墙（turing.captcha.gtimg.com）会预先创建若干**离屏** iframe
 * （top 为大负数）用于加速加载，`drag_ele.html` 就是滑块模板。
 * 只看尺寸会把它们当成验证弹窗——取到的图是空白模板，算出的坐标也在屏幕外，
 * 点击必然无效。
 *
 * 判定：必须在视口内与可视区域有实质交集，且不在屏幕外。
 */
const isFrameOnScreen = (rect: { left: number; top: number; width: number; height: number }): boolean => {
  // 屏幕外定位（负大偏移 / 超远正偏移）直接排除
  if (rect.left < -4000 || rect.top < -4000) return false;
  if (rect.left > 30000 || rect.top > 30000) return false;

  let vw = 0;
  let vh = 0;
  try {
    vw = Number((globalThis as any)?.innerWidth) || 0;
    vh = Number((globalThis as any)?.innerHeight) || 0;
  } catch {}
  // 拿不到视口尺寸时退化为"只排除明显离屏"
  if (vw <= 0 || vh <= 0) return true;

  const overlapW = Math.min(rect.left + rect.width, vw) - Math.max(rect.left, 0);
  const overlapH = Math.min(rect.top + rect.height, vh) - Math.max(rect.top, 0);
  // 与视口至少要有 100×60 的可见交集，否则视为不可用
  return overlapW >= 100 && overlapH >= 60;
};

/**
 * 在**整页**里找验证码 iframe（不限于 dialog 内部）。
 *
 * 线上实拍关键线索：
 *   <div id="captchaYidun"><input type="hidden" name="NECaptchaValidate" value=""></div>
 * `#captchaYidun` 只是易盾的**校验令牌占位符**（一个隐藏 input + 宽 1238 高 0 的空 div），
 * 真正的验证 UI 是易盾往 **body 层**追加的跨域 iframe（cstaticdun.126.net）。
 * 因此在 dialog 内部递归查找永远找不到验证图——必须扫全页 iframe。
 *
 * 跨域 iframe 虽然读不到 `contentDocument`，但 `getBoundingClientRect()` 依然
 * 给出它在视口中的真实位置和尺寸，足以支撑"截屏 + 裁剪 + 坐标点击"。
 */
export const findCaptchaFrameInDocument = (doc: any): FrameHit | null => {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  let frames: any[] = [];
  try {
    frames = Array.from(doc.querySelectorAll('iframe'));
  } catch {
    return null;
  }

  const hits: FrameHit[] = [];
  const offscreen: string[] = [];
  for (const f of frames) {
    let src = '';
    try {
      src = String(f.src || f.getAttribute?.('src') || '');
    } catch {
      continue;
    }
    if (!CAPTCHA_FRAME_SRC_RE.test(src)) continue;

    let rect: any = null;
    try {
      rect = f.getBoundingClientRect?.();
    } catch {
      continue;
    }
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) continue;
    // 验证 iframe 一定有可观面积；隐藏的预加载 iframe 直接跳过
    if (rect.width < 120 || rect.height < 80) continue;

    const box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    // 离屏预加载模板（腾讯防水墙常见）不是真正的验证弹窗
    if (!isFrameOnScreen(box)) {
      offscreen.push(
        `${Math.round(rect.width)}x${Math.round(rect.height)}@(${Math.round(rect.left)},${Math.round(rect.top)})`
      );
      continue;
    }

    let sameOrigin = false;
    try {
      sameOrigin = Boolean(f.contentDocument);
    } catch {
      sameOrigin = false;
    }
    hits.push({ el: f, rect: box, src, sameOrigin });
  }

  if (hits.length === 0) {
    if (offscreen.length > 0 && shouldLogOffscreenOnce(offscreen.join('|'))) {
      store.addLog(
        `[验证iframe] 仅发现离屏预加载 iframe（${offscreen.join(', ')}），已忽略；等待真正的验证弹窗出现`,
        'info'
      );
    }
    return null;
  }
  // 取面积最大的那个：验证面板通常最大，其他可能是埋点小 iframe
  hits.sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);
  return hits[0];
};

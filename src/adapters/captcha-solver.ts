import { sleep } from '../core/lifecycle';
import { clickAtPointLikeHuman } from '../core/human-input';
import {
  collectSameOriginFrameDocs,
  describeCaptchaContentSource,
  getRelatedShadowRoots
} from '../core/shadow-capture';
import { store } from '../store';
import { captureVisibleTabViaExtension, isChromeExtensionRuntime } from './extension-bridge';
import { queryCaptchaVisionTarget, queryCaptchaVisionTargetTwoPass } from './ai-solver/captcha-vision';

/**
 * 点选类安全验证的"参与"链路（默认关闭，由 store.config.captchaAutoSolve 控制）。
 *
 * 边界：
 *   - 只处理"请点击图中某个字符/图形"这一类**点选**验证；滑块轨迹、短信/邮箱验证码、
 *     接口重放一概不处理，检测到这类验证直接返回失败，交给人工。
 *   - 单次验证最多尝试 2 次（`MAX_AUTO_ATTEMPTS`），失败即停止，不做无限重试。
 *   - 任何环节失败（无扩展截屏能力、模型不支持图片、坐标越界）都返回失败原因，
 *     由调用方回到"暂停并提示人工"的既有安全行为。
 */

const MAX_AUTO_ATTEMPTS = 2;

export interface CaptchaSolveAttempt {
  ok: boolean;
  /** 失败原因码，便于日志归类 */
  reason?: string;
  detail?: string;
}

/**
 * 判断提示是否为"复合约束题"，值得走两段式拆解。
 *
 * 线上实测的难度分布：
 *   · 「请点击最右侧的蓝色数字9」          —— 单约束，单段式通常够
 *   · 「请点击小写j颜色一样的大写I」        —— 颜色 + 大小写，两个约束
 *   · 「请点击红色小写o朝向一样的数字4」    —— 颜色 + 大小写 + 旋转，三个约束
 * 后两类是 flash 级模型出错的主要场景：它常只满足其中一两条就去选，
 * 于是选中颜色不对或角度不对的干扰项。
 *
 * 判定：提示里出现 2 个以上的"约束维度"即视为复合题。
 */
export const isCompoundCaptchaInstruction = (instruction: string): boolean => {
  const t = String(instruction || '');
  if (!t) return false;
  let dims = 0;
  // 颜色：具体色名，或"颜色一样/同色"这种相对指代
  if (/红|黄|绿|蓝|粉|灰|紫|黑|白|橙|青|颜色|同色/.test(t)) dims++;
  if (/大写|小写/.test(t)) dims++; // 大小写
  if (/朝向|正向|侧向|倒转|倒置|旋转|正的|斜/.test(t)) dims++; // 旋转
  if (/字母|数字|汉字|符号/.test(t)) dims++; // 字符类别
  if (/依次|逐个|先后/.test(t)) dims++; // 多目标
  return dims >= 2;
};

/**
 * 取图结果 + 它自己的几何基准。
 *
 * **这是坐标正确性的关键**。线上实拍 `DIALOG_STILL_VISIBLE`（点击已派发但验证没通过），
 * 根因就是取图与坐标用了两套几何：
 *   · `img-gm-xhr` 取到的是 `<img>` 的**原始图片文件**（例如 300×150）
 *   · 而点坐标却按 `rectOfIncludingDescendants(container)` 的**容器矩形**换算
 * 二者在图片被 CSS 缩放（width:100%）、容器含内边距、或验证图并非铺满容器时
 * 都不等价，落点会系统性偏移——点歪了，验证自然不通过。
 *
 * 因此取图时必须一并返回"这张图对应的那个元素在视口中的矩形"，
 * 坐标换算只用这个矩形，保证模型看到的归一化坐标系与点击坐标系完全一致。
 */
export interface CaptchaImageResult {
  image: string;
  /** 该图像对应的元素在视口中的矩形（归一化坐标的分母） */
  rect: { left: number; top: number; width: number; height: number };
  channel: CaptchaCaptureChannel;
}

/**
 * 求某个元素的可点击矩形；失败则退到容器矩形。
 * 优先用元素自身矩形，因为它才是图片真正绘制的位置。
 */
const rectOfElementOr = (
  el: any,
  fallback: { left: number; top: number; width: number; height: number }
): { left: number; top: number; width: number; height: number } => {
  try {
    const r = el?.getBoundingClientRect?.();
    if (r && Number.isFinite(r.width) && Number.isFinite(r.height) && r.width >= 24 && r.height >= 24) {
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
  } catch {}
  return fallback;
};

/**
 * 把失败原因翻译成**可行动的处置建议**，直接显示在面板上。
 *
 * 用户看到「点选验证自动处理失败（NOT_JSON）」时无从判断下一步该做什么；
 * 明确告诉他"是模型拒绝执行（换模型才有意义）"还是"模型看懂了但格式没跟上"
 * 还是"图是空白的（取图问题）"，才能决定是否需要继续折腾。
 */
export const describeCaptchaSolveFailure = (reason?: string, detail?: string): string => {
  const r = String(reason || '');
  const d = String(detail || '');
  switch (r) {
    case 'REFUSED':
      return '模型拒绝执行该任务（能力/策略限制）——继续调提示词无效，需更换指令跟随更好的多模态模型';
    case 'ANALYSIS_ONLY':
      return '模型看懂了图但没按格式输出坐标（格式问题）——可尝试更换模型或重试';
    case 'BLANK_IMAGE':
      return '模型报告图片空白（多为取图链路问题，非模型问题）——请把该行日志反馈排查';
    case 'NO_IMAGE_SOURCE':
      return `没能取到验证图（${d || '原因未知'}）——若是跨域 iframe 需改用扩展版`;
    case 'CROSS_ORIGIN_FRAME_NEEDS_EXTENSION':
      return '验证内容在跨域 iframe 内，油猴版无法截屏取图——请改用 Chrome 扩展版';
    case 'NO_BASE_URL':
    case 'NO_MODEL':
      return '未配置视觉模型或 Base URL——请在「AI 设置」中补齐';
    case 'MODEL_NOT_FOUND':
      return '模型判定图中找不到目标';
    case 'COORDS_OUT_OF_RANGE':
      return '模型给出的坐标越界（判断不可靠），已放弃以免点错位置';
    case 'DIALOG_STILL_VISIBLE':
      return '已尝试点击但验证弹窗未关闭';
    default:
      return '原因未归类';
  }
};

/**
 * 从 iframe 的 src 推断验证类型。
 *
 * 腾讯防水墙（turing.captcha.gtimg.com）按模板分文件：
 *   drag_ele.html  → 滑块（拖动元素）
 *   cap_union_*    → 统一验证入口（可能是点选）
 * 实测里页面同时存在多个离屏模板 iframe，只看"有没有 iframe"会把滑块模板
 * 误当成点选验证。这里先按 src 判断，判断不了才交给视觉模型。
 */
export type CaptchaFrameKind = 'slider' | 'click' | 'unknown';

export const inferCaptchaKindFromFrameSrc = (src: string): CaptchaFrameKind => {
  const s = String(src || '');
  if (/drag[_\-]?ele|slide|slider|drag\.html/i.test(s)) return 'slider';
  if (/cap_union|click|point|select|choose/i.test(s)) return 'click';
  return 'unknown';
};

/** 是否属于"点选图形/字符"式验证指令 */
export const isClickStyleCaptchaInstruction = (text: string): boolean => {
  const txt = String(text || '').replace(/\s+/g, ' ').trim();
  if (!txt) return false;
  // 滑块类明确排除
  if (/拖动滑块|滑动到最右|向右拖动|拖动下方滑块|完成拼图|滑块/.test(txt)) return false;
  if (/短信验证码|邮箱验证码|获取验证码|输入验证码|请输入验证码/.test(txt)) return false;
  const clickish = /请点击|依次点击|点击图中|点选|选出/.test(txt);
  return clickish;
};

/**
 * 验证容器是**跨域 iframe** 时，指令文字读不到，但验证图仍然可以截。
 *
 * 现实中易盾（cstaticdun.126.net）、极验等把整个面板放进跨域 iframe，
 * 页面 JS 永远读不到里面"请点击绿色大写 F 朝向一样的数字 5"这行字。
 * 此时不该直接放弃——把整张 iframe 截图交给多模态模型，让它**同时**读出
 * 指令文字并定位目标，是唯一可行的路径。
 *
 * 判定口径：容器是 iframe 且非同一源（contentDocument 不可读）。
 */
export const isCrossOriginCaptchaFrame = (dialog: HTMLElement | null): boolean => {
  if (!dialog) return false;
  try {
    const tag = String((dialog as any).tagName || '').toUpperCase();
    if (tag !== 'IFRAME') return false;
    // contentDocument 可读 → 同源，能直接查 DOM，无需视觉兜底
    if ((dialog as any).contentDocument) return false;
    return true;
  } catch {
    // 访问 contentDocument 抛异常 = 跨域
    return String((dialog as any)?.tagName || '').toUpperCase() === 'IFRAME';
  }
};

const rectOf = (el: HTMLElement): { left: number; top: number; width: number; height: number } | null => {
  try {
    const r = (el as any).getBoundingClientRect?.();
    if (!r || !Number.isFinite(r.width) || !Number.isFinite(r.height)) return null;
    if (r.width < 32 || r.height < 32) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  } catch {
    return null;
  }
};

/**
 * 取容器矩形，**零高度时从内部可视元素反推**。
 *
 * 线上实拍：易盾 host `#captchaYidun` 是 1238×0（影子内容绝对定位，不撑开 host）。
 * 直接按 host 矩形取图会 `NO_DIALOG_RECT`，而屏幕上弹窗明明可见。
 * 这里在 host 无尺寸时，取内部所有可视 canvas/img/文字块的外接矩形并集。
 */
export const rectOfIncludingDescendants = (
  el: HTMLElement
): { left: number; top: number; width: number; height: number } | null => {
  const direct = rectOf(el);
  if (direct) return direct;

  const boxes: Array<{ left: number; top: number; width: number; height: number }> = [];
  const pushBox = (node: any) => {
    try {
      const r = node?.getBoundingClientRect?.();
      if (!r || !Number.isFinite(r.width) || !Number.isFinite(r.height)) return;
      if (r.width < 24 || r.height < 24) return;
      boxes.push({ left: r.left, top: r.top, width: r.width, height: r.height });
    } catch {}
  };

  // 自身 + 关联影子根里的可视元素
  for (const root of getRelatedShadowRoots(el)) {
    try {
      for (const node of Array.from(root.querySelectorAll('canvas, img') as any[])) pushBox(node);
      for (const node of Array.from(root.querySelectorAll('div, span, p') as any[])) {
        const txt = String(node?.textContent || '').trim();
        if (txt.length >= 4) pushBox(node);
      }
    } catch {}
  }
  try {
    for (const node of Array.from(el.querySelectorAll?.('canvas, img') ?? [])) pushBox(node);
  } catch {}
  try {
    for (const doc of collectSameOriginFrameDocs(el)) {
      for (const node of Array.from(doc.querySelectorAll('canvas, img') as unknown as any[])) pushBox(node);
    }
  } catch {}

  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));
  const right = Math.max(...boxes.map((b) => b.left + b.width));
  const bottom = Math.max(...boxes.map((b) => b.top + b.height));
  if (right - left < 32 || bottom - top < 32) return null;
  return { left, top, width: right - left, height: bottom - top };
};

/**
 * 把整页截图按目标矩形**精确**裁出来（不留 padding）。
 *
 * 归一化坐标必须与原矩形一一对应，任何边距都会让落点系统性偏移，
 * 因此不能复用题干截图那套带 padding 的裁剪实现。
 */
const cropExactly = async (
  fullDataUrl: string,
  rect: { left: number; top: number; width: number; height: number },
  viewport: { width: number; height: number }
): Promise<string | null> => {
  const doc: any = typeof document !== 'undefined' ? document : null;
  if (!doc || typeof doc.createElement !== 'function') return null;
  const ImageCtor: any = (doc.defaultView && doc.defaultView.Image) || (typeof Image !== 'undefined' ? Image : null);
  if (!ImageCtor) return null;

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 6000);
    const img = new ImageCtor();
    img.onload = () => {
      clearTimeout(timer);
      try {
        const imgW = img.naturalWidth || img.width || 0;
        const imgH = img.naturalHeight || img.height || 0;
        if (imgW <= 0 || imgH <= 0) return finish(null);
        const scaleX = viewport.width > 0 ? imgW / viewport.width : 1;
        const scaleY = viewport.height > 0 ? imgH / viewport.height : 1;
        const sx = Math.max(0, Math.floor(rect.left * scaleX));
        const sy = Math.max(0, Math.floor(rect.top * scaleY));
        const sw = Math.min(imgW - sx, Math.ceil(rect.width * scaleX));
        const sh = Math.min(imgH - sy, Math.ceil(rect.height * scaleY));
        if (sw <= 8 || sh <= 8) return finish(null);

        const MAX_SIDE = 1024;
        let outW = sw;
        let outH = sh;
        if (outW > MAX_SIDE || outH > MAX_SIDE) {
          const ratio = Math.min(MAX_SIDE / outW, MAX_SIDE / outH);
          outW = Math.max(1, Math.round(outW * ratio));
          outH = Math.max(1, Math.round(outH * ratio));
        }
        const canvas = doc.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext && canvas.getContext('2d');
        if (!ctx) return finish(null);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
        const out = canvas.toDataURL('image/jpeg', 0.92);
        finish(typeof out === 'string' && out.startsWith('data:image/') ? out : null);
      } catch {
        finish(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    try {
      img.src = fullDataUrl;
    } catch {
      finish(null);
    }
  });
};

/**
 * 把任意图片来源导出成 data URL（整图，不裁剪）。
 *
 * 用于 `<img src="...">` 这条路：同源图可以直接画进 canvas 导出；
 * 跨域图会触发 Tainted canvas，`toDataURL()` 抛异常，此时返回 null，
 * 由调用方改走 `GM_xmlhttpRequest` 取二进制。
 */
const exportImageSrcAsDataUrl = async (src: string): Promise<string | null> => {
  const doc: any = typeof document !== 'undefined' ? document : null;
  if (!doc || typeof doc.createElement !== 'function') return null;
  const ImageCtor: any =
    (doc.defaultView && doc.defaultView.Image) || (typeof Image !== 'undefined' ? Image : null);
  if (!ImageCtor) return null;

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 6000);
    const img = new ImageCtor();
    img.onload = () => {
      clearTimeout(timer);
      try {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (w <= 0 || h <= 0) return finish(null);
        const canvas = doc.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext && canvas.getContext('2d');
        if (!ctx) return finish(null);
        ctx.drawImage(img, 0, 0, w, h);
        // 跨域图在这里抛 SecurityError（Tainted canvas）
        const out = canvas.toDataURL('image/png');
        finish(typeof out === 'string' && out.startsWith('data:image/') ? out : null);
      } catch {
        finish(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    try {
      img.src = src;
    } catch {
      finish(null);
    }
  });
};

/** Blob → data URL（油猴环境不能用 fetch 拿跨域图，只能走 GM_xmlhttpRequest） */
const blobToImageDataUrl = (blob: any): Promise<string | null> =>
  new Promise((resolve) => {
    if (!blob || typeof FileReader === 'undefined') return resolve(null);
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 6000);
    try {
      const reader = new FileReader();
      reader.onloadend = () => {
        clearTimeout(timer);
        const out = typeof reader.result === 'string' ? reader.result : '';
        finish(out.startsWith('data:image/') ? out : null);
      };
      reader.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      reader.readAsDataURL(blob);
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });

/**
 * 用 GM_xmlhttpRequest 直接下载图片再转 base64。
 *
 * 这是**油猴版能否取到验证图的关键通道**：极验/易盾的验证图往往挂在图片 CDN 上，
 * 跨域且不带 CORS 头，页面内 canvas / fetch 都会被同源策略挡住，
 * 而油猴的 GM_xmlhttpRequest 不受 CORS 限制（vite.config 已 grant + @connect *）。
 */
const fetchImageViaGmXhr = (url: string, signal?: AbortSignal): Promise<string | null> => {
  // @ts-ignore
  const xhr = typeof GM_xmlhttpRequest !== 'undefined' ? GM_xmlhttpRequest : null;
  if (!xhr) return Promise.resolve(null);

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 9000);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        finish(null);
      },
      { once: true }
    );
    try {
      xhr({
        url,
        method: 'GET',
        responseType: 'blob',
        timeout: 9000,
        onload: async (res: any) => {
          clearTimeout(timer);
          if (res && res.status >= 200 && res.status < 300 && res.response) {
            const out = await blobToImageDataUrl(res.response);
            return finish(out);
          }
          finish(null);
        },
        onerror: () => {
          clearTimeout(timer);
          finish(null);
        },
        ontimeout: () => {
          clearTimeout(timer);
          finish(null);
        }
      });
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
};

/** 最近一次取图走通的渠道，供日志诊断（油猴 vs 扩展的差异全靠它定位） */
export type CaptchaCaptureChannel =
  | 'canvas'
  | 'img-data'
  | 'img-same-origin'
  | 'img-gm-xhr'
  | 'shadow-canvas'
  | 'shadow-img'
  | 'frame-canvas'
  | 'frame-img'
  | 'frame-src'
  | 'bg-image'
  | 'extension-screenshot'
  | 'none';

let lastCaptureChannel: CaptchaCaptureChannel = 'none';
let lastCaptureFailures: string[] = [];
/** 标记最近一次元素收集是否来自影子根（用于渠道命名） */
let lastCaptureUsedShadow = false;

const setLastCaptureUsedShadow = (v: boolean): void => {
  lastCaptureUsedShadow = v;
};
const getLastCaptureUsedShadow = (): boolean => lastCaptureUsedShadow;

/**
 * 判断像素缓冲区是否"实质单色"（空白画布的特征）。
 *
 * 线上实拍：`验证图已取到：渠道=canvas` 之后模型回答
 *   「图片看起来是完全空白的白底，没有任何可见的字母或图形」
 * 说明取到的 canvas 是**空白画布**——易盾的 popup 里常有多个 canvas
 * （测量尺寸用的、离屏合成的、真正绘图的），只取第一个尺寸达标的必然踩雷。
 *
 * 判据：三个通道的极差都很小 → 认为是纯色/空白。
 * 透明画布（alpha=0）的 rgb 全为 0，同样会被判为空白，符合预期。
 */
export const isUniformPixelBuffer = (data: Uint8ClampedArray | number[], pixelCount?: number): boolean => {
  const n = pixelCount ?? Math.floor(data.length / 4);
  if (n <= 0) return true;
  let minR = 255;
  let maxR = 0;
  let minG = 255;
  let maxG = 0;
  let minB = 255;
  let maxB = 0;
  const step = Math.max(1, Math.floor(n / 4096)); // 最多采样 4096 个像素
  for (let i = 0; i < n; i += step) {
    const off = i * 4;
    if (off + 2 >= data.length) break;
    const r = data[off];
    const g = data[off + 1];
    const b = data[off + 2];
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (g < minG) minG = g;
    if (g > maxG) maxG = g;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
  }
  const RANGE = 12;
  return maxR - minR < RANGE && maxG - minG < RANGE && maxB - minB < RANGE;
};

/**
 * 判断一个 canvas 是不是空白。
 * `getImageData` 抛异常（跨域污染）时返回 false —— 无法判断就按"非空白"处理，
 * 避免把有内容的图误丢弃。
 */
const isCanvasEffectivelyBlank = (canvas: HTMLCanvasElement): boolean => {
  try {
    const ctx: any = (canvas as any).getContext?.('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') return false;
    const w = canvas.width || 0;
    const h = canvas.height || 0;
    if (w < 8 || h < 8) return true;
    // 采中心 64×64 区域：验证图内容一定覆盖中心
    const sampleW = Math.min(64, w);
    const sampleH = Math.min(64, h);
    const sx = Math.max(0, Math.floor((w - sampleW) / 2));
    const sy = Math.max(0, Math.floor((h - sampleH) / 2));
    const img = ctx.getImageData(sx, sy, sampleW, sampleH);
    const data = img?.data;
    if (!data || data.length < 16) return false;
    return isUniformPixelBuffer(data, sampleW * sampleH);
  } catch {
    return false;
  }
};

/**
 * 在容器（含影子根）里提取 CSS background-image 的图片地址。
 *
 * 易盾点选验证的背景图经常不是 <img> 也不是 canvas，而是画在一个 div 的
 * background-image 上。只查 canvas/img 会漏掉这种。
 */
const collectBackgroundImageUrls = (dialog: HTMLElement, limit = 12): string[] => {
  const urls: string[] = [];
  const scopes: any[] = [];
  try {
    scopes.push(dialog);
  } catch {}
  try {
    scopes.push(...getRelatedShadowRoots(dialog));
  } catch {}

  const win: any = (() => {
    try {
      return (dialog as any)?.ownerDocument?.defaultView ?? (globalThis as any)?.window;
    } catch {
      return (globalThis as any)?.window;
    }
  })();

  for (const scope of scopes) {
    try {
      const nodes = Array.from(scope.querySelectorAll('*') as any[]).slice(0, 300);
      for (const el of nodes) {
        let bg = '';
        try {
          bg = win?.getComputedStyle?.(el)?.backgroundImage || '';
        } catch {}
        if (!bg || bg === 'none') continue;
        const re = /url\((['"]?)([^'")]+)\1\)/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(bg))) {
          const u = m[2];
          if (u && !urls.includes(u)) urls.push(u);
          if (urls.length >= limit) return urls;
        }
      }
    } catch {}
  }
  return urls;
};

/**
 * 在容器（含影子根）里统一查找元素。
 *
 * 为什么必须查影子根：易盾（Yidun）把整个弹窗放进 `mode: 'closed'` 的 shadow root，
 * host 的 outerHTML 是空的（`<div id="captchaYidun"></div>`，height=0），
 * 页面侧 `querySelectorAll` 连 canvas / img 都查不到。
 * 影子根通过 core/shadow-capture 在 attachShadow 时被接住，这里统一遍历。
 */
const collectFromDialogAndShadowRoots = <T extends Element>(
  dialog: HTMLElement,
  selector: string
): T[] => {
  const out: T[] = [];
  let usedShadow = false;

  try {
    const own = Array.from(dialog.querySelectorAll<T>(selector));
    out.push(...own);
  } catch {}

  try {
    for (const root of getRelatedShadowRoots(dialog)) {
      try {
        const found = Array.from(root.querySelectorAll(selector)) as T[];
        if (found.length > 0) usedShadow = true;
        out.push(...found);
      } catch {
        // 单个影子根访问失败不影响其它
      }
    }
  } catch {}

  setLastCaptureUsedShadow(usedShadow);
  return out;
};

export const getLastCaptchaCaptureInfo = (): {
  channel: CaptchaCaptureChannel;
  failures: string[];
} => ({ channel: lastCaptureChannel, failures: [...lastCaptureFailures] });

/**
 * 用 GM_xmlhttpRequest 抓取**跨域 iframe 自己的 HTML 源码**并提取验证素材。
 *
 * 为什么这条路值得走：跨域 iframe 的 `contentDocument` 读不到、截屏油猴也没有，
 * 但 `GM_xmlhttpRequest` 不受同源策略限制，可以直接把 iframe 的 src 文档取下来。
 * 易盾等平台虽然主体由 JS 渲染，其 HTML 里仍常残留：
 *   - 验证提示文字（"请点击绿色大写 F 朝向一样的数字 5"）
 *   - 背景图/图块地址（`<img src>`、`background-image: url(...)`、base64 data URI）
 * 拿到这些就能组成"指令 + 图片"交给视觉模型。
 *
 * 取不到时返回 null，由调用方回落为"提示人工"——绝不猜测。
 */
const fetchFrameAssetsViaGmXhr = async (
  frameSrc: string,
  signal?: AbortSignal
): Promise<{ instruction: string; imageDataUrl: string | null; note: string } | null> => {
  // @ts-ignore
  const xhr = typeof GM_xmlhttpRequest !== 'undefined' ? GM_xmlhttpRequest : null;
  if (!xhr || !frameSrc || !/^https?:\/\//i.test(frameSrc)) return null;

  const html = await new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (v: string | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), 9000);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        finish(null);
      },
      { once: true }
    );
    try {
      xhr({
        url: frameSrc,
        method: 'GET',
        timeout: 9000,
        onload: (res: any) => {
          clearTimeout(timer);
          if (res && res.status >= 200 && res.status < 300 && typeof res.responseText === 'string') {
            finish(res.responseText);
          } else {
            finish(null);
          }
        },
        onerror: () => {
          clearTimeout(timer);
          finish(null);
        },
        ontimeout: () => {
          clearTimeout(timer);
          finish(null);
        }
      });
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
  if (!html) return null;

  // 提取提示文字：从 HTML 里剥标签后找"请点击…"句子
  let instruction = '';
  try {
    const textOnly = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    instruction = extractCaptchaInstruction(textOnly);
  } catch {}

  // 提取候选图片地址（含 base64 data URI）
  let imageDataUrl: string | null = null;
  try {
    const dataUri = html.match(/data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/=]{200,}/);
    if (dataUri) {
      imageDataUrl = dataUri[0];
    } else {
      const urlCandidates: string[] = [];
      const bgRe = /url\(\s*['"]?(https?:\/\/[^'")\s]+)['"]?\s*\)/gi;
      let m: RegExpExecArray | null;
      while ((m = bgRe.exec(html))) urlCandidates.push(m[1]);
      const imgRe = /<img[^>]+src=["'](https?:\/\/[^"']+)["']/gi;
      while ((m = imgRe.exec(html))) urlCandidates.push(m[1]);
      // 优先挑像验证图的（尺寸大、含 captcha/verify 关键字）
      const preferred = urlCandidates.find((u) => /captcha|verify|slide|puzzle|bg|background/i.test(u));
      const target = preferred || urlCandidates[0];
      if (target) imageDataUrl = await fetchImageViaGmXhr(target, signal);
    }
  } catch {}

  return {
    instruction,
    imageDataUrl,
    note: `跨域iframe源码抓取：文字=${instruction ? '有' : '无'} 图片=${imageDataUrl ? '有' : '无'}`
  };
};

/**
 * 从一组 <img> 里取验证图（data: → 同源 → GM_xhr 三级）。
 * 影子树与 iframe 内复用同一套逻辑，避免两处实现漂移。
 */
const tryCaptureFromImages = async (
  imgs: HTMLImageElement[],
  usedShadow: boolean,
  signal?: AbortSignal
): Promise<{ result: string; el: HTMLImageElement } | null> => {
  for (const img of imgs) {
    let src = '';
    try {
      src = img.currentSrc || img.src || '';
    } catch {
      continue;
    }
    if (!src) continue;
    try {
      const r = img.getBoundingClientRect();
      // 图标/背景碎图不算验证图
      if (r.width < 40 || r.height < 20) continue;
    } catch {
      // 拿不到几何也继续尝试，宁多试一次
    }

    if (/^data:image\//.test(src)) {
      lastCaptureChannel = usedShadow ? 'shadow-img' : 'img-data';
      return { result: src, el: img };
    }
    if (!/^https?:\/\//i.test(src)) continue;

    const sameOrigin = await exportImageSrcAsDataUrl(src);
    if (sameOrigin) {
      lastCaptureChannel = usedShadow ? 'shadow-img' : 'img-same-origin';
      return { result: sameOrigin, el: img };
    }
    lastCaptureFailures.push('IMG_CORS_OR_CANVAS_TAINTED');

    const viaXhr = await fetchImageViaGmXhr(src, signal);
    if (viaXhr) {
      lastCaptureChannel = usedShadow ? 'shadow-img' : 'img-gm-xhr';
      return { result: viaXhr, el: img };
    }
    lastCaptureFailures.push(
      typeof (globalThis as any).GM_xmlhttpRequest === 'function' ? 'GM_XHR_FAIL' : 'NO_GM_XHR'
    );
  }
  return null;
};

/**
 * 取验证图区域图像（对外导出以便单测覆盖各条取图渠道）。
 *
 * 渠道优先级（按"准确度 + 通用性"排）：
 *   1. 弹窗内 `<canvas>` 直接导出——点选验证图多为页面程序化绘制，最准且跨环境可用；
 *   2. `<img src="data:...">` 直接用；
 *   3. `<img src="http(s)://...">` 同源：画进 canvas 导出；
 *   4. `<img>` 跨域：走 `GM_xmlhttpRequest`（**油猴版的主通道**）；
 *   5. 以上都失败且运行在 Chrome 扩展里：整页截屏 + 精确裁剪。
 *
 * 关键修复：原实现在第 3/4 步把矩形宽高传成 0 调用 cropExactly，
 * 尺寸校验恒不通过 → 该分支永远返回 null，导致油猴版完全取不到图。
 */
export const captureCaptchaImage = async (
  dialog: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
  signal?: AbortSignal
): Promise<string | null> => {
  const res = await captureCaptchaImageWithGeometry(dialog, rect, signal);
  return res ? res.image : null;
};

/**
 * 取图并返回**该图对应的几何矩形**（坐标换算的唯一依据）。
 *
 * 为什么不能只用容器矩形：`img-gm-xhr` 拿到的是 `<img>` 的原始图片文件，
 * 而容器矩形可能包含内边距、标题栏、按钮区，或图片被 CSS 缩放。
 * 用容器矩形换算归一化坐标，落点会系统性偏移——这正是线上
 * `DIALOG_STILL_VISIBLE`（点击已派发但验证没通过）的根因。
 */
export const captureCaptchaImageWithGeometry = async (
  dialog: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
  signal?: AbortSignal
): Promise<CaptchaImageResult | null> => {
  lastCaptureChannel = 'none';
  lastCaptureFailures = [];

  // 1) canvas 直接导出——**跳过空白画布**，继续试下一个
  //
  // 线上实拍：取到 canvas 后模型反馈「图片看起来是完全空白的白底」。
  // 易盾 popup 内常有多个 canvas（测量/离屏合成/真正绘图），
  // 只取第一个尺寸达标的会拿到空白图，白白消耗一次模型调用。
  const canvases = collectFromDialogAndShadowRoots<HTMLCanvasElement>(dialog, 'canvas');
  let blankCanvasSkipped = 0;
  for (const canvas of canvases) {
    try {
      const w = canvas.width || 0;
      const h = canvas.height || 0;
      if (w < 32 || h < 32) continue;
      if (isCanvasEffectivelyBlank(canvas)) {
        blankCanvasSkipped++;
        continue;
      }
      const url = canvas.toDataURL('image/png');
      if (typeof url === 'string' && url.startsWith('data:image/') && url.length > 200) {
        lastCaptureChannel = getLastCaptureUsedShadow() ? 'shadow-canvas' : 'canvas';
        // 在 return 之前记账：跳过数量是"为什么取的不是第一个 canvas"的唯一证据。
        // （写在循环外会因为这里提前 return 而永远执行不到——这里踩过一次。）
        if (blankCanvasSkipped > 0) {
          lastCaptureFailures.push(`BLANK_CANVAS_SKIPPED:${blankCanvasSkipped}`);
        }
        return {
          image: url,
          rect: rectOfElementOr(canvas, rect),
          channel: lastCaptureChannel
        };
      }
    } catch {
      lastCaptureFailures.push('CANVAS_TAINTED');
    }
  }
  if (canvases.length === 0) lastCaptureFailures.push('NO_CANVAS');
  else if (blankCanvasSkipped > 0) {
    lastCaptureFailures.push(`BLANK_CANVAS_SKIPPED:${blankCanvasSkipped}`);
  }

  // 2)~4) <img> 三条路
  const imgs = collectFromDialogAndShadowRoots<HTMLImageElement>(dialog, 'img');
  const usedShadowForImg = getLastCaptureUsedShadow();
  const imgResult = await tryCaptureFromImages(imgs, usedShadowForImg, signal);
  if (imgResult) {
    return {
      image: imgResult.result,
      // 用命中那张 <img> 自身的矩形，这才是图片真实绘制位置
      rect: rectOfElementOr(imgResult.el, rect),
      channel: lastCaptureChannel
    };
  }
  if (imgs.length === 0) lastCaptureFailures.push('NO_IMG');

  // 4.2) CSS background-image：易盾点选背景图常画在 div 的背景上
  try {
    const bgUrls = collectBackgroundImageUrls(dialog);
    if (bgUrls.length > 0) {
      for (const url of bgUrls) {
        if (/^data:image\//.test(url)) {
          lastCaptureChannel = 'bg-image';
          return { image: url, rect, channel: 'bg-image' };
        }
        if (!/^https?:\/\//i.test(url)) continue;
        const viaXhr = await fetchImageViaGmXhr(url, signal);
        if (viaXhr) {
          lastCaptureChannel = 'bg-image';
          return { image: viaXhr, rect, channel: 'bg-image' };
        }
      }
      lastCaptureFailures.push('BG_IMAGE_FETCH_FAIL');
    } else {
      lastCaptureFailures.push('NO_BG_IMAGE');
    }
  } catch {}

  // 4.5) 同源 iframe：易盾经典实现把整个验证面板放进 iframe
  const frameDocs = collectSameOriginFrameDocs(dialog);
  if (frameDocs.length === 0) {
    lastCaptureFailures.push('NO_SAME_ORIGIN_FRAME');
  } else {
    for (const frameDoc of frameDocs) {
      try {
        const frameCanvases = Array.from(frameDoc.querySelectorAll<HTMLCanvasElement>('canvas'));
        for (const canvas of frameCanvases) {
          try {
            const w = canvas.width || 0;
            const h = canvas.height || 0;
            if (w < 32 || h < 32) continue;
            const url = canvas.toDataURL('image/png');
            if (typeof url === 'string' && url.startsWith('data:image/') && url.length > 200) {
              lastCaptureChannel = 'frame-canvas';
              return { image: url, rect: rectOfElementOr(canvas, rect), channel: 'frame-canvas' };
            }
          } catch {
            lastCaptureFailures.push('FRAME_CANVAS_TAINTED');
          }
        }
        const frameImgs = Array.from(frameDoc.querySelectorAll<HTMLImageElement>('img'));
        const frameImgResult = await tryCaptureFromImages(frameImgs, false, signal);
        if (frameImgResult) {
          lastCaptureChannel = 'frame-img';
          return {
            image: frameImgResult.result,
            rect: rectOfElementOr(frameImgResult.el, rect),
            channel: 'frame-img'
          };
        }
      } catch {
        lastCaptureFailures.push('FRAME_SCAN_FAILED');
      }
    }
  }

  // 5) 扩展截屏兜底
  if (!isChromeExtensionRuntime()) {
    if (lastCaptureFailures.length === 0) lastCaptureFailures.push('NO_IMAGE_ELEMENT');
    // 所有渠道都失败：把"内容到底在哪"直接写进日志，省得下一次还要猜
    store.addLog(`[取图诊断] ${describeCaptchaContentSource(dialog)}`, 'warning');
    // 跨域 iframe 只有截屏一条路可走，明确告知用户该换扩展版
    if (isCrossOriginCaptchaFrame(dialog)) {
      lastCaptureFailures.push('CROSS_ORIGIN_FRAME_NEEDS_EXTENSION');
      store.addLog(
        '验证内容位于跨域 iframe，油猴版无法截屏取图；如需自动通过请改用 Chrome 扩展版',
        'warning'
      );
    }
    return null;
  }
  if (typeof window === 'undefined') return null;
  const cap = await captureVisibleTabViaExtension(signal);
  if (!cap.ok || !cap.dataUrl) {
    lastCaptureFailures.push(`EXT_CAPTURE_FAIL:${cap.code || 'UNKNOWN'}`);
    return null;
  }
  const cropped = await cropExactly(cap.dataUrl, rect, {
    width: Number(window.innerWidth) || 0,
    height: Number(window.innerHeight) || 0
  });
  if (!cropped) {
    lastCaptureFailures.push('EXT_CROP_EMPTY');
    return null;
  }
  lastCaptureChannel = 'extension-screenshot';
  // 整页截屏裁剪出来的图，其坐标系就是传入的 rect 本身
  return { image: cropped, rect, channel: 'extension-screenshot' };
};

/** 从弹窗文本中提取"该点第几个/点什么样的目标"这句指令 */
export const extractCaptchaInstruction = (dialogText: string): string => {
  const txt = String(dialogText || '').replace(/\s+/g, ' ').trim();
  if (!txt) return '';
  const m = txt.match(
    /(请点击[^。！!？?]{2,60}|依次点击[^。！!？?]{2,60}|点击图中[^。！!？?]{2,60}|请选出[^。！!？?]{2,60})/
  );
  if (m) return m[1].trim();
  return txt.slice(0, 60);
};

const CAPTCHA_TEXT_HINT_RE = /请点击|依次点击|点击图中|请选出|安全验证|行为验证|人机验证|安全校验/;

/**
 * 脚本自己的面板/日志文案特征——**绝不能**被当成验证指令。
 *
 * 线上实拍事故：日志出现
 *   指令="智慧树视频课程 已暂停 等待安全验证 / 00:00 0%"
 * 这段其实是脚本面板自己的进度栏文字。因为 `kasa-helper-panel` 是 Web Component，
 * 它的影子根也被 attachShadow 钩子捕获，随后被当成"验证弹窗的影子根"读了 textContent。
 * 面板里恰好含"安全验证"四个字，于是通过了语料正则。
 */
const HELPER_TEXT_RE =
  /等待安全验证|已暂停|刷课已暂停|检测到智慧树|待复核关键告警|运行日志|AI 设置|开始刷课|暂停刷课|面板已就绪|安全验证指纹|安全验证DOM|已开启点选验证|不做自动处理|黑匣子/;

/** 元素是否属于脚本自己的面板 */
const isHelperElement = (el: any): boolean => {
  try {
    if (!el) return false;
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'kasa-helper-panel') return true;
    if (typeof el.closest === 'function' && el.closest('kasa-helper-panel, .kasa-card')) return true;
    const id = String(el.id || '');
    const cls = String(el.className || '');
    if (/kasa-helper|kasa-card/i.test(`${id} ${cls}`)) return true;
  } catch {}
  return false;
};

/** body/html 这类容器文本等于整页，绝不能当验证文案来源 */
const isDocumentLevelElement = (el: any): boolean => {
  try {
    const tag = String(el?.tagName || '').toUpperCase();
    return tag === 'BODY' || tag === 'HTML';
  } catch {
    return false;
  }
};

/**
 * 取验证弹窗里"真正有文字的那个节点"的文本。
 *
 * 事故背景一（指令为空）：各平台验证弹窗结构随意，检测器按类名命中的可能只是
 * 空壳元素，真实文案在子孙或祖先里。
 * 事故背景二（指令读成面板文字）：`kasa-helper-panel` 自身的影子根被钩子捕获后
 * 被误当成验证弹窗，读出了「等待安全验证 / 00:00 0%」。
 *
 * 因此：自身 → 子孙 → 影子根 → 祖先，四步都要**排除脚本面板与 body/html**，
 * 并且拒绝含面板文案特征的结果。
 */
export const collectCaptchaText = (dialog: HTMLElement | null, maxDepth = 5): string => {
  if (!dialog) return '';
  const norm = (el: any): string => String(el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const usable = (txt: string): boolean =>
    Boolean(txt) &&
    txt.length <= 600 &&
    CAPTCHA_TEXT_HINT_RE.test(txt) &&
    // 面板/日志文案一律不算验证指令
    !HELPER_TEXT_RE.test(txt);

  // 1) 自身
  if (!isHelperElement(dialog)) {
    const own = norm(dialog);
    if (usable(own)) return own;
  }

  // 2) 子孙：跳过面板节点
  try {
    if (typeof dialog.querySelectorAll === 'function') {
      const descendants = Array.from(dialog.querySelectorAll<HTMLElement>('*')).slice(0, 200);
      for (const el of descendants) {
        if (isHelperElement(el)) continue;
        const txt = norm(el);
        if (usable(txt)) return txt;
      }
    }
  } catch {
    // 遍历失败继续找影子根
  }

  // 3) 影子根：易盾把弹窗放进 closed shadow root，
  //    host 的 innerText 恒为空，只有从捕获到的影子根里才能读到"请点击…"
  //    （getRelatedShadowRoots 已排除面板影子根）
  try {
    for (const root of getRelatedShadowRoots(dialog)) {
      try {
        const rootText = norm(root as any);
        if (usable(rootText)) return rootText;
        const inner = Array.from(root.querySelectorAll('*') as any[]).slice(0, 200);
        for (const el of inner) {
          if (isHelperElement(el)) continue;
          const txt = norm(el);
          if (usable(txt)) return txt;
        }
      } catch {
        // 单个影子根失败继续
      }
    }
  } catch {}

  // 4) 祖先：命中的可能是内部小节点。
  //    必须排除 body/html（整页文本）与面板祖先，否则会把面板状态栏读成指令。
  let cur: any = dialog;
  let depth = 0;
  while (cur && depth < maxDepth) {
    cur = cur.parentElement ?? null;
    depth++;
    if (!cur) break;
    if (isDocumentLevelElement(cur)) break;
    if (isHelperElement(cur)) break;
    const txt = norm(cur);
    if (usable(txt)) return txt;
  }

  // 5) 都没有：返回自身文本（可能为空），由调用方判失败
  return isHelperElement(dialog) ? '' : norm(dialog);
};

/** 在 (x,y) 视口坐标处找到真正接收点击的最上层元素 */
const resolveClickTarget = (doc: Document, x: number, y: number, fallback: HTMLElement): HTMLElement => {
  try {
    const el = (doc as any).elementFromPoint?.(x, y) as HTMLElement | null;
    if (el && (el as any).dispatchEvent) return el;
  } catch {}
  return fallback;
};

/**
 * 从命中元素向上找一个"真正的验证容器"。
 *
 * 事故背景：检测器按类名命中的往往是 `[id*="captcha"]` 这类**外壳**——
 * 它自己没有验证图、没有指令文字，尺寸也可能只是页面上一条细边。
 * 直接拿它取图会 `NO_CANVAS/NO_IMG`，拿它算坐标会把落点算到错误位置。
 *
 * 这里向上最多 6 层，挑第一个"同时含验证图（canvas / 尺寸足够的 img）
 * 和验证语料文字"的祖先作为真实容器；找不到则退回原元素。
 */
export const resolveCaptchaContainer = (dialog: HTMLElement | null): HTMLElement | null => {
  if (!dialog) return null;

  // 0) 容器本身就是 iframe：它就是要取图/算坐标的对象，内部跨域也读不进去
  try {
    if (String((dialog as any).tagName || '').toUpperCase() === 'IFRAME') return dialog;
  } catch {}

  /** 元素自身或其影子根里是否有验证图 */
  const hasVisual = (el: any): boolean => {
    const roots: any[] = [];
    try {
      if (typeof el.querySelectorAll === 'function') roots.push(el);
    } catch {}
    try {
      roots.push(...getRelatedShadowRoots(el));
    } catch {}

    for (const scope of roots) {
      try {
        const canvases = scope.querySelectorAll ? Array.from(scope.querySelectorAll('canvas')) : [];
        for (const c of canvases as any[]) {
          if ((c.width || 0) >= 32 && (c.height || 0) >= 32) return true;
        }
        const imgs = scope.querySelectorAll ? Array.from(scope.querySelectorAll('img')) : [];
        for (const i of imgs as any[]) {
          try {
            const r = i.getBoundingClientRect();
            if (r.width >= 40 && r.height >= 20) return true;
          } catch {}
        }
      } catch {}
    }
    return false;
  };
  const hasText = (el: any): boolean => {
    try {
      const t = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length > 0 && t.length <= 600 && CAPTCHA_TEXT_HINT_RE.test(t)) return true;
    } catch {}
    // 影子根里可能才有文字
    try {
      for (const root of getRelatedShadowRoots(el)) {
        const t = String((root as any)?.textContent || '').replace(/\s+/g, ' ').trim();
        if (t.length > 0 && t.length <= 600 && CAPTCHA_TEXT_HINT_RE.test(t)) return true;
      }
    } catch {}
    return false;
  };

  // 1) 自身就是完整容器（含影子内容）
  if (hasVisual(dialog) && hasText(dialog)) return dialog;

  // 2) 子孙：命中的常常是外层大容器，真容器在内部。
  //    取"最内层"的匹配节点——它才最贴合验证图的真实边界。
  let deepest: HTMLElement | null = null;
  try {
    if (typeof dialog.querySelectorAll === 'function') {
      const descendants = Array.from(dialog.querySelectorAll<HTMLElement>('*')).slice(0, 400);
      for (const el of descendants) {
        if (!hasVisual(el) || !hasText(el)) continue;
        if (!deepest) {
          deepest = el;
          continue;
        }
        try {
          if (typeof deepest.contains === 'function' && deepest.contains(el)) deepest = el;
        } catch {
          // contains 不可用时保留先命中的
        }
      }
    }
  } catch {}
  if (deepest) return deepest;

  // 3) 祖先：命中的可能是内部小节点
  let cur: any = dialog;
  let depth = 0;
  while (cur && depth <= 6) {
    cur = cur.parentElement ?? null;
    depth++;
    if (!cur) break;
    if (hasVisual(cur) && hasText(cur)) return cur as HTMLElement;
  }

  return dialog;
};

/**
 * 尝试用多模态模型完成一次点选验证。
 * 调用前必须已确认：开关已开启、指令属于点选类、弹窗当前可见。
 */
export const solveClickCaptchaOnce = async (
  dialog: HTMLElement,
  doc: Document,
  instruction: string,
  signal?: AbortSignal
): Promise<CaptchaSolveAttempt> => {
  if (signal?.aborted) return { ok: false, reason: 'ABORTED' };
  // 坐标必须映射到"真正含验证图的容器"上，用外壳算会整体偏移
  const container = resolveCaptchaContainer(dialog) || dialog;
  const rect = rectOfIncludingDescendants(container);
  if (!rect) return { ok: false, reason: 'NO_DIALOG_RECT' };

  let effectiveInstruction = instruction;
  let captured = await captureCaptchaImageWithGeometry(container, rect, signal);

  // 跨域 iframe 兜底：读不到 DOM、油猴也不能截屏 →
  // 用 GM_xmlhttpRequest 直接抓 iframe 的 HTML 源码，从中捞文字与图片。
  if (!captured && isCrossOriginCaptchaFrame(container)) {
    const frameSrc = String((container as any)?.src || '');
    const assets = await fetchFrameAssetsViaGmXhr(frameSrc, signal);
    if (assets) {
      store.addLog(`[跨域iframe] ${assets.note}`, 'info');
      if (assets.instruction && assets.instruction.length > 4) {
        effectiveInstruction = assets.instruction;
      }
      if (assets.imageDataUrl) {
        // 从 iframe 源码里捞到的图，其坐标系对应 iframe 自身矩形
        captured = { image: assets.imageDataUrl, rect, channel: 'frame-src' };
        lastCaptureChannel = 'frame-src';
      }
    }
  }

  if (!captured) {
    const info = getLastCaptchaCaptureInfo();
    store.addLog(
      `取验证图失败：渠道=${info.channel} 失败原因=${info.failures.join(',') || '未知'}`,
      'warning'
    );
    return {
      ok: false,
      reason: 'NO_IMAGE_SOURCE',
      detail: info.failures.join(',') || '未知'
    };
  }
  store.addLog(`验证图已取到：渠道=${getLastCaptchaCaptureInfo().channel}`, 'info');

  // 复合约束题走两段式（先清点全部字符，再按约束筛选）；
  // 单约束题直接用单段式，避免多花一次请求。
  const useTwoPass = isCompoundCaptchaInstruction(effectiveInstruction);
  if (useTwoPass) {
    store.addLog(`提示含多个约束（颜色/大小写/朝向等），启用两段式拆解`, 'info');
  }
  const vision = useTwoPass
    ? await queryCaptchaVisionTargetTwoPass(effectiveInstruction, captured.image, signal)
    : await queryCaptchaVisionTarget(effectiveInstruction, captured.image, signal);
  if (!vision.ok) return { ok: false, reason: vision.reason, detail: vision.detail };

  // 坐标换算**必须**用取图时那张图自己的矩形，而不是容器矩形。
  // 用容器矩形会在图片被缩放/容器含内边距时系统性偏移 →
  // 点击落点偏了 → 弹窗不关闭 → DIALOG_STILL_VISIBLE（线上实拍）。
  const geo = captured.rect;
  if (!geo || geo.width < 24 || geo.height < 24) {
    return { ok: false, reason: 'NO_DIALOG_RECT', detail: '取图几何无效' };
  }
  const clientX = Math.round(geo.left + vision.target.x * geo.width);
  const clientY = Math.round(geo.top + vision.target.y * geo.height);
  const target = resolveClickTarget(doc, clientX, clientY, container);
  store.addLog(
    `点选验证落点 (${clientX},${clientY})  基准矩形=${Math.round(geo.left)},${Math.round(geo.top)} ` +
      `${Math.round(geo.width)}x${Math.round(geo.height)} 归一化=(${vision.target.x},${vision.target.y})`,
    'info'
  );
  const clicked = await clickAtPointLikeHuman(target, { x: clientX, y: clientY }, { signal });
  if (!clicked) {
    return { ok: false, reason: 'CLICK_NOT_DISPATCHED', detail: vision.target.reason };
  }
  return { ok: true, detail: `点(${clientX},${clientY}) ${vision.target.reason}`.trim() };
};

/**
 * 带重试上限的点选验证处理入口。
 *
 * @param stillVisible 用于判定验证是否已被平台接受（弹窗消失）
 *
 * 关于"通过"的判定口径（重要）：
 * 线上实拍（01:35:53 落点 (715,290)，01:35:55 报"已自动通过"），
 * 而 7 分钟前**同一坐标**点击的结果是 `DIALOG_STILL_VISIBLE`。
 * 紧邻日志显示当时「仅命中外壳」「仅发现离屏预加载 iframe」——
 * 说明检测器那一刻**看不见**验证弹窗，而不是验证真的通过了。
 *
 * 把"看不见"当成"通过"是错的：弹窗重建、淡出动画、页面重绘都可能让
 * 检测器短暂失明。因此这里改成**要求正向确认**：
 *   连续两次检查都看不见，才算通过；只失明一次就继续等。
 * 这样既避免误报通过（不会让脚本在验证未过时恢复刷课），
 * 又不会因为一次瞬时遮挡就误判失败。
 */
export const solveClickCaptcha = async (
  dialog: HTMLElement,
  doc: Document,
  instruction: string,
  stillVisible: () => boolean,
  signal?: AbortSignal
): Promise<CaptchaSolveAttempt> => {
  let lastReason = '';
  let lastDetail = '';
  for (let attempt = 1; attempt <= MAX_AUTO_ATTEMPTS; attempt++) {
    if (signal?.aborted) return { ok: false, reason: 'ABORTED' };
    const res = await solveClickCaptchaOnce(dialog, doc, instruction, signal);
    if (!res.ok) {
      lastReason = res.reason || 'UNKNOWN';
      lastDetail = res.detail || '';
      store.addLog(
        `点选验证第 ${attempt}/${MAX_AUTO_ATTEMPTS} 次未成功：${lastReason}${lastDetail ? ` | ${lastDetail}` : ''}`,
        'warning'
      );
      // 这些原因重试无意义，直接放弃：
      //   NO_IMAGE_SOURCE / NO_DIALOG_RECT —— 取图链路的确定性问题
      //   NO_BASE_URL / NO_MODEL          —— 配置问题
      //   REFUSED                         —— 模型拒绝执行任务，重试只会继续被拒
      //   ANALYSIS_ONLY                   —— 分析对了但不给坐标，同一张图再问也一样
      //   BLANK_IMAGE                     —— 模型说图是空白，重问无效（要修取图）
      //   MODEL_NOT_FOUND / EMPTY_CONTENT / COORDS_OUT_OF_RANGE
      const noRetryReasons = [
        'NO_IMAGE_SOURCE',
        'NO_DIALOG_RECT',
        'NO_BASE_URL',
        'NO_MODEL',
        'NOT_JSON',
        'NOT_OBJECT',
        'REFUSED',
        'ANALYSIS_ONLY',
        'BLANK_IMAGE',
        'MODEL_NOT_FOUND',
        'EMPTY_CONTENT',
        'COORDS_OUT_OF_RANGE'
      ];
      if (noRetryReasons.includes(lastReason)) {
        return { ok: false, reason: lastReason, detail: lastDetail };
      }
      continue;
    }
    // 给平台校验留出时间等待结果（点选验证通常需要 1~3 秒反馈）
    try {
      await sleep(1800, signal);
    } catch {
      return { ok: false, reason: 'ABORTED' };
    }

    // 正向确认：连续两次都看不见弹窗才算通过。
    // 只失明一次（重建/动画/重绘）不足以判定通过。
    let confirmed = false;
    if (!stillVisible()) {
      try {
        await sleep(900, signal);
      } catch {
        return { ok: false, reason: 'ABORTED' };
      }
      confirmed = !stillVisible();
    }
    if (confirmed) {
      store.addLog('点选验证已通过（弹窗连续两次确认消失）', 'success');
      return { ok: true, detail: res.detail };
    }

    lastReason = 'DIALOG_STILL_VISIBLE';
    lastDetail = res.detail || '';
  }
  return { ok: false, reason: lastReason || 'EXHAUSTED', detail: lastDetail };
};

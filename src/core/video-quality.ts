import { store } from '../store';
import { isRealBrowserDom } from './human-input';

/**
 * 视频画质控制：通过播放器内部 API 把视频切到最低可用码率/清晰度。
 *
 * 设计原则（零 Hook、零 UI 模拟点击）：
 *   - 不修改任何原生原型链；
 *   - 不触发页面 UI 菜单点击，彻底避开 isTrusted 校验与风控误触；
 *   - 兼容油猴沙箱（unsafeWindow / Firefox wrappedJSObject）与多内核播放器：
 *       1. hls.js（levels / currentLevel / loadLevel）
 *       2. video.js qualityLevels() 插件
 *       3. video.js VHS representations()
 *       4. 超星等 video.js 分辨率插件（currentResolution / groupedSrc）
 *   - 按 <video> + currentSrc/src 维度去重：SPA 复用同一 <video> 切集换源后会自动重新生效；
 *   - 支持开播后异步补检（loadedmetadata / playing + 定时补检），避免 m3u8 尚未解析完时静默错过。
 */

export type QualitySwitchEngine =
  | 'hls'
  | 'qualityLevels'
  | 'vhsRepresentations'
  | 'resolutionSwitcher'
  | 'definiLines'
  | 'none';

export interface QualitySwitchResult {
  ok: boolean;
  /** 实际设置到的码率高度（如 360），未知时为 null */
  height: number | null;
  /** 可选码率档数 */
  levelCount: number;
  /** 命中的播放器内核 */
  engine?: QualitySwitchEngine;
  /** 选中的档位文案 */
  label?: string;
  /** 当前是否本就处于最低档 */
  alreadyLowest?: boolean;
  /** 失败原因 */
  reason?: string;
}

export interface SwitchQualityOptions {
  /** 单测环境下可显式放行（默认在非真实 DOM 跳过，避免影响既有单测） */
  forceInTest?: boolean;
  /** 静默模式（补检轮次中避免重复刷日志） */
  silentFailureLog?: boolean;
}

export interface ScheduleQualityOptions {
  signal?: AbortSignal;
  retryDelaysMs?: number[];
  forceInTest?: boolean;
  onSwitched?: (res: QualitySwitchResult) => void;
}

/** 按 <video> 节点记录最近一次成功切换对应的 src，支持 SPA 复用同一 <video> 换集重新切换 */
const switchedVideoSrcMap = new WeakMap<HTMLMediaElement, string>();

/** 记录已经提示过失败的原因，避免刷屏 */
let lastFailureLogged = '';

const unwrapObj = <T = any>(obj: T): T => {
  try {
    if (obj && typeof obj === 'object' && 'wrappedJSObject' in (obj as any) && (obj as any).wrappedJSObject) {
      return (obj as any).wrappedJSObject as T;
    }
  } catch {}
  return obj;
};

const getVideoSrcKey = (el: HTMLMediaElement): string => {
  try {
    return (el.currentSrc || el.src || '').trim() || '__default__';
  } catch {
    return '__default__';
  }
};

const getVideojsCandidates = (el: any): any[] => {
  const list: any[] = [];
  const push = (v: any) => {
    const raw = unwrapObj(v);
    if (raw && !list.includes(raw)) list.push(raw);
  };

  try {
    // @ts-ignore Tampermonkey sandbox host window
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) {
      // @ts-ignore
      push(unsafeWindow.videojs);
      // @ts-ignore
      push(unwrapObj(unsafeWindow)?.videojs);
    }
  } catch {}

  try {
    const win = el?.ownerDocument?.defaultView;
    if (win) {
      push(win.videojs);
      push(unwrapObj(win)?.videojs);
    }
  } catch {}

  try {
    const g: any = globalThis as any;
    push(g?.videojs);
  } catch {}

  return list;
};

/** 从 player 拿到实例（兼容油猴沙箱、Firefox wrappedJSObject、多 player 场景） */
const getPlayerCandidates = (el: HTMLMediaElement): any[] => {
  const list: any[] = [];
  const push = (p: any) => {
    const raw = unwrapObj(p);
    if (raw && !list.includes(raw)) list.push(raw);
  };

  const rawEl = unwrapObj(el as any);
  try {
    push(rawEl?.player);
  } catch {}
  try {
    push((el as any)?.player);
  } catch {}

  const elId = (() => {
    try {
      return (el.id || '').trim();
    } catch {
      return '';
    }
  })();

  const vjsList = getVideojsCandidates(el);
  for (const vjs of vjsList) {
    try {
      if (typeof vjs.getPlayer === 'function') {
        if (elId) push(vjs.getPlayer(elId));
        push(vjs.getPlayer(rawEl));
        push(vjs.getPlayer('vjs_container'));
        push(vjs.getPlayer('video'));
        push(vjs.getPlayer());
      }
    } catch {}

    try {
      const players = vjs.players;
      if (players && typeof players === 'object') {
        const allPlayers = Object.keys(players)
          .map((k) => unwrapObj(players[k]))
          .filter(Boolean);
        // 优先匹配包含当前 <video> 的 player 实例
        for (const p of allPlayers) {
          try {
            const pEl = typeof p.el === 'function' ? p.el() : p.el;
            if (pEl && (pEl === rawEl || pEl === el || pEl.contains?.(el) || pEl.contains?.(rawEl))) {
              push(p);
            }
          } catch {}
        }
        for (const p of allPlayers) {
          push(p);
        }
      }
    } catch {}
  }

  // 直接挂在 <video> 或宿主上的 hls 实例兜底
  try {
    if (rawEl?.hls) push({ hls: rawEl.hls });
  } catch {}

  return list;
};

/** 从 video.js player 取 HLS / VHS 内核对象（避免触发 video.js 5/6 的 tech(true) alert 弹窗） */
const getTech = (player: any): any => {
  try {
    if (player?.tech_) return unwrapObj(player.tech_);
    const t =
      typeof player?.tech === 'function'
        ? player.tech({ IWillNotUseThisInPlugins: true })
        : player?.tech;
    return unwrapObj(t) || null;
  } catch {
    return null;
  }
};

const getHlsInstance = (player: any): any => {
  const tech = getTech(player);
  try {
    const hls = unwrapObj(tech?.hls || tech?.vhs || player?.hls || player?.vhs || null);
    if (hls) return hls;
  } catch {}
  return null;
};

/** 在码率/清晰度列表中挑出最低的一档 */
export const pickLowestLevel = (
  levels: ArrayLike<any>
): { index: number; height: number | null } | null => {
  let best: { index: number; height: number | null; score: number } | null = null;
  const len = Number(levels?.length) || 0;
  for (let i = 0; i < len; i++) {
    const lv = levels[i] || {};
    const height = Number(lv.height) || 0;
    const bitrate = Number(lv.bitrate ?? lv.bandwidth) || 0;
    // 优先按分辨率高度比较，缺失时退化到码率/带宽
    const score = height > 0 ? height : bitrate;
    if (score <= 0) continue;
    if (!best || score < best.score) {
      best = { index: i, height: height > 0 ? height : null, score };
    }
  }
  return best ? { index: best.index, height: best.height } : null;
};

const pickLowestResolutionLabel = (groupedSrc: Record<string, any>): string | null => {
  const entries = Object.keys(groupedSrc || {}).filter(Boolean);
  if (entries.length <= 1) return null;

  const rankLabel = (raw: string): number => {
    const s = raw.toLowerCase().replace(/\s+/g, '');
    if (/流畅|省流|极速|低清|ld/.test(s)) return 10;
    if (/标清|普通|sd/.test(s)) return 20;
    const pMatch = s.match(/(\d{3,4})p/);
    if (pMatch) return 100 + Number(pMatch[1]);
    if (/^\d{3,4}$/.test(s)) return 100 + Number(s);
    if (/高清|hd/.test(s)) return 900;
    if (/超清|蓝光|原画|fhd|uhd|4k/.test(s)) return 1000;
    return 500;
  };

  let bestLabel: string | null = null;
  let bestRank = Infinity;
  for (const label of entries) {
    const r = rankLabel(label);
    if (r < bestRank) {
      bestRank = r;
      bestLabel = label;
    }
  }
  return bestLabel;
};

const trySwitchViaHlsJs = (player: any): QualitySwitchResult | null => {
  const hls = getHlsInstance(player);
  if (!hls) return null;

  let levels: any[] = [];
  try {
    levels = Array.isArray(hls.levels) ? hls.levels : [];
  } catch {
    levels = [];
  }
  if (levels.length === 0) return null;

  const lowest = pickLowestLevel(levels);
  if (!lowest) return null;

  let applied = false;
  try {
    try {
      hls.autoLevelEnabled = false;
    } catch {}
    hls.currentLevel = lowest.index;
    applied = true;
  } catch {
    applied = false;
  }

  if (!applied) {
    try {
      if (typeof hls.loadLevel === 'number') {
        hls.loadLevel = lowest.index;
        applied = true;
      }
    } catch {}
  }

  if (!applied) return null;
  const label = lowest.height ? `${lowest.height}P` : `第 ${lowest.index + 1} 档`;
  return { ok: true, height: lowest.height, levelCount: levels.length, engine: 'hls', label };
};

const trySwitchViaQualityLevels = (player: any): QualitySwitchResult | null => {
  if (typeof player?.qualityLevels !== 'function') return null;
  let ql: any = null;
  try {
    ql = unwrapObj(player.qualityLevels());
  } catch {
    ql = null;
  }
  const len = Number(ql?.length) || 0;
  if (len === 0) return null;

  const lowest = pickLowestLevel(ql);
  if (!lowest) return null;

  try {
    for (let i = 0; i < len; i++) {
      if (ql[i] && 'enabled' in ql[i]) {
        ql[i].enabled = i === lowest.index;
      }
    }
    const label = lowest.height ? `${lowest.height}P` : `第 ${lowest.index + 1} 档`;
    return {
      ok: true,
      height: lowest.height,
      levelCount: len,
      engine: 'qualityLevels',
      label
    };
  } catch {
    return null;
  }
};

const trySwitchViaVhsRepresentations = (player: any): QualitySwitchResult | null => {
  const tech = getTech(player);
  const vhs = unwrapObj(tech?.vhs || player?.vhs || tech?.hls || player?.hls || null);
  if (!vhs || typeof vhs.representations !== 'function') return null;

  let reps: any[] = [];
  try {
    const raw = vhs.representations();
    reps = Array.isArray(raw) ? raw : [];
  } catch {
    reps = [];
  }
  if (reps.length === 0) return null;

  const lowest = pickLowestLevel(reps);
  if (!lowest) return null;

  try {
    let toggled = false;
    for (let i = 0; i < reps.length; i++) {
      if (typeof reps[i]?.enabled === 'function') {
        reps[i].enabled(i === lowest.index);
        toggled = true;
      }
    }
    if (!toggled) return null;
    const label = lowest.height ? `${lowest.height}P` : `第 ${lowest.index + 1} 档`;
    return {
      ok: true,
      height: lowest.height,
      levelCount: reps.length,
      engine: 'vhsRepresentations',
      label
    };
  } catch {
    return null;
  }
};

const trySwitchViaResolutionSwitcher = (player: any): QualitySwitchResult | null => {
  if (typeof player?.currentResolution !== 'function') return null;
  try {
    const grouped = player?.groupedSrc?.label;
    if (!grouped || typeof grouped !== 'object') return null;
    const lowestLabel = pickLowestResolutionLabel(grouped);
    if (!lowestLabel) return null;
    const cur = player.currentResolution();
    if (cur?.label !== lowestLabel) {
      player.currentResolution(lowestLabel);
    }
    const numMatch = lowestLabel.match(/(\d{3,4})/);
    const height = numMatch ? Number(numMatch[1]) : null;
    return {
      ok: true,
      height,
      levelCount: Object.keys(grouped).length,
      engine: 'resolutionSwitcher',
      label: lowestLabel
    };
  } catch {
    return null;
  }
};

const isDefiniItemActive = (el: any): boolean => {
  try {
    if (el?.classList?.contains?.('active') || el?.classList?.contains?.('is-active') || el?.classList?.contains?.('selected')) {
      return true;
    }
    const cls = typeof el?.className === 'string' ? el.className : '';
    return /(?:^|\s)(?:active|is-active|selected|cur)(?:\s|$)/i.test(cls);
  } catch {
    return false;
  }
};

const rankDefiniCandidate = (el: any): { score: number; height: number | null; label: string } => {
  const rawText = String(el?.innerText || el?.textContent || '').replace(/\s+/g, '').trim();
  const cls = typeof el?.className === 'string' ? el.className.toLowerCase() : '';
  const combined = `${rawText.toLowerCase()} ${cls}`;

  const pMatch = rawText.match(/(\d{3,4})\s*[pP]/);
  if (pMatch) {
    const h = Number(pMatch[1]);
    return { score: h, height: h, label: rawText || `${h}P` };
  }
  const numOnly = rawText.match(/^(\d{3,4})$/);
  if (numOnly) {
    const h = Number(numOnly[1]);
    return { score: h, height: h, label: `${h}P` };
  }
  if (/流畅|省流|极速|低清|line1lc/.test(combined)) {
    return { score: 240, height: null, label: rawText || '流畅' };
  }
  if (/标清|普通|line1bq/.test(combined)) {
    return { score: 480, height: null, label: rawText || '标清' };
  }
  if (/高清|line1gq/.test(combined)) {
    return { score: 720, height: null, label: rawText || '高清' };
  }
  if (/超清|蓝光|原画|line1cq|4k|2k/.test(combined)) {
    return { score: 1080, height: null, label: rawText || '超清' };
  }
  return { score: 900, height: null, label: rawText || '最低档' };
};

const getPageJQueryCandidates = (el: any): any[] => {
  const list: any[] = [];
  const push = (jq: any) => {
    const raw = unwrapObj(jq);
    if (raw && (typeof raw._data === 'function' || typeof raw.data === 'function') && !list.includes(raw)) {
      list.push(raw);
    }
  };
  try {
    // @ts-ignore Tampermonkey sandbox host window
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) {
      // @ts-ignore
      push(unsafeWindow.jQuery);
      // @ts-ignore
      push(unsafeWindow.$);
      // @ts-ignore
      const rawUW = unwrapObj(unsafeWindow);
      push(rawUW?.jQuery);
      push(rawUW?.$);
    }
  } catch {}
  try {
    const win = el?.ownerDocument?.defaultView;
    if (win) {
      push(win.jQuery);
      push(win.$);
      const rawWin = unwrapObj(win);
      push(rawWin?.jQuery);
      push(rawWin?.$);
    }
  } catch {}
  try {
    const g: any = globalThis as any;
    push(g?.jQuery);
    push(g?.$);
  } catch {}
  return list;
};

/** 通过页面 jQuery 内部事件表直接调用绑定函数（零 DOM click、零事件冒泡） */
const invokeJQueryClickHandlerDirectly = (targetEl: any, videoEl: any): boolean => {
  const rawTarget = unwrapObj(targetEl);
  const jqList = getPageJQueryCandidates(videoEl);
  for (const jq of jqList) {
    for (const node of rawTarget !== targetEl ? [rawTarget, targetEl] : [targetEl]) {
      try {
        const events =
          (typeof jq._data === 'function' ? jq._data(node, 'events') : null) ||
          (typeof jq.data === 'function' ? jq.data(node, 'events') : null);
        const clicks = Array.isArray(events?.click) ? events.click : [];
        for (const item of clicks) {
          if (typeof item?.handler === 'function') {
            item.handler.call(node);
            return true;
          }
        }
      } catch {}
    }
  }
  return false;
};

/** 智慧树直链 MP4 播放器清晰度控件（.definiLines .switchLine，纯 JS 零点击调用 jQuery 回调） */
const trySwitchViaDefiniLines = (videoEl: HTMLMediaElement): QualitySwitchResult | null => {
  try {
    const rawEl: any = videoEl as any;
    const scopeRoot: any =
      rawEl?.closest?.('.video-js, .videoArea, #vjs_container, .video-box') ||
      rawEl?.ownerDocument ||
      (typeof document !== 'undefined' ? document : null);
    if (!scopeRoot || typeof scopeRoot.querySelectorAll !== 'function') return null;

    const sel = '.definiLines .switchLine, .definiLines [class*="line1"], .definiBox .switchLine';
    let nodes: any[] = Array.from(scopeRoot.querySelectorAll(sel));
    if (nodes.length === 0 && rawEl?.ownerDocument && scopeRoot !== rawEl.ownerDocument) {
      nodes = Array.from(rawEl.ownerDocument.querySelectorAll(sel));
    }

    const candidates: any[] = [];
    for (const node of nodes) {
      if (!node || candidates.includes(node)) continue;
      if (typeof node.closest === 'function' && node.closest('kasa-helper-panel, .kasa-card')) {
        continue;
      }
      candidates.push(node);
    }
    if (candidates.length === 0) return null;

    let bestEl: any = null;
    let bestRank: { score: number; height: number | null; label: string } | null = null;
    for (const el of candidates) {
      const rank = rankDefiniCandidate(el);
      if (!bestRank || rank.score < bestRank.score) {
        bestRank = rank;
        bestEl = el;
      }
    }
    if (!bestEl || !bestRank) return null;

    if (isDefiniItemActive(bestEl)) {
      return {
        ok: true,
        height: bestRank.height,
        levelCount: candidates.length,
        engine: 'definiLines',
        label: bestRank.label,
        alreadyLowest: true
      };
    }

    // 严禁调用 bestEl.click()（会触发全局 click 风控检测并在 3 秒后踢回首页）
    if (!invokeJQueryClickHandlerDirectly(bestEl, videoEl)) {
      return null;
    }
    return {
      ok: true,
      height: bestRank.height,
      levelCount: candidates.length,
      engine: 'definiLines',
      label: bestRank.label,
      alreadyLowest: false
    };
  } catch {
    return null;
  }
};

/**
 * 尝试把指定 <video> 切到最低画质。
 * 按 <video> + src 幂等：同一集只切换一次，SPA 复用 <video> 换集后会重新触发。
 */
export const switchToLowestQuality = (
  videoEl: HTMLMediaElement | null | undefined,
  options: SwitchQualityOptions = {}
): QualitySwitchResult => {
  const empty: QualitySwitchResult = { ok: false, height: null, levelCount: 0, engine: 'none' };

  if (!videoEl || (!options.forceInTest && !isRealBrowserDom(videoEl))) {
    return { ...empty, reason: '非真实浏览器环境' };
  }

  const srcKey = getVideoSrcKey(videoEl);
  if (switchedVideoSrcMap.get(videoEl) === srcKey) {
    return { ...empty, reason: '本节已处理过' };
  }

  const commitSuccess = (res: QualitySwitchResult): QualitySwitchResult => {
    switchedVideoSrcMap.set(videoEl, srcKey);
    lastFailureLogged = '';
    store.addLog(
      res.alreadyLowest
        ? `[画质] 当前已是最低画质（${res.label || '最低档'}，共 ${res.levelCount} 档，内核=${res.engine}）`
        : `[画质] 已切换至最低画质（${res.label || '最低档'}，共 ${res.levelCount} 档，内核=${res.engine}）`,
      'success'
    );
    return res;
  };

  const players = getPlayerCandidates(videoEl);
  for (const player of players) {
    const res =
      trySwitchViaHlsJs(player) ||
      trySwitchViaQualityLevels(player) ||
      trySwitchViaVhsRepresentations(player) ||
      trySwitchViaResolutionSwitcher(player);

    if (res && res.ok) {
      return commitSuccess(res);
    }
  }

  // 直链 MP4 清晰度控件兜底（如智慧树 .definiLines .switchLine）
  const definiRes = trySwitchViaDefiniLines(videoEl);
  if (definiRes && definiRes.ok) {
    return commitSuccess(definiRes);
  }

  const reason = players.length === 0 ? '未取得播放器实例' : '未取得码率列表';
  if (!options.silentFailureLog && lastFailureLogged !== reason) {
    lastFailureLogged = reason;
    store.addLog(`[画质] ${reason}，已跳过自动切换`, 'info');
  }
  return { ...empty, reason };
};

/**
 * 调度最低画质切换：开播时立即尝试一次，若 m3u8 尚未解析完则在 loadedmetadata/playing 及短延迟后补检。
 * 返回清理函数，切集或 Abort 时自动释放监听器与定时器。
 */
export const scheduleLowestQualitySwitch = (
  videoEl: HTMLMediaElement | null | undefined,
  options: ScheduleQualityOptions = {}
): (() => void) => {
  if (!videoEl || (!options.forceInTest && !isRealBrowserDom(videoEl))) {
    return () => {};
  }
  if (options.signal?.aborted) {
    return () => {};
  }

  let done = false;
  const timers: Array<ReturnType<typeof setTimeout>> = [];

  const cleanup = () => {
    if (done) return;
    done = true;
    for (const t of timers) {
      clearTimeout(t);
    }
    timers.length = 0;
    try {
      videoEl.removeEventListener?.('loadedmetadata', onMediaReady);
      videoEl.removeEventListener?.('playing', onMediaReady);
    } catch {}
    try {
      options.signal?.removeEventListener?.('abort', cleanup);
    } catch {}
  };

  const attempt = (isFinal: boolean): boolean => {
    if (done || options.signal?.aborted) {
      cleanup();
      return true;
    }
    const res = switchToLowestQuality(videoEl, {
      forceInTest: options.forceInTest,
      silentFailureLog: !isFinal
    });
    if (res.ok || res.reason === '本节已处理过') {
      if (res.ok && !res.alreadyLowest) {
        try {
          options.onSwitched?.(res);
        } catch {}
      }
      cleanup();
      return true;
    }
    return false;
  };

  const onMediaReady = () => {
    attempt(false);
  };

  // 立即尝试一次（静默，不提前打失败日志）
  if (attempt(false)) {
    return () => {};
  }

  try {
    videoEl.addEventListener?.('loadedmetadata', onMediaReady, { once: true });
    videoEl.addEventListener?.('playing', onMediaReady, { once: true });
  } catch {}
  try {
    options.signal?.addEventListener?.('abort', cleanup, { once: true });
  } catch {}

  const retryDelays = options.retryDelaysMs ?? [1500, 4000];
  retryDelays.forEach((delay, idx) => {
    const isFinal = idx === retryDelays.length - 1;
    const t = globalThis.setTimeout(() => {
      if (!attempt(isFinal) && isFinal) {
        cleanup();
      }
    }, delay);
    timers.push(t);
  });

  return cleanup;
};

/**
 * 便于排障：报告当前播放器的画质能力（不修改任何状态）。
 */
export const describeQualityCapability = (
  videoEl: HTMLMediaElement | null | undefined,
  forceInTest = false
): string => {
  if (!videoEl || (!forceInTest && !isRealBrowserDom(videoEl))) return '非真实浏览器环境';
  const players = getPlayerCandidates(videoEl);
  if (players.length === 0) return 'player=未取得';
  for (const player of players) {
    const hls = getHlsInstance(player);
    if (hls && Array.isArray(hls.levels) && hls.levels.length > 0) {
      const heights = hls.levels.map((l: any) => l?.height ?? '?').join(',');
      return `player=yes engine=hls levels=${hls.levels.length}[${heights}] current=${hls.currentLevel}`;
    }
    if (typeof player?.qualityLevels === 'function') {
      try {
        const ql = unwrapObj(player.qualityLevels());
        if (ql && ql.length > 0) {
          return `player=yes engine=qualityLevels levels=${ql.length}`;
        }
      } catch {}
    }
    const tech = getTech(player);
    const vhs = unwrapObj(tech?.vhs || player?.vhs || null);
    if (vhs && typeof vhs.representations === 'function') {
      try {
        const reps = vhs.representations();
        if (Array.isArray(reps) && reps.length > 0) {
          return `player=yes engine=vhsRepresentations levels=${reps.length}`;
        }
      } catch {}
    }
  }
  return `player=${players.length} levels=未取得`;
};

/** 重置内部状态（新一轮课程/测试用例之间调用） */
export const resetQualityState = (): void => {
  lastFailureLogged = '';
};

export interface PlaybackRateApplyResult {
  ok: boolean;
  rate: number;
  method: 'already' | 'speedTabJq' | 'native' | 'none';
}

/**
 * 切换智慧树播放器倍速（1.0 / 1.25 / 1.5）：
 *   - 优先通过页面 jQuery._data(tabEl, 'events').click 直接调用 `.speedTab[rate]` 的官方回调，
 *     同步更新 UI 激活态、options.rate 与 obj.callback.playbackRate，且零 DOM click、不冒泡不触发风控；
 *   - 若页面无 `.speedTab` 或无 jQuery（如非 AblePlayer 课程或单测 mock），回退到原生 `videoEl.playbackRate = rate`。
 */
export const applyZhihuishuPlaybackRate = (
  videoEl: HTMLMediaElement | null | undefined,
  targetRate: number,
  options: { forceInTest?: boolean } = {}
): PlaybackRateApplyResult => {
  const safeRate = [1, 1.25, 1.5].includes(Number(targetRate)) ? Number(targetRate) : 1;
  if (!videoEl) {
    return { ok: false, rate: safeRate, method: 'none' };
  }

  const canQueryDom = options.forceInTest || isRealBrowserDom(videoEl);
  if (canQueryDom) {
    try {
      const rawEl: any = videoEl as any;
      const scopeRoot: any =
        rawEl?.closest?.('.video-js, .videoArea, #vjs_container, .video-box') ||
        rawEl?.ownerDocument ||
        (typeof document !== 'undefined' ? document : null);

      const sel = '.speedList .speedTab[rate], .speedBox .speedTab[rate], .speedTab[rate]';
      let tabs: any[] =
        scopeRoot && typeof scopeRoot.querySelectorAll === 'function'
          ? Array.from(scopeRoot.querySelectorAll(sel))
          : [];
      if (
        tabs.length === 0 &&
        rawEl?.ownerDocument &&
        scopeRoot !== rawEl.ownerDocument &&
        typeof rawEl.ownerDocument.querySelectorAll === 'function'
      ) {
        tabs = Array.from(rawEl.ownerDocument.querySelectorAll(sel));
      }

      const matchedTab = tabs.find((tab) => {
        if (!tab) return false;
        if (typeof tab.closest === 'function' && tab.closest('kasa-helper-panel, .kasa-card')) {
          return false;
        }
        const attrVal = Number(tab.getAttribute?.('rate'));
        return Number.isFinite(attrVal) && Math.abs(attrVal - safeRate) < 0.01;
      });

      if (matchedTab) {
        const curRate = Number(videoEl.playbackRate);
        if (
          isDefiniItemActive(matchedTab) &&
          Number.isFinite(curRate) &&
          Math.abs(curRate - safeRate) < 0.01
        ) {
          return { ok: true, rate: safeRate, method: 'already' };
        }
        if (invokeJQueryClickHandlerDirectly(matchedTab, videoEl)) {
          return { ok: true, rate: safeRate, method: 'speedTabJq' };
        }
      }
    } catch {}
  }

  try {
    videoEl.playbackRate = safeRate;
    return { ok: true, rate: safeRate, method: 'native' };
  } catch {
    return { ok: false, rate: safeRate, method: 'none' };
  }
};

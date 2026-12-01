import { store } from '../store';
import { isRealBrowserDom } from './human-input';

/**
 * 视频画质控制：把播放器切到最低可用码率。
 *
 * 采用 HLS 码率直切（video.js + VHS / hls.js），不依赖 UI 点击：
 *   - 不产生任何 DOM 事件，因此不涉及 isTrusted 判定；
 *   - 不需要模拟菜单展开，避免因画质按钮结构变化而失效；
 *   - 切换即时生效，无需等待 UI 渲染。
 *
 * 若拿不到播放器实例或码率列表（例如平台改了实现），
 * 则静默跳过并记录一次日志，不影响正常播放与学时统计。
 */

/** 一次画质切换的结果，用于日志与去重 */
export interface QualitySwitchResult {
  ok: boolean;
  /** 实际设置到的码率高度（如 360），未知时为 null */
  height: number | null;
  /** 可选码率档数 */
  levelCount: number;
  /** 失败原因 */
  reason?: string;
}

/** 记录已处理过的 <video> 节点，避免同一节点反复切换 */
const switchedVideos = new WeakSet<HTMLMediaElement>();

/** 记录已经提示过失败的播放器，避免刷屏 */
let lastFailureLogged = '';

const getVideojs = (el: any): any => {
  try {
    const win = el?.ownerDocument?.defaultView;
    if (win && win.videojs) return win.videojs;
  } catch {}
  try {
    const g: any = globalThis as any;
    if (g?.videojs) return g.videojs;
  } catch {}
  return null;
};

/** 从 video.js player 取 HLS 实例（VHS 或 hls.js 两种内核） */
const getHlsInstance = (player: any): any => {
  let tech: any = null;
  try {
    tech = typeof player?.tech === 'function' ? player.tech(true) : player?.tech;
  } catch {
    tech = null;
  }
  try {
    const hls = tech?.hls || tech?.vhs || null;
    if (hls) return hls;
  } catch {}
  try {
    const hls = player?.hls || player?.vhs || null;
    if (hls) return hls;
  } catch {}
  return null;
};

/** 从 player 拿到实例（多种来源兼容） */
const getPlayerCandidates = (el: HTMLMediaElement): any[] => {
  const list: any[] = [];
  const push = (p: any) => {
    if (p && !list.includes(p)) list.push(p);
  };
  try {
    const vjs = getVideojs(el);
    if (vjs) {
      try {
        if (typeof vjs.getPlayer === 'function') {
          push(vjs.getPlayer('vjs_container'));
          push(vjs.getPlayer());
        }
      } catch {}
      try {
        const players = vjs.players;
        if (players && typeof players === 'object') {
          for (const k of Object.keys(players)) push(players[k]);
        }
      } catch {}
    }
  } catch {}
  try {
    push((el as any).player);
  } catch {}
  return list;
};

/** 在码率列表中挑出最低的一档 */
const pickLowestLevel = (levels: any[]): { index: number; height: number | null } | null => {
  let best: { index: number; height: number | null; score: number } | null = null;
  for (let i = 0; i < levels.length; i++) {
    const lv = levels[i] || {};
    const height = Number(lv.height) || 0;
    const bitrate = Number(lv.bitrate) || 0;
    // 优先按分辨率为准，缺失时退化到码率
    const score = height > 0 ? height : bitrate;
    if (score <= 0) continue;
    if (!best || score < best.score) {
      best = { index: i, height: height > 0 ? height : null, score };
    }
  }
  return best ? { index: best.index, height: best.height } : null;
};

/**
 * 尝试把指定 <video> 切到最低画质。
 * 幂等：同一个 video 节点只处理一次；失败会记录原因但不抛异常。
 */
export const switchToLowestQuality = (videoEl: HTMLMediaElement | null | undefined): QualitySwitchResult => {
  const empty: QualitySwitchResult = { ok: false, height: null, levelCount: 0 };

  if (!videoEl || !isRealBrowserDom(videoEl)) {
    return { ...empty, reason: '非真实浏览器环境' };
  }
  if (switchedVideos.has(videoEl)) {
    return { ...empty, reason: '本节已处理过' };
  }

  const players = getPlayerCandidates(videoEl);
  if (players.length === 0) {
    const reason = '未取得播放器实例';
    if (lastFailureLogged !== reason) {
      lastFailureLogged = reason;
      store.addLog(`[画质] ${reason}，已跳过自动切换`, 'info');
    }
    return { ...empty, reason };
  }

  for (const player of players) {
    const hls = getHlsInstance(player);
    if (!hls) continue;

    let levels: any[] = [];
    try {
      levels = Array.isArray(hls.levels) ? hls.levels : [];
    } catch {
      levels = [];
    }
    if (levels.length === 0) continue;

    const lowest = pickLowestLevel(levels);
    if (!lowest) {
      return { ok: false, height: null, levelCount: levels.length, reason: '码率列表无可比信息' };
    }

    let applied = false;
    try {
      // 关闭自动切换，否则播放器可能因带宽判断重新升档
      try {
        hls.autoLevelEnabled = false;
      } catch {}
      hls.currentLevel = lowest.index;
      applied = true;
    } catch {
      applied = false;
    }

    if (!applied) {
      // 部分内核只支持通过 loadLevel 切换
      try {
        if (typeof hls.loadLevel === 'number') {
          hls.loadLevel = lowest.index;
          applied = true;
        }
      } catch {}
    }

    if (applied) {
      switchedVideos.add(videoEl);
      lastFailureLogged = '';
      const label = lowest.height ? `${lowest.height}P` : `第 ${lowest.index + 1} 档`;
      store.addLog(`[画质] 已切换至最低画质（${label}，共 ${levels.length} 档可选）`, 'success');
      return { ok: true, height: lowest.height, levelCount: levels.length };
    }
    return { ok: false, height: lowest.height, levelCount: levels.length, reason: '设置码率失败' };
  }

  const reason = '未取得码率列表';
  if (lastFailureLogged !== reason) {
    lastFailureLogged = reason;
    store.addLog(`[画质] ${reason}，已跳过自动切换`, 'info');
  }
  return { ...empty, reason };
};

/**
 * 便于排障：报告当前播放器的画质能力（不修改任何状态）。
 */
export const describeQualityCapability = (videoEl: HTMLMediaElement | null | undefined): string => {
  if (!videoEl || !isRealBrowserDom(videoEl)) return '非真实浏览器环境';
  const players = getPlayerCandidates(videoEl);
  if (players.length === 0) return 'player=未取得';
  for (const player of players) {
    const hls = getHlsInstance(player);
    if (!hls) continue;
    let levels: any[] = [];
    try {
      levels = Array.isArray(hls.levels) ? hls.levels : [];
    } catch {}
    const heights = levels.map((l) => l?.height ?? '?').join(',');
    return `player=yes hls=yes levels=${levels.length}[${heights}] current=${hls.currentLevel}`;
  }
  return `player=${players.length} hls=未取得`;
};

/** 重置内部状态（新一轮课程/用户重新开始时调用） */
export const resetQualityState = (): void => {
  lastFailureLogged = '';
};

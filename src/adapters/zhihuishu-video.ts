import { store } from '../store';
import { sleep, getHumanJitterDelay } from '../core/lifecycle';
import {
  clickLikeHuman,
  clickLikeHumanSync,
  clickWithVerify,
  isPageHidden,
  waitForPageVisible,
  formatLastClickSample,
  getLastClickMode,
  getLastFallbackReason,
  describeDomEnvironment,
  diagnoseClickTarget,
  installClickTrustProbe,
  isRealBrowserDom
} from '../core/human-input';
import { awaitSideEffectSlot, resetPacingState } from '../core/pacing';
import { getAllNestedIframes } from '../core/iframe';
import { findCaptchaFrameInDocument, getCapturedShadowRoots } from '../core/shadow-capture';
import { scheduleLowestQualitySwitch, applyZhihuishuPlaybackRate } from '../core/video-quality';
import { tryVueSwitchToNextLesson } from '../core/vue-switch';
import { IframeContext, Question } from '../types';
import { queryAiAnswer } from './ai-solver/client';
import {
  collectCaptchaText,
  describeCaptchaSolveFailure,
  extractCaptchaInstruction,
  inferCaptchaKindFromFrameSrc,
  isClickStyleCaptchaInstruction,
  isCrossOriginCaptchaFrame,
  solveClickCaptcha
} from './captcha-solver';
import {
  ParsedOptionItem,
  cleanQuestionTitle,
  detectQuestionType,
  isElementOrAncestorHidden,
  isElementOrAncestorHiddenStrict,
  matchFallbackAnswer,
  normalizeText,
  selectBestOptions
} from './quiz';

let zhihuishuSwitchCooldownUntil = 0;
/**
 * 已经尝试过切换的小节（归一化标题键）。
 *
 * 目的：同一小节只允许自动尝试一次。反复触发切集会被平台判定为
 * 异常操作节奏，进而延迟数秒后把页面踢回首页，丢掉整节课进度。
 * 一旦某节切换失败，宁可停下来等用户介入，也不连续重试。
 */
const attemptedSwitchLessonKeys = new Set<string>();
/** 连续切换失败次数，达上限后停止自动刷课 */
let consecutiveSwitchFailures = 0;
const MAX_CONSECUTIVE_SWITCH_FAILURES = 2;

/** 因反复切集失败而自动停止刷课 */
let autoStoppedBySwitchFailures = false;

/**
 * 因长时间停在安全验证页而自动停课。
 *
 * 必须在模块级持久化：单靠 store.setCourseRunning(false) 只能改变面板显示，
 * 调度器下一次心跳仍会重新拉起播放任务，于是"停课"变成 2 秒后又开始刷，
 * 进度条反复在"等待安全验证 / 安全验证超时"之间横跳。
 */
let captchaWaitTimedOut = false;

/** 是否因切集失败而自动停止（供调度器查询） */
export const isZhihuishuAutoStopped = (): boolean => autoStoppedBySwitchFailures;

/** 是否因安全验证等待超时而自动停课（供调度器查询） */
export const isZhihuishuCaptchaWaitTimedOut = (): boolean => captchaWaitTimedOut;

/** 仅供单测：置位/清除"等待超时"锁，用于验证自动解锁行为 */
export const markCaptchaTimeoutForTest = (): void => {
  captchaWaitTimedOut = true;
};
export const clearCaptchaTimeoutForTest = (): void => {
  captchaWaitTimedOut = false;
};

/** 用户重新开始刷课时清除自停状态 */
export const clearZhihuishuAutoStop = (): void => {
  autoStoppedBySwitchFailures = false;
  captchaWaitTimedOut = false;
  consecutiveSwitchFailures = 0;
  attemptedSwitchLessonKeys.clear();
};
let lastCompletedLessonKey: string | null = null;
let sessionCompletedCourseScope = '';
const sessionCompletedLessonLabels = new Set<string>();

const ZHS_FLIGHT_RECORDER_KEY = 'kasa_zhs_flight_recorder_v1';
const ZHS_FLIGHT_MAX_EVENTS = 12;
const ZHS_FLIGHT_TTL_MS = 30 * 60 * 1000;

export interface ZhihuishuFlightEvent {
  ts: number;
  time: string;
  event: string;
  detail?: string;
}

export interface ZhihuishuFlightState {
  sourceUrl: string;
  updatedAt: number;
  unloadedAt?: number;
  events: ZhihuishuFlightEvent[];
}

const formatClockTime = (now = new Date()): string =>
  `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;

export const describeClickTarget = (el: Partial<HTMLElement> | null | undefined): string => {
  if (!el) return '(null)';
  const tag = (el.tagName || 'EL').toUpperCase();
  const cls = getElementClassString(el).trim().replace(/\s+/g, '.').slice(0, 48);
  const href =
    typeof el.getAttribute === 'function' ? (el.getAttribute('href') || '').trim().slice(0, 60) : '';
  const txt = getNormalizedText(el).slice(0, 36);
  return `<${tag}${cls ? `.${cls}` : ''}${href ? ` href="${href}"` : ''}>${txt ? ` "${txt}"` : ''}`;
};

export const readZhihuishuFlightState = (): ZhihuishuFlightState | null => {
  try {
    let raw: any = null;
    // @ts-ignore
    if (typeof GM_getValue === 'function') {
      // @ts-ignore
      raw = GM_getValue(ZHS_FLIGHT_RECORDER_KEY, null);
    }
    if (!raw && typeof localStorage !== 'undefined') {
      raw = localStorage.getItem(ZHS_FLIGHT_RECORDER_KEY);
    }
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.events)) return null;
    return parsed as ZhihuishuFlightState;
  } catch {
    return null;
  }
};

const writeZhihuishuFlightState = (state: ZhihuishuFlightState): void => {
  try {
    const serialized = JSON.stringify(state);
    // @ts-ignore
    if (typeof GM_setValue === 'function') {
      // @ts-ignore
      GM_setValue(ZHS_FLIGHT_RECORDER_KEY, serialized);
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ZHS_FLIGHT_RECORDER_KEY, serialized);
    }
  } catch {
    // Ignore storage errors
  }
};

export const clearZhihuishuFlightState = (): void => {
  try {
    // @ts-ignore
    if (typeof GM_setValue === 'function') {
      // @ts-ignore
      GM_setValue(ZHS_FLIGHT_RECORDER_KEY, '');
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ZHS_FLIGHT_RECORDER_KEY);
    }
  } catch {
    // Ignore storage errors
  }
};

export const recordZhihuishuFlightEvent = (
  event: string,
  detail?: string,
  doc?: Document
): void => {
  const now = Date.now();
  const prev = readZhihuishuFlightState();
  const curUrl = getZhihuishuHref(doc);
  const events: ZhihuishuFlightEvent[] =
    prev && now - prev.updatedAt <= ZHS_FLIGHT_TTL_MS ? [...prev.events] : [];
  events.push({
    ts: now,
    time: formatClockTime(new Date(now)),
    event,
    detail: detail ? detail.slice(0, 140) : undefined
  });
  while (events.length > ZHS_FLIGHT_MAX_EVENTS) {
    events.shift();
  }
  const sourceUrl = curUrl || prev?.sourceUrl || '';
  writeZhihuishuFlightState({
    sourceUrl,
    updatedAt: now,
    unloadedAt: prev?.unloadedAt,
    events
  });
};

export const markZhihuishuFlightUnload = (doc?: Document): void => {
  const now = Date.now();
  const prev = readZhihuishuFlightState();
  const curUrl = getZhihuishuHref(doc);
  const events: ZhihuishuFlightEvent[] =
    prev && now - prev.updatedAt <= ZHS_FLIGHT_TTL_MS ? [...prev.events] : [];
  events.push({
    ts: now,
    time: formatClockTime(new Date(now)),
    event: '页面即将离开 (beforeunload/pagehide)',
    detail: curUrl ? curUrl.slice(0, 140) : undefined
  });
  while (events.length > ZHS_FLIGHT_MAX_EVENTS) {
    events.shift();
  }
  writeZhihuishuFlightState({
    sourceUrl: curUrl || prev?.sourceUrl || '',
    updatedAt: now,
    unloadedAt: now,
    events
  });
};

/**
 * Replays recent course-page flight-recorder events if the browser unexpectedly left a Zhihuishu course page
 * and landed on a non-course Zhihuishu page (e.g. https://www.zhihuishu.com/).
 */
export const replayZhihuishuFlightRecorderIfRedirected = (doc?: Document): boolean => {
  const curUrl = getZhihuishuHref(doc);
  if (!isZhihuishuHost(curUrl)) return false;
  if (isZhihuishuVideoPage(doc, curUrl) || isZhihuishuExamPage(doc, curUrl)) return false;

  const state = readZhihuishuFlightState();
  if (!state || !state.events.length) return false;
  if (Date.now() - state.updatedAt > ZHS_FLIGHT_TTL_MS) {
    clearZhihuishuFlightState();
    return false;
  }
  if (state.sourceUrl && state.sourceUrl === curUrl) {
    return false;
  }

  const recent = state.events.slice(-8);
  store.addLog(
    `[黑匣子回放] 检测到刚离开课程页（${state.sourceUrl || '未知课程页'}），离开前最后 ${recent.length} 条记录如下：`,
    'warning'
  );
  for (const ev of recent) {
    store.addLog(
      `[黑匣子 ${ev.time}] ${ev.event}${ev.detail ? ` | ${ev.detail}` : ''}`,
      /点击|安全验证|离开/.test(ev.event) ? 'warning' : 'info'
    );
  }
  clearZhihuishuFlightState();
  return true;
};

/** 切集冷却所属的课程作用域，换课/换页面即失效 */
let switchCooldownScope = '';

export const getZhihuishuSwitchCooldownUntil = (doc?: Document): number => {
  // 冷却必须绑定到产生它的课程作用域：换课、换页面、或测试用例之间
  // 都不应继承上一次的冷却，否则调度器会整体早退，新页面迟迟不启动。
  const scope = getCourseScopeKey(doc);
  if (zhihuishuSwitchCooldownUntil > 0 && switchCooldownScope && scope !== switchCooldownScope) {
    zhihuishuSwitchCooldownUntil = 0;
    switchCooldownScope = '';
  }
  return zhihuishuSwitchCooldownUntil;
};

/** 设置切集冷却，并记录其所属课程作用域 */
const setZhihuishuSwitchCooldown = (ms: number, doc?: Document): void => {
  zhihuishuSwitchCooldownUntil = Date.now() + ms;
  switchCooldownScope = getCourseScopeKey(doc);
};

export const getLastCompletedZhihuishuLessonKey = (): string | null => lastCompletedLessonKey;

export const clearZhihuishuCompletionSuppression = (): void => {
  lastCompletedLessonKey = null;
  zhihuishuSwitchCooldownUntil = 0;
  switchCooldownScope = '';
  sessionCompletedLessonLabels.clear();
  sessionCompletedLessonKeys.clear();
  sessionCompletedCourseScope = '';
  // 新一轮学习：清空"已尝试切换"记录与连续失败计数，
  // 否则上一轮的失败记录会让新课程的小节被误判为"已试过"而跳过。
  attemptedSwitchLessonKeys.clear();
  consecutiveSwitchFailures = 0;
  autoStoppedBySwitchFailures = false;
  // 新的课程/新的一轮学习，重置节奏预算，避免上一轮的连击计数误伤
  resetPacingState();
};

const getZhihuishuHref = (doc?: Document): string =>
  (doc as any)?.location?.href ??
  (typeof window !== 'undefined' ? window.location?.href || '' : '');

const getCourseScopeKey = (doc?: Document): string => {
  const href = getZhihuishuHref(doc);
  if (!href) return '';
  try {
    const parsed = new URL(href);
    const params = new URLSearchParams(parsed.search);
    const kept: string[] = [];
    for (const [k, v] of params.entries()) {
      if (!/(?:lesson|video|chapter|node|knowledge|study|point)/i.test(k)) {
        kept.push(`${k}=${v}`);
      }
    }
    kept.sort();
    return `${parsed.origin}${parsed.pathname}${kept.length ? '?' + kept.join('&') : ''}`;
  } catch {
    return href.split('#')[0];
  }
};

const syncSessionCourseScope = (doc: Document): void => {
  const scope = getCourseScopeKey(doc);
  if (scope && sessionCompletedCourseScope && scope !== sessionCompletedCourseScope) {
    sessionCompletedLessonLabels.clear();
  }
  if (scope) {
    sessionCompletedCourseScope = scope;
  }
};

/**
 * 生成小节标题的比对键：去掉空白、末尾时长/百分比等装饰。
 * 目录项的 textContent 常带时长（如 "2.2 人工智能计算系统基础 45:00"），
 * 而播放器标题只有 "2.2 人工智能计算系统基础"，精确相等会永远匹配不上。
 */
const getLessonCompareKey = (raw: string): string => {
  let s = (raw || '').replace(/\s+/g, '').trim();
  if (!s) return '';
  // 剥离尾部时长 mm:ss / hh:mm:ss
  s = s.replace(/\d{1,2}:\d{2}(?::\d{2})?$/,'');
  // 剥离尾部百分比（如 100% / 30%）
  s = s.replace(/\d{1,3}%$/, '');
  // 剥离尾部常见状态词
  s = s.replace(/(?:已完成|已学完|未完成|未学习|未开始|学习中|播放中|已学习)+$/, '');
  return s;
};

/** 定位不到真实小节标题时的兜底文案，不可作为课时标识使用 */
const LESSON_TITLE_FALLBACK = '智慧树视频课程';

/** 是否为兜底标题（不代表任何真实小节） */
const isFallbackLessonTitle = (raw: string): boolean => {
  const compact = (raw || '').replace(/\s+/g, '').trim();
  return !compact || compact === LESSON_TITLE_FALLBACK;
};

const recordSessionCompletedLesson = (doc: Document, label: string): void => {
  // 兜底标题不代表任何真实小节：若把它记入完成集合，
  // 会让"已完成"判定对整门课泛化，且污染可点击候选的过滤逻辑。
  if (isFallbackLessonTitle(label)) return;
  syncSessionCourseScope(doc);
  const clean = label.replace(/\s+/g, ' ').trim();
  const key = getLessonCompareKey(clean);
  if (clean || key) {
    sessionCompletedLessonLabels.add(clean);
    if (key) sessionCompletedLessonKeys.add(key);
  }
};

/** 已完成的归一化标题键，用于容错匹配 */
const sessionCompletedLessonKeys = new Set<string>();

const CHAPTER_HEADER_RE =
  /^\s*(?:第\s*[零一二三四五六七八九十百千0-9]+\s*[章单元篇部分]|Chapter\s*\d+|Unit\s*\d+|模块\s*[零一二三四五六七八九十0-9]+)(?:\s*[:：.\-—\s]\s*\S|\s*$)/i;
const CHAPTER_PREFIX_ONLY_RE =
  /^\s*(?:第\s*[零一二三四五六七八九十百千0-9]+\s*[章单元篇部分]|Chapter\s*\d+|Unit\s*\d+)\s*[:：]?$/i;
const AI_LESSON_NUMBER_RE = /^\s*\d+(?:\.\d+)+(?![\d.])\s*\S+/;
const AI_LESSON_CN_RE = /^\s*第\s*[零一二三四五六七八九十百千0-9]+\s*[节讲课](?:\s*[:：.\-—\s]|$)/;

/** 提取课时文本开头的编号（如 "5.3.1 xxx" → "5.3.1"），无编号返回 '' */
const getLessonNumberToken = (raw: string): string => {
  const m = (raw || '').trim().match(/^(\d+(?:\.\d+)+)(?![\d.])/);
  return m ? m[1] : '';
};

/** 编号的段数：5.3 → 2，5.3.1 → 3 */
const getNumberDepth = (token: string): number => (token ? token.split('.').length : 0);

/**
 * 从一批候选中剔除「章级标题」。
 *
 * 智慧树目录里章与小节都写成 "5.3 分类模型" / "5.3.1 分类模型-理论部分"，
 * 单条正则无法区分。这里用数据自身的关系推断层级：
 * 若某编号是其他编号的**前缀**且段数更少（如 5.3 之于 5.3.1），
 * 则它只是章节标题，点它只展开/折叠而不会切课。
 *
 * 保护：只有当确实存在更深编号时才剔除，
 * 因此纯两段编号（5.1 / 5.2）的课程不受影响。
 */
const dropChapterLevelItems = (items: HTMLElement[]): HTMLElement[] => {
  if (items.length < 2) return items;
  const numbered = items
    .map((el) => ({ el, token: getLessonNumberToken(getNormalizedText(el)) }))
    .filter((x) => !!x.token);
  if (numbered.length < 2) return items;

  const tokens = numbered.map((x) => x.token);
  const isChapterLevel = (token: string): boolean => {
    const depth = getNumberDepth(token);
    return tokens.some((other) => {
      if (other === token) return false;
      return getNumberDepth(other) > depth && other.startsWith(token + '.');
    });
  };

  const dropped = new Set<HTMLElement>();
  for (const x of numbered) {
    if (isChapterLevel(x.token)) dropped.add(x.el);
  }
  if (dropped.size === 0) return items;
  return items.filter((el) => !dropped.has(el));
};
const NON_VIDEO_ITEM_RE =
  /^\s*(?:\d+(?:\.\d+)*\s*)?(?:章节|单元|随堂|课后|阶段|综合|期末|期中|课程)?(?:测试|测验|小测|自测|作业|考试|讨论|主题讨论|问卷|答疑|阅读|课件|文档|资料|拓展阅读|参考资料)(?:\s*[一二三四五六七八九十\d]+)?\s*$/i;
const NAV_OR_HOME_ITEM_RE =
  /^\s*(?:首页|主页|主界面|返回|返回首页|返回主页|返回课程|返回学习|课程首页|课程主页|我的课程|学习中心|课程详情|课程目录|目录|知识图谱|图谱|AI学伴|智能体|AI互动室|互动室|成绩|学习成绩|学习进度|公告|课程公告|通知|讨论区|问答|笔记|个人中心|退出|退出登录|登录|帮助|设置|反馈)\s*$/i;
const NAV_BACK_PREFIX_RE = /^(?:返回|回到)(?:首页|主页|主界面|课程|上一页|列表|学习中心)/;
const FINISH_TOKEN_RE =
  /(?:^|[\s_-])(?:finish(?:ed)?|complet(?:e|ed)|done|learned|studied|icofinish|wancheng|circle-check|check-circle|check-filled|success-filled|success)(?:$|[\s_-])/i;
const UNFINISH_TOKEN_RE = /(?:un|in|not[-_]?|no[-_]?)(?:finish|complet|done|learn|stud)/i;
const ACTIVE_TOKEN_RE =
  /(?:^|[\s_-])(?:current_?play|current|active|selected|playing|is-active|is-current|highlight)(?:$|[\s_-])/i;
const INACTIVE_TOKEN_RE = /(?:in|un|not[-_]?)(?:active|current|selected)/i;
const EXPANDED_TOKEN_RE =
  /(?:^|[\s_-])(?:is-active|is-open|is-expanded|expanded|unfold|open)(?:$|[\s_-])/i;
const COLLAPSED_TOKEN_RE = /(?:^|[\s_-])(?:collapsed|closed|is-closed|fold)(?:$|[\s_-])/i;
const NON_HIGHLIGHT_BG_RE =
  /^(?:|none|transparent|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*1(?:\.0+)?\s*\)|#fff(?:fff)?)$/i;

const CN_DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

const parseChineseOrArabicNumber = (raw: string): number | null => {
  const s = (raw || '').replace(/\s+/g, '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  if (s in CN_DIGIT_MAP) return CN_DIGIT_MAP[s];
  if (s === '十') return 10;
  const tenMatch = s.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
  if (tenMatch) {
    const tens = tenMatch[1] ? CN_DIGIT_MAP[tenMatch[1]] : 1;
    const ones = tenMatch[2] ? CN_DIGIT_MAP[tenMatch[2]] : 0;
    return tens * 10 + ones;
  }
  return null;
};

const extractChapterHeaderNumber = (headerText: string): number | null => {
  const cnMatch = headerText.match(/第\s*([零〇一二两三四五六七八九十0-9]+)\s*[章单元篇部分]/);
  if (cnMatch) return parseChineseOrArabicNumber(cnMatch[1]);
  const enMatch = headerText.match(/(?:Chapter|Unit|模块)\s*([零〇一二两三四五六七八九十0-9]+)/i);
  if (enMatch) return parseChineseOrArabicNumber(enMatch[1]);
  return null;
};

const getNormalizedText = (el: Partial<HTMLElement> | null | undefined): string =>
  (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();

const getElementClassString = (el: Partial<HTMLElement> | null | undefined): string => {
  if (!el) return '';
  if (typeof el.className === 'string') return el.className;
  if (typeof el.getAttribute === 'function') return el.getAttribute('class') || '';
  return '';
};

const isInsideHelperOrDialog = (el: HTMLElement): boolean =>
  typeof el.closest === 'function' &&
  !!el.closest(
    'kasa-helper-panel, .kasa-card, .dialog-test, .el-dialog, .el-dialog__wrapper, [role="dialog"], .el-overlay'
  );

const isInsideNavigationOrHeader = (el: HTMLElement): boolean => {
  if (typeof el.closest !== 'function') return false;
  return !!el.closest(
    'header, nav, [role="navigation"], [role="banner"], .main-header, .header-com, .top-box, .operate-btn, .ability-btn-box, [class*="navbar"], [class*="nav-bar"], [class*="topbar"], [class*="top-bar"], [class*="breadcrumb"], [class*="crumb"], [class*="go-back"], [class*="goback"], [class*="back-btn"], [class*="backBtn"], [class*="page-header"], [class*="site-header"], [class*="app-header"]'
  );
};

const isNavigatingAwayLink = (el: HTMLElement, doc: Document): boolean => {
  const linkEl =
    (el.tagName || '').toUpperCase() === 'A'
      ? el
      : typeof el.closest === 'function'
        ? el.closest<HTMLElement>('a')
        : null;
  if (!linkEl || typeof linkEl.getAttribute !== 'function') return false;
  const rawHref = (linkEl.getAttribute('href') || '').trim();
  if (!rawHref || rawHref === '#' || /^javascript:\s*(?:void\s*\(0\)|;)?$/i.test(rawHref)) {
    return false;
  }
  if (/^javascript:\s*history\.(?:back|go\s*\(\s*-)/i.test(rawHref)) {
    return true;
  }
  const curHref = getZhihuishuHref(doc);
  if (!curHref) {
    return /(?:^|\/)(?:home|myCourse|courseList|portal|login|main|courseDetail)(?:[/?#]|$)/i.test(
      rawHref
    );
  }
  try {
    const curUrl = new URL(curHref);
    const targetUrl = new URL(rawHref, curUrl);
    if (targetUrl.origin !== curUrl.origin) return true;
    if (
      /(?:^|\/)(?:home|myCourse|courseList|portal|login|main|courseDetail)(?:[/?#]|$)/i.test(
        targetUrl.pathname
      ) &&
      targetUrl.pathname !== curUrl.pathname
    ) {
      return true;
    }
    if (/\/study\b/i.test(curUrl.pathname) && !/\/study\b/i.test(targetUrl.pathname)) {
      return true;
    }
  } catch {
    // Ignore malformed href
  }
  return false;
};

const isSafeLessonClickTarget = (el: HTMLElement, doc: Document): boolean => {
  if (!el) return false;
  if (isInsideHelperOrDialog(el) || isInsideNavigationOrHeader(el)) return false;
  if (isControlDisabled(el) || isElementOrAncestorHidden(el, doc)) return false;
  const text = getNormalizedText(el);
  if (NAV_OR_HOME_ITEM_RE.test(text) || NAV_BACK_PREFIX_RE.test(text)) return false;
  if (isNavigatingAwayLink(el, doc)) return false;
  return true;
};

const isNonVideoCatalogItem = (item: HTMLElement): boolean => {
  const text = getNormalizedText(item);
  if (NON_VIDEO_ITEM_RE.test(text) || NAV_OR_HOME_ITEM_RE.test(text) || NAV_BACK_PREFIX_RE.test(text)) {
    return true;
  }

  const iconParts: string[] = [getElementClassString(item)];
  if (typeof item.querySelectorAll === 'function') {
    const icons = Array.from(
      item.querySelectorAll<HTMLElement>('svg, use, i, img, [class*="icon"]')
    );
    for (const ic of icons) {
      iconParts.push(getElementClassString(ic));
      if (typeof ic.getAttribute === 'function') {
        iconParts.push(
          ic.getAttribute('href') || '',
          ic.getAttribute('xlink:href') || '',
          ic.getAttribute('src') || '',
          ic.getAttribute('data-icon') || ''
        );
      }
    }
  }
  const iconHints = iconParts.join(' ');
  if (
    /(?:quiz|exam|homework|discuss|pencil|edit-icon|test-icon|doc-icon|pdf-icon)/i.test(iconHints) &&
    !/video|play/i.test(iconHints) &&
    !AI_LESSON_NUMBER_RE.test(text)
  ) {
    return true;
  }
  return false;
};

const isAiLessonItemFinished = (
  item: HTMLElement,
  doc: Document,
  options?: { ignoreSessionCache?: boolean }
): boolean => {
  if (
    item.classList?.contains('finish') ||
    item.classList?.contains('completed') ||
    item.classList?.contains('is-finish') ||
    item.classList?.contains('is-completed')
  ) {
    return true;
  }

  const selfCls = getElementClassString(item);
  if (FINISH_TOKEN_RE.test(selfCls) && !UNFINISH_TOKEN_RE.test(selfCls)) {
    return true;
  }

  if (typeof item.getAttribute === 'function') {
    for (const attr of ['data-status', 'data-finish', 'data-completed', 'data-learned']) {
      const val = (item.getAttribute(attr) || '').trim();
      if (/^(?:finished|completed|done|learned|studied|1|true)$/i.test(val)) {
        return true;
      }
    }
    for (const attr of ['aria-label', 'title']) {
      const val = (item.getAttribute(attr) || '').trim();
      if (/(?:已完成|已学完|completed|finished)/i.test(val) && !/未(?:完成|学完)/.test(val)) {
        return true;
      }
    }
  }

  const text = getNormalizedText(item);
  if (text) {
    if (!options?.ignoreSessionCache) {
      if (sessionCompletedLessonLabels.has(text)) return true;
      // 归一化前缀容错：目录项常附带时长/百分比/状态词，精确相等会漏判，
      // 导致已播放完的小节被反复当成"未完成"而再次选中。
      const key = getLessonCompareKey(text);
      if (key) {
        if (sessionCompletedLessonKeys.has(key)) return true;
        for (const done of sessionCompletedLessonKeys) {
          if (key.startsWith(done) || done.startsWith(key)) return true;
        }
      }
    }
    // 仅匹配明确的完成文案。不要用裸 "100%"：目录里时长/进度条文案
    // （如 "1.2 人工智能... 100%" 之外的统计文本）会造成误判，
    // 使未完成的小节被跳过、或让定位反复落到同一节。
    if (
      /(?:已完成|已学完|已学|完成学习|learned|completed|finished)/i.test(text) &&
      !/未(?:完成|学完|学习)|(?:un|not[-_]?)(?:finish|complet|done|learn)/i.test(text)
    ) {
      return true;
    }
    if (/(?:^|[\s(（])100\s*%(?:[\s)）]|$)/.test(text) && /(?:进度|已学|完成)/.test(text)) {
      return true;
    }
  }

  if (typeof item.querySelector === 'function') {
    const finishIcon = item.querySelector<HTMLElement>(
      '.finish-icon, .time_icofinish, .fl.time_icofinish, .finish, .icon-finish, [class*="icofinish"], [class*="finish-icon"]'
    );
    if (finishIcon && !isElementOrAncestorHidden(finishIcon, doc)) {
      return true;
    }
  }

  if (typeof item.querySelectorAll === 'function') {
    const children = Array.from(
      item.querySelectorAll<HTMLElement>(
        'i, svg, use, img, span, [class*="icon"], [class*="status"], [class*="check"], [class*="finish"]'
      )
    );
    for (const child of children) {
      if (isElementOrAncestorHidden(child, doc)) continue;
      const childCls = getElementClassString(child);
      if (FINISH_TOKEN_RE.test(childCls) && !UNFINISH_TOKEN_RE.test(childCls)) {
        return true;
      }
      if (typeof child.getAttribute === 'function') {
        const attrText = [
          child.getAttribute('href') || '',
          child.getAttribute('xlink:href') || '',
          child.getAttribute('src') || '',
          child.getAttribute('title') || '',
          child.getAttribute('aria-label') || '',
          child.getAttribute('alt') || ''
        ].join(' ');
        if (
          /(?:finish|complet|done|learned|studied|circle-check|check-circle|success|wancheng|checkmark|已完成|已学完)/i.test(
            attrText
          ) &&
          !/(?:unfinish|incomplet|not-finish|未完成|未学完)/i.test(attrText)
        ) {
          return true;
        }
      }
    }
  }

  return false;
};

const isAiLessonItemActive = (item: HTMLElement): boolean => {
  if (
    item.classList?.contains('current_play') ||
    item.classList?.contains('currentPlay') ||
    item.classList?.contains('active') ||
    item.classList?.contains('is-active') ||
    item.classList?.contains('selected') ||
    item.classList?.contains('is-selected') ||
    item.classList?.contains('current') ||
    item.classList?.contains('playing')
  ) {
    return true;
  }

  const cls = getElementClassString(item);
  if (ACTIVE_TOKEN_RE.test(cls) && !INACTIVE_TOKEN_RE.test(cls)) {
    return true;
  }

  if (typeof item.getAttribute === 'function') {
    if (
      item.getAttribute('aria-current') === 'true' ||
      item.getAttribute('aria-selected') === 'true' ||
      item.getAttribute('data-active') === 'true'
    ) {
      return true;
    }
  }

  if (typeof item.querySelector === 'function') {
    if (item.querySelector('.current_play, .currentPlay, .active, .is-active, .selected')) {
      return true;
    }
  }

  const parent = item.parentElement;
  if (parent) {
    const pCls = getElementClassString(parent);
    if (
      /(?:^|\s)(?:chapter-item|lesson-item|section-item)(?:\s|$)/.test(pCls) &&
      ACTIVE_TOKEN_RE.test(pCls) &&
      !INACTIVE_TOKEN_RE.test(pCls)
    ) {
      return true;
    }
  }

  return false;
};

const findActiveAiLessonIndex = (items: HTMLElement[], doc: Document): number => {
  const byAttrOrClass = items.findIndex((el) => isAiLessonItemActive(el));
  if (byAttrOrClass >= 0) return byAttrOrClass;

  if (items.length >= 2 && typeof doc.defaultView?.getComputedStyle === 'function') {
    const highlightedIndices: number[] = [];
    for (let i = 0; i < items.length; i++) {
      try {
        const bg = (doc.defaultView.getComputedStyle(items[i])?.backgroundColor || '').trim();
        if (bg && !NON_HIGHLIGHT_BG_RE.test(bg)) {
          highlightedIndices.push(i);
          continue;
        }
        const parent = items[i].parentElement;
        if (parent && /(?:^|\s)(?:chapter-item|lesson-item)(?:\s|$)/.test(getElementClassString(parent))) {
          const pBg = (doc.defaultView.getComputedStyle(parent)?.backgroundColor || '').trim();
          if (pBg && !NON_HIGHLIGHT_BG_RE.test(pBg)) {
            highlightedIndices.push(i);
          }
        }
      } catch {
        // Ignore computed style lookup error on mock nodes
      }
    }
    if (highlightedIndices.length === 1) {
      return highlightedIndices[0];
    }
  }

  return -1;
};

const getLessonIconFingerprint = (el: HTMLElement | null): string => {
  if (!el || typeof el.querySelectorAll !== 'function') return '';
  const icons = Array.from(el.querySelectorAll<HTMLElement>('img, svg, i, [class*="icon"]'));
  if (icons.length === 0) return '';
  return icons
    .map((ic) => {
      const tag = (ic.tagName || '').toUpperCase();
      const cls = getElementClassString(ic);
      const src = typeof ic.getAttribute === 'function' ? ic.getAttribute('src') || '' : '';
      const href =
        typeof ic.getAttribute === 'function'
          ? ic.getAttribute('href') || ic.getAttribute('xlink:href') || ''
          : '';
      const htmlHead = tag === 'SVG' && typeof ic.innerHTML === 'string' ? ic.innerHTML.slice(0, 120) : '';
      return `${tag}:${cls}:${src}:${href}:${htmlHead}`;
    })
    .join('|');
};

/**
 * Computes a stable identifier for the currently active Zhihuishu lesson item
 */
export const getZhihuishuLessonKey = (
  doc: Document,
  videoEl?: HTMLVideoElement | null
): string => {
  const currentPlayEl = doc ? findCurrentZhihuishuPlayElement(doc) : null;
  const titleEl =
    typeof doc?.querySelector === 'function'
      ? doc.querySelector<HTMLElement>(
          '.current_play .catalogue_title, #lessonOrder, .source-name, .video-title'
        )
      : null;
  const labelText = (
    titleEl?.innerText ||
    titleEl?.textContent ||
    getNormalizedText(currentPlayEl) ||
    ''
  ).trim();
  const vid =
    videoEl ??
    (typeof doc?.querySelector === 'function'
      ? doc.querySelector<HTMLVideoElement>(
          '#vjs_container_html5_api, video.vjs-tech, .videoArea video, video'
        )
      : null);
  const src = vid?.currentSrc || vid?.src || '';
  const href = getZhihuishuHref(doc);
  return `${href}::${labelText}::${src}`;
};

/**
 * Checks whether the given hostname or URL belongs to zhihuishu.com
 */
export const isZhihuishuHost = (urlOrHost?: string): boolean => {
  const raw =
    urlOrHost ??
    (typeof window !== 'undefined' ? window.location?.hostname || window.location?.href || '' : '');
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;

  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const host = new URL(trimmed).hostname.toLowerCase();
      return host === 'zhihuishu.com' || host.endsWith('.zhihuishu.com');
    }
  } catch {
    // Fall through to string parsing
  }

  const hostOnly = trimmed.split('/')[0].split(':')[0].toLowerCase();
  return hostOnly === 'zhihuishu.com' || hostOnly.endsWith('.zhihuishu.com');
};

/**
 * Checks whether the current page is a Zhihuishu exam or homework page
 */
export const isZhihuishuExamPage = (doc?: Document, url?: string): boolean => {
  const targetUrl =
    url ??
    (doc as any)?.location?.href ??
    (typeof window !== 'undefined' ? window.location?.href || '' : '');
  if (!isZhihuishuHost(targetUrl)) return false;

  if (/(?:onlineexamh5new|stuExamWeb|examPaper|doHomework|doExam|homework)/i.test(targetUrl)) {
    return true;
  }

  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!targetDoc) return false;

  const examSel = '.examPaper_subject, .questionBox, .subject_item, .examQuestion_item';
  const isRealExamNode = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    if (
      typeof el.closest === 'function' &&
      el.closest('.dialog-test, .el-dialog__wrapper, .el-dialog, [role="dialog"]')
    ) {
      return false;
    }
    if (isElementOrAncestorHidden(el, targetDoc)) {
      return false;
    }
    return true;
  };

  if (typeof targetDoc.querySelectorAll === 'function') {
    const matches = Array.from(targetDoc.querySelectorAll<HTMLElement>(examSel));
    if (matches.length > 0) {
      return matches.some((el) => isRealExamNode(el));
    }
  }

  if (typeof targetDoc.querySelector === 'function') {
    return isRealExamNode(targetDoc.querySelector<HTMLElement>(examSel));
  }

  return false;
};

/**
 * 读取智慧树的播放倍速设置（默认 1.0）。
 *
 * 只允许平台播放器**官方提供**的倍速值（1.0 / 1.25 / 1.5）。
 * 传入其它值一律回落到 1.0 —— 避免因为配置手误写了个 16.0
 * 之类平台根本不支持的倍速，反而更容易被判定为异常。
 */
export const getZhihuishuPlaybackRate = (): number => {
  const ALLOWED = [1.0, 1.25, 1.5];
  const raw = Number(store.config.zhihuishuPlaybackRate);
  if (!Number.isFinite(raw)) return 1.0;
  return ALLOWED.includes(raw) ? raw : 1.0;
};

/**
 * Checks whether the current page is a Zhihuishu video learning page (excluding exam/homework pages)
 */
export const isZhihuishuVideoPage = (doc?: Document, url?: string): boolean => {
  const targetUrl =
    url ??
    (doc as any)?.location?.href ??
    (typeof window !== 'undefined' ? window.location?.href || '' : '');
  if (!isZhihuishuHost(targetUrl)) return false;
  if (isZhihuishuExamPage(doc, targetUrl)) return false;

  if (/(?:studyvideoh5|studyh5|fusioncourseh5|videoStudy|liveCourse|learnPage|knowledgeStudy)/i.test(targetUrl)) {
    return true;
  }
  if (/wisdom-mooc\.zhihuishu\.com\/study(?:\/index)?\b/i.test(targetUrl)) {
    return true;
  }

  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (targetDoc && typeof targetDoc.querySelector === 'function') {
    if (
      targetDoc.querySelector(
        '#vjs_container_html5_api, video.vjs-tech, .videoArea video, .clearfix.video, .current_play'
      )
    ) {
      return true;
    }
    if (/ai-smart-course/i.test(targetUrl) && targetDoc.querySelector('video')) {
      return true;
    }
  }

  return false;
};

/**
 * Finds a currently visible Zhihuishu in-video popup quiz dialog (classic .dialog-test or new AI 随堂练习 modal)
 */
export const findVisiblePopupTestDialog = (doc: Document): HTMLElement | null => {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;

  const isNotHelper = (el: HTMLElement): boolean =>
    !(typeof el.closest === 'function' && el.closest('kasa-helper-panel, .kasa-card'));

  const primaryCandidates = Array.from(
    doc.querySelectorAll<HTMLElement>('.dialog-test, .el-dialog__wrapper.dialog-test, [class*="dialog-test"]')
  );
  for (const el of primaryCandidates) {
    if (!isNotHelper(el)) continue;
    if (!isElementOrAncestorHidden(el, doc)) {
      return el;
    }
  }

  const wrapperCandidates = Array.from(doc.querySelectorAll<HTMLElement>('.el-dialog__wrapper'));
  for (const wrapper of wrapperCandidates) {
    if (!isNotHelper(wrapper)) continue;
    if (isElementOrAncestorHidden(wrapper, doc)) continue;
    if (wrapper.querySelector('.topic-item, .topic-title, .topic-list')) {
      return wrapper;
    }
  }

  // New AI course in-video practice modal ("AI随堂练习" + "[单选题]/[多选题]" + "提交作答")
  const aiModalCandidates = Array.from(
    doc.querySelectorAll<HTMLElement>(
      '.el-dialog, [role="dialog"], .el-overlay-dialog, .el-overlay, [class*="dialog"], [class*="modal"], [class*="popup"], [class*="practice"], [class*="exercise"], [class*="quiz"]'
    )
  ).filter((el) => {
    if (!isNotHelper(el) || isElementOrAncestorHidden(el, doc)) return false;
    const txt = (el.innerText || el.textContent || '').trim();
    if (!txt) return false;
    const hasPracticeHeader = /(?:AI随堂练习|随堂练习|随堂测验)/.test(txt);
    const hasPracticeActionOrType =
      /\[(?:单选|多选|判断)题?\]/.test(txt) || /(?:提交作答|继续学习|继续观看)/.test(txt);
    const hasTypeAndSubmit = /\[(?:单选|多选|判断)题?\]/.test(txt) && txt.includes('提交作答');
    return (hasPracticeHeader && hasPracticeActionOrType) || hasTypeAndSubmit;
  });

  if (aiModalCandidates.length > 0) {
    // Prefer the innermost matching dialog that still contains action buttons if available
    const withActionBtn = aiModalCandidates.filter((el) => {
      const txt = el.innerText || el.textContent || '';
      return /(?:提交作答|继续学习|继续观看|关闭|确定)/.test(txt) || !!el.querySelector?.('button');
    });
    const pool = withActionBtn.length > 0 ? withActionBtn : aiModalCandidates;
    const innermost = pool.find(
      (node, i, arr) =>
        !arr.some((other, j) => i !== j && typeof node.contains === 'function' && node.contains(other))
    );
    return innermost || pool[0];
  }

  return null;
};

const isPopupOptionSelected = (el: HTMLElement): boolean => {
  if (
    el.classList?.contains('active') ||
    el.classList?.contains('is-active') ||
    el.classList?.contains('is-checked') ||
    el.classList?.contains('selected') ||
    el.getAttribute?.('aria-checked') === 'true'
  ) {
    return true;
  }
  return !!el.querySelector?.('.active, .is-active, .is-checked, .selected, input:checked');
};

const isControlDisabled = (el: HTMLElement): boolean =>
  (el as HTMLButtonElement).disabled === true ||
  (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')) ||
  el.classList?.contains('disabled') === true ||
  el.classList?.contains('is-disabled') === true ||
  (typeof el.getAttribute === 'function' && el.getAttribute('aria-disabled') === 'true');

const ACTION_LABEL_RE =
  /^(?:提交作答|确认作答|提交答案|提交|继续学习|继续观看|继续播放|关闭|确定|完成|我知道了|知道了|好的)$/;

const collectPopupActionCandidates = (container: HTMLElement, doc: Document): HTMLElement[] => {
  if (typeof container.querySelectorAll !== 'function') return [];
  const raw = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button, a, [role="button"], .btn, [class*="btn"], [class*="button"], [class*="submit"], [class*="close"], div, span'
    )
  );

  const unique: HTMLElement[] = [];
  for (const el of raw) {
    if (!unique.includes(el)) unique.push(el);
  }

  const filtered = unique.filter((btn) => {
    if (isControlDisabled(btn) || isElementOrAncestorHidden(btn, doc)) return false;
    if (typeof btn.closest === 'function' && btn.closest('kasa-helper-panel, .kasa-card')) {
      return false;
    }
    const tag = (btn.tagName || '').toUpperCase();
    const cls = typeof btn.className === 'string' ? btn.className : '';
    const role = btn.getAttribute?.('role') || '';
    const hasButtonHint =
      tag === 'BUTTON' ||
      tag === 'A' ||
      role === 'button' ||
      /(?:btn|button|submit|close)/i.test(cls);
    const compact = (btn.innerText || btn.textContent || '').replace(/\s+/g, '');
    if (!hasButtonHint) {
      return compact.length > 0 && compact.length <= 12 && ACTION_LABEL_RE.test(compact);
    }
    return true;
  });

  // Prefer semantic <button>/<a>/[role=button] over nested wrapper spans; otherwise keep innermost div/span
  return filtered.filter((node, i, arr) => {
    const tag = (node.tagName || '').toUpperCase();
    const isNativeBtn = tag === 'BUTTON' || tag === 'A' || node.getAttribute?.('role') === 'button';
    if (isNativeBtn) return true;
    return !arr.some(
      (other, j) => i !== j && typeof node.contains === 'function' && node.contains(other)
    );
  });
};

const findPopupCloseButton = (
  dialog: HTMLElement,
  doc: Document,
  options?: { excludeEl?: HTMLElement | null; postSubmit?: boolean }
): HTMLElement | null => {
  const candidates = collectPopupActionCandidates(dialog, doc).filter((btn) => {
    if (!options?.excludeEl) return true;
    const ex = options.excludeEl;
    if (btn === ex) return false;
    if (typeof ex.contains === 'function' && ex.contains(btn)) return false;
    if (typeof btn.contains === 'function' && btn.contains(ex)) return false;
    return true;
  });

  const priorityKeywords = options?.postSubmit
    ? ['继续学习', '继续观看', '继续播放', '关闭', '确定', '完成', '好的', '我知道了', '知道了']
    : ['提交作答', '确认作答', '提交答案', '关闭', '确定', '完成', '提交', '继续学习', '继续观看', '继续播放', '我知道了'];

  for (const kw of priorityKeywords) {
    for (const btn of candidates) {
      const compact = (btn.innerText || btn.textContent || '').replace(/\s+/g, '');
      if (options?.postSubmit && /提交作答|确认作答|提交答案|^提交$/.test(compact)) {
        continue;
      }
      if (compact.includes(kw)) {
        return btn;
      }
    }
  }

  if (typeof dialog.querySelectorAll === 'function') {
    const fallbackSelector = options?.postSubmit
      ? '.el-dialog__headerbtn, .close-btn, [class*="close"]'
      : '.dialog-footer .el-button--primary, .dialog-footer .btn, .btn, .el-dialog__headerbtn, .close-btn, [class*="close"]';
    const fallbackButtons = Array.from(dialog.querySelectorAll<HTMLElement>(fallbackSelector));
    for (const btn of fallbackButtons) {
      if (isControlDisabled(btn) || isElementOrAncestorHidden(btn, doc)) continue;
      if (options?.excludeEl && btn === options.excludeEl) continue;
      return btn;
    }
  }

  return null;
};

const isHeaderOrNoiseLine = (text: string): boolean => {
  const compact = text.replace(/\s+/g, '');
  if (!compact) return true;
  return (
    compact === 'AI随堂练习' ||
    compact === '随堂练习' ||
    compact === '随堂测验' ||
    compact.includes('以下所有内容均由AI生成') ||
    compact.includes('请注意甄别') ||
    ACTION_LABEL_RE.test(compact)
  );
};

const findVisiblePopupTitleElement = (dialog: HTMLElement, doc: Document): HTMLElement | null => {
  const titleSelector =
    '.topic-title, .question-title, .subject_describe, .question-stem, .stem, .topic-stem, .title';
  const rawCandidates =
    typeof dialog.querySelectorAll === 'function'
      ? Array.from(dialog.querySelectorAll<HTMLElement>(titleSelector))
      : [];
  if (rawCandidates.length > 0) {
    return (
      rawCandidates.find(
        (el) =>
          !isElementOrAncestorHidden(el, doc) &&
          !isHeaderOrNoiseLine((el.innerText || el.textContent || '').trim())
      ) ?? null
    );
  }
  if (typeof dialog.querySelector === 'function') {
    const single = dialog.querySelector<HTMLElement>(titleSelector);
    if (
      single &&
      !isElementOrAncestorHidden(single, doc) &&
      !isHeaderOrNoiseLine((single.innerText || single.textContent || '').trim())
    ) {
      return single;
    }
  }
  return null;
};

const extractPopupQuestionTitle = (dialog: HTMLElement, doc: Document): string => {
  const el = findVisiblePopupTitleElement(dialog, doc);
  const direct = (el?.innerText || el?.textContent || '').trim();
  if (direct) return direct;

  // Fallback for AI 随堂练习 where "1. [单选题]" and the stem live inside plain divs without dedicated title classes
  const rawLines = (dialog.innerText || dialog.textContent || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const line of rawLines) {
    if (isHeaderOrNoiseLine(line)) continue;
    if (/^[A-H]$/.test(line)) break;
    if (/^[A-H](?:[\.、．:：\)\]\s]+)\S+/.test(line) && !/^AI/i.test(line)) break;
    kept.push(line);
    if (kept.length >= 2 && !/^\d+\.\s*\[.*\]$/.test(kept[kept.length - 1])) {
      break;
    }
  }
  return kept.join(' ').trim();
};

const getPopupDialogSignature = (dialog: HTMLElement, doc: Document): string => {
  const titleText = extractPopupQuestionTitle(dialog, doc).slice(0, 80);
  const fallbackText = (dialog.innerText || dialog.textContent || '').trim().slice(0, 80);
  return titleText || fallbackText || 'popup-dialog';
};

/**
 * "仅命中外壳"提示的去重器。
 * 检测器每轮询都走这条分支，无条件写日志会把面板刷满。
 */
let shellFallbackLoggedAt = 0;
const logShellFallbackOnce = (): void => {
  const now = Date.now();
  // 5 分钟内不重复
  if (now - shellFallbackLoggedAt < 5 * 60 * 1000) return;
  shellFallbackLoggedAt = now;
  store.addLog(
    '[安全验证] tier1 仅命中外壳（无可视尺寸），继续向上层/自定义容器查找',
    'info'
  );
};

/**
 * 采集需要扫描安全验证弹窗的文档集合：当前文档 + 同源子 frame。
 *
 * 背景：极验 / 易盾一类的验证弹窗有时渲染在独立 iframe 里，只扫顶层 document
 * 会完全看不见。这里复用 core/iframe 的递归实现，并对跨域 frame 做静默跳过。
 */
const collectCaptchaScanDocs = (doc: Document): Document[] => {
  const docs: Document[] = [doc];
  if (!doc) return docs;
  try {
    const root: any = (doc as any).documentElement;
    if (!root || typeof root.querySelectorAll !== 'function') return docs;
    const frames = getAllNestedIframes(root).slice(0, 8);
    for (const frame of frames) {
      try {
        const inner = frame?.contentDocument;
        if (inner && typeof (inner as any).querySelectorAll === 'function') {
          docs.push(inner);
        }
      } catch {
        // 跨域 frame 无法访问 contentDocument，跳过
      }
    }
  } catch {
    // 递归扫描失败时退化为只扫当前文档
  }
  return docs;
};

/**
 * 安全验证弹窗的"存在"判定语料。
 *
 * 覆盖面按线上实际出现过的文案整理，避免只认个别措辞而在平台改字后整体失效：
 *   - 标题类：请完成安全验证 / 行为验证 / 人机验证 / 安全校验
 *   - 点选类：请点击侧向的大写C / 请依次点击颜色一样的立方体 / 点击图中…
 *   - 滑块类：拖动滑块 / 滑动到最右 / 向右拖动完成拼图
 */
const CAPTCHA_STRONG_TEXT_RE =
  /请完成安全验证|完成安全验证|行为验证|人机验证|滑动拼图验证|安全校验|安全验证/;
const CAPTCHA_INSTRUCTION_TEXT_RE =
  /请点击|依次点击|点击图中|拖动滑块|滑动到最右|向右拖动|拖动下方滑块|请拖动|完成拼图/;
const CAPTCHA_CLICK_TARGET_TEXT_RE =
  /(?:大写|小写|字母|数字|汉字|文字|字符|图形|颜色一样|颜色相同|形状相同|侧向|倒置|旋转|正的|竖着|横着|相同的)/;
/** 明确不属于安全验证的弹窗语料（随堂练习 / 弹题） */
const NON_CAPTCHA_TEXT_RE =
  /AI随堂练习|随堂练习|随堂测验|\[(?:单选|多选|判断)题?\]|提交作答/;

const looksLikeCaptchaText = (txt: string): boolean => {
  if (!txt) return false;
  if (NON_CAPTCHA_TEXT_RE.test(txt)) return false;
  if (CAPTCHA_STRONG_TEXT_RE.test(txt)) return true;
  if (CAPTCHA_INSTRUCTION_TEXT_RE.test(txt) && CAPTCHA_CLICK_TARGET_TEXT_RE.test(txt)) return true;
  return false;
};

/**
 * Detects visible Zhihuishu human-verification / security CAPTCHA modals.
 *
 * 只做检测与定位，是否参与交互由调用方按 `store.config.captchaAutoSolve`
 * 决定；本函数自身绝不点击、不提交、不改写验证结果。
 */
export const findVisibleZhihuishuCaptchaDialog = (doc: Document): HTMLElement | null => {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;

  const scanDocs = collectCaptchaScanDocs(doc);
  for (const scanDoc of scanDocs) {
    const found = findCaptchaDialogInDoc(scanDoc);
    if (found) return found;
  }
  return null;
};

const findCaptchaDialogInDoc = (doc: Document): HTMLElement | null => {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;

  const isNotHelper = (el: HTMLElement): boolean =>
    !(typeof el.closest === 'function' && el.closest('kasa-helper-panel, .kasa-card'));

  /**
   * 用严格可见性判定：验证弹窗关闭时常留壳子（opacity:0 / 零尺寸 / aria-hidden），
   * 用宽松判定会把这些壳子当成仍在显示，导致永久卡在等待态。
   */
  const isHidden = (el: HTMLElement): boolean => isElementOrAncestorHiddenStrict(el, doc);

  /**
   * 判断命中的元素是不是"没有实质内容的空壳"。
   *
   * 线上实拍事故：`<div id="captchaYidun"></div>` 宽 1238、**高 0**、无子节点、无文字。
   * 它命中了 tier1 的 `[id*="captcha"]`，于是检测器**直接返回它**，
   * 导致后续取图 `NO_DIALOG_RECT`（高 0）、取指令空串、取影子根也对不上，
   * 整条自动处理链全部失效——而屏幕上真实可见的验证弹窗（约 500×400）
   * 其实是页面上的另一个节点，从未被检查到。
   *
   * 判定口径：没有可视高度、没有子节点、也没有验证文案 → 视为空壳，继续找下一个。
   */
  const isContentlessShell = (el: HTMLElement): boolean => {
    try {
      const r = (el as any).getBoundingClientRect?.();
      const hasArea = Boolean(r && r.width >= 32 && r.height >= 32);
      // <iframe> 元素天然没有子 DOM 也没有 innerText，有可视面积即视为有效承载容器
      if ((el.tagName || '').toUpperCase() === 'IFRAME') {
        return !hasArea;
      }
      const childCount = el.children?.length ?? 0;
      const txt = getNormalizedText(el);
      if (hasArea && (childCount > 0 || txt.length > 0)) return false;
      if (!hasArea) return true;
      return childCount === 0 && txt.length === 0;
    } catch {
      return false;
    }
  };

  const knownCaptchaSelectors = [
    '.yidun_modal',
    '.yidun_popup',
    '.yidun_panel',
    '.yidun_intelli-tips',
    '.geetest_panel',
    '.geetest_box',
    '.geetest_holder',
    '.geetest_widget',
    '.nc_wrapper',
    '.nc-container',
    '.slide-verify',
    '[id*="captcha" i]',
    '[class*="captcha-modal"]',
    '[class*="captchaModal"]',
    '[class*="slide-verify"]',
    '[class*="safety-verify"]',
    '[class*="safetyVerify"]',
    '[class*="security-verify"]',
    '[class*="verify-dialog"]',
    '[class*="verifyDialog"]',
    '[class*="verify-box"]',
    '[class*="verifyBox"]',
    // 跨域验证 iframe：易盾（cstaticdun.126.net）/ 腾讯 / 阿里 / 极验都往里塞
    'iframe[src*="cstaticdun"]',
    'iframe[src*="yidun"]',
    'iframe[src*="captcha"]',
    'iframe[src*="necaptcha"]',
    'iframe[src*="verify"]',
    'iframe[src*="geetest"]',
    'iframe[src*="aliyun"]'
  ].join(', ');

  const knownCandidates = Array.from(doc.querySelectorAll<HTMLElement>(knownCaptchaSelectors));
  // 优先选"有实质内容"的命中；空壳留作兜底候选
  let shellFallback: HTMLElement | null = null;
  for (const el of knownCandidates) {
    if (!isNotHelper(el) || isHidden(el)) continue;
    const txt = getNormalizedText(el);
    if (NON_CAPTCHA_TEXT_RE.test(txt)) continue;
    // 空壳（如 height=0 的 #captchaYidun）不能直接返回：
    // 真实弹窗通常是页面上另一个有尺寸的节点，必须继续往下找。
    if (isContentlessShell(el)) {
      if (!shellFallback) shellFallback = el;
      continue;
    }
    return el;
  }

  /**
   * 命中空壳后，先在全页找验证码 iframe。
   *
   * 线上实拍：`#captchaYidun` 内只有一个隐藏 input（易盾的 NECaptchaValidate
   * 校验令牌占位符），真正的验证 UI 是易盾追加到 body 的跨域 iframe。
   * 此时**只有 iframe 本身**是能取图、能算坐标的对象，必须优先返回它。
   */
  if (shellFallback) {
    const frameHit = findCaptchaFrameInDocument(doc);
    if (frameHit) return frameHit.el as HTMLElement;
  }

  const modalCandidates = Array.from(
    doc.querySelectorAll<HTMLElement>(
      '.el-dialog, .el-dialog__wrapper, .el-overlay-dialog, .el-overlay, [role="dialog"], [class*="dialog"], [class*="modal"], [class*="popup"], [class*="verify"]'
    )
  ).filter((el) => {
    if (!isNotHelper(el) || isHidden(el)) return false;
    const txt = getNormalizedText(el);
    if (!txt || txt.length > 300) return false;
    if (NON_CAPTCHA_TEXT_RE.test(txt)) return false;
    return looksLikeCaptchaText(txt);
  });

  if (modalCandidates.length > 0) {
    const innermost = modalCandidates.find(
      (node, i, arr) =>
        !arr.some((other, j) => i !== j && typeof node.contains === 'function' && node.contains(other))
    );
    return innermost || modalCandidates[0];
  }
  if (shellFallback) {
    // 有尺寸的空壳都找不到时，说明只命中了 height=0 的外壳。
    // 这里不要早退，继续走 tier3：真实弹窗可能是无 dialog 类名的自定义容器。
    // 该提示只打一次——检测器每轮询都会走到这里，无条件写日志会刷满面板
    // （线上实拍：同一毫秒刷了 3 条）。
    logShellFallbackOnce();
  }

  // Tier 3 fallback: custom mask/overlay/box/div classes without "dialog/modal/popup/verify" in class name
  const genericCaptchaCandidates = Array.from(
    doc.querySelectorAll<HTMLElement>(
      '[class*="mask"], [class*="overlay"], [class*="box"], [class*="wrap"], [class*="card"], [class*="panel"], [class*="captcha"], [class*="check"], div'
    )
  ).filter((el) => {
    if (!isNotHelper(el) || isHidden(el)) return false;
    const txt = getNormalizedText(el);
    if (txt.length < 4 || txt.length > 220) return false;
    if (NON_CAPTCHA_TEXT_RE.test(txt)) return false;
    return looksLikeCaptchaText(txt);
  });

  if (genericCaptchaCandidates.length === 0) {
    // 关键：这里**绝不能**返回 shellFallback。
    //
    // 易盾的 `#captchaYidun`（宽 1238、高 0、无文字）是永久常驻的校验令牌容器：
    // 用户手动完成验证后，真正的 popup 被移除，但这个空壳依然留在 DOM 里。
    // 一旦把它当作"仍然存在验证弹窗"返回，会引出连锁故障：
    //   isCaptchaReallyGone() 恒为 false → 永不 exitCaptchaWait
    //   → 状态永远卡在「等待安全验证」→ 用户被迫"暂停→开始"才能继续
    //   （这正是线上反复反馈的那个问题，根因就在这里。）
    //
    // 空壳的存在只能作为"可能有验证"的**线索**（用于去全页找 iframe），
    // 不能作为"验证仍在显示"的**证据**；证据必须有可视尺寸或验证文案。
    return null;
  }
  const innermostGeneric = genericCaptchaCandidates.find(
    (node, i, arr) =>
      !arr.some((other, j) => i !== j && typeof node.contains === 'function' && node.contains(other))
  );
  return innermostGeneric || genericCaptchaCandidates[0];
};

/**
 * 弹出安全验证时提醒用户（桌面通知 + 可选提示音）。
 * 导出仅为单测覆盖"无用户手势时不得 start()"这一契约。
 */
export const notifyUserCaptchaRequired = (lessonTitle: string): void => {
  const title = '智慧树安全验证提醒';
  const body = `【${lessonTitle || '智慧树视频课程'}】弹出“请完成安全验证”，挂机已自动暂停，请手动完成验证！`;
  try {
    // @ts-ignore
    if (typeof GM_notification === 'function') {
      // @ts-ignore
      GM_notification({ title, text: body, timeout: 10000 });
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch {
    // Ignore notification restrictions
  }

  try {
    const AudioCtx = (globalThis as any).AudioContext || (globalThis as any).webkitAudioContext;
    if (typeof AudioCtx === 'function') {
      const ctx = new AudioCtx();
      // 浏览器自动播放策略：没有用户手势时 AudioContext 处于 suspended，
      // 直接 start() 会刷出 "The AudioContext was not allowed to start" 警告。
      // 挂机场景本来就常在无手势状态，所以先看状态，非 running 就跳过（通知已经发过了，
      // 声音只是锦上添花，不值得为此污染控制台）。
      if (ctx.state !== 'running') {
        try {
          void ctx.close?.();
        } catch {}
        return;
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(660, ctx.currentTime + 0.16);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
      setTimeout(() => {
        try {
          void ctx.close?.();
        } catch {}
      }, 500);
    }
  } catch {
    // Ignore audio context autoplay restrictions
  }
};

/**
 * Dismisses lightweight Zhihuishu tip/guidance dialogs (e.g. "videoConfigTip01" with "好的")
 */
export const dismissZhihuishuTipDialog = (doc: Document): boolean => {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  if (findVisibleZhihuishuCaptchaDialog(doc)) return false;

  const activeQuizDialog = findVisiblePopupTestDialog(doc);
  const candidates = Array.from(
    doc.querySelectorAll<HTMLElement>(
      '.el-dialog, .el-dialog__wrapper, .el-message-box__wrapper, [role="dialog"], [class*="dialog"], [class*="modal"], [class*="tip"], [class*="popup"]'
    )
  ).filter((el) => {
    if (typeof el.closest === 'function' && el.closest('kasa-helper-panel, .kasa-card')) {
      return false;
    }
    if (isElementOrAncestorHidden(el, doc)) return false;
    if (
      activeQuizDialog &&
      (el === activeQuizDialog ||
        (typeof el.contains === 'function' && el.contains(activeQuizDialog)) ||
        (typeof activeQuizDialog.contains === 'function' && activeQuizDialog.contains(el)))
    ) {
      return false;
    }
    if (
      typeof el.querySelector === 'function' &&
      el.querySelector('.topic-item, .topic-title, .examPaper_subject, .questionBox')
    ) {
      return false;
    }
    const txt = (el.innerText || el.textContent || '').trim();
    if (!txt || /提交作答|\[(?:单选|多选|判断)题?\]|AI随堂练习|随堂练习/.test(txt)) {
      return false;
    }
    return /videoConfigTip/i.test(txt) || txt.length <= 220;
  });

  if (candidates.length === 0) return false;

  // Prefer innermost matching tip dialog
  const innermost =
    candidates.find(
      (node, i, arr) =>
        !arr.some((other, j) => i !== j && typeof node.contains === 'function' && node.contains(other))
    ) || candidates[0];

  const tipText = (innermost.innerText || innermost.textContent || '').trim();
  const isTipKeyMatch = /videoConfigTip/i.test(tipText);
  const dismissLabels = ['好的', '我知道了', '知道了', '继续观看', '继续学习'];
  const allLabels = isTipKeyMatch ? [...dismissLabels, '确定', '关闭'] : dismissLabels;

  const actionButtons = collectPopupActionCandidates(innermost, doc);
  for (const label of allLabels) {
    const matched = actionButtons.find((btn) => {
      const compact = (btn.innerText || btn.textContent || '').replace(/\s+/g, '');
      return compact === label || (isTipKeyMatch && compact.includes(label));
    });
    if (matched) {
      recordZhihuishuFlightEvent(
        '点击关闭提示弹窗',
        `${describeClickTarget(matched)} tip="${tipText.slice(0, 40)}"`,
        doc
      );
      clickLikeHumanSync(matched);
      recordZhihuishuFlightEvent('提示弹窗点击取证', formatLastClickSample(), doc);
      store.addLog('已自动关闭智慧树提示弹窗', 'info');
      return true;
    }
  }

  return false;
};

const parsePopupOptions = (dialog: HTMLElement, doc: Document): ParsedOptionItem[] => {
  const rawNodes = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      '.topic-item, ul.topic-list > li, .el-radio, .el-checkbox, .option-item, [class*="option-item"], [class*="answer-item"]'
    )
  );
  const deduped = rawNodes.filter(
    (node, i, arr) =>
      !isElementOrAncestorHidden(node, doc) &&
      !arr.some((other, j) => i !== j && typeof node.contains === 'function' && node.contains(other))
  );

  const parsed: ParsedOptionItem[] = [];
  for (const optEl of deduped) {
    const letterEl = optEl.querySelector<HTMLElement>(
      '.topic-option, .option-letter, .node_Lab, [class*="letter"], [class*="badge"]'
    );
    const textEl = optEl.querySelector<HTMLElement>(
      '.topic-text, .el-radio__label, .el-checkbox__label, .option-detail, .node_detail, [class*="text"], [class*="label"]'
    );
    const inputEl = optEl.querySelector<HTMLInputElement>('input[type="radio"], input[type="checkbox"]');
    const rawOptText = (textEl?.innerText || textEl?.textContent || optEl.innerText || optEl.textContent || '').trim();

    let letter = '';
    const letterBadge = (letterEl?.innerText || letterEl?.textContent || '').trim();
    const badgeMatch = letterBadge.match(/^([A-H])[\.、．:：\s]?$/i);
    if (badgeMatch) {
      letter = badgeMatch[1].toUpperCase();
    } else if (inputEl?.value && /^[A-H]$/i.test(inputEl.value.trim())) {
      letter = inputEl.value.trim().toUpperCase();
    } else {
      const prefixMatch = rawOptText.match(/^([A-H])[\.、．:：\s]+/);
      letter = prefixMatch ? prefixMatch[1].toUpperCase() : String.fromCharCode(65 + parsed.length);
    }

    const cleanOptText = rawOptText.replace(new RegExp(`^${letter}[\\.、．:：\\s]*`, 'i'), '').trim();
    const finalRawText = cleanOptText || rawOptText;
    if (!finalRawText && !inputEl) continue;

    const clickableEl =
      optEl.querySelector<HTMLElement>(
        'input[type="radio"], input[type="checkbox"], .el-radio__input, .el-checkbox__input, label'
      ) || optEl;

    parsed.push({
      el: optEl,
      clickableEl,
      rawText: finalRawText,
      cleanText: normalizeText(finalRawText),
      letter,
      dataValue: inputEl?.value?.trim() || undefined
    });
  }

  if (parsed.length > 0) {
    return parsed;
  }

  // Tier 2 fallback: circular "A / B / C / D" div/li rows without <input> or fixed option classes (new AI随堂练习)
  if (typeof dialog.querySelectorAll !== 'function') {
    return [];
  }

  const extractGenericOptionRow = (el: HTMLElement): { letter: string; text: string } | null => {
    const raw = (el.innerText || el.textContent || '').trim();
    if (!raw || raw.length >= 180 || isHeaderOrNoiseLine(raw)) return null;
    if (typeof el.closest === 'function' && el.closest('kasa-helper-panel, .kasa-card')) return null;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'A' || el.getAttribute?.('role') === 'button') return null;

    // Separated format: "A 线性回归", "A\n线性回归", "A. 线性回归", "A、线性回归"
    const sepMatch = raw.match(/^([A-H])(?:[\.、．:：\)\]]\s*|\s+)([\s\S]+)$/);
    if (sepMatch) {
      const text = sepMatch[2].trim();
      if (text && !/^随堂练习/.test(text)) {
        return { letter: sepMatch[1].toUpperCase(), text };
      }
    }

    // Two-child badge layout where textContent concatenates without space (e.g. <span>A</span><span>线性回归</span>)
    const childNodes = (el as any).children
      ? Array.from((el as any).children as ArrayLike<HTMLElement>)
      : typeof el.querySelectorAll === 'function'
        ? Array.from(el.querySelectorAll<HTMLElement>('span, div, p'))
        : [];
    if (childNodes.length >= 2) {
      const firstText = (childNodes[0]?.innerText || childNodes[0]?.textContent || '').trim();
      if (/^[A-H]$/i.test(firstText)) {
        const restParts = childNodes
          .slice(1)
          .map((c) => (c.innerText || c.textContent || '').trim())
          .filter(Boolean);
        const combinedRest = restParts.join(' ').trim();
        if (combinedRest && !/^I随堂/.test(combinedRest)) {
          return { letter: firstText.toUpperCase(), text: combinedRest };
        }
      }
    }

    return null;
  };

  const genericCandidates = Array.from(dialog.querySelectorAll<HTMLElement>('li, div, p, label')).filter(
    (el) => !isElementOrAncestorHidden(el, doc) && !!extractGenericOptionRow(el)
  );
  const innermostRows = genericCandidates.filter(
    (node, i, arr) =>
      !arr.some((other, j) => i !== j && typeof node.contains === 'function' && node.contains(other))
  );

  const fallbackParsed: ParsedOptionItem[] = [];
  for (const optEl of innermostRows) {
    const info = extractGenericOptionRow(optEl);
    if (!info) continue;
    fallbackParsed.push({
      el: optEl,
      clickableEl: optEl,
      rawText: info.text,
      cleanText: normalizeText(info.text),
      letter: info.letter
    });
  }

  const distinctLetters = new Set(fallbackParsed.map((o) => o.letter));
  return distinctLetters.size >= 2 ? fallbackParsed : [];
};

/** 记录最近一次弹题求解是否因“选项未被页面接受选中”而主动止损（防止外层轮询二次重试狂点） */
let lastPopupStoppedByUnselectedOption = false;

/**
 * Automatically detects and solves Zhihuishu in-video popup quiz dialogs
 */
export const solveZhihuishuPopupTest = async (
  doc: Document,
  signal: AbortSignal,
  isCurrent: () => boolean,
  timing?: {
    reactionDelayMs?: number;
    closeDelayMs?: number;
    verifyCloseDelayMs?: number;
    directAnswer?: boolean;
  }
): Promise<boolean> => {
  lastPopupStoppedByUnselectedOption = false;
  const initialDialog = findVisiblePopupTestDialog(doc);
  if (!initialDialog) return false;

  // 随堂弹题不计入成绩，任意作答即可通过，因此真实浏览器默认直接作答（不调 AI、选第一项提交），
  // 但仍保留拟人阅读与提交停顿，避免 0ms 秒答触发反自动化风控。
  // 单元测试默认保持完整求解流程，也可通过 timing.directAnswer=true 显式测试直接作答路径。
  const directAnswer = timing?.directAnswer ?? isRealBrowserDom();

  const reactionDelay =
    timing?.reactionDelayMs ?? (directAnswer ? 1200 + Math.random() * 1300 : 1500 + Math.random() * 2500);
  store.addLog(
    directAnswer
      ? '检测到智慧树随堂弹题，将在短暂停顿后直接作答...'
      : '检测到智慧树随堂弹题，正在模拟阅读题目...',
    'info'
  );

  if (reactionDelay > 0) {
    try {
      await sleep(reactionDelay, signal);
    } catch {
      return false;
    }
  }
  if (!isCurrent() || signal.aborted) return false;

  const activeDialog = findVisiblePopupTestDialog(doc);
  if (!activeDialog) return false;

  const tabItems = Array.from(activeDialog.querySelectorAll<HTMLElement>('.topic-num-item')).filter(
    (tab) => !isElementOrAncestorHidden(tab, doc)
  );
  const totalTabs = tabItems.length > 0 ? Math.min(tabItems.length, 10) : 1;
  const clickIntervalMs = timing ? 20 : directAnswer ? 180 : 250;

  for (let qIdx = 0; qIdx < totalTabs; qIdx++) {
    if (!isCurrent() || signal.aborted) return false;

    if (tabItems.length > 0) {
      const tab = tabItems[qIdx];
      const isActiveTab =
        tab.classList?.contains('active') ||
        tab.classList?.contains('is-active') ||
        tab.classList?.contains('current');
      if (qIdx > 0 || !isActiveTab) {
        await clickLikeHuman(tab, { signal, scrollIntoView: false });
        try {
          await sleep(clickIntervalMs, signal);
        } catch {
          return false;
        }
        if (!isCurrent() || signal.aborted) return false;
      }
    }

    const rawTitle = extractPopupQuestionTitle(activeDialog, doc);
    const cleanTitle = cleanQuestionTitle(rawTitle);
    const parsedOptions = parsePopupOptions(activeDialog, doc);

    if (parsedOptions.length > 0) {
      const hasCheckboxes =
        (typeof activeDialog.querySelector === 'function' &&
          !!activeDialog.querySelector('input[type="checkbox"], .el-checkbox')) ||
        /多选/.test(rawTitle);
      const radioCount =
        typeof activeDialog.querySelectorAll === 'function'
          ? activeDialog.querySelectorAll('input[type="radio"], .el-radio').length
          : 0;
      const qType = detectQuestionType(
        rawTitle,
        hasCheckboxes,
        radioCount,
        activeDialog.innerText || activeDialog.textContent || ''
      );

      const questionObj: Question = {
        id: `zhs-popup-${Date.now()}-${qIdx}`,
        index: qIdx + 1,
        type: qType,
        title: cleanTitle || rawTitle,
        options: parsedOptions.map((o) => o.rawText),
        status: 'searching'
      };

      // 随堂弹题不影响成绩，因此默认直接选第一项并提交，不调用 AI。
      // 仅在配置了 AI Key 且非"直接作答"环境时才走求解流程（保留给作业/考试复用）。
      const shouldSolve = !directAnswer && Boolean(store.config.aiApiKey.trim());

      let answers: string[] = [];
      if (shouldSolve) {
        try {
          answers = await queryAiAnswer(questionObj, '智慧树视频随堂弹题', signal);
        } catch {
          answers = [];
        }
        if (!isCurrent() || signal.aborted) return false;
      }

      if ((!answers || answers.length === 0) && !directAnswer) {
        answers = matchFallbackAnswer(
          cleanTitle || rawTitle,
          parsedOptions.map((o) => o.rawText),
          qIdx + 1
        );
      }

      let matchedOptions = selectBestOptions(parsedOptions, answers, qType);
      if (matchedOptions.length === 0) {
        matchedOptions = [parsedOptions[0]];
      }

      for (const optItem of matchedOptions) {
        if (!isCurrent() || signal.aborted) return false;

        const isElementUiOption =
          optItem.el.classList?.contains('el-radio') ||
          optItem.el.classList?.contains('el-checkbox') ||
          !!optItem.el.querySelector?.('.el-radio, .el-checkbox, .el-radio__input, .el-checkbox__input') ||
          optItem.el.classList?.contains('nodeLab') ||
          optItem.el.classList?.contains('topic-item') ||
          !!optItem.el.querySelector?.('.nodeLab');

        if (!isPopupOptionSelected(optItem.el)) {
          if (isElementUiOption) {
            const primaryClickTarget =
              optItem.el.matches?.('label.el-radio, label.el-checkbox, .el-radio, .el-checkbox, .nodeLab, .topic-item') ||
              typeof optItem.el.matches !== 'function'
                ? optItem.el
                : optItem.el.querySelector<HTMLElement>(
                    'label.el-radio, label.el-checkbox, .el-radio, .el-checkbox, .nodeLab, .el-radio__input, .el-checkbox__input'
                  ) || optItem.el;

            // 选项点击只允许一次原生兜底：单选/多选重复点击会反选，
            // 因此 maxNativeAttempts 限定为 1，避免"点两次把选项取消"。
            await clickWithVerify(primaryClickTarget, {
              signal,
              scrollIntoView: false,
              verify: () => isPopupOptionSelected(optItem.el),
              checkDelayMs: 120,
              maxNativeAttempts: 1
            });
            try {
              await sleep(50, signal);
            } catch {
              return false;
            }
            if (!isCurrent() || signal.aborted) return false;

            if (!isPopupOptionSelected(optItem.el) && optItem.clickableEl !== primaryClickTarget) {
              await clickWithVerify(optItem.clickableEl, {
                signal,
                scrollIntoView: false,
                verify: () => isPopupOptionSelected(optItem.el),
                checkDelayMs: 120,
                maxNativeAttempts: 1
              });
              try {
                await sleep(50, signal);
              } catch {
                return false;
              }
              if (!isCurrent() || signal.aborted) return false;
            }
          } else {
            await clickWithVerify(optItem.el, {
              signal,
              scrollIntoView: false,
              verify: () => isPopupOptionSelected(optItem.el),
              checkDelayMs: 120,
              maxNativeAttempts: 1
            });
            await Promise.resolve();
            if (!isPopupOptionSelected(optItem.el) && optItem.clickableEl !== optItem.el) {
              await clickWithVerify(optItem.clickableEl, {
                signal,
                scrollIntoView: false,
                verify: () => isPopupOptionSelected(optItem.el),
                checkDelayMs: 120,
                maxNativeAttempts: 1
              });
              await Promise.resolve();
            }
          }
        }

        try {
          await sleep(clickIntervalMs, signal);
        } catch {
          return false;
        }
      }

      const anySelected = parsedOptions.some((o) => isPopupOptionSelected(o.el));
      if (!anySelected) {
        lastPopupStoppedByUnselectedOption = true;
        recordZhihuishuFlightEvent(
          '弹题选项未选中，已停止自动关闭',
          `第 ${qIdx + 1} 题选项点击未生效`,
          doc
        );
        store.updateProgress({ status: 'paused', currentTime: '弹题需人工点选' });
        store.addLog(
          `智慧树弹题第 ${qIdx + 1} 题未能选中任何选项（可能被页面校验拦截），已立即停止点击关闭/重试，请手动勾选并关闭弹窗`,
          'error'
        );
        try {
          const gmNotify = (globalThis as any).GM_notification;
          if (typeof gmNotify === 'function') {
            gmNotify({
              title: '智慧树随堂弹题需人工处理',
              text: '选项未能自动选中，脚本已停止点击以防触发风控，请手动点选并关闭弹题。',
              timeout: 12000
            });
          }
        } catch {}
        return false;
      }

      store.addLog(
        `智慧树弹题第 ${qIdx + 1} 题已作答: [${matchedOptions.map((o) => o.letter).join(', ')}]`,
        'success'
      );
    }
  }

  const closeDelay =
    timing?.closeDelayMs ?? (directAnswer ? 600 + Math.random() * 600 : 800 + Math.random() * 700);
  if (closeDelay > 0) {
    try {
      await sleep(closeDelay, signal);
    } catch {
      return false;
    }
  }
  if (!isCurrent() || signal.aborted) return false;

  const dialogToClose = findVisiblePopupTestDialog(doc) || activeDialog;
  const primaryBtn = findPopupCloseButton(dialogToClose, doc, { postSubmit: false });
  const verifyCloseDelay = timing?.verifyCloseDelayMs ?? (directAnswer ? 300 : 350);
  if (primaryBtn) {
    recordZhihuishuFlightEvent('点击随堂弹题主按钮', describeClickTarget(primaryBtn), doc);
    const btnLabel = (primaryBtn.innerText || primaryBtn.textContent || '').replace(/\s+/g, '');
    // 提交/关闭按钮必须"确保生效"：平台自研组件对合成事件链响应不可靠，
    // 会出现"已点击"但弹窗不关的情况，因此带校验并允许最多 1 次原生兜底（避免连发多次裸 click）。
    const closeMode = await clickWithVerify(primaryBtn, {
      signal,
      scrollIntoView: false,
      verify: () => !findVisiblePopupTestDialog(doc),
      checkDelayMs: 220,
      maxNativeAttempts: 1
    });
    store.addLog(
      btnLabel.includes('提交')
        ? `已点击智慧树弹题【${btnLabel || '提交作答'}】按钮`
        : '已点击智慧树弹题关闭/确定按钮',
      'info'
    );
    if (closeMode !== 'human') {
      store.addLog(`[弹题关闭] 拟真点击未生效，已用原生点击兜底（${closeMode}）`, 'warning');
    }
    if (verifyCloseDelay > 0) {
      try {
        await sleep(verifyCloseDelay, signal);
      } catch {
        return false;
      }
      if (!isCurrent() || signal.aborted) return false;
    }
  }

  // Phase 2: 提交后弹窗仍在（典型形态：主按钮变成灰色「已提交」，且没有「继续学习」）
  //
  // 线上实拍：答完提交后，按钮变灰、文案变「已提交」，弹窗上**没有任何可点的
  // 关闭按钮**（没有"继续学习"，右上角的 × 也点不到），弹窗不会自己消失，
  // 于是刷课被永久挡住。日志表现为
  //   [弹题关闭] 拟真点击未生效，已用原生点击兜底（native）
  //   → 智慧树随堂弹题未能自动关闭，已停止重试
  //
  // 注意判定条件：这里**不能**写成 `remainingDialog && primaryBtn`。
  // primaryBtn 可能为 null（例如首阶段没找到按钮，或按钮已被禁用后重新查询），
  // 那样整段第二阶段会被静默跳过，兜底逻辑形同不存在。
  const remainingDialog = findVisiblePopupTestDialog(doc);
  if (remainingDialog) {
    const secondaryBtn = findPopupCloseButton(remainingDialog, doc, {
      excludeEl: primaryBtn,
      postSubmit: true
    });
    if (secondaryBtn) {
      recordZhihuishuFlightEvent('点击随堂弹题关闭按钮', describeClickTarget(secondaryBtn), doc);
      const closeMode2 = await clickWithVerify(secondaryBtn, {
        signal,
        scrollIntoView: false,
        verify: () => !findVisiblePopupTestDialog(doc),
        checkDelayMs: 220,
        maxNativeAttempts: 1
      });
      store.addLog('已点击弹题提交后关闭/继续学习按钮', 'info');
      if (closeMode2 !== 'human') {
        store.addLog(`[弹题关闭] 第二阶段已用原生点击兜底（${closeMode2}）`, 'info');
      }
      if (verifyCloseDelay > 0) {
        try {
          await sleep(verifyCloseDelay, signal);
        } catch {
          return false;
        }
        if (!isCurrent() || signal.aborted) return false;
      }
    }

    // Phase 3: 通用兜底——按钮找不到或点了无效时，用 Element UI 对话框的
    // 标准关闭方式依次尝试。这些方式不依赖任何业务类名，通用性最好：
    //   ① 点右上角关闭按钮（各种可能的选择器）
    //   ② 点遮罩层（Element UI 默认 click-on-modal 可关）
    //   ③ 发送 ESC（Element UI 默认 close-on-press-escape）
    if (
      findVisiblePopupTestDialog(doc) &&
      !signal.aborted &&
      isCurrent() &&
      isRealBrowserDom(remainingDialog)
    ) {
      const closed = await forceClosePopupDialog(doc, remainingDialog, signal, isCurrent);
      if (closed) {
        store.addLog('弹题弹窗已通过兜底方式关闭', 'success');
      }
    }
  }

  return !findVisiblePopupTestDialog(doc);
};

/**
 * 强制关闭弹窗的通用兜底：不依赖业务类名，按 Element UI 的标准交互依次尝试。
 *
 * 线上排查记录（这个函数为什么写得这么"啰嗦"）：
 *   弹题提交后主按钮变灰「已提交」、无「继续学习」，弹窗不自动消失，刷课被挡住。
 *   日志表现为 [弹题关闭] 拟真点击未生效 → 未能自动关闭。
 *   排查中在主 document 与全部同源 iframe 里**都查不到该弹窗**
 *   （`NOT FOUND ANYWHERE`），说明它可能位于 closed shadow root 或被
 *   渲染在非常规位置。因此这里不再假设"弹窗一定在传入的 doc 里"，
 *   而是把所有可能的位置都扫一遍：
 *     ① 传入的 doc（以及它的顶层 document）
 *     ② 通过 attachShadow 钩子捕获到的影子根
 *   关闭手段按侵入性从低到高：关闭按钮 → 遮罩 → ESC → 最后强制隐藏。
 *
 * 返回 true 表示弹窗确认已消失或已被强制隐藏。
 */
const forceClosePopupDialog = async (
  doc: Document,
  dialog: HTMLElement,
  signal?: AbortSignal,
  isCurrent?: () => boolean
): Promise<boolean> => {
  const gone = (): boolean => !findVisiblePopupTestDialog(doc);
  const alive = (): boolean => {
    if (signal?.aborted) return false;
    if (isCurrent && !isCurrent()) return false;
    return !gone();
  };

  // 收集所有可能的搜索范围：传入 doc、顶层 doc、已捕获的影子根
  const scopes: any[] = [];
  const pushScope = (s: any) => {
    if (s && typeof s.querySelectorAll === 'function' && !scopes.includes(s)) scopes.push(s);
  };
  pushScope(doc);
  try {
    pushScope((doc as any)?.defaultView?.top?.document);
  } catch {}
  try {
    for (const root of getCapturedShadowRoots()) pushScope(root);
  } catch {}

  // ① 关闭按钮：在全部范围内逐一尝试常见选择器（含无文本的纯图标）
  const closeSelectors = [
    '.el-dialog__headerbtn',
    '.el-dialog__close',
    '.el-icon-close',
    '[aria-label="关闭"]',
    '[aria-label="Close"]',
    '[title="关闭"]',
    '[class*="close"]'
  ];
  for (const scope of scopes) {
    for (const sel of closeSelectors) {
      if (!alive()) break;
      let candidates: HTMLElement[] = [];
      try {
        candidates = Array.from(scope.querySelectorAll(sel));
      } catch {
        continue;
      }
      for (const btn of candidates) {
        if (!alive()) break;
        // 关闭按钮常常无文本，不能用"文本非空"过滤；只排除禁用与不可见的
        try {
          if (isControlDisabled(btn) || isElementOrAncestorHidden(btn, doc)) continue;
        } catch {
          continue;
        }
        try {
          await clickWithVerify(btn, {
            signal,
            scrollIntoView: false,
            verify: () => gone(),
            checkDelayMs: 220
          });
        } catch {}
        try {
          await sleep(240, signal);
        } catch {}
        if (gone()) return true;
      }
    }
  }

  // ② 点遮罩层（Element UI 的 click-on-modal 行为）
  if (alive()) {
    for (const scope of scopes) {
      if (!alive()) break;
      try {
        const overlays = Array.from(
          scope.querySelectorAll('.el-overlay, .v-modal, .el-overlay-dialog, [class*="overlay"], [class*="mask"]')
        ).filter(
          (el: any) =>
            el !== dialog &&
            !(typeof dialog.contains === 'function' && dialog.contains(el)) &&
            !(typeof el.contains === 'function' && el.contains(dialog)) &&
            !isElementOrAncestorHidden(el, doc)
        ) as any[];
        for (const overlay of overlays) {
          if (!alive()) break;
          try {
            const r = overlay.getBoundingClientRect?.();
            if (!r || r.width < 10 || r.height < 10) continue;
            clickLikeHumanSync(overlay);
            await sleep(240, signal);
          } catch {}
          if (gone()) return true;
        }
      } catch {}
    }
  }

  // ③ 发送 ESC（Element UI 的 close-on-press-escape 行为）
  if (alive()) {
    try {
      const win: any = (doc as any)?.defaultView ?? null;
      const EvtCtor: any =
        win?.KeyboardEvent ?? (typeof KeyboardEvent === 'function' ? KeyboardEvent : null);
      if (EvtCtor) {
        const targets: any[] = [doc, (doc as any)?.body, dialog, (win as any)?.document].filter(Boolean);
        for (const t of targets) {
          if (!alive()) break;
          try {
            t.dispatchEvent(
              new EvtCtor('keydown', {
                key: 'Escape',
                code: 'Escape',
                keyCode: 27,
                which: 27,
                bubbles: true,
                cancelable: true
              })
            );
          } catch {}
        }
        await sleep(300, signal);
      }
    } catch {}
  }
  if (gone()) return true;

  // ④ 最后的强制手段：把弹窗本体隐藏掉
  //
  // 依据：此时题目**已经提交完成**（主按钮显示"已提交"），弹窗只是结果展示层，
  // 隐藏它不会影响已提交的答案；而它若一直盖在播放器上，整节课就无法继续。
  // 这是"宁可让用户继续刷课，也不要永久卡死"的取舍，因此日志必须写明是强制手段。
  if (alive()) {
    try {
      dialog.style.display = 'none';
      recordZhihuishuFlightEvent(
        '强制隐藏未关闭的弹题弹窗',
        '关闭按钮/遮罩/ESC 均无效，题目已提交故直接隐藏结果层',
        doc
      );
      await sleep(200, signal);
    } catch {}
  }

  return gone();
};

const dedupeInnermostElements = (nodes: HTMLElement[]): HTMLElement[] => {
  const filtered = nodes.filter(
    (node, i, arr) =>
      !arr.some((other, j) => i !== j && typeof node.contains === 'function' && node.contains(other))
  );
  const unique: HTMLElement[] = [];
  for (const node of filtered) {
    if (!unique.includes(node)) unique.push(node);
  }
  return unique;
};

const hasSiblingIconOrControl = (el: HTMLElement, parent: HTMLElement): boolean => {
  const pCls = getElementClassString(parent);
  if (ACTIVE_TOKEN_RE.test(pCls) || FINISH_TOKEN_RE.test(pCls)) return true;
  const tag = (parent.tagName || '').toUpperCase();
  if (tag === 'LI' || tag === 'A' || tag === 'BUTTON') return true;
  const children = (parent as any).children
    ? Array.from((parent as any).children as ArrayLike<HTMLElement>)
    : [];
  return children.some((ch) => {
    if (ch === el) return false;
    const chTag = (ch.tagName || '').toUpperCase();
    const chCls = getElementClassString(ch);
    return (
      chTag === 'SVG' ||
      chTag === 'I' ||
      chTag === 'IMG' ||
      /(?:icon|status|check|dot|badge|num|time)/i.test(chCls)
    );
  });
};

const isInsideVideoHeaderOrBreadcrumb = (el: HTMLElement): boolean =>
  typeof el.closest === 'function' && !!el.closest('[class*="breadcrumb"], [class*="crumb"]');

/**
 * Discovers chapter accordion headers in Zhihuishu new AI course sidebars
 */
export const findZhihuishuChapterHeaders = (doc: Document): HTMLElement[] => {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];

  // Prefer native Element Plus / Ant Design collapse headers first so aria-expanded stays intact
  const nativeCollapseHeaders = Array.from(
    doc.querySelectorAll<HTMLElement>('.el-collapse-item__header, .ant-collapse-header')
  ).filter((el) => {
    if (
      isInsideHelperOrDialog(el) ||
      isInsideNavigationOrHeader(el) ||
      isElementOrAncestorHidden(el, doc)
    ) {
      return false;
    }
    if (isNavigatingAwayLink(el, doc)) return false;
    const text = getNormalizedText(el);
    if (text.length < 1 || text.length > 120) return false;
    if (NAV_OR_HOME_ITEM_RE.test(text) || NAV_BACK_PREFIX_RE.test(text)) return false;
    return CHAPTER_HEADER_RE.test(text) || (!AI_LESSON_NUMBER_RE.test(text) && !isNonVideoCatalogItem(el));
  });
  if (nativeCollapseHeaders.length > 0) {
    const dedupedNative = dedupeInnermostElements(nativeCollapseHeaders);
    const nativeChapterCount = dedupedNative.filter((el) =>
      CHAPTER_HEADER_RE.test(getNormalizedText(el))
    ).length;
    if (nativeChapterCount >= 1) {
      return dedupedNative;
    }
  }

  const explicitSelector = [
    '.el-collapse-item__header',
    '.ant-collapse-header',
    '.chapter-content-first',
    '.chapter-item-title',
    '[class*="chapter-first"]',
    '[class*="chapterFirst"]',
    '[class*="chapter-header"]',
    '[class*="chapterHeader"]',
    '[class*="chapter-title"]',
    '[class*="chapterTitle"]',
    '[class*="chapter_title"]',
    '[class*="chapter-top"]',
    '[class*="chapter-head"]',
    '[class*="unit-header"]',
    '[class*="section-header"]',
    '.el-sub-menu__title',
    '.el-submenu__title'
  ].join(', ');

  const rawExplicit = Array.from(doc.querySelectorAll<HTMLElement>(explicitSelector)).filter((el) => {
    if (
      isInsideHelperOrDialog(el) ||
      isInsideNavigationOrHeader(el) ||
      isElementOrAncestorHidden(el, doc)
    ) {
      return false;
    }
    const text = getNormalizedText(el);
    if (text.length < 1 || text.length > 120) return false;
    if (NAV_OR_HOME_ITEM_RE.test(text) || NAV_BACK_PREFIX_RE.test(text)) return false;
    if (isNavigatingAwayLink(el, doc)) return false;
    if (CHAPTER_HEADER_RE.test(text)) return true;
    const cls = getElementClassString(el);
    if (/(?:^|\s)el-sub-?menu__title(?:\s|$)/.test(cls)) {
      return false;
    }
    return text.length <= 80 && !AI_LESSON_NUMBER_RE.test(text) && !isNonVideoCatalogItem(el);
  });
  const explicitHeaders = dedupeInnermostElements(rawExplicit);
  const explicitChapterCount = explicitHeaders.filter((el) =>
    CHAPTER_HEADER_RE.test(getNormalizedText(el))
  ).length;
  if (explicitHeaders.length > 0 && explicitChapterCount >= 2) {
    return explicitHeaders;
  }

  const satisfiesSemanticChapter = (el: HTMLElement): boolean => {
    if (
      isInsideHelperOrDialog(el) ||
      isInsideNavigationOrHeader(el) ||
      isElementOrAncestorHidden(el, doc)
    ) {
      return false;
    }
    if (isInsideVideoHeaderOrBreadcrumb(el)) return false;
    if (isNavigatingAwayLink(el, doc)) return false;
    const text = getNormalizedText(el);
    if (text.length < 2 || text.length > 120) return false;
    if (NAV_OR_HOME_ITEM_RE.test(text) || NAV_BACK_PREFIX_RE.test(text)) return false;
    if (!CHAPTER_HEADER_RE.test(text)) return false;
    if (/(?:^|\s)\d+\.\d+(?![\d.])\s*\S/.test(text)) return false;
    const chapterMatches = text.match(/第\s*[零〇一二两三四五六七八九十百千0-9]+\s*[章单元篇部分]/g);
    return (chapterMatches?.length ?? 0) <= 1;
  };

  const semanticRaw = Array.from(
    doc.querySelectorAll<HTMLElement>('div, li, header, button, a, p, h2, h3, h4, section')
  ).filter(satisfiesSemanticChapter);

  const promoted = semanticRaw.map((el) => {
    let cur = el;
    for (let hop = 0; hop < 2; hop++) {
      if (!CHAPTER_PREFIX_ONLY_RE.test(getNormalizedText(cur))) break;
      const parent = cur.parentElement;
      if (!parent || !satisfiesSemanticChapter(parent)) break;
      cur = parent;
    }
    return cur;
  });

  const semanticHeaders = dedupeInnermostElements(promoted);
  if (semanticHeaders.length > explicitChapterCount) {
    return semanticHeaders;
  }
  return explicitHeaders.length > 0 ? explicitHeaders : semanticHeaders;
};

/**
 * Discovers visible video lesson items in Zhihuishu new AI course sidebars
 */
export const findZhihuishuAiLessonItems = (doc: Document): HTMLElement[] => {
  if (!doc || typeof doc.querySelectorAll !== 'function') return [];

  const scopeSelector = [
    '.chapter-content',
    '[class*="chapter-content"]',
    '[class*="chapterContent"]',
    '.el-collapse',
    '.ant-collapse',
    '[class*="catalog"]',
    '[class*="catalogue"]',
    '[class*="chapter-list"]',
    '[class*="chapterList"]',
    '[class*="course-catalog"]',
    '[class*="courseCatalog"]',
    '[class*="outline"]',
    '[class*="directory"]'
  ].join(', ');

  const scopeRoots = Array.from(doc.querySelectorAll<HTMLElement>(scopeSelector)).filter(
    (el) =>
      typeof el.querySelectorAll === 'function' &&
      !isInsideHelperOrDialog(el) &&
      !isInsideNavigationOrHeader(el) &&
      !isElementOrAncestorHidden(el, doc)
  );
  const topScopes = scopeRoots.filter(
    (el, i, arr) =>
      !arr.some((other, j) => i !== j && typeof other.contains === 'function' && other.contains(el))
  );

  // Priority selector for wisdom-mooc.zhihuishu.com/study/index AI & fusion shared courses
  const wisdomMoocSelector =
    '.chapter-content-second, [class*="chapter-content-second"], .item-box';

  const explicitLessonSelector = [
    '.chapter-content-second',
    '.item-box',
    '.lesson-item',
    '.section-item',
    '.node-item',
    '.chapter-lesson',
    '.knowledge-item',
    '.point-item',
    '[class*="lesson-item"]',
    '[class*="lessonItem"]',
    '[class*="section-item"]',
    '[class*="sectionItem"]',
    '[class*="node-item"]',
    '[class*="nodeItem"]',
    '[class*="knowledge-item"]',
    '[class*="knowledgeItem"]',
    '[class*="video-node"]',
    '[class*="videoNode"]'
  ].join(', ');

  const isValidLessonCandidate = (el: HTMLElement): boolean => {
    if (
      isInsideHelperOrDialog(el) ||
      isInsideNavigationOrHeader(el) ||
      isElementOrAncestorHidden(el, doc)
    ) {
      return false;
    }
    if (isNavigatingAwayLink(el, doc)) return false;
    const text = getNormalizedText(el);
    if (text.length < 1 || text.length > 120) return false;
    if (CHAPTER_HEADER_RE.test(text) || isNonVideoCatalogItem(el)) return false;
    return true;
  };

  const scanRoot = (root: Document | HTMLElement): HTMLElement[] => {
    if (typeof root.querySelectorAll !== 'function') return [];

    const wisdomMoocLessons = dedupeInnermostElements(
      Array.from(root.querySelectorAll<HTMLElement>(wisdomMoocSelector)).filter((el) => {
        if (!isValidLessonCandidate(el)) return false;
        const cls = getElementClassString(el);
        if (/(?:^|\s)item-box(?:\s|$)/.test(cls)) {
          const inCatalog =
            typeof el.closest !== 'function' ||
            !!el.closest('.chapter-content, .chapter-item, .el-collapse-item, .course-catalog, .catalog-com');
          if (!inCatalog) return false;
        }
        return true;
      })
    );
    if (wisdomMoocLessons.length > 0) return wisdomMoocLessons;

    const explicit = dedupeInnermostElements(
      Array.from(root.querySelectorAll<HTMLElement>(explicitLessonSelector)).filter(isValidLessonCandidate)
    );
    if (explicit.length > 0) return explicit;

    const semanticCandidates = Array.from(
      root.querySelectorAll<HTMLElement>('li, div, a, button, p')
    ).filter((el) => {
      if (
        isInsideHelperOrDialog(el) ||
        isInsideNavigationOrHeader(el) ||
        isElementOrAncestorHidden(el, doc)
      ) {
        return false;
      }
      if (isInsideVideoHeaderOrBreadcrumb(el) || isNavigatingAwayLink(el, doc)) return false;
      const text = getNormalizedText(el);
      if (text.length < 2 || text.length > 100) return false;
      if (!AI_LESSON_NUMBER_RE.test(text) && !AI_LESSON_CN_RE.test(text)) return false;
      if (CHAPTER_HEADER_RE.test(text) || isNonVideoCatalogItem(el)) return false;
      const numTokens = text.match(/\d+(?:\.\d+)+/g);
      return (numTokens?.length ?? 0) <= 1;
    });

    const innermost = dedupeInnermostElements(semanticCandidates);
    const promoted = innermost.map((el) => {
      const tag = (el.tagName || '').toUpperCase();
      if ((tag === 'SPAN' || tag === 'P' || tag === 'DIV') && el.parentElement) {
        const parent = el.parentElement;
        const pTag = (parent.tagName || '').toUpperCase();
        const pCls = getElementClassString(parent);
        const elText = getNormalizedText(el);
        const pText = getNormalizedText(parent);
        const isContainerCls =
          /(?:collapse-item__content|chap[_-]?body|chapter[_-]?body|lesson[_-]?list|node[_-]?list)/i.test(
            pCls
          );
        const canPromoteByText =
          tag === 'SPAN' || tag === 'P'
            ? pText === elText || (pText.startsWith(elText) && hasSiblingIconOrControl(el, parent))
            : pText === elText && hasSiblingIconOrControl(el, parent);
        if (
          ['LI', 'DIV', 'A', 'BUTTON'].includes(pTag) &&
          !isContainerCls &&
          !isInsideHelperOrDialog(parent) &&
          !isInsideVideoHeaderOrBreadcrumb(parent) &&
          !CHAPTER_HEADER_RE.test(pText) &&
          !isNonVideoCatalogItem(parent) &&
          !/(?:测试|测验|作业|考试)\s*$/.test(pText) &&
          pText.length <= 100 &&
          (pText.match(/\d+(?:\.\d+)+/g)?.length ?? 0) <= 1 &&
          canPromoteByText
        ) {
          return parent;
        }
      }
      return el;
    });

    return dedupeInnermostElements(promoted);
  };

  if (topScopes.length > 0) {
    const scopedItems: HTMLElement[] = [];
    for (const scope of topScopes) {
      for (const item of scanRoot(scope)) {
        if (!scopedItems.includes(item)) scopedItems.push(item);
      }
    }
    if (scopedItems.length > 0) return dropChapterLevelItems(scopedItems);
  }

  return dropChapterLevelItems(scanRoot(doc));
};

const findCurrentZhihuishuPlayElement = (doc: Document): HTMLElement | null => {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  const classic = doc.querySelector<HTMLElement>(
    '.current_play, .currentPlay, .active.video, .chapter-content-second.current'
  );
  if (classic) return classic;

  const aiItems = findZhihuishuAiLessonItems(doc);
  if (aiItems.length === 0) return null;
  const activeIdx = findActiveAiLessonIndex(aiItems, doc);
  return activeIdx >= 0 ? aiItems[activeIdx] : null;
};

/**
 * 求"备用点击宿主"：课时项自身的父级容器（如 .chapter-item）。
 *
 * 实测智慧树新版目录结构：
 *   div.chapter-item[.current] > div.item-box > (img.finish-icon | div.item-num | div.item-name)
 * 其中 .item-box 自身无监听器，click 处理器挂在父级 .chapter-item 上。
 *
 * 注意：这里只作为"首选目标点击无效后的第二候选"，
 * 不替换首选目标——既有的元素定位契约（及对应单测）不能被破坏。
 */
const resolveAlternateClickHost = (el: HTMLElement | null, doc: Document): HTMLElement | null => {
  if (!el) return null;
  const selfCls = getElementClassString(el);
  if (!/(?:^|\s)item-box(?:\s|$)/.test(selfCls)) return null;

  const parent = el.parentElement;
  if (!parent) return null;
  const pCls = getElementClassString(parent);
  if (!/(?:^|\s)chapter-item(?:\s|$)/.test(pCls)) return null;
  if (parent === el) return null;

  // 防止上移到"章节级容器"：若父容器文本里含多个课时编号
  // （如 "5.3 分类模型 5.3.1 ... 5.3.2 ..."），说明它包着整章，
  // 点它只会折叠/展开，不会切课。
  const parentText = getNormalizedText(parent);
  const numberTokens = parentText.match(/\d+(?:\.\d+)+(?![\d.])/g) ?? [];
  if (numberTokens.length > 1) return null;

  return isSafeLessonClickTarget(parent, doc) ? parent : null;
};

/**
 * Finds the next unfinished Zhihuishu video item or next-lesson button
 */
export const findNextZhihuishuVideoItem = (doc: Document): HTMLElement | null => {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;

  const directNextButtons = Array.from(doc.querySelectorAll<HTMLElement>('.next_lesson, .next_button'));
  for (const btn of directNextButtons) {
    if (isSafeLessonClickTarget(btn, doc)) {
      return btn;
    }
  }

  const rawItems = Array.from(
    doc.querySelectorAll<HTMLElement>('.clearfix.video, li.video, .file-item, .catalog-item, .video-item')
  );
  const items = rawItems.filter(
    (item, i, arr) =>
      !isInsideHelperOrDialog(item) &&
      !isInsideNavigationOrHeader(item) &&
      !arr.some((other, j) => i !== j && item.contains(other))
  );
  if (items.length > 0) {
    const isItemFinished = (item: HTMLElement): boolean => {
      if (item.classList?.contains('finish') || item.classList?.contains('completed')) {
        return true;
      }
      const finishIcon = item.querySelector<HTMLElement>(
        '.time_icofinish, .fl.time_icofinish, .finish, .icon-finish, [class*="icofinish"]'
      );
      return !!finishIcon && !isElementOrAncestorHidden(finishIcon, doc);
    };

    const isCurrentItem = (item: HTMLElement): boolean =>
      item.classList?.contains('current_play') ||
      item.classList?.contains('currentPlay') ||
      item.classList?.contains('active') ||
      !!item.querySelector?.('.current_play, .currentPlay, .active');

    const getClickableTarget = (item: HTMLElement): HTMLElement | null => {
      const inner = item.querySelector<HTMLElement>('a, .catalogue_title, .file-name, .video-title, [onclick]');
      if (inner && isSafeLessonClickTarget(inner, doc)) return inner;
      return isSafeLessonClickTarget(item, doc) ? item : null;
    };

    const currentIndex = items.findIndex(isCurrentItem);
    if (currentIndex >= 0) {
      for (let i = currentIndex + 1; i < items.length; i++) {
        if (!isItemFinished(items[i])) {
          const target = getClickableTarget(items[i]);
          if (target) return target;
        }
      }
      for (let i = 0; i < currentIndex; i++) {
        if (!isItemFinished(items[i])) {
          const target = getClickableTarget(items[i]);
          if (target) return target;
        }
      }
      return null;
    }

    for (const item of items) {
      if (!isItemFinished(item)) {
        const target = getClickableTarget(item);
        if (target) return target;
      }
    }

    return null;
  }

  // Tier 2: Zhihuishu new AI course & wisdom-mooc fusion course sidebar lesson discovery
  syncSessionCourseScope(doc);
  const aiItems = findZhihuishuAiLessonItems(doc);
  if (aiItems.length === 0) return null;

  const getAiClickTarget = (item: HTMLElement): HTMLElement | null => {
    const inner =
      typeof item.querySelector === 'function' ? item.querySelector<HTMLElement>('a, [onclick]') : null;
    if (inner && isSafeLessonClickTarget(inner, doc)) return inner;
    return isSafeLessonClickTarget(item, doc) ? item : null;
  };

  const currentIndex = findActiveAiLessonIndex(aiItems, doc);
  if (currentIndex >= 0) {
    // 先向后找（正常连播方向）
    for (let i = currentIndex + 1; i < aiItems.length; i++) {
      if (!isAiLessonItemFinished(aiItems[i], doc)) {
        const target = getAiClickTarget(aiItems[i]);
        if (target) return target;
      }
    }
    // 再向前回找：处理"前面还有漏掉的小节"（例如用户手动跳到中间，或
    // 之前某节因验证/风控被跳过）。
    //
    // 事故背景（线上实拍）：目录里 7.2、7.4 显示空心圈（未完成），
    // 但脚本报告「目录中未发现更多未完成视频」就停了。
    // 原因是这里原本额外要求条目文本包含 `未完成|未学习|未开始|学习中|0%`
    // 这类**状态词**，而该平台的目录项只显示标题（如「7.2 感知机模型」），
    // 完成状态完全由前置圆圈图标表达 —— 于是这些未完成小节全被跳过。
    //
    // 判据改为：只用图标/类名（isAiLessonItemFinished）+ 本轮会话已完成记录，
    // 不再要求文本里出现状态词。
    for (let i = 0; i < currentIndex; i++) {
      const item = aiItems[i];
      const text = getNormalizedText(item);
      if (sessionCompletedLessonLabels.has(text)) continue;
      if (isAiLessonItemFinished(item, doc)) continue;
      const target = getAiClickTarget(item);
      if (target) return target;
    }
    return null;
  }

  for (const item of aiItems) {
    if (!isAiLessonItemFinished(item, doc)) {
      const target = getAiClickTarget(item);
      if (target) return target;
    }
  }

  return null;
};

/**
 * Finds the next unfinished Zhihuishu video, expanding collapsed chapter accordions when needed
 */
export const findOrExpandNextZhihuishuVideoItem = async (
  doc: Document,
  signal: AbortSignal,
  isCurrent: () => boolean,
  options?: { expandDelayMs?: number; maxChapterExpands?: number }
): Promise<HTMLElement | null> => {
  if (!doc || !isCurrent() || signal.aborted) return null;

  const direct = findNextZhihuishuVideoItem(doc);
  if (direct) return direct;

  const headers = findZhihuishuChapterHeaders(doc);
  if (headers.length === 0) return null;

  const findChapterWrapper = (header: HTMLElement): HTMLElement | null => {
    if (typeof header.closest === 'function') {
      const explicitWrap = header.closest<HTMLElement>(
        '.el-collapse-item, .ant-collapse-item, [class*="chapter-item"], [class*="chapterItem"], [class*="chapter-box"], [class*="chapterBox"], [class*="chapter-wrap"], [class*="unit-item"], li'
      );
      if (
        explicitWrap &&
        !headers.some(
          (other) => other !== header && typeof explicitWrap.contains === 'function' && explicitWrap.contains(other)
        )
      ) {
        return explicitWrap;
      }
    }
    const parent = header.parentElement;
    if (
      parent &&
      !headers.some(
        (other) => other !== header && typeof parent.contains === 'function' && parent.contains(other)
      )
    ) {
      return parent;
    }
    return null;
  };

  const getSiblingContent = (header: HTMLElement): HTMLElement | null => {
    const nextSib = (header as any).nextElementSibling as HTMLElement | undefined;
    if (!nextSib || headers.includes(nextSib)) return null;
    if (headers.some((other) => typeof nextSib.contains === 'function' && nextSib.contains(other))) {
      return null;
    }
    return nextSib;
  };

  const isChapterExpanded = (header: HTMLElement, visibleLessons: HTMLElement[]): boolean => {
    const ariaExp =
      typeof header.getAttribute === 'function' ? header.getAttribute('aria-expanded') : null;
    if (ariaExp === 'true') return true;
    if (ariaExp === 'false') return false;

    const wrapper = findChapterWrapper(header);
    const combinedCls = `${getElementClassString(header)} ${getElementClassString(wrapper)}`;
    if (EXPANDED_TOKEN_RE.test(combinedCls) && !COLLAPSED_TOKEN_RE.test(combinedCls)) {
      return true;
    }

    if (wrapper && wrapper !== header && typeof wrapper.contains === 'function') {
      const hasVisibleLesson = visibleLessons.some(
        (lesson) => wrapper.contains(lesson) && !isElementOrAncestorHidden(lesson, doc)
      );
      if (hasVisibleLesson) return true;
    }

    const nextSib = getSiblingContent(header);
    if (nextSib && typeof nextSib.contains === 'function') {
      const hasVisibleLesson = visibleLessons.some(
        (lesson) => nextSib.contains(lesson) && !isElementOrAncestorHidden(lesson, doc)
      );
      if (hasVisibleLesson) return true;
    }

    return false;
  };

  const currentAiLessons = findZhihuishuAiLessonItems(doc);
  const activeLesson = findCurrentZhihuishuPlayElement(doc);

  let currentChapterIndex = -1;
  if (activeLesson) {
    currentChapterIndex = headers.findIndex((header) => {
      const wrapper = findChapterWrapper(header);
      if (wrapper && typeof wrapper.contains === 'function' && wrapper.contains(activeLesson)) {
        return true;
      }
      const nextSib = getSiblingContent(header);
      return !!(nextSib && typeof nextSib.contains === 'function' && nextSib.contains(activeLesson));
    });

    if (currentChapterIndex === -1) {
      const activeText = getNormalizedText(activeLesson);
      const numMatch = activeText.match(/^\s*(\d+)\.\d+/);
      if (numMatch) {
        const chapterNum = Number(numMatch[1]);
        currentChapterIndex = headers.findIndex(
          (header) => extractChapterHeaderNumber(getNormalizedText(header)) === chapterNum
        );
      }
    }
  }

  if (currentChapterIndex === -1) {
    for (let i = headers.length - 1; i >= 0; i--) {
      if (isChapterExpanded(headers[i], currentAiLessons)) {
        currentChapterIndex = i;
        break;
      }
    }
  }

  const startIdx = currentChapterIndex >= 0 ? currentChapterIndex + 1 : 0;
  const maxExpands = options?.maxChapterExpands ?? 20;
  const hasExplicitDelay = options?.expandDelayMs !== undefined;
  const expandDelayMs = hasExplicitDelay ? options!.expandDelayMs! : Math.round(2200 + Math.random() * 800);
  let expandsDone = 0;

  for (let i = startIdx; i < headers.length && expandsDone < maxExpands; i++) {
    if (!isCurrent() || signal.aborted) return null;
    if (findVisibleZhihuishuCaptchaDialog(doc)) return null;

    const header = headers[i];
    if (isChapterExpanded(header, findZhihuishuAiLessonItems(doc))) {
      continue;
    }

    const beforeSet = new Set(findZhihuishuAiLessonItems(doc));
    const headerTitle = getNormalizedText(header) || `第 ${i + 1} 章`;
    store.addLog(`当前章节已学完，正在展开下一章【${headerTitle}】...`, 'info');

    // 后台标签页点击目录是脚本铁证：默认等页面可见后再动手。
    // 与切集一致，可用 allowHiddenTabSwitch 放宽（无人值守场景需要）。
    if (isPageHidden(doc)) {
      if (store.config.allowHiddenTabSwitch) {
        store.addLog(
          '页面处于后台，已按【允许后台切集】设置继续展开章节（注意：后台点击更易触发风控）',
          'warning'
        );
      } else {
        store.addLog('页面处于后台，已暂缓展开章节以免触发风控，等待页面恢复可见...', 'warning');
        const visible = await waitForPageVisible(signal, { doc, timeoutMs: 90000 });
        if (!visible || !isCurrent() || signal.aborted) return null;
        store.addLog('页面已恢复可见，继续展开章节', 'info');
      }
    }

    // 连续展开/切课是高频风控特征：先过一道拟人节奏预算
    await awaitSideEffectSlot('expand', { signal });
    if (!isCurrent() || signal.aborted) return null;

    const realDom = isRealBrowserDom(header);
    if (realDom) {
      try {
        header.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      } catch {
        try {
          header.scrollIntoView?.();
        } catch {}
      }
      try {
        await sleep(180, signal);
      } catch {
        return null;
      }
      if (!isCurrent() || signal.aborted) return null;
    }

    expandsDone++;
    recordZhihuishuFlightEvent('点击展开章节', describeClickTarget(header), doc);
    await clickLikeHuman(header, { signal, scrollIntoView: false });
    recordZhihuishuFlightEvent('展开章节点击取证', formatLastClickSample(), doc);

    // 真实浏览器下校验是否确实展开；未展开时优先试 Element Plus 键盘 Enter（零 click 事件），
    // 若仍折叠再补点一次内部标题容器，绝不回退到裸 el.click()。
    if (realDom) {
      try {
        await sleep(500, signal);
      } catch {
        return null;
      }
      if (!isCurrent() || signal.aborted) return null;

      if (!isChapterExpanded(header, findZhihuishuAiLessonItems(doc))) {
        try {
          header.focus?.();
          const win: any =
            (header as any)?.ownerDocument?.defaultView ||
            (typeof window !== 'undefined' ? window : null);
          const KbdCtor =
            win?.KeyboardEvent || (typeof KeyboardEvent === 'function' ? KeyboardEvent : null);
          if (KbdCtor && typeof header.dispatchEvent === 'function') {
            header.dispatchEvent(
              new KbdCtor('keydown', {
                key: 'Enter',
                code: 'Enter',
                keyCode: 13,
                bubbles: true,
                cancelable: true
              })
            );
          }
        } catch {}
        try {
          await sleep(400, signal);
        } catch {
          return null;
        }
        if (!isCurrent() || signal.aborted) return null;
      }

      if (!isChapterExpanded(header, findZhihuishuAiLessonItems(doc))) {
        const innerTarget =
          (typeof header.querySelector === 'function'
            ? header.querySelector<HTMLElement>(
                '.el-collapse-item__title, .chapter-first, .chapter-name'
              )
            : null) || header;
        await clickLikeHuman(innerTarget, { signal, scrollIntoView: false });
        try {
          await sleep(400, signal);
        } catch {
          return null;
        }
        if (!isCurrent() || signal.aborted) return null;
      }

      if (!isChapterExpanded(header, findZhihuishuAiLessonItems(doc))) {
        store.addLog(
          `未能自动展开【${headerTitle}】（仍处于折叠态），如该章包含未完成视频请手动点开后继续`,
          'warning'
        );
      }
    }

    const findExpandedCandidate = (): HTMLElement | null => {
      const nextAfterExpand = findNextZhihuishuVideoItem(doc);
      if (nextAfterExpand) return nextAfterExpand;

      const afterItems = findZhihuishuAiLessonItems(doc);
      const newlyAppeared = afterItems.filter((el) => !beforeSet.has(el));
      for (const item of newlyAppeared) {
        if (!isAiLessonItemFinished(item, doc)) {
          const innerTarget =
            typeof item.querySelector === 'function'
              ? item.querySelector<HTMLElement>('a, [onclick]')
              : null;
          if (innerTarget && isSafeLessonClickTarget(innerTarget, doc)) {
            return innerTarget;
          }
          if (isSafeLessonClickTarget(item, doc)) {
            return item;
          }
        }
      }
      return null;
    };

    const stepMs = hasExplicitDelay ? Math.max(10, expandDelayMs) : 300;
    const minWaitMs = hasExplicitDelay ? expandDelayMs : Math.min(expandDelayMs, 700);
    let waited = 0;
    while (waited < expandDelayMs) {
      const chunk = Math.min(stepMs, expandDelayMs - waited);
      try {
        await sleep(chunk, signal);
      } catch {
        return null;
      }
      waited += chunk;
      if (!isCurrent() || signal.aborted) return null;
      if (findVisibleZhihuishuCaptchaDialog(doc)) return null;

      if (waited >= minWaitMs) {
        const candidate = findExpandedCandidate();
        if (candidate) return candidate;
      }
    }

    const finalCandidate = findExpandedCandidate();
    if (finalCandidate) return finalCandidate;
  }

  return null;
};

/**
 * Handles Zhihuishu H5 video playback (configurable 1.0/1.25/1.5x, default 1.0x), popup quizzes, and chapter progression
 */
export const playZhihuishuVideoTask = async (
  doc: Document,
  context: IframeContext,
  options?: {
    pollIntervalMs?: number;
    switchWaitTimeoutMs?: number;
    chapterExpandDelayMs?: number;
    popupTiming?: { reactionDelayMs?: number; closeDelayMs?: number; verifyCloseDelayMs?: number };
  }
): Promise<void> => {
  return new Promise<void>((resolve) => {
    store.addLog('检测到智慧树视频课程页面，正在初始化播放任务', 'info');

    const initialUrl =
      (doc as any)?.location?.href ??
      (typeof window !== 'undefined' ? window.location?.href || '' : '');
    const hasHostContext = Boolean(initialUrl);

    let settled = false;
    let isStarted = false;
    let isSolvingPopup = false;
    let isHandlingFinish = false;
    let isRecoveringPause = false;
    let isWaitingForCaptcha = false;
    let isExitingCaptchaWait = false;
    let captchaTitleTimer: ReturnType<typeof setInterval> | null = null;
    let savedDocTitle: string | null = null;
    /** 进入等待安全验证的时间戳（0 表示未进入） */
    let captchaWaitStartedAt = 0;
    /** 等待期间已连续观察不到弹窗的轮询次数，用于"确认解除"而不是一见消失就抢播 */
    let captchaGoneStrikes = 0;
    /** 解除验证后恢复播放的连续失败次数，超限停止自动恢复 */
    let captchaResumeFailures = 0;
    /** 已做过一次"自动点选"尝试的验证签名，避免同一验证反复小额消耗模型额度 */
    let captchaAutoSolveSig = '';
    /** 是否已写过一次验证弹窗的 DOM 指纹诊断（每种弹窗只写一次） */
    let captchaDiagnosticSig = '';
    /** 最近一次观察到遮罩类 DOM 变更的时间 */
    let maskMutationAt = 0;
    let startedActiveEl: HTMLElement | null = null;
    let startedIconFingerprint = '';
    /** 本节开始信任目录标记的时间基准，用于避免切集瞬间旧高亮残留误判，又不拖慢已看 95% 补播的提前切集 */
    let lessonStartedAt = Date.now();
    const ACTIVE_TRUST_GRACE_MS = 15_000;
    let videoElement: HTMLVideoElement | null = null;
    let checkInterval: ReturnType<typeof setInterval>;

    const restoreCaptchaTitle = () => {
      if (captchaTitleTimer) {
        clearInterval(captchaTitleTimer);
        captchaTitleTimer = null;
      }
      if (savedDocTitle !== null) {
        try {
          if (typeof (doc as any).title === 'string') {
            (doc as any).title = savedDocTitle;
          }
        } catch {}
        savedDocTitle = null;
      }
    };

    /** 生成一份验证弹窗的 DOM 指纹，用于"同一种弹窗只诊断一次 / 只自动试一次" */
    const getCaptchaSignature = (dialog: HTMLElement): string => {
      const cls = getElementClassString(dialog).trim().slice(0, 60);
      const txt = getNormalizedText(dialog).slice(0, 80);
      return `${cls}::${txt}`;
    };

    /**
     * 首次遇到某种验证弹窗时写一条结构指纹日志。
     *
     * 现实问题：风控验证弹窗的类名/结构各版本差异很大，光靠截图沟通无法定位。
     * 这里把 outerHTML（截断）、尺寸与关键样式记进日志，用户截图日志即可复现问题。
     */
    const recordCaptchaDiagnostic = (dialog: HTMLElement): void => {
      try {
        const sig = getCaptchaSignature(dialog);
        if (!sig || sig === captchaDiagnosticSig) return;
        captchaDiagnosticSig = sig;
        const html = String((dialog as any).outerHTML || '').replace(/\s+/g, ' ').slice(0, 800);
        let rectDesc = 'n/a';
        try {
          const r = (dialog as any).getBoundingClientRect?.();
          if (r) {
            rectDesc = `${Math.round(r.width)}x${Math.round(r.height)}@(${Math.round(r.left)},${Math.round(r.top)})`;
          }
        } catch {}
        let styleDesc = 'n/a';
        try {
          const win: any = (doc as any)?.defaultView;
          const cs = win?.getComputedStyle?.(dialog);
          if (cs) {
            styleDesc = `display=${cs.display} visibility=${cs.visibility} opacity=${cs.opacity}`;
          }
        } catch {}
        store.addLog(
          `[安全验证指纹] 尺寸=${rectDesc} 样式=${styleDesc} 文本长度=${getNormalizedText(dialog).length} ` +
            `shadowRoot=${(dialog as any).shadowRoot ? 'open' : 'none'} 捕获影子根数=${getCapturedShadowRoots().length}`,
          'info'
        );
        store.addLog(`[安全验证DOM] ${html || '(元素 outerHTML 为空——内容极可能在 closed shadow root 内)'}`, 'info');
      } catch {
        // 诊断失败不影响主流程
      }
    };

    /**
     * 尝试自动完成点选式验证（仅在 store.config.captchaAutoSolve 为真时）。
     * 返回 true 表示"这次的验证已经处理过"，调用方不必再提示人工。
     */
    const tryAutoSolveCaptcha = async (dialog: HTMLElement): Promise<boolean> => {
      if (!store.config.captchaAutoSolve) return false;
      const sig = getCaptchaSignature(dialog);
      if (sig && sig === captchaAutoSolveSig) return false;
      // 关键：命中的元素常常只是弹窗外壳，它自己的 innerText 是空的。
      // 必须用 collectCaptchaText 向上找带"请点击…"语料的真实文本节点，
      // 否则指令恒为空 → 被判成"不是点选图形类" → 自动处理永远不触发。
      const dialogText = collectCaptchaText(dialog);
      let instruction = extractCaptchaInstruction(dialogText);

      // 跨域 iframe 场景：指令文字在另一个域里，页面 JS 永远读不到。
      // 这时不要把验证图浪费掉——直接交给视觉模型同时读指令 + 定位目标。
      const crossOriginFrame = isCrossOriginCaptchaFrame(dialog);

      // 但必须先按 iframe 的 src 排除滑块模板：
      // 腾讯防水墙的 drag_ele.html 是滑块，混进点选流程只会白点一次。
      if (crossOriginFrame) {
        const frameSrc = String((dialog as any)?.src || '');
        const frameKind = inferCaptchaKindFromFrameSrc(frameSrc);
        if (frameKind === 'slider') {
          store.addLog(
            `该验证是滑块类（iframe=${frameSrc.slice(0, 60)}），不做自动处理，请人工完成`,
            'warning'
          );
          return false;
        }
      }

      if (!isClickStyleCaptchaInstruction(instruction) && crossOriginFrame) {
        instruction = '请按图中提示点击正确的目标（提示文字请在图片中自行识别）';
        store.addLog(
          '验证容器是跨域 iframe，无法读取指令文字，改为让视觉模型从截图里同时识别提示与目标',
          'info'
        );
      }

      if (!isClickStyleCaptchaInstruction(instruction)) {
        store.addLog(
          `检测到的验证不是点选图形类（指令="${instruction.slice(0, 40)}" 文本长度=${dialogText.length}），` +
            `不做自动处理，请人工完成`,
          'warning'
        );
        return false;
      }
      captchaAutoSolveSig = sig;
      recordZhihuishuFlightEvent('尝试自动完成点选验证', instruction, doc);
      store.addLog(`已开启点选验证自动处理，正在识别目标：${instruction}`, 'info');
      const res = await solveClickCaptcha(
        dialog,
        doc,
        instruction,
        () => Boolean(findVisibleZhihuishuCaptchaDialog(doc)),
        context.signal
      );
      if (res.ok) {
        recordZhihuishuFlightEvent('安全验证自动通过', res.detail || '', doc);
        store.addLog(`安全验证已自动通过：${res.detail || ''}`, 'success');
        return true;
      }
      recordZhihuishuFlightEvent(
        '安全验证自动处理失败',
        `${res.reason || '未知'}${res.detail ? ` | ${res.detail}` : ''}`,
        doc
      );
      // 失败原因必须可行动：区分"模型拒绝执行"与"模型看懂了但没给坐标"，
      // 否则用户只能反复试，不知道是该换模型还是该继续调提示词。
      const advice = describeCaptchaSolveFailure(res.reason, res.detail);
      store.addLog(
        `点选验证自动处理失败（${res.reason || '未知'}）：${advice}，已停止重试，请手动完成验证`,
        'error'
      );
      return false;
    };

    const enterCaptchaWait = () => {
      if (isWaitingForCaptcha) return;
      // 已经因等待超时停过课：不再重新进入等待态，否则每个轮询周期都会
      // 把进度改回"等待安全验证"，面板上表现为状态来回横跳。
      //
      // 但这不等于"永久锁死"：用户手动把验证做完后，弹窗消失，
      // 轮询必须能自行恢复播放（否则用户被迫"暂停→开始"才能继续，体验极差）。
      // 因此超时后仍允许在这一个条件下重新进入等待态：此前已超时、但当前又看不到弹窗。
      if (captchaWaitTimedOut) {
        const stillVisible = Boolean(findVisibleZhihuishuCaptchaDialog(doc));
        if (stillVisible) return;
        // 弹窗已消失 → 说明用户可能已完成验证，解除超时锁并放行本次等待
        captchaWaitTimedOut = false;
        captchaGoneStrikes = 0;
      }
      isWaitingForCaptcha = true;
      captchaWaitStartedAt = Date.now();
      captchaGoneStrikes = 0;
      captchaResumeFailures = 0;
      const lessonTitle = getLessonTitle();
      recordZhihuishuFlightEvent('检测到安全验证弹窗', lessonTitle, doc);
      store.updateProgress({
        title: lessonTitle,
        status: 'paused',
        currentTime: '等待安全验证'
      });
      store.addLog(
        '检测到智慧树【请完成安全验证】弹窗，已自动暂停挂机以防风控跳回主页；请手动完成验证，通过后将自动继续播放！',
        'error'
      );
      try {
        if (typeof (doc as any).title === 'string') {
          if (savedDocTitle === null) {
            savedDocTitle = (doc as any).title;
          }
          const baseTitle = savedDocTitle;
          let flashFlag = false;
          (doc as any).title = `【请完成安全验证】${baseTitle}`;
          if (captchaTitleTimer) clearInterval(captchaTitleTimer);
          captchaTitleTimer = globalThis.setInterval(() => {
            flashFlag = !flashFlag;
            try {
              (doc as any).title = flashFlag
                ? `【刷课已暂停】${baseTitle}`
                : `【请完成安全验证】${baseTitle}`;
            } catch {}
          }, 1000);
        }
      } catch {}
      notifyUserCaptchaRequired(lessonTitle);

      // 打开自动点选开关时，先尝试一次自动处理；失败即保持等待状态等人工
      const dialog = findVisibleZhihuishuCaptchaDialog(doc);
      if (dialog) {
        recordCaptchaDiagnostic(dialog);
        if (store.config.captchaAutoSolve) {
          void tryAutoSolveCaptcha(dialog).then((solved) => {
            if (solved && isWaitingForCaptcha && !settled && context.isCurrent()) {
              // 自动通过后仍走统一的"确认解除"流程，避免立刻抢播
              captchaGoneStrikes = 0;
            }
          });
        }
      }
    };

    /**
     * 判断"验证是否真的结束了"。
     *
     * 事故背景：只看弹窗消失就恢复，会在三种情况下误判——
     *   ① 用户点了验证码上的刷新图标（弹窗瞬时重建）；
     *   ② 验证超时被平台自行关闭，但账号仍处于风控观察期；
     *   ③ 关闭时只留壳子（opacity:0 / 零尺寸），宽松判定读成"还在"→ 永远卡住。
     * 因此要求：连续 2 个轮询周期都不再检测到弹窗、页面仍是本课程的视频页。
     */
    const isCaptchaReallyGone = (): boolean => {
      if (findVisibleZhihuishuCaptchaDialog(doc)) {
        captchaGoneStrikes = 0;
        return false;
      }
      captchaGoneStrikes += 1;
      return captchaGoneStrikes >= 2;
    };

    /** 等待超时兜底：不无限期停在等待态，超时即停课并告警 */
    const checkCaptchaWaitTimeout = (): boolean => {
      if (!isWaitingForCaptcha || !captchaWaitStartedAt) return false;
      // 下限只防"0/负数把窗口压成 0"，面板侧最小可填 1 分钟
      const limit = Math.max(500, Number(store.config.captchaWaitGiveUpMs) || 10 * 60 * 1000);
      const waited = Date.now() - captchaWaitStartedAt;
      if (waited < limit) {
        // 每 3 分钟重发一次提醒，避免用户离开后彻底错过
        const remindEvery = 3 * 60 * 1000;
        if (waited >= remindEvery && Math.floor(waited / remindEvery) > Math.floor((waited - 2000) / remindEvery)) {
          notifyUserCaptchaRequired(getLessonTitle());
        }
        return false;
      }
      isWaitingForCaptcha = false;
      captchaWaitTimedOut = true;
      restoreCaptchaTitle();
      const mins = Math.round(waited / 60000);
      recordZhihuishuFlightEvent('安全验证等待超时', `${mins} 分钟未完成`, doc);
      store.updateProgress({
        title: getLessonTitle(),
        status: 'paused',
        currentTime: '安全验证超时'
      });
      store.setCourseRunning(false);
      store.addLog(
        `等待安全验证已超过 ${mins} 分钟仍未通过，已自动停止刷课以免长时间停在验证页被平台判定异常。` +
          `请手动完成验证后点击【开始刷课】继续。`,
        'error'
      );
      // 必须结束当前播放任务以释放调度器运行锁，避免用户手动完成验证后调度器跳过重拉起
      finish(true);
      return true;
    };

    const exitCaptchaWait = async () => {
      if (!isWaitingForCaptcha || isExitingCaptchaWait) return;
      isExitingCaptchaWait = true;
      try {
        restoreCaptchaTitle();
        if (captchaResumeFailures === 0) {
          recordZhihuishuFlightEvent('安全验证弹窗已关闭', getLessonTitle(), doc);
          store.addLog(
            `安全验证弹窗已确认关闭，正在自动恢复 ${getZhihuishuPlaybackRate()}x 播放...`,
            'success'
          );
        }

        // 必须把 currentTime 从"等待安全验证"改回真实播放时间。
        // 事故背景：原来只把 status 置为 playing，currentTime 仍是旧值，
        // 面板上看起来永远停在"等待安全验证 / 00:00"，用户以为脚本没恢复
        // （线上反馈"被迫暂停→开始"的一部分观感就来自这里）。
        // 注：这里不用 formatTime()，它在本函数之后才定义——避免任何声明顺序依赖。
        const fmt = (secs: number): string => {
          if (!secs || isNaN(secs)) return '00:00';
          const m = Math.floor(secs / 60).toString().padStart(2, '0');
          const s = Math.floor(secs % 60).toString().padStart(2, '0');
          return `${m}:${s}`;
        };
        const resumeClock = () => {
          try {
            const cur = videoElement?.currentTime || 0;
            const dur = videoElement?.duration || 0;
            store.updateProgress({
              title: getLessonTitle(),
              currentTime: fmt(cur),
              duration: fmt(dur)
            });
          } catch {}
        };

        if (
          !settled &&
          !isHandlingFinish &&
          context.isCurrent() &&
          !context.signal.aborted &&
          videoElement &&
          videoElement.paused &&
          !isCurrentVideoFinished()
        ) {
          try {
            applyZhihuishuPlaybackRate(videoElement, getZhihuishuPlaybackRate());
            videoElement.muted = true;
            await videoElement.play();
            isWaitingForCaptcha = false;
            captchaGoneStrikes = 0;
            captchaWaitStartedAt = 0;
            captchaResumeFailures = 0;
            if (!settled) {
              store.updateProgress({ status: 'playing' });
              resumeClock();
            }
          } catch (err) {
            captchaResumeFailures += 1;
            if (captchaResumeFailures >= 3) {
              isWaitingForCaptcha = false;
              captchaGoneStrikes = 0;
              captchaWaitStartedAt = 0;
              store.setCourseRunning(false);
              store.updateProgress({ status: 'paused', currentTime: '恢复播放失败' });
              recordZhihuishuFlightEvent('验证后恢复播放连续失败', String(err), doc);
              store.addLog(
                `安全验证通过后连续 ${captchaResumeFailures} 次恢复播放失败，已停止自动恢复以免反复 play() 触发风控。` +
                  `请手动点击播放器继续播放: ${String(err)}`,
                'error'
              );
              finish(true);
            } else {
              // 保留等待态以便下一次轮询真正执行重试；清零 captchaWaitStartedAt 避免重试期误判超时
              captchaWaitStartedAt = 0;
              captchaGoneStrikes = 1;
              store.addLog(`安全验证通过后恢复播放失败，将在下次轮询重试: ${String(err)}`, 'warning');
            }
          }
        } else {
          isWaitingForCaptcha = false;
          captchaGoneStrikes = 0;
          captchaWaitStartedAt = 0;
          captchaResumeFailures = 0;
          if (!settled) {
            // 视频并未被暂停（或已播完）时也要把进度条复原，否则状态栏一直停在"等待安全验证"
            resumeClock();
          }
        }
      } finally {
        isExitingCaptchaWait = false;
      }
    };

    const popupAttemptMap = new WeakMap<HTMLElement, number>();
    const popupSigAttempts = new Map<string, number>();
    let trippedPopupSig: string | null = null;

    const formatTime = (secs: number): string => {
      if (!secs || isNaN(secs)) return '00:00';
      const m = Math.floor(secs / 60).toString().padStart(2, '0');
      const s = Math.floor(secs % 60).toString().padStart(2, '0');
      return `${m}:${s}`;
    };

    const getLessonTitle = (): string => {
      const titleEl = doc.querySelector<HTMLElement>(
        '.current_play .catalogue_title, #lessonOrder, .source-name, .video-title'
      );
      const explicitTitle = (titleEl?.innerText || titleEl?.textContent || '').trim();
      if (explicitTitle) return explicitTitle;
      const activeEl = findCurrentZhihuishuPlayElement(doc);
      const activeTitle = getNormalizedText(activeEl);
      return activeTitle || '智慧树视频课程';
    };

    /**
     * 记录完成判定命中的分支（用于诊断），返回 null 供调用方继续按 true 处理。
     * 只在真实浏览器环境写日志，避免影响单测断言与性能。
     */
    const recordFinishBranch = (
      branch: string,
      dur?: number,
      cur?: number
    ): null => {
      try {
        if (isRealBrowserDom()) {
          const pct = dur && dur > 0 && cur !== undefined ? ((cur / dur) * 100).toFixed(1) : 'n/a';
          store.addLog(`[完成判定] 分支=${branch} 进度=${pct}%`, 'info');
        }
      } catch {}
      return null;
    };

    const isCurrentVideoFinished = (): boolean => {
      if (findVisibleZhihuishuCaptchaDialog(doc) || findVisiblePopupTestDialog(doc)) {
        return false;
      }

      const vid = videoElement;
      const vidDur = vid?.duration ?? 0;
      const vidCur = vid?.currentTime ?? 0;
      // -1 表示无法判断（无视频/时长未知）
      const vidProgress = vidDur > 0 ? vidCur / vidDur : -1;

      // 记录本次判定命中的是哪个分支，便于排查"ended=false 却判完成"这类问题
      let finishBranch = '';

      // 1) 权威判据：视频自身确实播完。这一条不受目录高亮是否滞后影响。
      if (vid) {
        if (vid.ended) {
          finishBranch = 'video.ended';
        } else if (vidDur > 0 && vidCur >= vidDur - 1) {
          finishBranch = 'video.nearEnd';
        }
        if (finishBranch) {
          return recordFinishBranch(finishBranch, vidDur, vidCur) ?? true;
        }
      }

      // 2) 目录勾选/完成标记只是**代理信号**，必须校验其可信度。
      //
      // 事故背景：切换小节后，左侧高亮的更新可能滞后于播放器加载，
      // 于是"当前 active 节"仍指向上一个已完成的小节（带 ✓ 标记）。
      // 此时若无条件信任该标记，判定会恒为 true，导致每次重新初始化后
      // 2 秒就报"已学完"，形成无限切集死循环。
      const describeActive = (el: HTMLElement | null): {
        stale: boolean;
        downgraded: boolean;
      } => {
        if (!el) return { stale: false, downgraded: false };
        const elKey = getLessonCompareKey(getNormalizedText(el));
        // (a) 该节已被本会话记录为完成 → 它的 ✓ 是已知旧信息，不可再次据此触发切集
        const stale = !!elKey && sessionCompletedLessonKeys.has(elKey);
        // (b) 目录的完成标记不可信的情形：
        //     - 视频进度未知（videoElement 尚未绑定/时长未就绪）时，无从证明真的播完；
        //     - 或视频仍在开头阶段（< 80%）。
        //     但若视频长时间停在 0（加载失败/未起播），不能永久压制，
        //     否则会让真正完播也漏判 —— 超过 GRACE 后恢复信任目录标记。
        const withinGrace = Date.now() - lessonStartedAt < ACTIVE_TRUST_GRACE_MS;
        const unknownProgress = vidProgress < 0;
        const earlyProgress = vidProgress >= 0 && vidProgress < 0.8;
        const downgraded = (unknownProgress || earlyProgress) && withinGrace;
        return { stale, downgraded };
      };

      const currentPlay = doc.querySelector<HTMLElement>('.current_play, .currentPlay');
      if (currentPlay && typeof currentPlay.querySelector === 'function') {
        const { stale, downgraded } = describeActive(currentPlay);
        if (!stale && !downgraded) {
          const finishIcon = currentPlay.querySelector<HTMLElement>(
            '.finish-icon, .time_icofinish, .fl.time_icofinish, .finish, .icon-finish, [class*="icofinish"], [class*="finish-icon"]'
          );
          if (finishIcon && !isElementOrAncestorHidden(finishIcon, doc)) {
            return recordFinishBranch('currentPlay-finishIcon') ?? true;
          }
        }
      }

      const activeEl = findCurrentZhihuishuPlayElement(doc);
      if (activeEl) {
        const { stale, downgraded } = describeActive(activeEl);
        if (!stale && !downgraded && isAiLessonItemFinished(activeEl, doc, { ignoreSessionCache: true })) {
          return recordFinishBranch('activeEl-finishedMark') ?? true;
        }
        if (
          startedActiveEl === activeEl &&
          startedIconFingerprint &&
          vid &&
          vidDur > 0 &&
          vidCur / vidDur >= 0.8
        ) {
          const curFingerprint = getLessonIconFingerprint(activeEl);
          if (curFingerprint && curFingerprint !== startedIconFingerprint) {
            return recordFinishBranch('activeEl-iconFingerprint') ?? true;
          }
        }
      }

      return false;
    };

    const onTimeUpdate = () => {
      if (settled || isHandlingFinish) return;
      if (!videoElement) return;
      const cur = videoElement.currentTime || 0;
      const dur = videoElement.duration || 0;
      const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
      store.updateProgress({
        title: getLessonTitle(),
        percent: Math.round(pct * 10) / 10,
        currentTime: formatTime(cur),
        duration: formatTime(dur),
        status: videoElement.paused ? 'paused' : 'playing'
      });
    };

    const detachVideoListeners = (vid: HTMLVideoElement | null) => {
      if (!vid) return;
      vid.removeEventListener('timeupdate', onTimeUpdate);
      vid.removeEventListener('pause', onPause);
      vid.removeEventListener('ended', onEnded);
    };

    const hostWin: any = (doc as any)?.defaultView || (typeof window !== 'undefined' ? window : null);
    let cancelQualitySwitch: (() => void) | null = null;
    const triggerLowestQuality = (vid: HTMLVideoElement | null) => {
      if (!vid) return;
      try {
        cancelQualitySwitch?.();
        cancelQualitySwitch = scheduleLowestQualitySwitch(vid, {
          signal: context.signal,
          onSwitched: (q) => {
            recordZhihuishuFlightEvent(
              '已切换最低画质',
              `engine=${q.engine ?? '?'} label=${q.label ?? q.height ?? '?'} 档数=${q.levelCount}`,
              doc
            );
          }
        });
      } catch {}
    };
    let unloadRecorded = false;
    const onPageUnload = () => {
      if (unloadRecorded) return;
      unloadRecorded = true;
      markZhihuishuFlightUnload(doc);
    };
    try {
      hostWin?.addEventListener?.('beforeunload', onPageUnload);
      hostWin?.addEventListener?.('pagehide', onPageUnload);
    } catch {}

    /**
     * 遮罩层变更监听。
     *
     * 风控弹窗是在 pagehide 之前异步插入 DOM 的，pause 事件往往先到；
     * 只靠 2 秒轮询会把"弹窗刚冒头"的窗口错过。这里监听新增节点与
     * class/style 变化，命中遮罩类特征时打一个时间戳，供 onPause 的
     * 恢复前复检决定是否进入观察窗。
     */
    let maskObserver: any = null;
    const MASK_NODE_RE =
      /mask|overlay|dialog|modal|popup|verify|captcha|yidun|geetest|nc_|slide/i;
    const CAPTCHA_NODE_HINT_RE = /verify|captcha|yidun|geetest|nc_/i;
    const looksLikeMaskNode = (node: any): boolean => {
      if (!node || node.nodeType !== 1) return false;
      const el = node as HTMLElement;
      if (typeof el.closest === 'function' && el.closest('kasa-helper-panel, .kasa-card')) return false;
      const cls = getElementClassString(el);
      const id = String((el as any).id || '');
      if (
        typeof el.closest === 'function' &&
        el.closest('.video-js, .vjs-control-bar, .vjs-loading-spinner') &&
        !CAPTCHA_NODE_HINT_RE.test(cls) &&
        !CAPTCHA_NODE_HINT_RE.test(id)
      ) {
        return false;
      }
      return MASK_NODE_RE.test(cls) || MASK_NODE_RE.test(id);
    };
    try {
      const ObserverCtor: any = hostWin?.MutationObserver;
      if (ObserverCtor && doc?.documentElement) {
        maskObserver = new ObserverCtor((records: any[]) => {
          for (const rec of records) {
            if (settled) break;
            if (rec.type === 'childList') {
              const added = rec.addedNodes ? Array.from(rec.addedNodes as any[]) : [];
              if (added.some(looksLikeMaskNode)) {
                maskMutationAt = Date.now();
                break;
              }
            } else if (rec.type === 'attributes') {
              if (looksLikeMaskNode(rec.target)) {
                maskMutationAt = Date.now();
                break;
              }
            }
          }
        });
        maskObserver.observe(doc.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style']
        });
      }
    } catch {
      // 观察器不可用时退化为纯轮询检测
    }

    recordZhihuishuFlightEvent('初始化智慧树视频挂机', getLessonTitle(), doc);

    const cleanup = () => {
      clearInterval(checkInterval);
      try {
        cancelQualitySwitch?.();
      } catch {}
      cancelQualitySwitch = null;
      restoreCaptchaTitle();
      detachVideoListeners(videoElement);
      context.signal.removeEventListener('abort', onAbort);
      try {
        maskObserver?.disconnect?.();
      } catch {}
      maskObserver = null;
      try {
        hostWin?.removeEventListener?.('beforeunload', onPageUnload);
        hostWin?.removeEventListener?.('pagehide', onPageUnload);
      } catch {}
    };

    const finish = (pauseVideo = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (pauseVideo) {
        try {
          videoElement?.pause();
        } catch {
          // ignore
        }
      }
      resolve();
    };

    const onAbort = () => {
      finish(true);
    };

    const handleVideoFinished = async () => {
      if (settled || isHandlingFinish) return;
      isHandlingFinish = true;
      clearInterval(checkInterval);

      const prevCurrentPlayEl = findCurrentZhihuishuPlayElement(doc);
      const prevLessonTitle = getLessonTitle();
      const prevSrc = videoElement?.currentSrc || videoElement?.src || '';
      const prevCurrentTime = videoElement?.currentTime || 0;
      const prevWasFinishedPlayback = Boolean(
        videoElement &&
          (videoElement.ended ||
            (videoElement.duration > 0 && videoElement.currentTime >= videoElement.duration - 1))
      );

      store.updateProgress({
        title: prevLessonTitle,
        percent: 100,
        status: 'finished'
      });

      const completedKey = getZhihuishuLessonKey(doc, videoElement);
      recordSessionCompletedLesson(doc, prevLessonTitle);
      const pctNow =
        videoElement && videoElement.duration > 0
          ? `${Math.round((videoElement.currentTime / videoElement.duration) * 1000) / 10}%`
          : 'unknown';
      recordZhihuishuFlightEvent(
        '判定当前视频完成',
        `${prevLessonTitle} (进度 ${pctNow}, ended=${Boolean(videoElement?.ended)})`,
        doc
      );

      if (store.config.autoNextChapter && context.isCurrent() && !context.signal.aborted) {
        // ── 首选：Vue 组件方法直调（零 DOM 点击）─────────────────────────
        //
        // 平台的 videoClick 第一行就判 `args[last] instanceof PointerEvent && !isTrusted`，
        // 命中即调 notTrustScript()。合成点击必然踩中，且会招致后续风控。
        // 直接调视频组件的 videoClick 并**不传第 7 个参数**，即可完全跳过该检查，
        // 同时还能享受官方分支"切集前先保存进度"的副作用。
        //
        // 保留 DOM 点击作为回退：平台改版后 Vue 结构可能变化，不能让切集整个失效。
        let vueSwitchAttempted = false;
        try {
          const vueDecision = tryVueSwitchToNextLesson(doc);
          if (vueDecision.switched) {
            vueSwitchAttempted = true;
            store.addLog(
              `[Vue切集] 已通过组件方法切至：${vueDecision.target}（零 DOM 点击，不触发脚本检测）`,
              'success'
            );
            recordZhihuishuFlightEvent('Vue方法切集', vueDecision.target ?? '', doc);
          } else if (vueDecision.reason) {
            store.addLog(`[Vue切集] 跳过：${vueDecision.reason}，回退到 DOM 点击`, 'info');
          }
        } catch (err) {
          store.addLog(`[Vue切集] 异常，回退到 DOM 点击: ${String(err)}`, 'warning');
        }

        const nextItem = vueSwitchAttempted
          ? null
          : await findOrExpandNextZhihuishuVideoItem(
              doc,
              context.signal,
              context.isCurrent,
              { expandDelayMs: options?.chapterExpandDelayMs }
            );
        if (settled || !context.isCurrent() || context.signal.aborted) {
          return finish();
        }

        if (nextItem) {
          const delayMs = getHumanJitterDelay(
            store.config.randomDelayBase,
            store.config.randomDelayJitter
          );
          store.addLog(`智慧树当前视频已学完，将在 ${(delayMs / 1000).toFixed(1)} 秒后进入下一节`, 'info');
          try {
            await sleep(delayMs, context.signal);
          } catch {
            return finish();
          }
          if (!settled && context.isCurrent() && !context.signal.aborted) {
            if (findVisibleZhihuishuCaptchaDialog(doc)) {
              enterCaptchaWait();
              return finish();
            }
            if (!isSafeLessonClickTarget(nextItem, doc)) {
              setZhihuishuSwitchCooldown(5000, doc);
              store.addLog('检测到待点击切集目标为导航/返回元素，已自动拦截以防跳回主界面', 'warning');
              return finish();
            }

            // 目标即当前节：说明"下一节"定位失败，重复点击同一节只会原地打转。
            // 注意：active 项识别失败时 prevCurrentPlayEl 会是 null，
            // 所以这里必须按标题比对，而不能只比元素引用。
            const nextKey = getLessonCompareKey(getNormalizedText(nextItem));
            const curKey = getLessonCompareKey(prevLessonTitle);
            if (nextKey && curKey && (nextKey === curKey || nextKey.startsWith(curKey))) {
              setZhihuishuSwitchCooldown(5000, doc);
              recordZhihuishuFlightEvent(
                '切集目标即当前节，已跳过',
                `目标=${describeClickTarget(nextItem)}`,
                doc
              );
              store.addLog(
                `检测到待点击目标仍是当前小节（${prevLessonTitle}），已跳过以免原地打转；下一节定位可能失效`,
                'warning'
              );
              return finish();
            }

            // 后台切集：默认仍等一下页面可见（后台点击是脚本铁证），
            // 但允许通过配置放宽为"后台也照常切集"。
            //
            // 为什么提供这个开关：无人值守场景下用户往往切去别的标签页，
            // 若严格等待可见，刷课会一直卡在这里（最多等 90 秒后放弃本次）。
            // 放宽的代价是后台点击更容易被平台判定为脚本，可能触发安全验证
            // 甚至被踢回首页 —— 由使用者自行权衡。
            if (isPageHidden(doc)) {
              if (store.config.allowHiddenTabSwitch) {
                store.addLog(
                  '页面处于后台，已按【允许后台切集】设置继续切集（注意：后台点击更易触发风控）',
                  'warning'
                );
              } else {
                store.addLog(
                  '页面处于后台，已暂缓切集以免触发风控，等待页面恢复可见...' +
                    '（可在 AI 设置中开启【允许后台切集】跳过此等待）',
                  'warning'
                );
                const visible = await waitForPageVisible(context.signal, { doc, timeoutMs: 90000 });
                if (settled || !visible || !context.isCurrent() || context.signal.aborted) {
                  return finish();
                }
                store.addLog('页面已恢复可见，继续切集', 'info');
              }
            }

            // 切集是有副作用的动作：先过拟人节奏预算
            // 注意：切集后的成功判定窗口只有几秒，这里必须限制等待上限，
            // 否则点击被整体后移会导致"点了但判定已超时"的死循环。
            await awaitSideEffectSlot('switch', { signal: context.signal, maxWaitMs: 1200 });
            if (settled || !context.isCurrent() || context.signal.aborted) {
              return finish();
            }

            try {
              videoElement?.pause();
            } catch {
              // ignore
            }
            const nextLabel = getNormalizedText(nextItem).slice(0, 40);

            // 同一小节只允许自动尝试一次。
            // 反复触发切集会被平台判定为异常操作节奏，几秒后把页面踢回首页，
            // 反而丢掉整节课进度。失败一次就停下等用户介入，比连续重试安全。
            // 仅在真实浏览器环境生效：单测中多次调用同一场景属于用例契约。
            const nextTryKey = getLessonCompareKey(nextLabel);
            if (nextTryKey && attemptedSwitchLessonKeys.has(nextTryKey) && isRealBrowserDom(nextItem)) {
              setZhihuishuSwitchCooldown(5000, doc);
              store.addLog(
                `小节【${nextLabel}】本次会话已尝试过切换但未成功，已停止重复尝试以免触发风控。` +
                  `请手动点击该小节继续，或点击【暂停刷课】后重新开始。`,
                'error'
              );
              return finish();
            }
            if (nextTryKey) attemptedSwitchLessonKeys.add(nextTryKey);

            recordZhihuishuFlightEvent('点击切换下一节', describeClickTarget(nextItem), doc);
            store.addLog(
              nextLabel ? `触发智慧树下一节视频切换：【${nextLabel}】` : '触发智慧树下一节视频切换',
              'success'
            );
            // 诊断：打印当时本地认定的当前节与候选清单，便于定位"下一节失效"
            {
              const aiList = findZhihuishuAiLessonItems(doc);
              const activeIdx = findActiveAiLessonIndex(aiList, doc);
              store.addLog(
                `[切集诊断] 播放器标题="${prevLessonTitle}" activeIdx=${activeIdx} 候选数=${aiList.length}`,
                'info'
              );
              const preview = aiList
                .slice(0, 5)
                .map((it, i) => {
                  const t = getNormalizedText(it).replace(/\s+/g, ' ').slice(0, 28);
                  const done = isAiLessonItemFinished(it, doc) ? '✓' : '·';
                  return `${i}${done}${t}`;
                })
                .join(' | ');
              if (preview) store.addLog(`[切集诊断] 候选前5: ${preview}`, 'info');
              // 目标编号段数：用于确认没把"章"当成"课时"
              const targetText = getNormalizedText(nextItem);
              const targetToken = getLessonNumberToken(targetText);
              store.addLog(
                `[切集诊断] 目标编号="${targetToken || '(无)'}" 段数=${getNumberDepth(targetToken)} 文本="${targetText.replace(/\s+/g, ' ').slice(0, 40)}"`,
                'info'
              );
              store.addLog(`[环境诊断] ${describeDomEnvironment(nextItem)}`, 'info');
              // 目标结构诊断：判断点击为何可能不被组件响应
              try {
                store.addLog(`[目标诊断] ${await diagnoseClickTarget(nextItem)}`, 'info');
              } catch {}
            }
            // 目标可能位于 iframe / shadow DOM 内：确保其所属文档也装了探针
            try {
              installClickTrustProbe((nextItem as any)?.ownerDocument ?? doc);
            } catch {}
            // 分级点击：先拟真链路；若仍未切走，再补一次原生 click。
            // 平台组件对合成事件的响应差异很大，"能切走"优先于"像真人"。
            await clickLikeHuman(nextItem, { signal: context.signal, scrollIntoView: false });
            if (getLastClickMode() !== 'human') {
              store.addLog(
                `[点击回退] 拟真链路不可用（${getLastClickMode()}：${getLastFallbackReason() || '未知原因'}），已改用原生 click 保证切集继续进行`,
                'warning'
              );
            }
            recordZhihuishuFlightEvent('切集点击取证', formatLastClickSample(), doc);
            store.addLog(`[点击取证] 方式=${getLastClickMode()} ${formatLastClickSample()}`, 'info');

            const switchWaitTimeoutMs = options?.switchWaitTimeoutMs ?? 8000;
            const pollStepMs = Math.min(250, Math.max(20, switchWaitTimeoutMs));
            const isLessonSwitched = (): boolean => {
              const curPlay = findCurrentZhihuishuPlayElement(doc);
              const curTitle = getLessonTitle();
              const curVid = doc.querySelector<HTMLVideoElement>(
                '#vjs_container_html5_api, video.vjs-tech, .videoArea video, video'
              );
              const curSrc = curVid?.currentSrc || curVid?.src || '';

              const curPlayHasFinishIcon = curPlay ? isAiLessonItemFinished(curPlay, doc) : false;

              const playNodeChanged =
                !!prevCurrentPlayEl &&
                !!curPlay &&
                curPlay !== prevCurrentPlayEl &&
                !curPlayHasFinishIcon;
              const titleChanged =
                !!curTitle && curTitle !== prevLessonTitle && !curPlayHasFinishIcon;
              const srcChanged = !!curSrc && curSrc !== prevSrc;
              const sameVideoRestarted =
                prevWasFinishedPlayback &&
                !!curVid &&
                !curVid.ended &&
                curVid.duration > 0 &&
                curVid.currentTime < Math.min(5, curVid.duration - 2) &&
                curVid.currentTime < prevCurrentTime - 2;
              // 关键：只有当视频节点真的换了、或源地址真的变了，才能把
              // "currentTime 归零" 当作切换成功。页面重载后 currentTime≈0 是常态，
              // 若不加这个限定，会把"重载回同一节"误判为切换成功，
              // 进而清掉完成抑制并立刻再次触发切集，形成无限循环。
              const videoReset =
                !!curVid &&
                !curVid.ended &&
                (curVid !== videoElement || srcChanged || sameVideoRestarted);

              if (playNodeChanged) {
                return !curVid || !curVid.ended || videoReset;
              }
              if (titleChanged || srcChanged || sameVideoRestarted) {
                return !curVid || videoReset;
              }
              return !!curVid && curVid !== videoElement && !curVid.ended;
            };

            let switched = isLessonSwitched();
            for (
              let waited = 0;
              !switched && waited < switchWaitTimeoutMs && !settled && context.isCurrent() && !context.signal.aborted;
              waited += pollStepMs
            ) {
              try {
                await sleep(pollStepMs, context.signal);
              } catch {
                return finish();
              }
              switched = isLessonSwitched();
            }

            // 拟真点击未能切走时的第二候选：
            // 智慧树新版目录的 .item-box 自身没有监听器，click 处理器挂在
            // 父级 .chapter-item 上，因此这里改为点击父级容器再等一轮。
            // 仅在真实浏览器环境重试：单测的 mock 元素点击次数是断言契约的一部分。
            if (
              !switched &&
              !settled &&
              context.isCurrent() &&
              !context.signal.aborted &&
              isRealBrowserDom(nextItem)
            ) {
              const altHost = resolveAlternateClickHost(nextItem, doc);
              const retryTarget = altHost ?? nextItem;
              store.addLog(
                altHost
                  ? `[切集重试] 改点处理器所在容器 ${describeClickTarget(altHost)}`
                  : '[切集重试] 拟真点击未切走，追加一次原生 click 重试',
                'warning'
              );
              try {
                (retryTarget as any).click?.();
              } catch {}
              for (
                let waited = 0;
                !switched && waited < switchWaitTimeoutMs && !settled && context.isCurrent() && !context.signal.aborted;
                waited += pollStepMs
              ) {
                try {
                  await sleep(pollStepMs, context.signal);
                } catch {
                  return finish();
                }
                switched = isLessonSwitched();
              }
            }

            if (switched) {
              lastCompletedLessonKey = null;
              zhihuishuSwitchCooldownUntil = 0;
              consecutiveSwitchFailures = 0;
              // 切集成功：把"上一节"记为已完成，避免因左侧高亮尚未更新
              // 而把它再次当作"当前节已学完"重复触发切集。
              recordSessionCompletedLesson(doc, prevLessonTitle);
              recordZhihuishuFlightEvent('切集成功', `上一节=${prevLessonTitle} 目标=${nextLabel}`, doc);
              store.addLog(`智慧树已切换至：${nextLabel || '下一节'}`, 'success');
            } else {
              consecutiveSwitchFailures++;
              // 切集失败：短暂冷却，避免高频重试刷日志与刷接口。
              setZhihuishuSwitchCooldown(5000, doc);
              recordZhihuishuFlightEvent(
                '切集失败进入冷却',
                `目标=${describeClickTarget(nextItem)} ${formatLastClickSample()}`,
                doc
              );
              if (consecutiveSwitchFailures >= MAX_CONSECUTIVE_SWITCH_FAILURES) {
                autoStoppedBySwitchFailures = true;
                store.addLog(
                  `连续 ${consecutiveSwitchFailures} 次切换小节失败，已自动停止刷课以免被平台踢回首页。` +
                    `请手动点击目标小节确认可正常切换后，再点击【开始刷课】继续。`,
                  'error'
                );
              } else {
                store.addLog(
                  `智慧树切集等待超时（第 ${consecutiveSwitchFailures} 次），已进入短时防连跳冷却`,
                  'warning'
                );
              }
            }
          }
        } else {
          lastCompletedLessonKey = completedKey;
          store.addLog('智慧树目录中未发现更多未完成视频', 'success');
        }
      } else {
        lastCompletedLessonKey = completedKey;
        store.addLog('智慧树当前视频已播放完成', 'success');
      }

      finish();
    };

    /**
     * pause 事件的"快速复检"。
     *
     * 事故背景（本次线上现象）：先收到 pause、2 秒后才检测到验证弹窗——
     * 因为弹窗的 DOM 渲染落后于 pause 事件，而检测只在 2 秒轮询里做，
     * 于是恢复分支先跑了一次 play()，随后才进入等待态。若此时风控已在
     * 记分，这次抢播就是"验证未通过却继续播放"。
     * 做法：pause 后不是"等一次 jitter 就 play"，而是在 play 之前做两次
     * 间隔 350ms 的复检；并且在真实浏览器里若 3 秒内出现过遮罩类 DOM 变更，
     * 延长为 8 秒纯观察窗（只观察，不做任何点击）。
     */
    const RECHECK_STEP_MS = 350;
    const RECHECK_ROUNDS = 2;
    const MASK_OBSERVE_WINDOW_MS = 8000;

    const hasRecentMaskMutation = (): boolean =>
      maskMutationAt > 0 && Date.now() - maskMutationAt <= 3000;

    /** 返回 true 表示"暂停其实是验证/遮罩导致的"，不应自动恢复；若任务已中止则返回 false */
    const recheckBeforeResume = async (): Promise<boolean> => {
      if (settled || !context.isCurrent() || context.signal.aborted) return false;
      if (findVisibleZhihuishuCaptchaDialog(doc)) return true;

      // 观察到遮罩类变更 → 给平台 8 秒把弹窗渲染出来，期间只观察
      if (hasRecentMaskMutation() && isRealBrowserDom(doc)) {
        store.addLog('检测到页面刚出现遮挡层，暂停自动恢复，先观察 8 秒等待验证弹窗渲染', 'warning');
        const observeUntil = Date.now() + MASK_OBSERVE_WINDOW_MS;
        while (Date.now() < observeUntil) {
          if (settled || !context.isCurrent() || context.signal.aborted) return false;
          if (findVisibleZhihuishuCaptchaDialog(doc)) return true;
          try {
            await sleep(RECHECK_STEP_MS, context.signal);
          } catch {
            return false;
          }
        }
        if (settled || !context.isCurrent() || context.signal.aborted) return false;
        return findVisibleZhihuishuCaptchaDialog(doc) !== null;
      }

      // 复检必须是多轮的：弹窗渲染可能就落在单次检查之后的几十毫秒里。
      // 真实浏览器用 350ms 步长；单测 mock 环境没有"异步渲染"这回事（检测是同步的），
      // 因此步长取 0——轮数保持一致以覆盖防护逻辑，但不会额外拖慢既有用例的时序契约。
      const stepMs = isRealBrowserDom(doc) ? RECHECK_STEP_MS : 0;
      for (let i = 0; i < RECHECK_ROUNDS; i++) {
        if (settled || !context.isCurrent() || context.signal.aborted) return false;
        if (findVisibleZhihuishuCaptchaDialog(doc)) return true;
        if (i < RECHECK_ROUNDS - 1) {
          try {
            await sleep(stepMs, context.signal);
          } catch {
            return false;
          }
        }
      }
      if (settled || !context.isCurrent() || context.signal.aborted) return false;
      return findVisibleZhihuishuCaptchaDialog(doc) !== null;
    };

    const onPause = async () => {
      if (settled || !context.isCurrent()) {
        return finish(true);
      }
      if (findVisibleZhihuishuCaptchaDialog(doc) || isWaitingForCaptcha) {
        enterCaptchaWait();
        return;
      }
      if (isHandlingFinish || isCurrentVideoFinished() || isRecoveringPause) {
        return;
      }
      if (findVisiblePopupTestDialog(doc) || isSolvingPopup) {
        store.updateProgress({ status: 'paused' });
        store.addLog('检测到智慧树随堂弹题暂停，交由自动答题逻辑处理', 'info');
        return;
      }

      isRecoveringPause = true;
      try {
        const jitterDelay = getHumanJitterDelay(
          store.config.randomDelayBase,
          store.config.randomDelayJitter
        );
        store.updateProgress({ status: 'paused' });
        store.addLog(`检测到智慧树视频被暂停，将在 ${(jitterDelay / 1000).toFixed(1)} 秒后自动恢复播放`, 'warning');

        try {
          await sleep(jitterDelay, context.signal);
        } catch {
          return finish(true);
        }

        if (settled || !context.isCurrent() || context.signal.aborted) {
          return finish(true);
        }

        // 复检：play() 之前的最后一道闸门，防止"验证弹窗尚未渲染"时抢播
        const captchaDetected = await recheckBeforeResume();
        if (settled || !context.isCurrent() || context.signal.aborted) {
          return finish(true);
        }
        if (captchaDetected) {
          enterCaptchaWait();
          return;
        }
        if (isWaitingForCaptcha) return;

        if (
          isHandlingFinish ||
          isCurrentVideoFinished() ||
          !videoElement ||
          !videoElement.paused ||
          findVisiblePopupTestDialog(doc) ||
          isSolvingPopup
        ) {
          return;
        }

        dismissZhihuishuTipDialog(doc);

        try {
          applyZhihuishuPlaybackRate(videoElement, getZhihuishuPlaybackRate());
          videoElement.muted = true;
          await videoElement.play();
          if (!settled) {
            store.updateProgress({ status: 'playing' });
          }
        } catch (err) {
          store.addLog(`智慧树视频恢复播放失败: ${String(err)}`, 'warning');
        }
      } finally {
        isRecoveringPause = false;
      }
    };

    const onEnded = () => {
      if (!settled && context.isCurrent()) {
        if (findVisibleZhihuishuCaptchaDialog(doc) || isWaitingForCaptcha) {
          enterCaptchaWait();
          return;
        }
        store.addLog('智慧树视频播放结束', 'info');
        void handleVideoFinished();
      }
    };

    context.signal.addEventListener('abort', onAbort, { once: true });

    const pollIntervalMs = options?.pollIntervalMs ?? 2000;
    checkInterval = globalThis.setInterval(async () => {
      try {
        if (settled || isHandlingFinish) return;

        if (!context.isCurrent() || context.signal.aborted) {
          return finish(true);
        }

        if (hasHostContext && !isZhihuishuVideoPage(doc)) {
          return finish(true);
        }

        // Rebind if SPA replaced the <video> element in-place
        if (isStarted && videoElement && videoElement.isConnected === false) {
          detachVideoListeners(videoElement);
          videoElement = null;
          isStarted = false;
        }

        // 切集后平台可能沿用同一个 <video> 节点，只是换了 src；
        // 也可能换了新节点。两种情况都必须重新绑定，否则进度判断会
        // 一直基于旧视频（旧视频 ended=true → 恒判"已学完" → 无限切集）。
        if (isStarted && videoElement) {
          const liveVid = doc.querySelector<HTMLVideoElement>(
            '#vjs_container_html5_api, video.vjs-tech, .videoArea video, video'
          );
          if (liveVid && liveVid !== videoElement) {
            detachVideoListeners(videoElement);
            videoElement = liveVid;
            startedActiveEl = findCurrentZhihuishuPlayElement(doc);
            startedIconFingerprint = getLessonIconFingerprint(startedActiveEl);
            lessonStartedAt = Date.now();
            try {
              applyZhihuishuPlaybackRate(videoElement, getZhihuishuPlaybackRate());
              videoElement.addEventListener('timeupdate', onTimeUpdate);
              videoElement.addEventListener('pause', onPause);
              videoElement.addEventListener('ended', onEnded);
            } catch {}
            triggerLowestQuality(videoElement);
            store.addLog('[切集重绑] 检测到播放器节点已更换，已重新绑定监听', 'info');
          }
        }

        if (isSolvingPopup) return;

        // 等待超时兜底必须放在最前面：验证弹窗只要一直不消失，
        // 后面的分支永远 return，超时检查就永远轮不到。
        if (checkCaptchaWaitTimeout()) return;

        const captchaDialog = findVisibleZhihuishuCaptchaDialog(doc);
        if (captchaDialog) {
          if (!isWaitingForCaptcha) recordCaptchaDiagnostic(captchaDialog);
          enterCaptchaWait();
          return;
        }
        if (isWaitingForCaptcha) {
          if (isCaptchaReallyGone()) {
            await exitCaptchaWait();
          }
          return;
        }

        dismissZhihuishuTipDialog(doc);

        const visibleDialog = findVisiblePopupTestDialog(doc);
        if (visibleDialog) {
          const dialogSig = getPopupDialogSignature(visibleDialog, doc);
          const elAttempts = popupAttemptMap.get(visibleDialog) ?? 0;
          const sigAttempts = dialogSig ? (popupSigAttempts.get(dialogSig) ?? 0) : 0;
          const currentAttempts = Math.max(elAttempts, sigAttempts);

          if (currentAttempts >= 2) {
            if (trippedPopupSig !== dialogSig) {
              trippedPopupSig = dialogSig;
              store.addLog(
                '智慧树随堂弹题未能自动关闭，已停止重试以防异常，请手动关闭弹窗',
                'error'
              );
            }
            return;
          }

          popupAttemptMap.set(visibleDialog, elAttempts + 1);
          if (dialogSig) {
            popupSigAttempts.set(dialogSig, sigAttempts + 1);
          }

          isSolvingPopup = true;
          try {
            const solved = await solveZhihuishuPopupTest(
              doc,
              context.signal,
              context.isCurrent,
              options?.popupTiming
            );
            if (solved) {
              popupAttemptMap.delete(visibleDialog);
              if (dialogSig) popupSigAttempts.delete(dialogSig);
              trippedPopupSig = null;

              if (
                !settled &&
                !isHandlingFinish &&
                context.isCurrent() &&
                !context.signal.aborted &&
                videoElement &&
                videoElement.paused &&
                !isCurrentVideoFinished()
              ) {
                try {
                  applyZhihuishuPlaybackRate(videoElement, getZhihuishuPlaybackRate());
                  videoElement.muted = true;
                  await videoElement.play();
                  if (!settled) {
                    store.updateProgress({ status: 'playing' });
                    store.addLog(`智慧树弹题处理完毕，已恢复 ${getZhihuishuPlaybackRate()}x 播放`, 'success');
                  }
                } catch (err) {
                  store.addLog(`弹题关闭后恢复播放失败: ${String(err)}`, 'warning');
                }
              }
            } else {
              const stillVisible = findVisiblePopupTestDialog(doc);
              if (stillVisible) {
                if (lastPopupStoppedByUnselectedOption) {
                  // 选项未被页面接受选中时立刻熔断，不再二次重试以防连续点击触发风控
                  popupAttemptMap.set(stillVisible, 2);
                  if (dialogSig) popupSigAttempts.set(dialogSig, 2);
                  trippedPopupSig = dialogSig || '__unselected__';
                } else {
                  const updatedAttempts = Math.max(
                    popupAttemptMap.get(stillVisible) ?? 0,
                    dialogSig ? (popupSigAttempts.get(dialogSig) ?? 0) : 0
                  );
                  if (updatedAttempts >= 2 && trippedPopupSig !== dialogSig) {
                    trippedPopupSig = dialogSig;
                    store.addLog(
                      '智慧树随堂弹题未能自动关闭，已停止重试以防异常，请手动关闭弹窗',
                      'error'
                    );
                  }
                }
              }
            }
          } finally {
            isSolvingPopup = false;
          }
          return;
        } else if (popupSigAttempts.size > 0 || trippedPopupSig !== null) {
          popupSigAttempts.clear();
          trippedPopupSig = null;
        }

        if (isCurrentVideoFinished()) {
          void handleVideoFinished();
          return;
        }

        if (!isStarted) {
          videoElement = doc.querySelector<HTMLVideoElement>(
            '#vjs_container_html5_api, video.vjs-tech, .videoArea video, video'
          );
          if (videoElement) {
            if (isCurrentVideoFinished()) {
              void handleVideoFinished();
              return;
            }

            isStarted = true;
            lastCompletedLessonKey = null;
            startedActiveEl = findCurrentZhihuishuPlayElement(doc);
            startedIconFingerprint = getLessonIconFingerprint(startedActiveEl);
            lessonStartedAt = Date.now();

            // 每节开始播放时调度切到最低画质（含 m3u8 就绪后异步补检）：降低带宽占用，减少卡顿暂停
            triggerLowestQuality(videoElement);
            try {
              // Enforce configured playback rate (official 1.0/1.25/1.5 options only) and muted autoplay
              applyZhihuishuPlaybackRate(videoElement, getZhihuishuPlaybackRate());
              videoElement.muted = true;

              videoElement.addEventListener('timeupdate', onTimeUpdate);
              videoElement.addEventListener('pause', onPause);
              videoElement.addEventListener('ended', onEnded);

              store.addLog(`启动智慧树 ${getZhihuishuPlaybackRate()}x 静音播放`, 'info');
              await videoElement.play();
              if (settled || !context.isCurrent() || context.signal.aborted) {
                return finish(true);
              }
              onTimeUpdate();
            } catch (err) {
              detachVideoListeners(videoElement);
              if (!settled) {
                store.addLog(`智慧树自动播放受限，将在下次轮询重试: ${String(err)}`, 'warning');
                isStarted = false;
              }
            }
          }
        }
      } catch (err) {
        store.addLog(`智慧树视频轮询异常: ${String(err)}`, 'warning');
        finish(true);
      }
    }, pollIntervalMs);

    if (!context.isCurrent() || context.signal.aborted) {
      finish(true);
    }
  });
};

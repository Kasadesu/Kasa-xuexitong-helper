import { sleep } from './lifecycle';
import { isRealBrowserDom } from './human-input';

/**
 * 动作节奏预算。
 *
 * 站方风控除了看单次点击的事件链，还会看**节奏**：
 *   - 两次有副作用的动作间隔过短（例如不到 1 秒连续展开多个章节并切课）；
 *   - 节奏过于等距（均匀分布抖动也算机械特征）。
 *
 * 本模块做三件事：
 *   1. 硬性最短间隔：任意两次有副作用动作之间至少间隔 MIN_INTERVAL_MS；
 *   2. 对数正态采样：真人的停顿是"多数较快、偶尔很长"，用对数正态比均匀分布更自然；
 *   3. 连续动作熔断：同一批连续动作达到 BURST_LIMIT 次后，强制插入一次长停顿。
 *
 * 降级策略：非真实 DOM 环境（单元测试）直接放行，不引入任何延时，
 * 保证既有测试的时序与断言不受影响。
 */

export type SideEffectKind = 'expand' | 'switch' | 'submit' | 'dismiss';

/** 两次有副作用动作之间的硬性最短间隔 */
const MIN_INTERVAL_MS = 2500;
/** 连续动作达到该次数后插入长停顿 */
const BURST_LIMIT = 3;
/** 长停顿区间(ms) */
const LONG_PAUSE_MIN_MS = 8000;
const LONG_PAUSE_MAX_MS = 15000;
/** 对数正态参数：中位数 ≈ e^mu ≈ 2.6s，sigma 控制长尾 */
const LOGNORMAL_MU = Math.log(2.6);
const LOGNORMAL_SIGMA = 0.45;
const MAX_SAMPLE_MS = 26000;

let lastSideEffectAt = 0;
let burstCount = 0;

const isRealDom = () => isRealBrowserDom();

/** Box–Muller 标准正态采样 */
const gaussian = (): number => {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

/**
 * 采样一次"拟人停顿"时长(ms)：对数正态分布，并做上下夹取。
 */
export const sampleHumanPauseMs = (): number => {
  const raw = Math.exp(LOGNORMAL_MU + LOGNORMAL_SIGMA * gaussian());
  return Math.round(Math.min(MAX_SAMPLE_MS, Math.max(MIN_INTERVAL_MS, raw * 1000)));
};

/**
 * 在**执行**一个有副作用的动作之前调用，返回实际等待的毫秒数。
 * 若距上次动作已超过所需间隔，则立即返回 0。
 *
 * `maxWaitMs` 用于保护关键时序：切集这类动作后面的成功判定窗口只有几秒，
 * 若节奏预算把点击整体后移，会导致"点了但判定已超时"的死循环。
 * 因此超出上限的部分不等待，只记账（伪装不能以功能失效为代价）。
 */
export const awaitSideEffectSlot = async (
  kind: SideEffectKind,
  options: { signal?: AbortSignal; maxWaitMs?: number } = {}
): Promise<number> => {
  if (!isRealDom()) return 0;

  const now = Date.now();
  const elapsed = now - lastSideEffectAt;

  let need: number;
  // 长停顿只在章节展开场景生效：切集已有 getHumanJitterDelay 做拟人延时，
  // 再叠一次 8~15 秒长停顿属于重复延时，会把切集时序彻底拖死。
  if (burstCount >= BURST_LIMIT && kind === 'expand') {
    // 连续展开过多 → 长停顿，并重置连击计数
    need = Math.round(
      LONG_PAUSE_MIN_MS + Math.random() * (LONG_PAUSE_MAX_MS - LONG_PAUSE_MIN_MS)
    );
    burstCount = 0;
  } else {
    // 提交类动作风险最高，间隔加倍
    const base = sampleHumanPauseMs();
    need = kind === 'submit' ? Math.round(base * 1.5) : base;
  }

  let waitMs = Math.max(0, need - elapsed);
  if (typeof options.maxWaitMs === 'number') {
    waitMs = Math.min(waitMs, Math.max(0, options.maxWaitMs));
  }
  if (waitMs > 0) {
    try {
      await sleep(waitMs, options.signal);
    } catch {
      return 0;
    }
  }

  lastSideEffectAt = Date.now();
  burstCount += 1;
  return waitMs;
};

/**
 * 标记一次动作已完成（用于事后登记，不产生等待）。
 */
export const markSideEffectDone = (): void => {
  lastSideEffectAt = Date.now();
  burstCount += 1;
};

/** 重置节奏状态（切课、用户手动接管、或测试用例之间调用） */
export const resetPacingState = (): void => {
  lastSideEffectAt = 0;
  burstCount = 0;
};

/**
 * 从当前页面进入后台状态起，把节奏状态视为"已冷静"，避免恢复后立刻连点。
 */
export const markPacingCooldown = (ms = MIN_INTERVAL_MS): void => {
  lastSideEffectAt = Date.now() - Math.max(0, MIN_INTERVAL_MS - ms);
  burstCount = 0;
};

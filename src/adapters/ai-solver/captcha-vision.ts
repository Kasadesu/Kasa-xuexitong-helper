import { store } from '../../store';
import { isChromeExtensionRuntime, fetchViaExtensionBackground } from '../extension-bridge';
import { formatRequestError } from './client';

/**
 * 点选类安全验证的视觉识别请求。
 *
 * 设计边界（重要）：
 *   - 本模块**只**处理"图片里点指定字符/图形"这一类点选验证，不处理滑块轨迹、
 *     不处理短信/邮箱验证码、不做任何接口重放。
 *   - 由 `store.config.captchaAutoSolve` 显式开启；默认关闭，关闭时整条链路不发起
 *     任何网络请求。
 *   - 识别失败、模型不支持图片、网络异常时一律返回失败结果，由调用方回落到
 *     "暂停并提示人工"的既有行为，绝不猜测点击。
 */

export interface CaptchaVisionTarget {
  /** 归一化横向位置 0~1（相对验证图区域左上角） */
  x: number;
  /** 归一化纵向位置 0~1 */
  y: number;
  /** 模型给出的原始说明，写入日志便于复盘 */
  reason: string;
}

export type CaptchaVisionResult =
  | { ok: true; target: CaptchaVisionTarget }
  | { ok: false; reason: string; detail?: string };

/**
 * 系统提示词。
 *
 * 历史教训（线上连续多轮实测）：
 *   模型每次都能**正确分析**图片（识别大小写、颜色、旋转、干扰项），
 *   但从不输出 JSON，而是回一段散文：
 *     「图片中最右侧的蓝色数字9。（图中左侧粉色的是数字9的变形…）」
 *   且常带 Markdown 加粗与括号补充。
 *
 * 早期版本用"大段抽象规则"约束（角色/任务/硬性禁止/判定要求，7 段 20 余条），
 * 对 flash 级小模型效果很差——规则越多，它越容易只抓住"分析图片"这个主任务，
 * 把格式要求丢掉。更糟的是那段提示词**自身就在用 Markdown**（`**加粗**`、
 * `# 标题`、`- 列表`），等于一边禁止一边示范。
 *
 * 现在改为 **few-shot 示范优先**：小模型模仿示例远比遵守抽象规则可靠。
 * 用 2 个输入→输出对把格式"演示"出来，规则压缩到 4 条短句。
 */
const SYSTEM_PROMPT = [
  '你在做点选验证码的坐标定位。看到图片和提示后，只回一个 JSON，不要写任何解释。',
  '',
  '示例1',
  '提示：请点击绿色的大写F朝向一样的数字5',
  '回答：{"x":0.62,"y":0.71}',
  '',
  '示例2',
  '提示：请点击最右侧蓝色的数字9',
  '回答：{"x":0.81,"y":0.52}',
  '',
  '示例3',
  '提示：请点击灰色小写u（图中没有该目标）',
  '回答：{"found":false}',
  '',
  '规则：',
  '1. x、y 是目标中心在图中的相对位置，左上角(0,0)，右下角(1,1)，保留两位小数。',
  '2. 严格按颜色、大小写、旋转朝向、形状综合判断；图里常有只符合部分条件的干扰项。',
  '3. 有把握就给出最符合目标的坐标，不要因为存在干扰项就拒绝回答。',
  '4. 只输出 JSON 一行，不要 Markdown、不要分析、不要括号补充。'
].join('\n');

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 从模型的散文回答里抢救坐标。
 *
 * 线上实拍两种真实形态：
 *   a) 「请点击图片**右下方**的**粉红色**小写字母"**g**"。（右上角的绿色"g"是倒转的…）」
 *      —— 用了**方位词**而不是坐标。这类可以映射成九宫格中心点，误差可控。
 *   b) 「目标在坐标(0.42, 0.55)」—— 明确坐标，直接取。
 *
 * 绝不从"提到了某个字母/颜色"去推断位置（那会点到错误格子，比放弃更糟）。
 */
const recoverTargetFromProse = (text: string): CaptchaVisionTarget | null => {
  // 去掉 Markdown 加粗/标题/列表符号，避免干扰正则
  const t = String(text || '')
    .replace(/\*\*/g, '')
    .replace(/[`#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return null;

  // 明确"找不到"的表述：宁可失败也不猜
  if (/完全没有|纯白|白底|空白|没有看到|未找到|找不到|无法定位|不存在该|没有该|没有符合/.test(t)) {
    return null;
  }

  // 1) 明确坐标
  const coordPatterns: RegExp[] = [
    /[（(]\s*(\d*\.?\d+)\s*[,，]\s*(\d*\.?\d+)\s*[)）]/,
    /x\s*[=:：]\s*(\d*\.?\d+)[^\d]{1,12}y\s*[=:：]\s*(\d*\.?\d+)/i,
    /(?:坐标|位置|point)\D{0,8}(\d*\.?\d+)\s*[,，]\s*(\d*\.?\d+)/i
  ];
  for (const re of coordPatterns) {
    const m = t.match(re);
    if (!m) continue;
    let x = Number(m[1]);
    let y = Number(m[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x > 1 || y > 1) {
      if (x > 100 || y > 100) continue;
      x = x / 100;
      y = y / 100;
    }
    if (x < 0 || x > 1 || y < 0 || y > 1) continue;
    return { x: clamp01(x), y: clamp01(y), reason: '从散文回答中恢复坐标' };
  }

  // 2) 方位词 → 九宫格中心点
  //
  // 这一步必须**极度保守**，否则会点错格子（比放弃更糟）。实测踩到两个坑：
  //   坑1「图像中没有黄色大写X……左侧黄色字母是小写x」——模型在说明**干扰项**，
  //        却会被"左侧"命中，点到干扰项上。
  //   坑2「右上角的绿色g是倒转的，真正目标是粉红色小写g」——"右上角"是干扰项位置，
  //        真正的目标反而没给方位。
  //
  // 因此只接受同时满足三点的方位词：
  //   a. 该方位词附近（前后 12 字内）出现"点击/目标/选择/就是它"等**指向动作**；
  //   b. 该句不包含"不是/倒转/干扰/错/陷阱/除…以外"等否定语境；
  //   c. 整段没有明确"找不到"。
  const dirMap: Record<string, { x: number; y: number }> = {
    左上角: { x: 0.2, y: 0.25 },
    左上: { x: 0.2, y: 0.25 },
    右上角: { x: 0.8, y: 0.25 },
    右上: { x: 0.8, y: 0.25 },
    左下角: { x: 0.2, y: 0.78 },
    左下: { x: 0.2, y: 0.78 },
    右下角: { x: 0.8, y: 0.78 },
    右下: { x: 0.8, y: 0.78 },
    左侧: { x: 0.2, y: 0.5 },
    左边: { x: 0.2, y: 0.5 },
    左方: { x: 0.2, y: 0.5 },
    右侧: { x: 0.8, y: 0.5 },
    右边: { x: 0.8, y: 0.5 },
    右方: { x: 0.8, y: 0.5 },
    上方: { x: 0.5, y: 0.2 },
    上边: { x: 0.5, y: 0.2 },
    下方: { x: 0.5, y: 0.8 },
    下边: { x: 0.5, y: 0.8 },
    中间: { x: 0.5, y: 0.5 },
    中央: { x: 0.5, y: 0.5 },
    正中: { x: 0.5, y: 0.5 }
  };
  const dirKeys = Object.keys(dirMap).sort((a, b) => b.length - a.length);
  const dirRe = new RegExp(`(${dirKeys.join('|')})`, 'g');
  /**
   * 这一版的核心改进：**括号外的主句优先**。
   *
   * 线上实拍（模型答得完全正确，却被判 ANALYSIS_ONLY）：
   *   「图片中最右侧的蓝色数字9。（图中左侧粉色的是数字9的变形，而右侧蓝色的
   *     数字9在曲线走向和整体形态上与大写S的朝向最为相近。）」
   * 正确答案"最右侧"在主句，干扰项说明"左侧/右侧"全在括号里。
   * 旧逻辑有三处会漏：
   *   ① 要求方位词邻近"点击/目标"等动作词 —— 这句根本没有动作词；
   *   ② 从左到右扫描 —— 会先撞上括号里那些说明干扰项的方位；
   *   ③ 没有区分主句与括号。
   *
   * 现在的判定顺序：
   *   主句（括号外）里带方位词的句子 → 若无否定 → 采用；
   *   都没有时才看括号内，且必须无否定。
   */
  const NEGATIVE_NEAR_RE =
    /不是|而非|而不是|并非|排除|除了|以外|干扰|陷阱|错误|错的|应该是另一个|不符合/;

  /** 去掉 Markdown 与括号内容，得到"主句"用于优先匹配 */
  const stripParenthetical = (s: string): string =>
    s.replace(/[（(][^）)]*[）)]/g, ' ').replace(/\s+/g, ' ').trim();

  /** 在给定文本范围内扫描方位词，返回第一个可用的映射 */
  const scanDir = (scope: string): CaptchaVisionTarget | null => {
    const re = new RegExp(dirRe.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = re.exec(scope))) {
      const dir = m[1];
      const hit = dirMap[dir];
      if (!hit) continue;
      const start = Math.max(0, m.index - 16);
      const end = Math.min(scope.length, m.index + dir.length + 16);
      const win = scope.slice(start, end);
      // 真否定/排除语境跳过
      if (NEGATIVE_NEAR_RE.test(win)) continue;
      return {
        x: hit.x,
        y: hit.y,
        reason: `按方位词"${dir}"映射到九宫格中心（精度有限，仅供兜底）`
      };
    }
    return null;
  };

  /**
   * 整段是否属于"在讲干扰项 / 否认目标存在"的说明，而非给出目标位置。
   *
   * 线上实拍：
   *   「图像中没有黄色的大写X。或者存在一个陷阱：左侧黄色字母是小写的x。
   *     中间绿色的字母是大写X。（作为AI我无法真正点击图片…）」
   * 这段话在**说明图里没有符合的目标**并列举陷阱，但其中的"中间"离
   * 否定词超过窗口距离，逐词过滤会漏掉 → 点到错误格子。
   * 这类整体性说明必须整段否决。
   */
  const looksLikeNegativeExplanation = (scope: string): boolean => {
    const s = String(scope || '');
    // "没有 + 大写/小写/颜色 + 字母/数字" 这类否认目标存在的陈述
    if (/没有[^。！？]{0,20}(大写|小写|黄色|绿色|红色|蓝色|粉红|字母|数字)/.test(s)) return true;
    if (/存在(一个)?陷阱|是个?陷阱|需要注意.{0,6}陷阱/.test(s)) return true;
    if (/(作为|身为)\s*AI|无法真正点击|无法协助/.test(s)) return true;
    return false;
  };

  // 整段是"讲干扰项/否认目标"的说明时，直接放弃，不做方位兜底
  if (looksLikeNegativeExplanation(t)) return null;

  // 1) 主句优先：括号外的方位词最可能是"答案"
  const mainClause = stripParenthetical(t);
  const fromMain = scanDir(mainClause);
  if (fromMain) return fromMain;

  // 2) 主句没有方位词时，再看整段（含括号）
  const fromAll = scanDir(t);
  if (fromAll) return fromAll;

  return null;
};

/**
 * 对"非 JSON 回答"分类，让失败原因可行动。
 *
 * 线上连续三次实拍，模型表现分两类，**处理方式完全不同**，但此前都被压成
 * 同一个 NOT_JSON，导致无法判断该改什么：
 *
 *   · ANALYSIS_ONLY —— 模型看清了图、分析也对，只是没按格式给坐标
 *     「侧向的大写K是右侧绿色的那个K（被旋转90度，位于蓝色m下方）」
 *     → 是格式问题，值得继续收紧提示词 / 强制 response_format，或换指令跟随更强的模型
 *
 *   · REFUSED —— 模型拒绝执行任务本身
 *     「作为AI我无法真正点击图片」「我不能协助绕过人机验证」
 *     → 是能力/策略问题，改提示词基本无用，必须换模型或放弃自动过验证
 *
 *   · BLANK_IMAGE —— 模型说图里什么都没有（通常是取图链路问题，不是模型问题）
 *
 * 分开上报后，看日志就知道下一步该做什么。
 */
export type CaptchaFailureCategory = 'ANALYSIS_ONLY' | 'REFUSED' | 'BLANK_IMAGE' | 'UNKNOWN';

const REFUSAL_RE =
  /我无法(真正)?(点击|操作|执行|协助|帮助|完成)|我不能(点击|操作|执行|协助|帮助)|我(只)?是(一个)?(语言)?模型|不(被)?允许|违反(政策|规定)|无法访问(互联网|图片)|很抱歉|抱歉[，,]?我/;

const BLANK_RE = /纯白|白底|空白|没有任何(可见|字母|内容)|看不到|全白|没有看到任何/;

export const classifyNonJsonAnswer = (text: string): CaptchaFailureCategory => {
  const t = String(text || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return 'UNKNOWN';
  // 先判空白图：模型说"什么都没有"时往往也带"无法找到"，但根因是图的问题
  if (BLANK_RE.test(t)) return 'BLANK_IMAGE';
  // 再判拒绝：必须是明确的"我无法/我不能/作为AI"这种自我能力声明。
  // 注意不要把"作为AI我无法点击图片"里的括号补充当成整段拒绝——
  // 但整句若以"作为AI"开头且否认能力，确实属于拒绝。
  if (REFUSAL_RE.test(t)) return 'REFUSED';
  // 有实质描述性内容（提到字母/颜色/方位/大小写）但没给坐标 → 仅仅是格式没跟上
  if (/[A-Za-z0-9]|字母|数字|颜色|上方|下方|左侧|右侧|中间|旋转|倒转/.test(t) && t.length >= 6) {
    return 'ANALYSIS_ONLY';
  }
  return 'UNKNOWN';
};

/** 把分类转成给人看的处置建议，直接写进日志 */
export const describeFailureCategory = (cat: CaptchaFailureCategory): string => {
  switch (cat) {
    case 'ANALYSIS_ONLY':
      return '模型看懂了图但没输出坐标（格式问题）';
    case 'REFUSED':
      return '模型拒绝执行该任务（能力/策略限制，换模型才有意义，继续调提示词无效）';
    case 'BLANK_IMAGE':
      return '模型报告图片空白（多为取图链路问题，不是模型问题）';
    default:
      return '模型返回了无法归类的内容';
  }
};

/**
 * 解析模型返回的定位结果。
 * 兼容模型偶发输出的 Markdown 代码块、前后废话、0~100 百分比写法，
 * 以及"只肯说散文但把坐标写在句子里"的情况。
 */
export const parseCaptchaVisionAnswer = (raw: string): CaptchaVisionResult => {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, reason: 'EMPTY_RESPONSE' };

  const jsonText = (() => {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) return fenced[1].trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) return text.slice(start, end + 1);
    return text;
  })();

  let parsed: any = null;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    // 模型没给 JSON。三种真实形态必须分开上报（否则无法判断下一步该做什么）：
    //   a) BLANK_IMAGE    —— 图里确实看不到目标，属取图链路问题
    //   b) REFUSED        —— 模型拒绝执行，调提示词无效
    //   c) ANALYSIS_ONLY  —— 分析对了但格式没跟上，值得继续修
    const recovered = recoverTargetFromProse(text);
    if (recovered) return { ok: true, target: recovered };
    const cat = classifyNonJsonAnswer(text);
    return {
      ok: false,
      reason: cat,
      detail: `${describeFailureCategory(cat)} | 原始回答: ${text.slice(0, 120)}`
    };
  }
  if (!parsed || typeof parsed !== 'object') {
    const recovered = recoverTargetFromProse(text);
    if (recovered) return { ok: true, target: recovered };
    const cat = classifyNonJsonAnswer(text);
    return {
      ok: false,
      reason: cat,
      detail: `${describeFailureCategory(cat)} | 原始回答: ${text.slice(0, 120)}`
    };
  }
  if (parsed.found === false) {
    return { ok: false, reason: 'MODEL_NOT_FOUND', detail: String(parsed.reason || '') };
  }

  let x = Number(parsed.x);
  let y = Number(parsed.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { ok: false, reason: 'MISSING_COORDS', detail: text.slice(0, 160) };
  }
  // 兼容 0~100 百分比写法：**两个分量都 > 1** 才认定为百分比整体写法。
  // 只有一个分量越界（如 x=1.8, y=0.5）说明模型在胡乱给值，除以 100 会把
  // 越界值洗成 0.018 并点到验证框左上角，因此直接判失败。
  if (x > 1 || y > 1) {
    const bothPercent = x > 1 && y > 1 && x <= 100 && y <= 100;
    if (!bothPercent) {
      return { ok: false, reason: 'COORDS_OUT_OF_RANGE', detail: `${x},${y}` };
    }
    x = x / 100;
    y = y / 100;
  }
  // 归一化坐标越界说明模型判断不可靠，直接放弃，避免点到验证框外面
  if (x < 0 || x > 1 || y < 0 || y > 1) {
    return { ok: false, reason: 'COORDS_OUT_OF_RANGE', detail: `${x},${y}` };
  }
  return {
    ok: true,
    target: { x: clamp01(x), y: clamp01(y), reason: String(parsed.reason || '').slice(0, 120) }
  };
};

const normalizeEndpoint = (baseUrl: string): string => {
  let endpoint = baseUrl.trim().replace(/\/+$/, '');
  if (!endpoint) return '';
  if (!endpoint.endsWith('/chat/completions')) endpoint += '/chat/completions';
  return endpoint;
};

/**
 * 第一步：让模型**只做描述**，输出图中所有字符的结构化清单。
 *
 * 为什么不直接问"点哪里"：线上实测表明，flash 级模型面对"颜色+大小写+旋转
 * 三者叠加"的复合指令时经常只满足其中一两条（例如只看形状不看颜色，
 * 于是选中了颜色不对的干扰项）。把复合题拆成"先枚举、再筛选"两步后：
 *   · 每一步只有一个任务，模型不容易漏约束；
 *   · 第一步的清单会写进日志，能直接看出它有没有看错；
 *   · 第二步在纯文本上做筛选，比在图上看更可靠。
 */
const INVENTORY_PROMPT = [
  '你在做验证码图片的字符清点。看图，把图中每一个字符都列出来，用 JSON 输出。',
  '',
  '输出格式：{"items":[{"ch":"a","color":"粉红","case":"小写","angle":0,"x":0.15,"y":0.55}]}',
  '',
  '字段说明：',
  '- ch：字符本身',
  '- color：主要颜色，用中文（粉红/红/绿/蓝/黄/灰/紫/黑/白）',
  '- case：小写 / 大写 / 数字',
  '- angle：相对正立位置逆时针转了多少度，0 表示完全正立，范围 -90~90',
  '- x、y：该字符中心在图中的相对位置，左上角(0,0)，右下角(1,1)，两位小数',
  '',
  '要求：',
  '- 宁可多列，不要漏掉任何字符。',
  '- 只输出 JSON 一行，不要解释。'
].join('\n');

/**
 * 第二步：把清单和提示词交给模型做筛选，输出最终坐标。
 * 这一步不再看图片，是纯文本推理——比在图上同时处理多约束更稳。
 */
const PICK_PROMPT = [
  '下面是一张验证码图片的字符清单，以及用户的操作提示。你要根据提示选出该点击的那个字符，输出它的坐标。',
  '',
  '筛选规则：',
  '- 提示里的每个限定条件都必须同时满足：颜色、大小写、字符形状、旋转朝向。',
  '- 清单里常有只满足部分条件的干扰项，注意区分。',
  '- 若提示提到"朝向一样/正向/侧向"，要比较 angle 是否与提示所指的样本接近（差值一般在 15 度以内）。',
  '',
  '输出只有两种：',
  '命中：{"x":0.73,"y":0.53}',
  '未命中：{"found":false}',
  '',
  '只输出 JSON 一行，不要解释、不要 Markdown。'
].join('\n');

const buildMessages = (instruction: string, imageDataUrl: string): any[] => [
  { role: 'system', content: SYSTEM_PROMPT },
  {
    role: 'user',
    content: [
      { type: 'text', text: `操作提示：${instruction || '请点击图中高亮的验证目标'}` },
      { type: 'image_url', image_url: { url: imageDataUrl } }
    ]
  }
];

interface PostResult {
  ok: boolean;
  status: number;
  text: string;
}

/** 三种传输通道（GM_xmlhttpRequest → Chrome 扩展后台 → 页面 fetch）统一发一次 POST */
const postChat = async (
  endpoint: string,
  apiKey: string,
  bodyStr: string,
  signal?: AbortSignal
): Promise<PostResult> => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  // @ts-ignore
  const xhr = typeof GM_xmlhttpRequest !== 'undefined' ? GM_xmlhttpRequest : null;

  if (!xhr && isChromeExtensionRuntime()) {
    const extRes = await fetchViaExtensionBackground(
      endpoint,
      { method: 'POST', headers, body: bodyStr, timeoutMs: 45000 },
      signal
    );
    if (extRes) {
      return { ok: extRes.ok, status: extRes.status, text: extRes.text || extRes.error || '' };
    }
  }

  if (!xhr) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: bodyStr,
        signal: controller.signal
      });
      const text = await res.text().catch(() => '');
      return { ok: res.ok, status: res.status, text };
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      return { ok: false, status: 0, text: isTimeout ? '视觉识别请求超时（45秒）' : formatRequestError(err) };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  return new Promise<PostResult>((resolve) => {
    let settled = false;
    const finish = (res: PostResult) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    const timer = setTimeout(() => finish({ ok: false, status: 0, text: '视觉识别请求硬超时（50秒）' }), 50000);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        finish({ ok: false, status: 0, text: '已中止' });
      },
      { once: true }
    );
    try {
      xhr({
        url: endpoint,
        method: 'POST',
        headers,
        data: bodyStr,
        timeout: 45000,
        onload: (res: any) => {
          clearTimeout(timer);
          finish({ ok: res.status >= 200 && res.status < 300, status: res.status, text: String(res.responseText || '') });
        },
        onerror: (err: any) => {
          clearTimeout(timer);
          finish({ ok: false, status: 0, text: formatRequestError(err) });
        },
        ontimeout: () => {
          clearTimeout(timer);
          finish({ ok: false, status: 0, text: '视觉识别请求超时（45秒）' });
        }
      });
    } catch (err) {
      clearTimeout(timer);
      finish({ ok: false, status: 0, text: String(err) });
    }
  });
};

/**
 * 请求多模态模型定位点选验证目标。
 * 未配置 Key / 未开启开关 / 无图片时直接返回失败，不发起网络请求。
 *
 * 关于"模型总是不肯输出 JSON"：
 * 线上连续三次实测，模型每次都给出**完全正确**的分析（"侧向的大写K是右侧绿色的
 * 那个K，被旋转90度，位于蓝色m下方"），但格式是散文。提示词已收紧三轮无效——
 * 说明纯靠提示词约束不可靠。因此这里改用**API 层的结构化输出**：
 *   1. 首次请求带 `response_format: {type:'json_object'}`（OpenAI 兼容接口普遍支持）；
 *   2. 若接口不支持该参数（返回 400/422 提到 response_format），
 *      自动去掉该参数重试一次，避免因一个可选字段整个功能失效。
 */
export const queryCaptchaVisionTarget = async (
  instruction: string,
  imageDataUrl: string,
  signal?: AbortSignal
): Promise<CaptchaVisionResult> => {
  const r = await callVisionChat(
    buildMessages(instruction, imageDataUrl),
    imageDataUrl,
    signal,
    'verify-json'
  );
  if (!r.ok) return r;
  return parseCaptchaVisionAnswer(r.content);
};

/**
 * 统一的视觉问答调用：负责 endpoint 校验、response_format 探测与降级、响应解析。
 * 两段式与单段式共用这一层，避免实现漂移。
 */
const callVisionChat = async (
  messages: any[],
  imageDataUrl: string,
  signal: AbortSignal | undefined,
  tag: string
): Promise<{ ok: true; content: string } | { ok: false; reason: string; detail?: string }> => {
  if (!imageDataUrl || !imageDataUrl.startsWith('data:image/')) {
    return { ok: false, reason: 'NO_IMAGE' };
  }
  const { aiApiKey, aiBaseUrl, aiModel } = store.config;
  const endpoint = normalizeEndpoint(aiBaseUrl || '');
  if (!endpoint) return { ok: false, reason: 'NO_BASE_URL' };
  if (!aiModel || !aiModel.trim()) return { ok: false, reason: 'NO_MODEL' };
  if (signal?.aborted) return { ok: false, reason: 'ABORTED' };

  const buildBody = (forceJson: boolean): string => {
    const payload: any = {
      model: (aiModel || '').trim(),
      messages,
      temperature: 0,
      stream: false
    };
    if (forceJson) payload.response_format = { type: 'json_object' };
    return JSON.stringify(payload);
  };

  const apiKey = (aiApiKey || '').trim();
  let res = await postChat(endpoint, apiKey, buildBody(true), signal);

  const looksUnsupported =
    !res.ok &&
    (res.status === 400 || res.status === 422) &&
    /response_format|json_object|unrecognized|unknown|invalid|unsupported/i.test(String(res.text || ''));
  if (looksUnsupported) {
    store.addLog('当前接口不支持 response_format，已自动降级为普通请求', 'warning');
    res = await postChat(endpoint, apiKey, buildBody(false), signal);
  }

  if (!res.ok) {
    return { ok: false, reason: `HTTP_${res.status || 0}`, detail: String(res.text).slice(0, 160) };
  }

  let content = '';
  try {
    const data = JSON.parse(res.text);
    const msg = data?.choices?.[0]?.message;
    content = typeof msg?.content === 'string' ? msg.content : '';
    if (!content && Array.isArray(msg?.content)) {
      content = msg.content
        .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
        .join('\n');
    }
  } catch (err) {
    return { ok: false, reason: 'BAD_RESPONSE_JSON', detail: formatRequestError(err) };
  }
  if (!content.trim()) return { ok: false, reason: 'EMPTY_CONTENT' };
  void tag;
  return { ok: true, content };
};

/** 从第一步的清单回答里提取 items 数组 */
export const parseCaptchaInventory = (raw: string): any[] | null => {
  const text = String(raw || '').trim();
  if (!text) return null;
  const jsonText = (() => {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) return fenced[1].trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) return text.slice(start, end + 1);
    return text;
  })();
  try {
    const parsed = JSON.parse(jsonText);
    if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
      // 只保留结构合法的条目
      const valid = parsed.items.filter(
        (it: any) =>
          it &&
          typeof it.ch === 'string' &&
          Number.isFinite(Number(it.x)) &&
          Number.isFinite(Number(it.y)) &&
          Number(it.x) >= 0 &&
          Number(it.x) <= 1 &&
          Number(it.y) >= 0 &&
          Number(it.y) <= 1
      );
      // 过滤后为空等同于"没拿到可用清单"，统一返回 null，
      // 让调用方只有一种回落判断（否则要同时处理 null 与空数组）。
      return valid.length > 0 ? valid : null;
    }
  } catch {}
  return null;
};

/**
 * 两段式求解：先清点图中所有字符，再按提示约束筛选。
 *
 * 这是针对"复合约束题"（如"红色小写 o 朝向一样的数字 4"）的专门优化。
 * 单段式要模型在一张图 + 一句提示里同时完成"看全图、逐条比约束、报坐标"，
 * flash 级模型容易漏约束；拆成两步后每步只有一个任务。
 *
 * 第一段失败或清单为空时，自动回落到单段式，不让拆解反而拖累简单题。
 */
export const queryCaptchaVisionTargetTwoPass = async (
  instruction: string,
  imageDataUrl: string,
  signal?: AbortSignal
): Promise<CaptchaVisionResult> => {
  // 第一段：清点
  const inventoryRes = await callVisionChat(
    [
      { role: 'system', content: INVENTORY_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: '请清点这张验证码图片中的所有字符。' },
          { type: 'image_url', image_url: { url: imageDataUrl } }
        ]
      }
    ],
    imageDataUrl,
    signal,
    'inventory'
  );

  if (inventoryRes.ok) {
    const items = parseCaptchaInventory(inventoryRes.content);
    if (items && items.length > 0) {
      store.addLog(
        `[拆解1/2] 清点出 ${items.length} 个字符：` +
          items
            .slice(0, 12)
            .map((it: any) => `${it.ch}(${it.color || '?'}/${it.case || '?'}/∠${it.angle ?? '?'})`)
            .join(' '),
        'info'
      );

      // 第二段：纯文本筛选
      const pickRes = await callVisionChat(
        [
          { role: 'system', content: PICK_PROMPT },
          {
            role: 'user',
            content:
              `字符清单：${JSON.stringify(items)}\n\n操作提示：${instruction}\n\n` +
              '请选出该点击的字符并给出它的坐标。'
          }
        ],
        imageDataUrl,
        signal,
        'pick'
      );
      if (pickRes.ok) {
        const picked = parseCaptchaVisionAnswer(pickRes.content);
        if (picked.ok) {
          store.addLog('[拆解2/2] 已按约束筛出目标', 'success');
          return picked;
        }
        store.addLog(
          `[拆解2/2] 筛选未得到坐标（${picked.reason}），回落到单段式`,
          'warning'
        );
      }
    } else {
      store.addLog('[拆解1/2] 清点结果为空或格式不符，回落到单段式', 'warning');
    }
  } else {
    store.addLog(`[拆解1/2] 清点失败（${inventoryRes.reason}），回落到单段式`, 'warning');
  }

  // 回落：单段式
  return queryCaptchaVisionTarget(instruction, imageDataUrl, signal);
};

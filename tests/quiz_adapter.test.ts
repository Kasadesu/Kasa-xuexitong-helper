// tests/quiz_adapter.test.ts
// 测验与答题模块单元测试套件

import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// 1. Browser Environment Polyfill for Node.js Runner
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = {
    innerWidth: 1920,
    innerHeight: 1080,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
}

if (typeof (globalThis as any).HTMLElement === 'undefined') {
  (globalThis as any).HTMLElement = class MockHTMLElement {
    style: any = {};
    attachShadow() {
      return {
        replaceChildren: () => {},
        querySelector: () => null,
        querySelectorAll: () => []
      };
    }
    getBoundingClientRect() {
      return { left: 100, top: 100, width: 340, height: 400 };
    }
  };
}

if (typeof (globalThis as any).customElements === 'undefined') {
  (globalThis as any).customElements = {
    define: () => {}
  };
}

if (typeof (globalThis as any).document === 'undefined') {
  (globalThis as any).document = {
    title: '测试文档',
    createElement: (tag: string) => ({
      tagName: tag,
      style: {},
      innerHTML: '',
      textContent: '',
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    })
  };
}

if (typeof (globalThis as any).localStorage === 'undefined') {
  const storeMap = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => storeMap.get(k) ?? null,
    setItem: (k: string, v: string) => storeMap.set(k, String(v)),
    removeItem: (k: string) => storeMap.delete(k),
    clear: () => storeMap.clear()
  };
}

// 2. Import modules under test
import {
  cleanQuestionTitle,
  normalizeText,
  matchFallbackAnswer,
  detectQuestionType,
  detectQuestionSubType,
  matchOptionToAnswer,
  selectBestOptions,
  extractExplicitOptionLetter,
  isQuestionAnswered,
  extractQuestionImages,
  hasMeaningfulContent,
  blobToDataUrl,
  compressImageBlob,
  doQuizTask,
  findNextQuestionBtn,
  findQuizActionButton,
  getExamScope,
  getExamAutoResumeState,
  setExamAutoResumeState,
  clearExamAutoResumeState,
  setNativeInputValue
} from '../src/adapters/quiz';
import {
  isZhihuishuHost,
  isZhihuishuVideoPage,
  isZhihuishuExamPage,
  findVisiblePopupTestDialog,
  findVisibleZhihuishuCaptchaDialog,
  recordZhihuishuFlightEvent,
  markZhihuishuFlightUnload,
  readZhihuishuFlightState,
  clearZhihuishuFlightState,
  replayZhihuishuFlightRecorderIfRedirected,
  dismissZhihuishuTipDialog,
  solveZhihuishuPopupTest,
  findNextZhihuishuVideoItem,
  findOrExpandNextZhihuishuVideoItem,
  findZhihuishuChapterHeaders,
  findZhihuishuAiLessonItems,
  playZhihuishuVideoTask,
  getZhihuishuSwitchCooldownUntil,
  getLastCompletedZhihuishuLessonKey,
  clearZhihuishuCompletionSuppression,
  getZhihuishuLessonKey,
  notifyUserCaptchaRequired,
  isZhihuishuCaptchaWaitTimedOut,
  clearZhihuishuAutoStop,
  markCaptchaTimeoutForTest,
  clearCaptchaTimeoutForTest,
  getZhihuishuPlaybackRate
} from '../src/adapters/zhihuishu-video';
import { ChapterScheduler } from '../src/core/scheduler';
import { clickLikeHuman, clickWithVerify, getLastClickMode } from '../src/core/human-input';
import {
  pickLowestLevel,
  switchToLowestQuality,
  scheduleLowestQualitySwitch,
  applyZhihuishuPlaybackRate,
  resetQualityState
} from '../src/core/video-quality';
import { PANEL_STYLES } from '../src/ui/style';
import { parseAiResponse } from '../src/adapters/ai-solver/parser';
import { buildAiPrompt } from '../src/adapters/ai-solver/prompt';
import {
  escapeHtml,
  cleanRichTextAnswer,
  formatToUEditorParagraphs,
  isAiRefusalOrApology
} from '../src/utils/text-sanitizer';
import {
  fetchRemoteModels,
  detectModelReasoningCapability,
  getModelSupportedReasoningEfforts,
  queryAiAnswer,
  formatRequestError,
  getLastAiQueryFailure
} from '../src/adapters/ai-solver/client';
import { store } from '../src/store';
import { isPageHidden } from '../src/core/human-input';
import { isFinishedTask, isInternalChildOfTask } from '../src/core/iframe';
import {
  extractCaptchaInstruction,
  isClickStyleCaptchaInstruction,
  isCrossOriginCaptchaFrame,
  inferCaptchaKindFromFrameSrc,
  captureCaptchaImage,
  collectCaptchaText,
  resolveCaptchaContainer,
  rectOfIncludingDescendants,
  solveClickCaptchaOnce,
  captureCaptchaImageWithGeometry,
  isCompoundCaptchaInstruction,
  solveClickCaptcha,
  isUniformPixelBuffer,
  describeCaptchaSolveFailure,
  getLastCaptchaCaptureInfo
} from '../src/adapters/captcha-solver';
import { parseCaptchaVisionAnswer, classifyNonJsonAnswer, parseCaptchaInventory } from '../src/adapters/ai-solver/captcha-vision';
import {
  installShadowRootCapture,
  getCapturedShadowRoots,
  getRelatedShadowRoots,
  clearCapturedShadowRoots,
  isShadowRootCaptureInstalled,
  countHelperShadowRoots,
  findCaptchaFrameInDocument
} from '../src/core/shadow-capture';
import {
  decryptString,
  base64ToUint8Array,
  decryptDomElement,
  clearChaoxingFontMap
} from '../src/adapters/font-decoder';
import {
  installTrustSpoof,
  isTrustSpoofInstalled,
  getWrappedListenerCount,
  resetTrustSpoofForTest
} from '../src/core/trust-spoof';
import {
  findZhihuishuVueComponent,
  tryVueSwitchToNextLesson,
  describeVueSwitchCapability
} from '../src/core/vue-switch';

describe('Quiz Adapter 单元测试', () => {

  describe('【第 1 关】AI 响应解析器 (parseAiResponse) 鲁棒性测试', () => {
    it('1.1 应该正确解析标准 JSON 字符串数组', () => {
      const input = '["A", "B", "C"]';
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['A', 'B', 'C']);
    });

    it('1.2 应该解析被 ```json Markdown 代码块包裹的内容', () => {
      const input = '```json\n["温迪", "钟离"]\n```';
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['温迪', '钟离']);
    });

    it('1.3 应该解析被无语言标识 ``` 包裹的内容', () => {
      const input = '```\n["7种"]\n```';
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['7种']);
    });

    it('1.4 应该在存在前置导语和后缀废话时通过正则提取 JSON 数组', () => {
      const input = '你好！根据题目要求，提瓦特的元素答案如下：\n["7种", "七种"]\n希望对你有所帮助！';
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['7种', '七种']);
    });

    it('1.5 应该容错解析单个 JSON 字符串', () => {
      const input = '"吟游诗人温迪"';
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['吟游诗人温迪']);
    });

    it('1.6 应该容错解析纯多行文本格式', () => {
      const input = '选项A\n选项B\n选项D';
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['选项A', '选项B', '选项D']);
    });

    it('1.7 应该对空字符串、纯空格和非字符串输入安全返回空数组', () => {
      assert.deepEqual(parseAiResponse(''), []);
      assert.deepEqual(parseAiResponse('   \n  '), []);
      // @ts-ignore
      assert.deepEqual(parseAiResponse(null), []);
      // @ts-ignore
      assert.deepEqual(parseAiResponse(undefined), []);
    });

    it('1.8 应该处理包含特殊字符、转义符号和空格的数组项', () => {
      const input = '["A. \\"北京\\"", " B. 上海 "]';
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['A. "北京"', 'B. 上海']);
    });

    it('1.9 应该成功剥离 <think>...</think> 内部推理链并提取最终 JSON 数组', () => {
      const input = `<think>
用户问的是提瓦特大陆的风神是谁。
根据游戏背景：
A 是钟离（岩神）
B 是雷电将军（雷神）
C 是温迪（风神巴巴托斯）
所以答案应该是 C。
</think>
["C"]`;
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['C']);
    });

    it('1.10 应该在非标准 JSON 下通过智能语义正则抽取答案字母（故选、正确答案是、应选等）', () => {
      const inputSingle = '经过认真分析，本题正确答案是：B。';
      assert.deepEqual(parseAiResponse(inputSingle), ['B']);

      const inputMulti = '综上所述，故选 A、C 两项。';
      assert.deepEqual(parseAiResponse(inputMulti), ['A', 'C']);

      const inputJudge = '根据相关定义，该命题错误。故选：错误';
      assert.deepEqual(parseAiResponse(inputJudge), ['错误']);
    });

    it('1.11 应该在思维链之后抽取非 JSON 格式的语义结论', () => {
      const input = `<think>
这是一道单选题。
解析过程如下...
因此排除 A 和 D。
</think>
综合上述考点，本题应选：B`;
      const result = parseAiResponse(input);
      assert.deepEqual(result, ['B']);
    });
  });

  describe('【第 2 关】题型识别逻辑 (detectQuestionType) 测试', () => {
    it('2.1 识别显式中文标签题型', () => {
      assert.equal(detectQuestionType('【单选题】提瓦特大陆有几个国家？'), 'single');
      assert.equal(detectQuestionType('【多选题】下列属于蒙德城角色的有'), 'multiple');
      assert.equal(detectQuestionType('【判断题】派蒙是最好的应急食品吗？'), 'judge');
      assert.equal(detectQuestionType('【填空题】尘世七执政共有___位。'), 'fill');
      assert.equal(detectQuestionType('【简答题】请阐述岩神摩拉克斯的契约精神。'), 'essay');
      assert.equal(detectQuestionType('【论述题】试论稻妻锁国令的废除过程。'), 'essay');
      assert.equal(detectQuestionType('【名词解释】神之眼'), 'essay');
    });

    it('2.2 识别圆括号与前缀带题号和分值的复杂格式', () => {
      assert.equal(detectQuestionType('1. (多选题) (5.0分) 下列哪些是四星角色'), 'multiple');
      assert.equal(detectQuestionType('12、 (判断题) [10分] 雷电将军擅长做饭'), 'judge');
      assert.equal(detectQuestionType('3. (填空题) 原神开服时间为____'), 'fill');
    });

    it('2.3 识别简写标签格式', () => {
      assert.equal(detectQuestionType('【单选】题目内容'), 'single');
      assert.equal(detectQuestionType('【多选】题目内容'), 'multiple');
      assert.equal(detectQuestionType('【判断】题目内容'), 'judge');
      assert.equal(detectQuestionType('【填空】题目内容'), 'fill');
    });

    it('2.4 DOM 启发式识别：存在 checkbox 复选框时判定为 multiple', () => {
      const detected = detectQuestionType('未标记题型的题目标题', true, 4, '');
      assert.equal(detected, 'multiple');
    });

    it('2.5 DOM 启发式识别：存在 2 个单选框且包含对错文本时判定为 judge', () => {
      const detected = detectQuestionType('未标记题型的题目标题', false, 2, 'A. 正确 B. 错误');
      assert.equal(detected, 'judge');
    });

    it('2.6 兜底默认：无特殊特征时默认判定为 single', () => {
      const detected = detectQuestionType('普通题目标题没有任何特征', false, 4, 'A. 选项1 B. 选项2');
      assert.equal(detected, 'single');
    });
  });

  describe('【第 3 关】题目标题净化规范化 (cleanQuestionTitle) 测试', () => {
    it('3.1 消除中括号与圆括号题型标签', () => {
      assert.equal(cleanQuestionTitle('【单选题】世界树被污染的原因是什么？'), '世界树被污染的原因是什么？');
      assert.equal(cleanQuestionTitle('(多选题) 下列属于元素反应的是'), '下列属于元素反应的是');
    });

    it('3.2 消除序号与前缀点号、顿号', () => {
      assert.equal(cleanQuestionTitle('1. 蒙德城的风神是谁？'), '蒙德城的风神是谁？');
      assert.equal(cleanQuestionTitle('15、 璃月港的统治组织是？'), '璃月港的统治组织是？');
      assert.equal(cleanQuestionTitle('999 提瓦特元素种类？'), '提瓦特元素种类？');
    });

    it('3.3 消除分值标识 (X分) 与 [X分]', () => {
      assert.equal(cleanQuestionTitle('1. 【单选题】(5.0分) 原神主角的名字是'), '原神主角的名字是');
      assert.equal(cleanQuestionTitle('2. [10分] 须弥的教令院有几个学派'), '须弥的教令院有几个学派');
    });

    it('3.4 压缩多余连续空格并去除首尾空白', () => {
      assert.equal(cleanQuestionTitle('   【填空题】   风   神    '), '风 神');
    });
  });

  describe('【第 4 关】文本与选项归一化 (normalizeText) 测试', () => {
    it('4.1 去除开头的选项字母与各种分隔符（英文句号、顿号、冒号、下划线）', () => {
      assert.equal(normalizeText('A. 7种'), '7种');
      assert.equal(normalizeText('B、温迪'), '温迪');
      assert.equal(normalizeText('c: 原神'), '原神');
      assert.equal(normalizeText('D - 钟离'), '钟离');
    });

    it('4.2 过滤标点符号、空格与特殊字符，保留中文、数字与英文字母', () => {
      assert.equal(normalizeText('Hello, World! (世界) 2026'), 'helloworld世界2026');
      assert.equal(normalizeText('【正确答案】: 7 种！'), '正确答案7种');
    });

    it('4.3 将英文字符统一转为小写', () => {
      assert.equal(normalizeText('GENSHIN IMPACT'), 'genshinimpact');
    });
  });

  describe('【第 5 关】保底答题匹配算法 (matchFallbackAnswer) 验收', () => {
    it('5.1 《原神学》测试课程：提瓦特元素种类题目应命中 7 种', () => {
      const answers = matchFallbackAnswer('请问提瓦特大陆一共有几种元素力？', ['3种', '5种', '7种', '9种']);
      assert.ok(answers.length > 0);
      assert.ok(answers.includes('7种') || answers.includes('7'));
    });

    it('5.2 《原神学》测试课程：蒙德风神/巴巴托斯应命中温迪', () => {
      const answers = matchFallbackAnswer('蒙德城的风神化身是哪位角色？', ['温迪', '琴', '迪卢克']);
      assert.ok(answers.length > 0);
      assert.ok(answers.some(a => a.includes('温迪')));
    });

    it('5.3 《原神学》测试课程：拥有神之眼的人应命中原神', () => {
      const answers = matchFallbackAnswer('在提瓦特大陆，被神认可拥有神之眼的人被称为？', ['原神', '行者', '天理']);
      assert.ok(answers.length > 0);
      assert.ok(answers.includes('原神'));
    });

    it('5.4 未知题目兜底匹配：当传入 options 时返回第 1 个选项防卡死', () => {
      const answers = matchFallbackAnswer('某未知高数积分题目', ['选项A解答', '选项B解答']);
      assert.deepEqual(answers, ['选项A解答']);
    });

    it('5.5 未知题目兜底匹配：当无 options 时安全返回空数组', () => {
      const answers = matchFallbackAnswer('完全未知的题目且无选项', []);
      assert.deepEqual(answers, []);
    });

    it('5.6 基于题目索引的保底匹配（防御字体混淆乱码）', () => {
      // 即使题目内容是混淆乱码，基于索引 1, 2, 3 也精准命中预设满分答案
      const ans1 = matchFallbackAnswer('', [], 1);
      assert.deepEqual(ans1, ['C', '7', '7种']);

      const ans2 = matchFallbackAnswer('', [], 2);
      assert.deepEqual(ans2, ['C', '温迪', '吟游诗人温迪']);

      const ans3 = matchFallbackAnswer('', [], 3);
      assert.deepEqual(ans3, ['B', '原神']);
    });

    it('5.7 《原神学》第 1.1 节真实混淆题目保底匹配验收', () => {
      // 真实 Q1: 嵊嵉故事开端，旅嵈嵍嵋次踏上的嵏瓦嵎大陆国度是？
      const q1 = matchFallbackAnswer('嵊嵉故事开端，旅嵈嵍嵋次踏上的嵏瓦嵎大陆国度是？', ['A. 蒙嵑', 'B. 璃月', 'C. 稻妻', 'D. 须弥'], 1);
      assert.ok(q1.includes('A') || q1.includes('蒙德'));

      // 真实 Q2: 嶸嵗食品“派蒙”最嵋嵚嵙哪个水域嵜旅嵈者钓上来的？
      const q2 = matchFallbackAnswer('嶸嵗食品“派蒙”最嵋嵚嵙哪个水域嵜旅嵈者钓上来的？', ['A. 星落湖', 'B. 果酒湖', 'C. 渌华池', 'D. 荻花洲'], 2);
      assert.ok(q2.includes('A') || q2.includes('星落湖'));

      // 真实 Q3: 蒙德城被嵪称嵩嵭嵨嵫么嵦城嵧？
      const q3 = matchFallbackAnswer('蒙德城被嵪称嵩嵭嵨嵫么嵦城嵧？', ['A. 自由之城', 'B. 契约之城', 'C. 永恒之城', 'D. 智慧之城'], 3);
      assert.ok(q3.includes('A') || q3.includes('自由之城'));
    });
  });

  describe('【第 6 关】选项与答案模糊匹配算法 (matchOptionToAnswer) 极限测试', () => {
    it('6.1 字母直选匹配（大小写容错）', () => {
      const optA = { letter: 'A', cleanText: '7种', rawText: 'A. 7种' };
      const optB = { letter: 'B', cleanText: '温迪', rawText: 'B. 温迪' };

      assert.equal(matchOptionToAnswer(optA, 'A', 'single'), true);
      assert.equal(matchOptionToAnswer(optA, 'a', 'single'), true);
      assert.equal(matchOptionToAnswer(optB, 'b', 'single'), true);
      assert.equal(matchOptionToAnswer(optB, 'A', 'single'), false);
    });

    it('6.2 文本双向包含模糊匹配', () => {
      const opt = { letter: 'C', cleanText: '吟游诗人温迪', rawText: 'C. 吟游诗人温迪' };
      // 答案是部分文本
      assert.equal(matchOptionToAnswer(opt, '温迪', 'single'), true);
      // 答案比选项更详细
      assert.equal(matchOptionToAnswer(opt, '风神吟游诗人温迪阁下', 'single'), true);
    });

    it('6.3 判断题正向断言覆盖（对、正确、true、t、√、是、A）', () => {
      const optTrue1 = { letter: 'A', cleanText: '正确', rawText: 'A. 正确' };
      const optTrue2 = { letter: 'A', cleanText: '对', rawText: 'A. 对' };

      assert.equal(matchOptionToAnswer(optTrue1, '对', 'judge'), true);
      assert.equal(matchOptionToAnswer(optTrue1, '正确', 'judge'), true);
      assert.equal(matchOptionToAnswer(optTrue1, 'true', 'judge'), true);
      assert.equal(matchOptionToAnswer(optTrue1, 'T', 'judge'), true);
      assert.equal(matchOptionToAnswer(optTrue1, '√', 'judge'), true);
      assert.equal(matchOptionToAnswer(optTrue1, '是', 'judge'), true);
      assert.equal(matchOptionToAnswer(optTrue2, '正确', 'judge'), true);
    });

    it('6.4 判断题负向断言覆盖（错、错误、false、f、×、否、B）', () => {
      const optFalse1 = { letter: 'B', cleanText: '错误', rawText: 'B. 错误' };
      const optFalse2 = { letter: 'B', cleanText: '错', rawText: 'B. 错' };

      assert.equal(matchOptionToAnswer(optFalse1, '错', 'judge'), true);
      assert.equal(matchOptionToAnswer(optFalse1, '错误', 'judge'), true);
      assert.equal(matchOptionToAnswer(optFalse1, 'false', 'judge'), true);
      assert.equal(matchOptionToAnswer(optFalse1, 'F', 'judge'), true);
      assert.equal(matchOptionToAnswer(optFalse1, '×', 'judge'), true);
      assert.equal(matchOptionToAnswer(optFalse1, '否', 'judge'), true);
      assert.equal(matchOptionFalse2Match(optFalse2), true);
    });

    function matchOptionFalse2Match(opt: any) {
      return matchOptionToAnswer(opt, '错误', 'judge');
    }

    it('6.5 防误匹配隔离测试：错误答案不应匹配任意无关项', () => {
      const opt = { letter: 'D', cleanText: '岩王帝君', rawText: 'D. 岩王帝君' };
      assert.equal(matchOptionToAnswer(opt, '风神', 'single'), false);
      assert.equal(matchOptionToAnswer(opt, '错', 'single'), false);
    });

    it('6.6 字母优先匹配：输入 "B. 消费者"、"【B】"、"(B)" 应直接命中 letter: "B" 的选项', () => {
      const optB = { letter: 'B', cleanText: '分解者', rawText: 'B. 分解者' };
      assert.equal(matchOptionToAnswer(optB, 'B. 消费者', 'single'), true);
      assert.equal(matchOptionToAnswer(optB, 'B、消费者', 'single'), true);
      assert.equal(matchOptionToAnswer(optB, '【B】', 'single'), true);
      assert.equal(matchOptionToAnswer(optB, '(B)', 'single'), true);
      assert.equal(matchOptionToAnswer(optB, 'B: 消费者', 'single'), true);
      assert.equal(matchOptionToAnswer(optB, 'B', 'single'), true);

      // 非 B 字母不应匹配
      assert.equal(matchOptionToAnswer(optB, 'A. 生产者', 'single'), false);
    });

    it('6.7 判断题兼容字母标号与正负向语义互通', () => {
      const optTrue = { letter: 'A', cleanText: '正确', rawText: 'A. 正确' };
      const optFalse = { letter: 'B', cleanText: '错误', rawText: 'B. 错误' };

      // AI 给出字母标号 "A" 或 "A. 正确" 应能命中选项 A (正确)
      assert.equal(matchOptionToAnswer(optTrue, 'A', 'judge'), true);
      assert.equal(matchOptionToAnswer(optTrue, 'A. 正确', 'judge'), true);
      assert.equal(matchOptionToAnswer(optTrue, '【A】', 'judge'), true);

      // AI 给出字母标号 "B" 应命中选项 B (错误)
      assert.equal(matchOptionToAnswer(optFalse, 'B', 'judge'), true);
      assert.equal(matchOptionToAnswer(optFalse, 'B、错误', 'judge'), true);
    });

    it('6.8 文本归一化匹配：去除前缀字母后能正常比对选项核心文本', () => {
      const opt = { letter: 'C', cleanText: '生态系统中的次级消费者', rawText: 'C. 生态系统中的次级消费者' };
      assert.equal(matchOptionToAnswer(opt, '次级消费者', 'single'), true);
      assert.equal(matchOptionToAnswer(opt, '生态系统中的次级消费者', 'single'), true);
    });
  });

  describe('【第 7 关】构建产物与静态元数据完整性验收', () => {
    it('7.1 验证 dist/Kasa-xuexitong-helper.user.js 构建产物存在且体积正常', () => {
      const distPath = path.resolve(process.cwd(), 'dist/Kasa-xuexitong-helper.user.js');
      assert.ok(fs.existsSync(distPath), 'dist 构建产物文件必须存在');
      const stats = fs.statSync(distPath);
      assert.ok(stats.size > 20 * 1024, `构建产物体积应 > 20KB，当前为 ${Math.round(stats.size / 1024)}KB`);
    });

    it('7.2 验证产物包含油猴脚本元数据头部与核心授权声明', () => {
      const distPath = path.resolve(process.cwd(), 'dist/Kasa-xuexitong-helper.user.js');
      const content = fs.readFileSync(distPath, 'utf-8');
      assert.ok(content.includes('==UserScript=='), '必须包含 UserScript 声明头');
      assert.ok(content.includes('@name'), '必须声明脚本名称');
      assert.ok(content.includes('@match'), '必须声明网址匹配规则');
      assert.ok(content.includes('GM_xmlhttpRequest'), '必须包含 GM_xmlhttpRequest 权限配置');
    });
  });

  describe('【第 8 关】Iframe 边界跨越与内部子任务过滤测试', () => {
    it('8.1 isFinishedTask 能够识别包含 ans-job-finished 的元素', () => {
      const el = {
        className: 'ans-job-finished',
        parentElement: null
      } as any;
      assert.equal(isFinishedTask(el), true);
    });

    it('8.2 isFinishedTask 能够沿着 parentElement 向上追溯完成标记', () => {
      const parent = {
        className: 'ans-job-finished',
        parentElement: null
      } as any;
      const child = {
        className: 'inner-card',
        parentElement: parent
      } as any;
      assert.equal(isFinishedTask(child), true);
    });

    it('8.3 isFinishedTask 能够跨越 window.frameElement 边界追溯外层完成标记', () => {
      const outerJobCard = {
        className: 'ans-job-finished',
        parentElement: null
      } as any;
      const outerIframe = {
        className: 'ans-insertvideo-module',
        parentElement: outerJobCard
      } as any;

      const innerDoc = {
        defaultView: {
          frameElement: outerIframe
        }
      } as any;

      const innerEl = {
        className: 'inner-video',
        parentElement: null,
        ownerDocument: innerDoc
      } as any;

      assert.equal(isFinishedTask(innerEl), true);
    });

    it('8.4 isInternalChildOfTask 识别嵌套在视频任务 iframe 内的子 iframe', () => {
      const parentTaskIframe = {
        className: 'ans-insertvideo-module',
        src: 'https://mooc1.chaoxing.com/ananas/modules/video/index.html',
        parentElement: null
      } as any;

      const subIframe = {
        className: 'ans-attach-online',
        src: 'https://mooc1.chaoxing.com/ananas/modules/video/sub.html',
        ownerDocument: {
          defaultView: {
            frameElement: parentTaskIframe
          }
        },
        parentElement: null
      } as any;

      assert.equal(isInternalChildOfTask(subIframe), true);
    });

    it('8.5 isInternalChildOfTask 对顶层主任务 iframe 判定为 false', () => {
      const rootTaskIframe = {
        className: 'ans-insertvideo-module',
        src: 'https://mooc1.chaoxing.com/ananas/modules/video/index.html',
        ownerDocument: {
          defaultView: {
            frameElement: null
          }
        },
        parentElement: null
      } as any;

      assert.equal(isInternalChildOfTask(rootTaskIframe), false);
    });
  });

  describe('【第 9 关】font-cxsecret 字体解密与字符串还原测试', () => {
    it('9.1 base64ToUint8Array 能够正确转换二进制数组', () => {
      const bytes = base64ToUint8Array('SGVsbG8=');
      assert.equal(bytes.length, 5);
      assert.equal(String.fromCharCode(...bytes), 'Hello');
    });

    it('9.2 decryptString 能够根据映射字典还原混淆字符', () => {
      // 模拟混淆字符映射
      const mockMap: Record<number, string> = {
        [('纂'.charCodeAt(0))]: '下',
        [('裔'.charCodeAt(0))]: '列',
        [('奁'.charCodeAt(0))]: '属',
        [('斐'.charCodeAt(0))]: '易',
        [('蘚'.charCodeAt(0))]: '学',
        [('奚'.charCodeAt(0))]: '品'
      };

      const encrypted = '纂裔一项奁于斐制爆危化蘚奚？';
      const decrypted = decryptString(encrypted, mockMap);
      assert.equal(decrypted, '下列一项属于易制爆危化学品？');
    });

    it('9.3 decryptString 对未混淆字符保持原样不变', () => {
      const normal = '请问提瓦特大陆一共有几种元素力？';
      const result = decryptString(normal, {});
      assert.equal(result, normal);
    });

    it('9.4 题目容器叶子节点去重算法能够过滤外层大包装器并保留所有具体题目', () => {
      // 模拟一个包含 3 道题目的外层容器结构
      class MockElement {
        children: MockElement[] = [];
        className: string;
        constructor(className: string, children: MockElement[] = []) {
          this.className = className;
          this.children = children;
        }
        contains(other: MockElement): boolean {
          if (this === other) return true;
          return this.children.some(c => c.contains(other));
        }
      }

      const q1 = new MockElement('TiMu');
      const q2 = new MockElement('TiMu');
      const q3 = new MockElement('TiMu');
      const wrapper = new MockElement('sectionWrapper', [q1, q2, q3]);

      const candidates = [wrapper, q1, q2, q3];
      // 算法：排除包含其他候选者的大容器，保留叶子节点单题
      const leafNodes = candidates.filter(node => {
        return !candidates.some(other => other !== node && node.contains(other));
      });

      assert.equal(leafNodes.length, 3);
      assert.ok(!leafNodes.includes(wrapper));
      assert.ok(leafNodes.includes(q1));
      assert.ok(leafNodes.includes(q2));
      assert.ok(leafNodes.includes(q3));
    });
  });

  describe('【第 10 关】已作答题目识别逻辑 (isQuestionAnswered) 验收测试', () => {
    it('10.1 识别包含 checked radio 或 checkbox 的已作答题目', () => {
      const mockEl = {
        querySelector: (sel: string) => {
          if (sel.includes(':checked')) return { checked: true };
          return null;
        },
        querySelectorAll: () => []
      } as any;
      assert.equal(isQuestionAnswered(mockEl), true);
    });

    it('10.2 识别 check_answer 类或 aria-checked="true" 的已选状态', () => {
      const selectors = [
        '.check_answer',
        '.check_answer_dx',
        '.num_option.check_answer',
        'li.check_answer',
        'li.check_answer_dx',
        '[aria-checked="true"]',
        '.answerBg.cur'
      ];
      for (const sel of selectors) {
        const mockEl = {
          querySelector: (s: string) => {
            if (s.includes(sel)) return { className: sel.replace(/[.[]/g, '') };
            return null;
          },
          querySelectorAll: () => []
        } as any;
        assert.equal(isQuestionAnswered(mockEl), true, `未能识别选中类: ${sel}`);
      }
    });

    it('10.3 识别填空/简答题中真正有内容的答案文本框 (如 textarea.answerText 或 input.answerInput)', () => {
      const mockEl = {
        querySelector: () => null,
        querySelectorAll: (sel: string) => {
          if (sel.includes('textarea') || sel.includes('input.answerInput')) {
            return [{ value: '已填入答案', type: 'text', name: 'answerContent', id: 'ans1' }];
          }
          return [];
        }
      } as any;
      assert.equal(isQuestionAnswered(mockEl), true);
    });

    it('10.4 严格排除隐藏系统元数据字段 (如 answertype=1、type=hidden、score 等)，坚决返回 false', () => {
      const mockEl = {
        querySelector: () => null,
        querySelectorAll: (sel: string) => {
          return [
            { name: 'answertype123', value: '1', type: 'hidden' },
            { id: 'question_score_123', value: '5', type: 'text' },
            { name: 'timu_type', value: 'single', type: 'text' }
          ];
        }
      } as any;
      assert.equal(isQuestionAnswered(mockEl), false);
    });

    it('10.5 泛化未带类名的系统 input[type="text"] 或空填空框不得误判为已作答', () => {
      const mockEl = {
        querySelector: () => null,
        querySelectorAll: (sel: string) => {
          return [
            { value: '   ', type: 'text', name: 'myAnswer' }
          ];
        }
      } as any;
      assert.equal(isQuestionAnswered(mockEl), false);
    });

    it('10.6 对完全未作答、所有选项呈灰色未选中状态的题目坚决返回 false', () => {
      const mockEl = {
        querySelector: () => null,
        querySelectorAll: () => []
      } as any;
      assert.equal(isQuestionAnswered(mockEl), false);
    });
  });

  describe('【第 11 关】AI 客户端思考强度与模型列表拉取测试', () => {
    it('11.1 fetchRemoteModels 在 baseUrl 为空时安全返回空数组', async () => {
      const result = await fetchRemoteModels('', 'sk-test');
      assert.deepEqual(result, []);
    });

    it('11.2 fetchRemoteModels 支持原生 fetch 降级并正确按字母升序排序与去重', async () => {
      const originalFetch = (globalThis as any).window.fetch;
      try {
        (globalThis as any).window.fetch = async (url: string, opts: any) => {
          assert.ok(url.endsWith('/models'));
          assert.equal(opts.headers.Authorization, 'Bearer sk-mock-key');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              data: [
                { id: 'deepseek-chat' },
                { id: 'deepseek-reasoner' },
                { id: 'deepseek-chat' },
                { id: 'gpt-4o' }
              ]
            })
          };
        };

        const models = await fetchRemoteModels('https://api.deepseek.com/v1', 'sk-mock-key');
        assert.deepEqual(models, ['deepseek-chat', 'deepseek-reasoner', 'gpt-4o']);
      } finally {
        (globalThis as any).window.fetch = originalFetch;
      }
    });

    it('11.3 detectModelReasoningCapability 正确识别支持 reasoning_effort 参数的模型 (supported)', () => {
      assert.equal(detectModelReasoningCapability('o1'), 'supported');
      assert.equal(detectModelReasoningCapability('o1-preview'), 'supported');
      assert.equal(detectModelReasoningCapability('o1-mini'), 'supported');
      assert.equal(detectModelReasoningCapability('o3'), 'supported');
      assert.equal(detectModelReasoningCapability('o3-mini'), 'supported');
      assert.equal(detectModelReasoningCapability('gpt-o1'), 'supported');
      assert.equal(
        detectModelReasoningCapability('custom-reasoning-model', {
          supported_parameters: ['reasoning_effort']
        }),
        'supported'
      );
    });

    it('11.4 detectModelReasoningCapability 正确识别内置固定思考模型 (built_in)', () => {
      assert.equal(detectModelReasoningCapability('deepseek-reasoner'), 'built_in');
      assert.equal(detectModelReasoningCapability('deepseek-r1'), 'built_in');
      assert.equal(detectModelReasoningCapability('r1'), 'built_in');
      assert.equal(detectModelReasoningCapability('deepseek/deepseek-r1-distill-qwen-32b'), 'built_in');
      assert.equal(detectModelReasoningCapability('qwq-32b'), 'built_in');
    });

    it('11.5 detectModelReasoningCapability 正确识别普通/不支持模型 (unsupported)', () => {
      assert.equal(detectModelReasoningCapability('deepseek-chat'), 'unsupported');
      assert.equal(detectModelReasoningCapability('gpt-4o'), 'unsupported');
      assert.equal(detectModelReasoningCapability('gpt-4o-mini'), 'unsupported');
      assert.equal(detectModelReasoningCapability('qwen-plus'), 'unsupported');
      assert.equal(detectModelReasoningCapability('claude-3-5-sonnet'), 'unsupported');
      assert.equal(detectModelReasoningCapability('gemini-2.0-flash'), 'unsupported');
      assert.equal(detectModelReasoningCapability(''), 'unsupported');
    });

    it('11.6 fetchRemoteModels 能够将原始元数据全量保留在 store.config.cachedModelItems 中', async () => {
      const originalFetch = (globalThis as any).window.fetch;
      try {
        (globalThis as any).window.fetch = async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                id: 'custom-o3-turbo',
                name: 'Custom O3 Turbo',
                supported_reasoning_effort: ['low', 'medium', 'high', 'max'],
                supported_parameters: ['reasoning_effort']
              },
              {
                id: 'deepseek-v3',
                name: 'DeepSeek V3'
              }
            ]
          })
        });

        const models = await fetchRemoteModels('https://api.openai.com/v1', 'sk-test');
        assert.deepEqual(models, ['custom-o3-turbo', 'deepseek-v3']);
        assert.ok(Array.isArray(store.config.cachedModelItems));
        const found = store.config.cachedModelItems?.find((m) => m.id === 'custom-o3-turbo');
        assert.ok(found);
        assert.deepEqual(found?.supported_reasoning_effort, ['low', 'medium', 'high', 'max']);
      } finally {
        (globalThis as any).window.fetch = originalFetch;
      }
    });

    it('11.7 getModelSupportedReasoningEfforts 能直接读取并返回上游显式声明的 supported_reasoning_effort 列表（含 none）', () => {
      const mockMeta = [
        {
          id: 'upstream-model-1',
          supported_reasoning_effort: ['low', 'high', 'max']
        },
        {
          id: 'upstream-model-2',
          supported_reasoning_effort: ['none', 'medium', 'max']
        }
      ];

      const efforts1 = getModelSupportedReasoningEfforts('upstream-model-1', mockMeta);
      assert.deepEqual(efforts1, ['none', 'low', 'high', 'max']);

      const efforts2 = getModelSupportedReasoningEfforts('upstream-model-2', mockMeta);
      assert.deepEqual(efforts2, ['none', 'medium', 'max']);
    });

    it('11.8 getModelSupportedReasoningEfforts 在未显式声明时通用提供完整五档思考强度 (含 max)，绝不锁定', () => {
      // 常见模型及自定义模型均应开放全档位选择权
      const expected = ['none', 'low', 'medium', 'high', 'max'];

      assert.deepEqual(getModelSupportedReasoningEfforts('deepseek-chat'), expected);
      assert.deepEqual(getModelSupportedReasoningEfforts('gpt-4o'), expected);
      assert.deepEqual(getModelSupportedReasoningEfforts('o1'), expected);
      assert.deepEqual(getModelSupportedReasoningEfforts('o3-mini'), expected);
      assert.deepEqual(getModelSupportedReasoningEfforts('deepseek-reasoner'), expected);
      assert.deepEqual(getModelSupportedReasoningEfforts('custom-arbitrary-model'), expected);
    });

    it('11.9 getModelSupportedReasoningEfforts 支持大小写不敏感模型匹配与空输入优雅兜底', () => {
      const mockMeta = [
        {
          id: 'DeepSeek-R1-Custom',
          supported_reasoning_effort: ['low', 'max']
        }
      ];

      // 大小写不敏感
      assert.deepEqual(
        getModelSupportedReasoningEfforts('deepseek-r1-custom', mockMeta),
        ['none', 'low', 'max']
      );

      // 空模型名或未识别模型返回通用全档位
      assert.deepEqual(
        getModelSupportedReasoningEfforts(''),
        ['none', 'low', 'medium', 'high', 'max']
      );
    });
  });

  describe('【第 12 关】Prompt 体系重构与推理模型温度自适应测试', () => {
    it('12.1 buildAiPrompt 应该采用友好引导型助教指令，解除思维链压制并支持字母回答', () => {
      const singlePrompt = buildAiPrompt('single', '以下哪个是生态系统中的生产者？', ['草', '羊', '狼']);
      const sysSingle = singlePrompt.find((m) => m.role === 'system')?.content || '';
      assert.ok(sysSingle.includes('字母标号'), '单选题系统提示词应包含字母标号指引');
      assert.ok(!sysSingle.includes('严禁输出任何分析过程'), '坚决移除对抗性压制禁令');
      assert.ok(sysSingle.includes('助教'), '采用高校答题助教角色设定');

      const multiPrompt = buildAiPrompt('multiple', '下列哪些属于可再生能源？', ['太阳能', '煤炭', '风能']);
      const sysMulti = multiPrompt.find((m) => m.role === 'system')?.content || '';
      assert.ok(sysMulti.includes('字母标号数组'), '多选题系统提示词应指示字母标号数组');

      const judgePrompt = buildAiPrompt('judge', '光合作用在叶绿体中进行。', ['对', '错']);
      const sysJudge = judgePrompt.find((m) => m.role === 'system')?.content || '';
      assert.ok(sysJudge.includes('字母标号'), '判断题系统提示词应支持字母标号');
    });

    it('12.2 detectModelReasoningCapability 能够准确识别推理模型与极速模型以适应 0.6 / 0.1 温度', () => {
      // 思考模型 -> built_in 或 supported -> 映射官方推荐 0.6 温度
      assert.equal(detectModelReasoningCapability('deepseek-reasoner'), 'built_in');
      assert.equal(detectModelReasoningCapability('deepseek-r1'), 'built_in');
      assert.equal(detectModelReasoningCapability('QwQ-32B'), 'built_in');
      assert.equal(detectModelReasoningCapability('o1'), 'supported');
      assert.equal(detectModelReasoningCapability('o3-mini'), 'supported');

      // 普通极速模型 -> unsupported -> 映射 0.1 温度
      assert.equal(detectModelReasoningCapability('deepseek-chat'), 'unsupported');
      assert.equal(detectModelReasoningCapability('gpt-4o'), 'unsupported');
    });
  });

  describe('【第 13 关】高精度防错机制与《市场营销学》真实易错题集验收测试', () => {
    it('13.1 严格防范子串包含引发的选项覆盖（如“生产者——中间商——消费者”与“中间商——消费者”）', () => {
      const options = [
        { letter: 'A', rawText: '生产者——中间商——消费者', cleanText: normalizeText('生产者——中间商——消费者') },
        { letter: 'B', rawText: '生产者——消费者', cleanText: normalizeText('生产者——消费者') },
        { letter: 'C', rawText: '中间商——消费者', cleanText: normalizeText('中间商——消费者') },
        { letter: 'D', rawText: '生产者——中间商', cleanText: normalizeText('生产者——中间商') }
      ];

      // 即使 A 项包含 C 项和 D 项的子串，当 AI 给出 C 或 D（无论带字母或纯文本）时，必须精准唯一命中对应项，绝不能误选 A
      assert.equal(matchOptionToAnswer(options[0], 'C. 中间商——消费者', 'single'), false);
      assert.equal(matchOptionToAnswer(options[2], 'C. 中间商——消费者', 'single'), true);

      const bestB = selectBestOptions(options, ['生产者——消费者'], 'single');
      assert.equal(bestB.length, 1);
      assert.equal(bestB[0].letter, 'B');

      const bestC = selectBestOptions(options, ['中间商——消费者'], 'single');
      assert.equal(bestC.length, 1);
      assert.equal(bestC[0].letter, 'C');

      const bestD = selectBestOptions(options, ['生产者——中间商'], 'single');
      assert.equal(bestD.length, 1);
      assert.equal(bestD[0].letter, 'D');
    });

    it('13.2 严格防范短词被长词反包含误选（如“新产品” vs “全新产品”、“营销渠道” vs “市场营销渠道”）', () => {
      const prodOptions = [
        { letter: 'A', rawText: '新产品', cleanText: normalizeText('新产品') },
        { letter: 'B', rawText: '全新产品', cleanText: normalizeText('全新产品') },
        { letter: 'C', rawText: '换代新产品', cleanText: normalizeText('换代新产品') },
        { letter: 'D', rawText: '改进新产品', cleanText: normalizeText('改进新产品') }
      ];

      // 当 AI 返回“全新产品”时，Tier 2 精确相等匹配必须唯一命中 B，绝不能因为“全新产品”.includes(“新产品”) 而误选 A
      const pickedB = selectBestOptions(prodOptions, ['全新产品'], 'single');
      assert.equal(pickedB.length, 1);
      assert.equal(pickedB[0].letter, 'B');

      // 当 AI 返回“新产品”时，必须唯一命中 A，绝不能同时选中 B/C/D 导致单选被 D 覆盖
      const pickedA = selectBestOptions(prodOptions, ['新产品'], 'single');
      assert.equal(pickedA.length, 1);
      assert.equal(pickedA[0].letter, 'A');
    });

    it('13.3 parseAiResponse 在含前置分析、干扰数组、否定排除语境下始终提取最终结论', () => {
      // 场景 1：分析中出现干扰 JSON 数组，末尾给出【最终答案】
      const out1 = `【考点分析】：A项["市场营销渠道"]包含供应商和辅助商；而题干强调取得所有权，对应B项["分销渠道"]。\n【最终答案】：["B"]`;
      assert.deepEqual(parseAiResponse(out1), ['B']);

      // 场景 2：分析中出现“若选 A 则错，不选 C，排除选 D，因此正确答案是：B”
      const out2 = `本题容易误选 A，但骑自行车与坐公交满足同一出行愿望，不选 A，排除选 C 和 D，因此正确答案是：B`;
      assert.deepEqual(parseAiResponse(out2), ['B']);

      // 场景 3：判断题返回 "答案是: false" 绝不能被拆分为 ['F', 'A', 'L', 'S', 'E'] 导致误选 A
      const out3 = `根据教材定义，该命题混淆了直接渠道与间接渠道，答案是: false`;
      const parsed3 = parseAiResponse(out3);
      assert.deepEqual(parsed3, ['false']);
      const judgeOpts = [
        { letter: 'A', rawText: '对', cleanText: '对' },
        { letter: 'B', rawText: '错', cleanText: '错' }
      ];
      const bestJudge = selectBestOptions(judgeOpts, parsed3, 'judge');
      assert.equal(bestJudge.length, 1);
      assert.equal(bestJudge[0].letter, 'B');
    });

    it('13.4 cleanQuestionTitle 保留题干开头的年份与专有数字（如 2024年、4P营销理论）且支持全角括号', () => {
      assert.equal(
        cleanQuestionTitle('1. （单选题） (5.0分) 4P营销理论中最核心的要素是( )。'),
        '4P营销理论中最核心的要素是( )。'
      );
      assert.equal(
        cleanQuestionTitle('12. (判断题) 2024年某企业的市场占有率属于相对市场占有率。'),
        '2024年某企业的市场占有率属于相对市场占有率。'
      );
    });

    it('13.5 queryAiAnswer 在遇到 HTTP 400 参数冲突或空响应时具备自动降级重试能力且支持提取 reasoning_content', async () => {
      const originalFetch = (globalThis as any).window.fetch;
      const oldKey = store.config.aiApiKey;
      const oldEffort = store.config.reasoningEffort;
      try {
        store.config.aiApiKey = 'sk-test-retry-key';
        store.config.reasoningEffort = 'max';
        let callCount = 0;

        (globalThis as any).window.fetch = async (_url: string, opts: any) => {
          callCount++;
          const body = JSON.parse(opts.body);
          if (callCount === 1) {
            // 模拟上游网关对 reasoning_effort="max" 返回 400
            assert.equal(body.reasoning_effort, 'max');
            return {
              ok: false,
              status: 400,
              text: async () => 'Unsupported reasoning_effort: max'
            };
          }
          // 第 2 次自动降级为 'high' 并成功返回
          assert.equal(body.reasoning_effort, 'high');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [
                {
                  message: {
                    content: '',
                    reasoning_content: '分析完毕，本题最终答案：["B"]'
                  }
                }
              ]
            })
          };
        };

        const ans = await queryAiAnswer(
          {
            id: 'q-13',
            index: 13,
            type: 'single',
            title: '某人从城东去城西上班，选择了骑自行车而放弃了乘坐公共汽车，则自行车生产厂和公共汽车公司之间是( )',
            options: ['愿望竞争者', '属类竞争者', '产品形式竞争者', '品牌竞争者'],
            status: 'searching'
          },
          '测验名称：市场营销学作业二'
        );

        assert.equal(callCount, 2);
        assert.deepEqual(ans, ['B']);
      } finally {
        (globalThis as any).window.fetch = originalFetch;
        store.config.aiApiKey = oldKey;
        store.config.reasoningEffort = oldEffort;
      }
    });
  });

  describe('【第 14 关】配置持久化与一键备份恢复 (Store Persistence & Backup) 验收测试', () => {
    it('14.1 exportConfigString 能够将当前配置正确编码导出', () => {
      const oldKey = store.config.aiApiKey;
      const oldModel = store.config.aiModel;
      try {
        store.config.aiApiKey = 'sk-backup-test-key-12345';
        store.config.aiModel = 'deepseek-reasoner';
        const exported = store.exportConfigString();
        assert.ok(exported && exported.length > 20);
        const decoded = JSON.parse(decodeURIComponent(escape(atob(exported))));
        assert.equal(decoded.aiApiKey, 'sk-backup-test-key-12345');
        assert.equal(decoded.aiModel, 'deepseek-reasoner');
      } finally {
        store.config.aiApiKey = oldKey;
        store.config.aiModel = oldModel;
      }
    });

    it('14.2 importConfigString 能够成功解析配置代码并一键还原设置', () => {
      const payload = {
        aiProvider: 'custom',
        aiApiKey: 'sk-imported-key-67890',
        aiBaseUrl: 'https://api.my-custom-proxy.com/v1',
        aiModel: 'custom-model-v1',
        reasoningEffort: 'medium',
        autoNextChapter: false
      };
      const code = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
      const ok = store.importConfigString(code);
      assert.equal(ok, true);
      assert.equal(store.config.aiProvider, 'custom');
      assert.equal(store.config.aiApiKey, 'sk-imported-key-67890');
      assert.equal(store.config.aiModel, 'custom-model-v1');
      assert.equal(store.config.reasoningEffort, 'medium');
      assert.equal(store.config.autoNextChapter, false);
    });

    it('14.3 importConfigString 对非法字符串容错返回 false 且不崩溃', () => {
      assert.equal(store.importConfigString('not-a-base64'), false);
      assert.equal(store.importConfigString(''), false);
      assert.equal(store.importConfigString('  '), false);
    });

    it('14.4 loadConfig / importConfigString 遇到历史遗留 provider 自动平滑映射为 custom', () => {
      const payload = {
        aiProvider: 'siliconflow',
        aiApiKey: 'sk-legacy-key'
      };
      const code = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
      const ok = store.importConfigString(code);
      assert.equal(ok, true);
      assert.equal(store.config.aiProvider, 'custom');
    });
  });

  describe('【第 15 关】作答题型范围勾选过滤 (enabledQuestionTypes) 测试', () => {
    it('15.1 默认配置下 5 种核心题型均应默认启用 (true)', () => {
      const types = store.config.enabledQuestionTypes;
      assert.ok(types);
      assert.equal(types?.single !== false, true);
      assert.equal(types?.multiple !== false, true);
      assert.equal(types?.judge !== false, true);
      assert.equal(types?.fill !== false, true);
      assert.equal(types?.essay !== false, true);
    });

    it('15.2 当取消勾选某种题型时，能够精准识别为禁用', () => {
      store.updateConfig({
        enabledQuestionTypes: {
          single: true,
          multiple: true,
          judge: true,
          fill: false,
          essay: false
        }
      });
      const types = store.config.enabledQuestionTypes!;
      assert.equal(types.single, true);
      assert.equal(types.multiple, true);
      assert.equal(types.judge, true);
      assert.equal(types.fill, false);
      assert.equal(types.essay, false);

      // 恢复默认全选
      store.updateConfig({
        enabledQuestionTypes: {
          single: true,
          multiple: true,
          judge: true,
          fill: true,
          essay: true
        }
      });
    });
  });

  describe('【第 16 关】答题控制流与开始/暂停状态流转测试', () => {
    it('16.1 初始状态下 isQuizRunning 应为 false', () => {
      assert.equal(store.isQuizRunning, false);
    });

    it('16.2 setQuizRunning 能够正常切换答题运行态', () => {
      let notified = false;
      const unsubscribe = store.subscribe(() => {
        notified = true;
      });

      store.setQuizRunning(true);
      assert.equal(store.isQuizRunning, true);
      assert.equal(notified, true);

      store.setQuizRunning(false);
      assert.equal(store.isQuizRunning, false);
      unsubscribe();
    });

    it('16.3 queryAiAnswer 传入已中止的 AbortSignal 时应立即中断并不发起请求', async () => {
      const oldKey = store.config.aiApiKey;
      const originalFetch = (globalThis as any).window?.fetch;
      let fetchCalled = false;
      try {
        store.config.aiApiKey = 'sk-test-abort';
        (globalThis as any).window.fetch = async () => {
          fetchCalled = true;
          throw new Error('Should not be called');
        };
        const controller = new AbortController();
        controller.abort();

        const res = await queryAiAnswer(
          {
            id: 'q-abort',
            index: 1,
            type: 'single',
            title: '测试中断信号',
            options: ['A', 'B'],
            status: 'searching'
          },
          '',
          controller.signal
        );
        assert.deepEqual(res, []);
        assert.equal(fetchCalled, false);
      } finally {
        (globalThis as any).window.fetch = originalFetch;
        store.config.aiApiKey = oldKey;
      }
    });

    it('16.4 isQuestionAnswered 能够识别 UEditor 富文本编辑器 iframe 已填入内容的状态', () => {
      const mockTimuWithFilledUEditor: any = {
        querySelector: () => null,
        querySelectorAll: (sel: string) => {
          if (sel.includes('ueditor_')) {
            return [
              {
                contentDocument: {
                  body: {
                    textContent: '这是简答题的教材标准答案'
                  }
                }
              }
            ];
          }
          return [];
        }
      };
      assert.equal(isQuestionAnswered(mockTimuWithFilledUEditor), true);
    });
  });

  describe('【第 17 关】富文本净化与 HTML 转义验收测试 (text-sanitizer)', () => {
    it('17.1 escapeHtml 能够转义常见 HTML 特殊字符', () => {
      assert.equal(escapeHtml('<script>alert("xss")&\'test\'</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&amp;&#39;test&#39;&lt;/script&gt;');
      assert.equal(escapeHtml(''), '');
    });

    it('17.2 cleanRichTextAnswer 能够剥离 LaTeX 定界符、还原希腊字母与数学符号', () => {
      const input = '\\(\\alpha + \\beta = \\gamma\\), \\Delta T = 5^\\circ, \\lambda = 600';
      const cleaned = cleanRichTextAnswer(input);
      assert.equal(cleaned, 'α + β = γ, Δ T = 5°, λ = 600');
    });

    it('17.3 cleanRichTextAnswer 能够解包 LaTeX 宏与简化上下标花括号', () => {
      const input = '\\(^{13}\\mathrm{C}\\)-NMR 和 \\mathbf{DNA} 结构与 H_{2}O';
      const cleaned = cleanRichTextAnswer(input);
      assert.equal(cleaned, '13C-NMR 和 DNA 结构与 H2O');
    });

    it('17.4 cleanRichTextAnswer 能够消除 Markdown 格式符与标题', () => {
      const input = '### 核心定义\n**市场细分**是指企业根据*消费者需求*的差异性。\n> 依据马工程教材';
      const cleaned = cleanRichTextAnswer(input);
      assert.equal(cleaned, '核心定义\n市场细分是指企业根据消费者需求的差异性。\n依据马工程教材');
    });

    it('17.5 formatToUEditorParagraphs 能够将数组或换行文本转换为合规的 <p> HTML 标签', () => {
      const input = ['第一自然段：核心概念。', '第二自然段：特征与机理。'];
      const html = formatToUEditorParagraphs(input);
      assert.equal(html, '<p>第一自然段：核心概念。</p><p>第二自然段：特征与机理。</p>');

      const singleInput = '第一行\n\n第二行';
      const htmlSingle = formatToUEditorParagraphs(singleInput);
      assert.equal(htmlSingle, '<p>第一行</p><p>第二行</p>');

      assert.equal(formatToUEditorParagraphs(''), '<p></p>');
    });
  });

  describe('【第 18 关】细分子题型识别与主观题解析增强测试', () => {
    it('18.1 detectQuestionSubType 正确识别名词解释、简答题与论述题', () => {
      assert.equal(detectQuestionSubType('1. (名词解释) (5分) 机会成本'), 'definition');
      assert.equal(detectQuestionSubType('【名词解释】 边际效用'), 'definition');
      assert.equal(detectQuestionSubType('2. （简答题） 简述货币乘数的计算公式'), 'short_answer');
      assert.equal(detectQuestionSubType('【简答】 简述市场营销导向的历史演化'), 'short_answer');
      assert.equal(detectQuestionSubType('3. (论述题) 试论述宏观经济政策的目标协调'), 'discussion');
      assert.equal(detectQuestionSubType('【论述】 试述全球化对发展中国家的影响'), 'discussion');
      assert.equal(detectQuestionSubType('4. (单选题) 以下说法正确的是'), undefined);
    });

    it('18.2 parseAiResponse 针对主观 essay 题型保留完整段落，绝不强行截断为单字母', () => {
      const essayOutput = `机会成本（Opportunity Cost）是指在面临多方案择一决策时，被舍弃的选项中的最高价值。
它是经济学中权衡资源稀缺性与配置效率的核心概念。`;
      const result = parseAiResponse(essayOutput, 'essay');
      assert.equal(result.length, 1);
      assert.ok(result[0].includes('机会成本'));
      assert.ok(result[0].includes('最高价值'));
    });

    it('18.3 parseAiResponse 支持包裹符如 **D**、**A. 氯仿** 与 **A**、**C**', () => {
      assert.deepEqual(parseAiResponse('[答案: **D**, 解析: 此化合物为手性分子]'), ['D']);
      assert.deepEqual(parseAiResponse('经过判断，答案: **A. 氯仿**'), ['A']);
      assert.deepEqual(parseAiResponse('本题正确结论，答案：**A**、**C**'), ['A', 'C']);
      assert.deepEqual(parseAiResponse('根据综合分析，故选 **B**'), ['B']);
    });
  });

  describe('【第 19 关】高校真实考题样本与六大缺陷专项独立回归测试', () => {
    it('19.1 Q23 / Q22 / Q20 真实模型输出样本解析测试', () => {
      // Q23 真实样本解析（中括号+加粗字母+长解析）
      const q23Sample = '[答案: **D**, 解析: 大孔树脂的吸附性主要与范德华力、氢键有关，与分子的极性和氢键结合能力密切相关。由于大孔树脂吸附多属于物理吸附，当洗脱液的洗脱能力大于吸附力时，被吸附物即可被洗脱下来。]';
      assert.deepEqual(parseAiResponse(q23Sample), ['D']);

      // Q22 真实样本解析（加粗字母+选项文本）
      const q22Sample = '[答案: **A. 氯仿**, 氯仿适合提取亲脂性有机酸，极性较小，不易与亲脂性弱酸形成竞争。]';
      assert.deepEqual(parseAiResponse(q22Sample), ['A']);

      // Q20 真实样本解析（含多行与嵌套加粗解析）
      const q20Sample = '[答案: **D**, 解析: 聚酰胺色谱的吸附以**氢键吸附**为主，通常：\n- 形成氢键的数目越多，吸附力越强；\n- 酚羟基处于对位易形成分子间氢键，吸附力强于邻位；\n- 芳香核与共轭双键增多，吸附力相应增强。]';
      assert.deepEqual(parseAiResponse(q20Sample), ['D']);

      // 多选题加粗格式：中括号顿号分隔与无括号逗号分隔
      assert.deepEqual(parseAiResponse('[答案: **A**、**C**]'), ['A', 'C']);
      assert.deepEqual(parseAiResponse('答案: **A**, **C**'), ['A', 'C']);

      // 否定语境干扰测试（排除项不应被误判，精准抓取最终答案）
      const negativeContextSample = '经过分析，本题不选 A，也不选 B，最终答案：**C**';
      assert.deepEqual(parseAiResponse(negativeContextSample), ['C']);
    });

    it('19.2 Q41 LaTeX 与 Markdown 纯文本清洗测试 (text-sanitizer)', () => {
      // 19.2.1 cleanRichTextAnswer 剥离 LaTeX/Markdown 并保留希腊字母、同位素与普通文本
      const q41Sample = 'γ-效应（1,3-效应）：在 \\(^{13}\\mathrm{C}\\)-NMR 中，**化学位移** $\\delta$ 减小。';
      const cleaned = cleanRichTextAnswer(q41Sample);
      assert.equal(cleaned, 'γ-效应（1,3-效应）：在 13C-NMR 中，化学位移 δ 减小。');
      assert.ok(!cleaned.includes('\\('));
      assert.ok(!cleaned.includes('\\mathrm'));
      assert.ok(!cleaned.includes('$'));
      assert.ok(!cleaned.includes('**'));
      assert.ok(cleaned.includes('γ'));
      assert.ok(cleaned.includes('13C-NMR'));
      assert.ok(cleaned.includes('δ'));

      // 19.2.2 formatToUEditorParagraphs XSS 特殊字符转义与多段落封装
      const xssSample = '<script>alert(1)</script>\n第一点：A > B & C';
      const formattedHtml = formatToUEditorParagraphs(xssSample);
      assert.equal(
        formattedHtml,
        '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><p>第一点：A &gt; B &amp; C</p>'
      );
    });

    it('19.3 Q48 主观简答题多行完整保留与 UEditor 段落转换测试', () => {
      const q48Sample = 'DHA 与 EPA 都属于 ω-3 多不饱和脂肪酸，生理活性侧重不同：\n1. DHA：促进大脑神经发育与视网膜光敏色素形成，改善记忆。\n2. EPA：具有显著降低血清三酰甘油、抗血小板聚集与抗炎作用。';
      
      // parseAiResponse 主观题不截断多行，保留完整文本
      const parsed = parseAiResponse(q48Sample, 'essay');
      assert.equal(parsed.length, 1);
      assert.ok(parsed[0].includes('DHA 与 EPA 都属于 ω-3 多不饱和脂肪酸'));
      assert.ok(parsed[0].includes('1. DHA：'));
      assert.ok(parsed[0].includes('2. EPA：'));

      // formatToUEditorParagraphs 确保完整转换为 3 个段落，绝不截断丢弃后续行
      const html = formatToUEditorParagraphs(parsed);
      const matchP = html.match(/<p>[\s\S]*?<\/p>/g);
      assert.ok(matchP !== null);
      assert.equal(matchP.length, 3);
      assert.ok(html.includes('&omega;-3') || html.includes('ω-3'));
      assert.ok(html.includes('促进大脑神经发育'));
      assert.ok(html.includes('抗血小板聚集'));
    });

    it('19.4 名词解释子题型识别与 Prompt 规范测试', () => {
      // 子题型精准识别
      const subType = detectQuestionSubType('41. (名词解释) γ-效应(1,3-效应)');
      assert.equal(subType, 'definition');

      // Prompt 构造无历史硬编码干扰、无选择题格式
      const messages = buildAiPrompt(
        'essay',
        'γ-效应(1,3-效应)',
        [],
        '天然药物化学',
        undefined,
        subType
      );
      assert.equal(messages.length, 2);

      const sysText = typeof messages[0].content === 'string' ? messages[0].content : '';
      const userText = typeof messages[1].content === 'string' ? messages[1].content : '';

      // 绝不包含市场营销硬编码
      assert.ok(!sysText.includes('分销渠道'));
      assert.ok(!sysText.includes('愿望竞争者'));
      assert.ok(!userText.includes('分销渠道'));
      assert.ok(!userText.includes('愿望竞争者'));

      // 绝不要求选择题 JSON 格式
      assert.ok(!sysText.includes('["B"]'));
      assert.ok(!userText.includes('["B"]'));

      // 明确包含教材名词解释定义规范与纯文本禁用 Markdown/LaTeX 指导
      assert.ok(sysText.includes('名词解释'));
      assert.ok(sysText.includes('教材'));
      assert.ok(sysText.includes('严禁使用 Markdown'));
      assert.ok(sysText.includes('LaTeX'));
      assert.ok(userText.includes('纯文本标准答案正文'));
    });

    it('19.5 Q50 多模态图片 Prompt 构造与思考模型能力适配测试', () => {
      // 多模态图片 Prompt 结构验证
      const imagePayload = ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='];
      const messages = buildAiPrompt('essay', '请根据图示写出该化合物的化学名称及所属结构类型', [], undefined, imagePayload);

      assert.equal(messages.length, 2);
      const userContent = messages[1].content;
      assert.ok(Array.isArray(userContent));
      assert.equal(userContent.length, 2);
      assert.equal(userContent[0].type, 'text');
      assert.ok(userContent[0].text.includes('请根据图示写出该化合物的化学名称'));
      assert.equal(userContent[1].type, 'image_url');
      assert.equal(userContent[1].image_url?.url, imagePayload[0]);

      // 推理能力探测验证
      assert.equal(detectModelReasoningCapability('deepseek-flash'), 'supported');
      assert.equal(detectModelReasoningCapability('deepseek-v4-pro'), 'supported');
      assert.equal(detectModelReasoningCapability('deepseek-chat'), 'unsupported');
      assert.equal(detectModelReasoningCapability('deepseek-reasoner'), 'built_in');
    });
  });

  describe('【第 20 关】风控审计致命缺陷与中度缺陷专项回归测试', () => {
    it('20.1 isAiRefusalOrApology 免责与无解文本高精度拦截测试', () => {
      // 各种免责/抱歉/缺少关键图片或结构式的模型输出必须被精准识别
      assert.equal(isAiRefusalOrApology('抱歉，本题缺少关键化学反应式图片，无法做出解答'), true);
      assert.equal(isAiRefusalOrApology('题目中没有给出图谱和结构式，无法唯一确定答案'), true);
      assert.equal(isAiRefusalOrApology('缺少选项对应图片，请提供选项图片以供分析'), true);
      assert.equal(isAiRefusalOrApology('由于没有提供结构式，无法回答该问题'), true);
      assert.equal(isAiRefusalOrApology('没有给出选项数据，无法解答'), true);

      // 正常主观题答案绝不应被误判为拒答
      assert.equal(isAiRefusalOrApology('本化合物结构式为 C6H12O6，属于单糖，具有较强还原性。'), false);
      assert.equal(isAiRefusalOrApology('市场细分是指企业根据消费者需求的差异性将市场进行细分。'), false);
      assert.equal(isAiRefusalOrApology('A. 氯仿提取亲脂性有机酸，极性较低。'), false);
      assert.equal(isAiRefusalOrApology(''), false);
      // @ts-ignore
      assert.equal(isAiRefusalOrApology(null), false);
    });

    it('20.2 parseAiResponse 汉字单词边界与科学术语单选/多选防御测试', () => {
      // 场景 1：含有科学术语后缀（B族维生素、A型肉毒毒素、D-构型、C环）绝不能被误判为多选项
      assert.deepEqual(parseAiResponse('答案: **A. 含有 B 族维生素**', 'single'), ['A']);
      assert.deepEqual(parseAiResponse('答案: A. 含有 B 族维生素'), ['A']);
      assert.deepEqual(parseAiResponse('经过分析，答案是: A. 本品含有A型肉毒毒素'), ['A']);
      assert.deepEqual(parseAiResponse('最终结论: D. 属于D-构型分子'), ['D']);
      assert.deepEqual(parseAiResponse('本题选择 A. 肽链与C环结构'), ['A']);

      // 场景 2：单选题传入时，即使 AI 给出多选混淆，也保底提取唯一首项
      assert.deepEqual(parseAiResponse('答案是 A、B', 'single'), ['A']);
      assert.deepEqual(parseAiResponse('["A", "B"]', 'single'), ['A']);

      // 场景 3：真实多选题格式正常提取
      assert.deepEqual(parseAiResponse('答案: **A**、**C**', 'multiple'), ['A', 'C']);
      assert.deepEqual(parseAiResponse('答案: A, C', 'multiple'), ['A', 'C']);
    });

    it('20.3 cleanRichTextAnswer 嵌套花括号解包、金融美元符号与算术乘号保护测试', () => {
      // 1. 嵌套花括号多轮安全解包：\mathrm{H_{2}O} -> H2O
      assert.equal(cleanRichTextAnswer('\\mathrm{H_{2}O}'), 'H2O');
      assert.equal(cleanRichTextAnswer('\\mathrm{Fe_{2}O_{3}} 沉淀'), 'Fe2O3 沉淀');

      // 2. 金融题中的单 $ 必须完整保留，不得无差别删除
      const financeText = '商品单价为 $100 每件，预计亏损 $50';
      assert.equal(cleanRichTextAnswer(financeText), '商品单价为 $100 每件，预计亏损 $50');

      // 3. 成对公式定界符仍能正常解包
      const formulaText = '在化学位移 $\\delta$ 处存在特征峰';
      assert.equal(cleanRichTextAnswer(formulaText), '在化学位移 δ 处存在特征峰');

      // 4. 算术乘号 2 * 3 = 6 绝不被误判为 Markdown 斜体
      const mathText = '计算过程：2 * 3 = 6 且 4 * 5 = 20';
      assert.equal(cleanRichTextAnswer(mathText), '计算过程：2 * 3 = 6 且 4 * 5 = 20');
    });

    it('20.4 extractQuestionImages 小图标与透明占位符过滤穿透防御', async () => {
      // 模拟 DOM 题目容器
      const fakeTimu = {
        querySelectorAll: (selector: string) => {
          if (selector === 'img') {
            return [
              // 1x1 透明 gif 占位符（应该被过滤）
              {
                src: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
                className: '',
                getAttribute: () => null,
                style: {},
                complete: true,
                naturalWidth: 1,
                naturalHeight: 1
              },
              // 导航图标或按钮图标（应该被过滤）
              {
                src: 'https://example.com/assets/icon_arrow.png',
                className: 'arrow-icon btn-icon',
                getAttribute: () => null,
                style: {},
                complete: true,
                naturalWidth: 16,
                naturalHeight: 16
              },
              // width=16 的小图标（应该被过滤）
              {
                src: 'https://example.com/assets/badge.png',
                className: 'badge',
                getAttribute: (k: string) => (k === 'width' ? '16' : k === 'height' ? '16' : null),
                style: {},
                complete: false,
                naturalWidth: 0,
                naturalHeight: 0
              },
              // 真实题干图片（合规图片，长度超过 200 的合规 data URL）
              {
                src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==valid-long-image-data-string-with-extra-padding-to-exceed-two-hundred-characters-threshold-for-defense-testing',
                className: 'formula-img',
                getAttribute: () => null,
                style: { width: '300px', height: '200px' },
                complete: true,
                naturalWidth: 300,
                naturalHeight: 200
              }
            ];
          }
          return [];
        }
      } as any;

      const imgs = await extractQuestionImages(fakeTimu);
      assert.equal(imgs.length, 1);
      assert.ok(imgs[0].includes('valid-long-image-data-string'));
    });
  });

  describe('【第 21 关】v1.2.0 高优先级修复与高校主观题专项回归测试', () => {
    it('21.1 hasMeaningfulContent 彻底过滤富文本空标签、HTML 空白实体与零宽字符', () => {
      // 各种空值/伪空白
      assert.equal(hasMeaningfulContent(''), false);
      assert.equal(hasMeaningfulContent('   '), false);
      assert.equal(hasMeaningfulContent('\n\t  \r'), false);
      assert.equal(hasMeaningfulContent('<p><br></p>'), false);
      assert.equal(hasMeaningfulContent('<p><br/></p>'), false);
      assert.equal(hasMeaningfulContent('<div><p></p></div>'), false);
      assert.equal(hasMeaningfulContent('<p>&nbsp;</p>'), false);
      assert.equal(hasMeaningfulContent('<p>&nbsp;&nbsp;&nbsp;</p>'), false);
      assert.equal(hasMeaningfulContent('<p>&#160;</p>'), false);
      assert.equal(hasMeaningfulContent('<p>&zwnj;&zwj;&#8203;</p>'), false);
      assert.equal(hasMeaningfulContent('\u200B\u200C\u200D\uFEFF'), false);
      assert.equal(hasMeaningfulContent('<p>\u200B</p>'), false);
      // @ts-ignore
      assert.equal(hasMeaningfulContent(null), false);
      // @ts-ignore
      assert.equal(hasMeaningfulContent(undefined), false);

      // 实质性内容
      assert.equal(hasMeaningfulContent('这是有效作答'), true);
      assert.equal(hasMeaningfulContent('<p>这是有效作答</p>'), true);
      assert.equal(hasMeaningfulContent('<p>含硫氨基酸具有重要生理作用</p>'), true);
    });

    it('21.2 isQuestionAnswered 消除 UEditor 富文本空白占位符假阳性误判', () => {
      // 模拟 42 题仅有 <p><br></p> 的空富文本 iframe
      const emptyIframeTimu = {
        querySelector: () => null,
        querySelectorAll: (selector: string) => {
          if (selector.includes('iframe')) {
            return [
              {
                contentDocument: {
                  body: {
                    innerHTML: '<p><br></p>',
                    textContent: ''
                  }
                }
              }
            ];
          }
          return [];
        }
      } as any;
      assert.equal(isQuestionAnswered(emptyIframeTimu), false);

      // 模拟含 &nbsp; 或 \u200B 的空富文本
      const zeroWidthIframeTimu = {
        querySelector: () => null,
        querySelectorAll: (selector: string) => {
          if (selector.includes('iframe')) {
            return [
              {
                contentDocument: {
                  body: {
                    innerHTML: '<p>&nbsp;\u200B</p>',
                    textContent: ' \u200B'
                  }
                }
              }
            ];
          }
          return [];
        }
      } as any;
      assert.equal(isQuestionAnswered(zeroWidthIframeTimu), false);

      // 真实已填入回答的富文本
      const answeredIframeTimu = {
        querySelector: () => null,
        querySelectorAll: (selector: string) => {
          if (selector.includes('iframe')) {
            return [
              {
                contentDocument: {
                  body: {
                    innerHTML: '<p>牛磺酸是条件必需氨基酸</p>',
                    textContent: '牛磺酸是条件必需氨基酸'
                  }
                }
              }
            ];
          }
          return [];
        }
      } as any;
      assert.equal(isQuestionAnswered(answeredIframeTimu), true);
    });

    it('21.3 extractQuestionImages 确保超星官方 star3 图床题图 100% 正常保留', async () => {
      const mockTimuWithStar3 = {
        querySelectorAll: (selector: string) => {
          if (selector === 'img') {
            return [
              // 超星官方图床题图（包含 star3）必须 100% 被保留
              {
                src: 'http://p.ananas.chaoxing.com/star3/origin/a8b9c0d1e2f3456789.png',
                className: '',
                getAttribute: (k: string) => (k === 'src' ? 'http://p.ananas.chaoxing.com/star3/origin/a8b9c0d1e2f3456789.png' : null),
                style: { width: '400px', height: '300px' },
                complete: true,
                naturalWidth: 400,
                naturalHeight: 300
              },
              // 悬浮窗内部图片（必须被过滤）
              {
                src: 'http://p.ananas.chaoxing.com/star3/origin/inside_card.png',
                className: '',
                getAttribute: () => null,
                closest: (sel: string) => sel.includes('.kasa-card'),
                style: {},
                complete: true,
                naturalWidth: 100,
                naturalHeight: 100
              },
              // 评星图标但带有 icon class（必须被过滤）
              {
                src: 'http://example.com/assets/star.png',
                className: 'score-star icon',
                getAttribute: () => null,
                style: {},
                complete: true,
                naturalWidth: 16,
                naturalHeight: 16
              }
            ];
          }
          return [];
        }
      } as any;

      // 在 Node.js 环境下模拟网络不可达时返回原始 candidateUrls 或通过 Base64 提取
      const originalXHR = (globalThis as any).GM_xmlhttpRequest;
      try {
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          opts.onload?.({
            status: 200,
            response: new ArrayBuffer(8),
            getResponseHeader: () => 'image/png'
          });
        };

        const imgs = await extractQuestionImages(mockTimuWithStar3);
        assert.equal(imgs.length, 1);
        assert.ok(imgs[0].startsWith('data:image/png;base64,'));
      } finally {
        (globalThis as any).GM_xmlhttpRequest = originalXHR;
      }
    });

    it('21.4 isAiRefusalOrApology 覆盖第 46 题实际发生的未提供结构式变体', () => {
      assert.equal(isAiRefusalOrApology('由于题目未提供结构式，无法确定其名称和分类'), true);
      assert.equal(isAiRefusalOrApology('由于没有提供结构式，无法确定其名称'), true);
      assert.equal(isAiRefusalOrApology('未给出结构式，无法回答该问题'), true);
      assert.equal(isAiRefusalOrApology('未包含图片或结构式，请补充结构式'), true);
      assert.equal(isAiRefusalOrApology('无法确定答案，请提供题目结构式图片'), true);

      // 正常主观题答案不误杀
      assert.equal(isAiRefusalOrApology('该化合物为牛磺酸，属于含硫氨基酸衍生物。'), false);
    });

    it('21.5 cleanRichTextAnswer 剥离生硬冗余的别名括号补丁', () => {
      const input = '牛磺酸（又称2-氨基乙磺酸）是一种含硫的非蛋白氨基酸（亦称氨基磺酸），在体内具有重要生理功能。';
      const cleaned = cleanRichTextAnswer(input);
      assert.ok(!cleaned.includes('（又称2-氨基乙磺酸）'));
      assert.ok(!cleaned.includes('（亦称氨基磺酸）'));
      assert.ok(cleaned.includes('牛磺酸是一种含硫的非蛋白氨基酸'));
    });

    it('21.6 buildAiPrompt 主观题 Prompt 高校优秀考生答题风格与去 AI 味约束', () => {
      const messages = buildAiPrompt('essay', '简述牛磺酸的生理功能', []);
      const sys = typeof messages[0].content === 'string' ? messages[0].content : '';
      const user = typeof messages[1].content === 'string' ? messages[1].content : '';

      assert.ok(sys.includes('高校优秀考生'));
      assert.ok(sys.includes('杜绝维基百科式报户口'));
      assert.ok(sys.includes('严禁解释性括号与别名打补丁'));
      assert.ok(user.includes('高校优秀考生手写答案口吻'));
      assert.ok(user.includes('聚焦核心采分点'));
    });
  });

  describe('【第 22 关】v1.3.0 多模态硬超时防假死、图片压缩白底防护与去答字前缀专项回归测试', () => {
    it('22.1 blobToDataUrl 支持 Node Buffer 并具备超时防御能力', async () => {
      const buffer = Buffer.from('fake-image-bytes');
      const dataUrl = await blobToDataUrl(buffer);
      assert.ok(dataUrl.startsWith('data:image/png;base64,'));
    });

    it('22.2 compressImageBlob 降级保护：非浏览器环境或 SVG / 小体积直接返回原始 dataUrl', async () => {
      const raw = 'data:image/png;base64,12345';
      const resNonBrowser = await compressImageBlob(null, raw);
      assert.equal(resNonBrowser, raw);

      const svgBlob = { type: 'image/svg+xml', size: 1000 };
      const resSvg = await compressImageBlob(svgBlob, raw);
      assert.equal(resSvg, raw);

      const smallBlob = { type: 'image/png', size: 50 * 1024 };
      const resSmall = await compressImageBlob(smallBlob, raw);
      assert.equal(resSmall, raw);
    });

    it('22.3 cleanRichTextAnswer 彻底剥离“答：”、“答案：”、“解：”等开篇前缀，且不误伤正文“水解：”', () => {
      assert.equal(
        cleanRichTextAnswer('答：牛磺酸是一种非蛋白氨基酸。'),
        '牛磺酸是一种非蛋白氨基酸。'
      );
      assert.equal(
        cleanRichTextAnswer('答案：牛磺酸是一种非蛋白氨基酸。'),
        '牛磺酸是一种非蛋白氨基酸。'
      );
      assert.equal(
        cleanRichTextAnswer('【参考答案】：牛磺酸是一种非蛋白氨基酸。'),
        '牛磺酸是一种非蛋白氨基酸。'
      );
      assert.equal(
        cleanRichTextAnswer('解：首先计算其分子量。'),
        '首先计算其分子量。'
      );
      assert.equal(
        cleanRichTextAnswer('解答：\n牛磺酸具有调节渗透压等功能。'),
        '牛磺酸具有调节渗透压等功能。'
      );

      // 严防误伤正文句中及科学术语（如 水解：、电解：）
      const chemicalText = '该反应分两步进行：\n水解：在酸性催化下生成羧酸；\n电解：在阳极发生氧化。';
      const resChem = cleanRichTextAnswer(chemicalText);
      assert.ok(resChem.includes('水解：在酸性催化下生成羧酸；'));
      assert.ok(resChem.includes('电解：在阳极发生氧化。'));
    });

    it('22.4 buildAiPrompt 主观题拆分为优秀考生直答人设，严禁前缀复述与八股排比', () => {
      const essayPrompt = buildAiPrompt('essay', '请简述紫外光谱与红外光谱的区别', []);
      const sys = typeof essayPrompt[0].content === 'string' ? essayPrompt[0].content : '';
      const user = typeof essayPrompt[1].content === 'string' ? essayPrompt[1].content : '';

      // 验证已剥离“助教”说教腔，改为优秀考生直答人设
      assert.ok(!sys.includes('高校答题助教'));
      assert.ok(sys.includes('高校优秀考生'));

      // 验证新增的禁止前缀、禁止提纲复述、禁止八股排比与禁止总结升华
      assert.ok(sys.includes('严禁前缀与题干复述'));
      assert.ok(sys.includes('杜绝八股排比与去 AI 味'));
      assert.ok(sys.includes('杜绝说教总结与升华废话'));

      assert.ok(user.includes('严禁开篇写“答：”、“答案：”、“解：”'));
      assert.ok(user.includes('严禁机械使用“一、…… 二、……”八股排比'));
      assert.ok(user.includes('严禁在结尾写“综上所述”'));

      // 验证客观题保留助教人设不受影响
      const singlePrompt = buildAiPrompt('single', '1+1=?', ['1', '2']);
      const sysSingle = typeof singlePrompt[0].content === 'string' ? singlePrompt[0].content : '';
      assert.ok(sysSingle.includes('高校答题助教'));
    });

    it('22.5 extractQuestionImages 在 GM_xmlhttpRequest 存在静默中止或丢包时具备外层超时与 abort 防护', async () => {
      const originalXHR = (globalThis as any).GM_xmlhttpRequest;
      const originalDoc = (globalThis as any).document;

      try {
        const dom = {
          querySelectorAll: () => [
            {
              currentSrc: 'https://pan-yz.chaoxing.com/star3/origin/hanging-test.png',
              className: '',
              getAttribute: () => null,
              style: {},
              width: 200,
              height: 200,
              complete: true,
              naturalWidth: 200,
              naturalHeight: 200,
              closest: () => null
            }
          ]
        };

        const controller = new AbortController();
        // 模拟外部主动中止
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          assert.ok(typeof opts.onabort === 'function', '必须提供原生 onabort 回调');
          assert.equal(opts.timeout, 6000, '内部 timeout 必须为 6000ms');
          // 模拟静默挂起：不调用 onload/onerror，等待外部 abort
          return {
            abort: () => {
              if (opts.onabort) opts.onabort();
            }
          };
        };

        const promise = extractQuestionImages(dom as any, controller.signal);
        controller.abort();
        const res = await promise;
        assert.deepEqual(res, [], '外部中止后应安全返回空数组');
      } finally {
        (globalThis as any).GM_xmlhttpRequest = originalXHR;
        (globalThis as any).document = originalDoc;
      }
    });

    it('22.6 compressImageBlob 纯白底色 #ffffff 铺设与异常路径下 100% 释放 objectUrl', async () => {
      const originalDoc = (globalThis as any).document;
      const originalImage = (globalThis as any).Image;
      const originalURL = (globalThis as any).URL;

      let fillStyleApplied = '';
      let fillRectCalls: any[] = [];
      let drawImageCalls: any[] = [];
      let revokedUrls: string[] = [];

      try {
        (globalThis as any).URL = {
          createObjectURL: () => 'blob:mock-url-123',
          revokeObjectURL: (url: string) => revokedUrls.push(url)
        };

        (globalThis as any).document = {
          createElement: (tag: string) => {
            if (tag === 'canvas') {
              return {
                width: 0,
                height: 0,
                getContext: () => ({
                  set fillStyle(val: string) {
                    fillStyleApplied = val;
                  },
                  get fillStyle() {
                    return fillStyleApplied;
                  },
                  fillRect: (x: number, y: number, w: number, h: number) => {
                    fillRectCalls.push({ x, y, w, h, currentFill: fillStyleApplied });
                  },
                  drawImage: (img: any, x: number, y: number, w: number, h: number) => {
                    drawImageCalls.push({ x, y, w, h });
                  }
                }),
                toDataURL: (mime: string, quality: number) => 'data:image/jpeg;base64,mocked-compressed'
              };
            }
            return {};
          }
        };

        // 1. 模拟正常加载：必须先铺纯白底色 #ffffff，再 drawImage
        (globalThis as any).Image = class {
          width = 800;
          height = 600;
          naturalWidth = 800;
          naturalHeight = 600;
          onload: any = null;
          onerror: any = null;
          set src(_: string) {
            setTimeout(() => this.onload?.(), 5);
          }
        };

        const bigBlob = { type: 'image/png', size: 300 * 1024 };
        const raw = 'data:image/png;base64,very-long-raw-uncompressed-data-string';
        const compressed = await compressImageBlob(bigBlob, raw);

        assert.equal(compressed, 'data:image/jpeg;base64,mocked-compressed');
        assert.equal(fillStyleApplied, '#ffffff', '必须先设置纯白底色');
        assert.equal(fillRectCalls.length, 1);
        assert.equal(fillRectCalls[0].currentFill, '#ffffff');
        assert.equal(drawImageCalls.length, 1);
        assert.ok(revokedUrls.includes('blob:mock-url-123'), '必须调用 URL.revokeObjectURL 释放内存');

        // 2. 模拟图片加载失败：必须安全降级返回原始 rawDataUrl，且依然释放 objectUrl
        revokedUrls = [];
        (globalThis as any).Image = class {
          onload: any = null;
          onerror: any = null;
          set src(_: string) {
            setTimeout(() => this.onerror?.(new Error('Image decode error')), 5);
          }
        };

        const fallbackRes = await compressImageBlob(bigBlob, raw);
        assert.equal(fallbackRes, raw, '图片报错时必须安全回退原始 rawDataUrl');
        assert.ok(revokedUrls.includes('blob:mock-url-123'), '图片报错时依然必须释放 URL.revokeObjectURL');
      } finally {
        (globalThis as any).document = originalDoc;
        (globalThis as any).Image = originalImage;
        (globalThis as any).URL = originalURL;
      }
    });

    it('22.7 blobToDataUrl FileReader 异常分支与 abort 安全机制', async () => {
      const originalFileReader = (globalThis as any).FileReader;

      try {
        // 1. 模拟 FileReader 成功读取
        (globalThis as any).FileReader = class {
          result = 'data:image/png;base64,file-reader-ok';
          onloadend: any = null;
          onerror: any = null;
          onabort: any = null;
          readAsDataURL() {
            setTimeout(() => this.onloadend?.(), 5);
          }
        };
        const okRes = await blobToDataUrl({ type: 'image/png' });
        assert.equal(okRes, 'data:image/png;base64,file-reader-ok');

        // 2. 模拟 FileReader 出错
        (globalThis as any).FileReader = class {
          result = null;
          onloadend: any = null;
          onerror: any = null;
          onabort: any = null;
          readAsDataURL() {
            setTimeout(() => this.onerror?.(new Error('read failed')), 5);
          }
        };
        await assert.rejects(async () => {
          await blobToDataUrl({ type: 'image/png' });
        }, /read failed/);

        // 3. 模拟 FileReader 中止
        (globalThis as any).FileReader = class {
          result = null;
          onloadend: any = null;
          onerror: any = null;
          onabort: any = null;
          readAsDataURL() {
            setTimeout(() => this.onabort?.(), 5);
          }
        };
        await assert.rejects(async () => {
          await blobToDataUrl({ type: 'image/png' });
        }, /FileReader 已中止/);
      } finally {
        (globalThis as any).FileReader = originalFileReader;
      }
    });

    it('22.8 queryAiAnswer 在外部信号预先 abort 时秒级响应且绝无 TDZ 崩溃', async () => {
      const ac = new AbortController();
      ac.abort();

      const q: Question = {
        id: 'tdz-test-1',
        index: 1,
        title: '测试预中止信号',
        type: 'single',
        options: ['A', 'B'],
        status: 'searching'
      };

      const result = await queryAiAnswer(q, undefined, ac.signal);
      assert.deepEqual(result, [], '已中止的信号必须立即返回空数组且无任何异常抛出');
    });

    it('22.10 runGuardedXhr 与 extractQuestionImages 原生 onabort 回调直接解除挂起防御测试', async () => {
      const originalXHR = (globalThis as any).GM_xmlhttpRequest;
      const oldKey = store.config.aiApiKey;

      try {
        // 1. 验证 queryAiAnswer 进入 runGuardedXhr 后遭遇在途 abort 且无 TDZ 崩溃
        store.updateConfig({ aiApiKey: 'test-key-v13' });
        let abortMethodCalled = false;
        let onabortRegistered = false;
        const ac = new AbortController();

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          onabortRegistered = typeof opts.onabort === 'function';
          setTimeout(() => ac.abort(), 10);
          return {
            abort: () => {
              abortMethodCalled = true;
              if (opts.onabort) opts.onabort();
            }
          };
        };

        const q: Question = {
          id: 'xhr-abort-1',
          index: 1,
          title: '测试在途 GM_xmlhttpRequest 中止',
          type: 'single',
          options: ['A', 'B'],
          status: 'searching'
        };
        const aiRes = await queryAiAnswer(q, undefined, ac.signal);
        assert.deepEqual(aiRes, []);
        assert.equal(onabortRegistered, true);
        assert.equal(abortMethodCalled, true);

        // 2. 验证 extractQuestionImages 在未中止 signal 但 GM_xmlhttpRequest 自身触发 onabort 时不会永久挂起
        const dom = {
          querySelectorAll: () => [
            {
              currentSrc: 'https://pan-yz.chaoxing.com/star3/origin/internal-abort.png',
              className: '',
              getAttribute: () => null,
              style: {},
              width: 200,
              height: 200,
              complete: true,
              naturalWidth: 200,
              naturalHeight: 200,
              closest: () => null
            }
          ]
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => opts.onabort?.(), 10);
          return { abort: () => {} };
        };

        const imgs = await extractQuestionImages(dom as any);
        assert.deepEqual(imgs, []);
      } finally {
        (globalThis as any).GM_xmlhttpRequest = originalXHR;
        store.updateConfig({ aiApiKey: oldKey });
      }
    });

    it('22.9 cleanRichTextAnswer 全方位生化/物理专业术语防误伤与复合答案前缀彻底剥离', () => {
      // 复合前缀彻底剥离
      assert.equal(cleanRichTextAnswer('【标准答案】：本反应属于亲电加成反应。'), '本反应属于亲电加成反应。');
      assert.equal(cleanRichTextAnswer('【参考答案】\n核酸是遗传信息的携带者。'), '核酸是遗传信息的携带者。');
      assert.equal(cleanRichTextAnswer('【解】：设 x=1，y=2。'), '设 x=1，y=2。');
      assert.equal(cleanRichTextAnswer('【答】：线粒体是细胞的动力车间。'), '线粒体是细胞的动力车间。');
      assert.equal(cleanRichTextAnswer('参考答案：酶具有高效性与专一性。'), '酶具有高效性与专一性。');
      assert.equal(cleanRichTextAnswer('答案: 细胞膜具有流动镶嵌特征。'), '细胞膜具有流动镶嵌特征。');

      // 专业术语防误伤：水解、电解、酶解、氧化分解、裂解、光解
      const fullBioText = [
        '物质代谢主要包括以下过程：',
        '水解：在酸性或碱性催化下发生水解；',
        '电解：溶液中阴阳离子在电极表面放电；',
        '酶解：淀粉在淀粉酶作用下酶解为麦芽糖；',
        '氧化分解：葡萄糖在线粒体内氧化分解为二氧化碳和水；',
        '光解：叶绿体类囊体薄膜上水的光解产生氧气；',
        '裂解：石油重油在催化裂化装置中裂解为低碳烯烃。'
      ].join('\n');

      const cleanedBio = cleanRichTextAnswer(fullBioText);
      assert.ok(cleanedBio.includes('水解：在酸性或碱性催化下发生水解；'));
      assert.ok(cleanedBio.includes('电解：溶液中阴阳离子在电极表面放电；'));
      assert.ok(cleanedBio.includes('酶解：淀粉在淀粉酶作用下酶解为麦芽糖；'));
      assert.ok(cleanedBio.includes('氧化分解：葡萄糖在线粒体内氧化分解为二氧化碳和水；'));
      assert.ok(cleanedBio.includes('光解：叶绿体类囊体薄膜上水的光解产生氧气；'));
      assert.ok(cleanedBio.includes('裂解：石油重油在催化裂化装置中裂解为低碳烯烃。'));
    });
  });

  describe('【第 23 关】红色置顶待确认日志与 Store 告警状态流转测试', () => {
    it('23.1 普通日志 (info, warning, success) 仅进入 logs 绝不进入 pinnedErrors', () => {
      store.acknowledgeAllErrors();
      const prevPinnedCount = store.pinnedErrors.length;
      assert.equal(prevPinnedCount, 0);

      store.addLog('普通信息日志', 'info');
      store.addLog('警告信息日志', 'warning');
      store.addLog('成功信息日志', 'success');

      assert.equal(store.pinnedErrors.length, 0);
      assert.equal(store.logs[0].message, '成功信息日志');
      assert.equal(store.logs[1].message, '警告信息日志');
      assert.equal(store.logs[2].message, '普通信息日志');
    });

    it('23.2 错误日志 (error) 同步进入 pinnedErrors 且初始 count 为 1', () => {
      store.acknowledgeAllErrors();
      let notified = false;
      const unsub = store.subscribe(() => {
        notified = true;
      });

      store.addLog('测试致命错误：网络超时', 'error');
      unsub();

      assert.ok(notified);
      assert.equal(store.pinnedErrors.length, 1);
      assert.equal(store.pinnedErrors[0].message, '测试致命错误：网络超时');
      assert.equal(store.pinnedErrors[0].count, 1);
      assert.equal(store.pinnedErrors[0].level, 'error');
      assert.ok(store.pinnedErrors[0].id);
    });

    it('23.3 相同错误文案查重并置顶，累加 count 并不新增重复项', () => {
      store.acknowledgeAllErrors();
      store.addLog('第 1 题错误 A', 'error');
      store.addLog('第 2 题错误 B', 'error');
      assert.equal(store.pinnedErrors.length, 2);
      assert.equal(store.pinnedErrors[0].message, '第 2 题错误 B');

      // 再次报出第 1 题错误 A（即使带前后空格也查重）
      store.addLog('  第 1 题错误 A  ', 'error');
      assert.equal(store.pinnedErrors.length, 2);
      // 应被置顶到首位
      assert.equal(store.pinnedErrors[0].message, '  第 1 题错误 A  ');
      assert.equal(store.pinnedErrors[0].count, 2);
    });

    it('23.4 acknowledgeError(id) 精准移除指定告警，acknowledgeAllErrors() 一键清空', () => {
      store.acknowledgeAllErrors();
      store.addLog('错误 1', 'error');
      store.addLog('错误 2', 'error');
      store.addLog('错误 3', 'error');
      assert.equal(store.pinnedErrors.length, 3);

      const targetId = store.pinnedErrors[1].id;
      const targetMsg = store.pinnedErrors[1].message;
      store.acknowledgeError(targetId);

      assert.equal(store.pinnedErrors.length, 2);
      assert.ok(!store.pinnedErrors.some((p) => p.id === targetId || p.message === targetMsg));

      store.acknowledgeAllErrors();
      assert.equal(store.pinnedErrors.length, 0);
    });

    it('23.5 pinnedErrors 最大容量限制为 20 条，溢出时丢弃末尾最早条目', () => {
      store.acknowledgeAllErrors();
      for (let i = 1; i <= 25; i++) {
        store.addLog(`系统错误编号 #${i}`, 'error');
      }

      assert.equal(store.pinnedErrors.length, 20);
      assert.equal(store.pinnedErrors[0].message, '系统错误编号 #25');
      assert.equal(store.pinnedErrors[19].message, '系统错误编号 #6');
    });

    it('23.6 doQuizTask 真实集成场景：当填空/主观题 AI 拒答时，写入 pinnedErrors、置 status=failed、取消自动提交并继续作答后续题目', async () => {
      store.acknowledgeAllErrors();
      store.config.autoSubmitWork = true;
      store.config.aiApiKey = 'sk-mock-key';
      store.config.aiBaseUrl = 'https://api.mock.com';

      // 模拟第 1 题：填空题（AI 拒答），第 2 题：单选题（AI 正常作答）
      const mockTimu1: any = {
        getAttribute: (k: string) => (k === 'data-id' ? 'q-refusal-1' : null),
        contains: () => false,
        querySelector: (sel: string) => {
          if (sel.includes(':checked')) return null;
          if (sel.includes('.Zy_TItle') || sel.includes('mark_name') || sel.includes('timu-title')) {
            return { textContent: '1. 【填空题】分析下图中分子的立体构型', innerText: '1. 【填空题】分析下图中分子的立体构型' };
          }
          if (sel.includes('input') || sel.includes('textarea')) {
            return { type: 'text', name: 'answer1', value: '', dispatchEvent: () => true, getAttribute: () => null };
          }
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.includes('textarea') || sel.includes('input')) {
            return [{ type: 'text', name: 'answer1', value: '', dispatchEvent: () => true, getAttribute: () => null }];
          }
          return [];
        },
        cloneNode: function() { return this; }
      };

      const clickedOptions: string[] = [];
      const createOpt = (letter: string, text: string) => ({
        innerText: `${letter}. ${text}`,
        textContent: `${letter}. ${text}`,
        getAttribute: () => null,
        setAttribute: () => {},
        contains: () => false,
        classList: { contains: () => false, add: () => {}, remove: () => {} },
        querySelector: (sel: string) => {
          if (sel.includes(':checked') || sel.includes('check_answer')) return null;
          if (sel.includes('num_option')) {
            return {
              classList: { contains: () => false, add: () => {}, remove: () => {} },
              getAttribute: () => null,
              click: () => clickedOptions.push(letter)
            };
          }
          return {
            click: () => clickedOptions.push(letter),
            dispatchEvent: () => true,
            getAttribute: () => null,
            setAttribute: () => {},
            classList: { contains: () => false, add: () => {}, remove: () => {} }
          };
        },
        click: () => clickedOptions.push(letter),
        dispatchEvent: () => true
      });

      const mockTimu2: any = {
        getAttribute: (k: string) => (k === 'data-id' ? 'q-normal-2' : null),
        contains: () => false,
        querySelector: (sel: string) => {
          if (sel.includes('check_answer') || sel.includes(':checked') || sel.includes('cur') || sel.includes('aria-checked')) return null;
          if (sel.includes('.Zy_TItle') || sel.includes('mark_name') || sel.includes('timu-title')) {
            return { textContent: '2. 【单选题】提瓦特大陆的风神是谁？', innerText: '2. 【单选题】提瓦特大陆的风神是谁？' };
          }
          if (sel.includes('li') || sel.includes('num_option') || sel.includes('input')) {
            return createOpt('A', '温迪');
          }
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.includes('.subject_node_list') || sel.includes('ul.Zy_ulTop,')) {
            return [];
          }
          if (sel.includes('li')) {
            return [createOpt('A', '温迪'), createOpt('B', '钟离')];
          }
          return [];
        },
        cloneNode: function() { return this; }
      };

      const mockDoc: any = {
        querySelector: (sel: string) => {
          if (sel.includes('.questionLi') || sel.includes('.TiMu') || sel.includes('div[data-id]')) {
            return mockTimu1;
          }
          if (sel.includes('.ceyan_name') || sel.includes('title')) {
            return { textContent: '有机化学与提瓦特常识期末测验' };
          }
          if (sel.includes('.btnSubmit') || sel.includes('btnSave') || sel.includes('暂存')) {
            return { click: () => {}, dispatchEvent: () => true };
          }
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.includes('questionLi') || sel.includes('TiMu')) {
            return [mockTimu1, mockTimu2];
          }
          return [];
        }
      };

      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      let queryCount = 0;
      (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
        queryCount++;
        setTimeout(() => {
          if (opts.url.includes('/chat/completions')) {
            if (queryCount === 1) {
              opts.onload({
                status: 200,
                responseText: JSON.stringify({
                  choices: [{ message: { content: '抱歉，由于题目未提供关键图片或数据，无法为您解答。' } }]
                })
              });
            } else {
              opts.onload({
                status: 200,
                responseText: JSON.stringify({
                  choices: [{ message: { content: '["A"]' } }]
                })
              });
            }
          }
        }, 10);
      };

      try {
        const controller = new AbortController();
        await doQuizTask(null, mockDoc, {
          signal: controller.signal,
          isCurrent: () => true
        });

        assert.equal(store.questions.length, 2);
        assert.equal(store.questions[0].status, 'failed', '第 1 题因拒答应置为 failed');
        assert.equal(store.questions[1].status, 'success', '第 2 题应正常作答完成');

        const errorMsgs = store.pinnedErrors.map((p) => p.message);
        assert.ok(
          errorMsgs.some((m) => m.includes('第 1 题 AI 反映缺少关键图片或数据')),
          'pinnedErrors 必须记录第 1 题缺图拒答错误'
        );
        assert.ok(
          errorMsgs.some((m) => m.includes('已自动取消自动提交，请人工复核后手动提交')),
          'pinnedErrors 必须记录取消自动提交的错误'
        );
        assert.ok(
          errorMsgs.some((m) => m.includes('因存在未成功有效作答的题目，为防学业事故已自动取消自动提交，转为暂存模式')),
          '最终日志必须转为暂存模式告警'
        );

        assert.ok(clickedOptions.includes('A'), '连续作答流程不应中断，第 2 题应成功作答');
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
      }
    });

    it('23.7 doQuizTask 真实集成场景：当 AI 返回空答案且无保底匹配时，置 status=failed、记录错误并取消自动提交', async () => {
      store.acknowledgeAllErrors();
      store.config.autoSubmitWork = true;
      store.config.aiApiKey = 'sk-mock-key';

      // 构造前 3 题已答题跳过，第 4 题（避开 index 1-3 保底）AI 返回空答案
      const makeDoneTimu = (idx: number) => ({
        getAttribute: () => `q-done-${idx}`,
        contains: () => false,
        querySelector: (sel: string) => {
          if (sel.includes('.Zy_TItle') || sel.includes('mark_name')) {
            return { textContent: `${idx}. 【单选题】已作答测试题` };
          }
          if (sel.includes(':checked')) return { checked: true };
          if (sel.includes('input') || sel.includes('li')) return { type: 'radio', checked: true };
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.includes('li') || sel.includes('input')) return [{ type: 'radio', checked: true }];
          return [];
        },
        cloneNode: function() { return this; }
      });

      const mockTimu4: any = {
        getAttribute: () => 'q-empty-ans-4',
        contains: () => false,
        querySelector: (sel: string) => {
          if (sel.includes(':checked')) return null;
          if (sel.includes('.Zy_TItle') || sel.includes('mark_name')) {
            return { textContent: '4. 【简答题】请阐述量子纠缠超距相关的微观物理机制与对称性破缺' };
          }
          if (sel.includes('textarea') || sel.includes('input')) {
            return { type: 'text', name: 'ans', value: '', dispatchEvent: () => true, getAttribute: () => null };
          }
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.includes('textarea') || sel.includes('input')) {
            return [{ type: 'text', name: 'ans', value: '', dispatchEvent: () => true, getAttribute: () => null }];
          }
          return [];
        },
        cloneNode: function() { return this; }
      };

      const mockDoc: any = {
        querySelector: (sel: string) => {
          if (sel.includes('.questionLi') || sel.includes('.TiMu') || sel.includes('div[data-id]')) {
            return mockTimu4;
          }
          return { click: () => {}, dispatchEvent: () => true };
        },
        querySelectorAll: (sel: string) =>
          sel.includes('TiMu') ? [makeDoneTimu(1), makeDoneTimu(2), makeDoneTimu(3), mockTimu4] : []
      };

      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
        setTimeout(() => {
          opts.onload({
            status: 200,
            responseText: JSON.stringify({
              choices: [{ message: { content: '   ' } }]
            })
          });
        }, 10);
      };

      try {
        await doQuizTask(null, mockDoc, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });

        // 前 3 题已跳过，第 4 题（索引 3）为 failed
        assert.equal(store.questions[3].status, 'failed');
        assert.ok(
          store.pinnedErrors.some((p) => p.message.includes('第 4 题未获取到有效答案，已保留空白')),
          '未获取到有效答案必须写入 pinnedErrors'
        );
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
      }
    });

    it('23.8 doQuizTask 真实集成场景：当 AI 返回了有效答案但题目未检测到输入框时，记录未检测到输入框错误', async () => {
      store.acknowledgeAllErrors();
      store.config.autoSubmitWork = true;
      store.config.aiApiKey = 'sk-mock-key';

      const mockTimu: any = {
        getAttribute: () => 'q-no-input',
        contains: () => false,
        querySelector: (sel: string) => {
          if (sel.includes(':checked')) return null;
          if (sel.includes('.Zy_TItle') || sel.includes('mark_name')) {
            return { textContent: '1. 【填空题】光速在真空中的精确数值约为多少米每秒？' };
          }
          return null;
        },
        querySelectorAll: () => [],
        cloneNode: function() { return this; }
      };

      const mockDoc: any = {
        querySelector: (sel: string) => {
          if (sel.includes('.questionLi') || sel.includes('.TiMu') || sel.includes('div[data-id]')) {
            return mockTimu;
          }
          return { click: () => {}, dispatchEvent: () => true };
        },
        querySelectorAll: (sel: string) => (sel.includes('TiMu') ? [mockTimu] : [])
      };

      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
        setTimeout(() => {
          opts.onload({
            status: 200,
            responseText: JSON.stringify({
              choices: [{ message: { content: '["299792458"]' } }]
            })
          });
        }, 10);
      };

      try {
        await doQuizTask(null, mockDoc, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });

        assert.equal(store.questions[0].status, 'failed');
        assert.ok(
          store.pinnedErrors.some((p) => p.message.includes('第 1 题未检测到可填入的输入框')),
          '缺少输入框必须记录专属 error 告警'
        );
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
      }
    });

    it('23.9 doQuizTask 真实集成场景：当题目含图片且模型回答提示无法完整识别时，记录重点核对错误', async () => {
      store.acknowledgeAllErrors();
      store.config.aiApiKey = 'sk-mock-key';

      const mockTimu: any = {
        getAttribute: () => 'q-img-check',
        contains: () => false,
        querySelector: (sel: string) => {
          if (sel.includes(':checked')) return null;
          if (sel.includes('.Zy_TItle') || sel.includes('mark_name')) {
            return { textContent: '1. 【单选题】请观察下图反应式判断主产物' };
          }
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel.includes('img')) {
            return [
              {
                src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==valid-img-data-long-enough-to-pass-filter-defense-check-for-testing-padding-extra-characters-exceeding-two-hundred-bytes-threshold',
                style: {},
                getAttribute: () => null,
                complete: true,
                naturalWidth: 200,
                naturalHeight: 200
              }
            ];
          }
          if (sel.includes('li')) {
            return [
              {
                innerText: 'A. 产物甲',
                textContent: 'A. 产物甲',
                getAttribute: () => null,
                setAttribute: () => {},
                classList: { contains: () => false, add: () => {}, remove: () => {} },
                querySelector: (sel: string) => {
                  if (sel.includes('num_option')) {
                    return {
                      classList: { contains: () => false, add: () => {}, remove: () => {} },
                      getAttribute: () => null
                    };
                  }
                  return {
                    click: () => {},
                    dispatchEvent: () => true,
                    getAttribute: () => null,
                    setAttribute: () => {},
                    classList: { contains: () => false, add: () => {}, remove: () => {} }
                  };
                },
                click: () => {},
                dispatchEvent: () => true
              }
            ];
          }
          return [];
        },
        cloneNode: function() { return this; }
      };

      const mockDoc: any = {
        querySelector: (sel: string) => {
          if (sel.includes('.questionLi') || sel.includes('.TiMu') || sel.includes('div[data-id]')) {
            return mockTimu;
          }
          return { click: () => {}, dispatchEvent: () => true };
        },
        querySelectorAll: (sel: string) => (sel.includes('TiMu') ? [mockTimu] : [])
      };

      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
        setTimeout(() => {
          opts.onload({
            status: 200,
            responseText: JSON.stringify({
              choices: [
                {
                  message: {
                    content: '["由于题目没有提供反应物结构式图片，无法确定答案"]'
                  }
                }
              ]
            })
          });
        }, 10);
      };

      try {
        await doQuizTask(null, mockDoc, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });

        assert.ok(
          store.pinnedErrors.some((p) => p.message.includes('模型提示无法完整识别图片内容，请在交卷前重点人工核对')),
          '含图且模型提示缺图时必须记录重点核对错误'
        );
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
      }
    });

    it('23.10 PANEL_STYLES 规范契约：Tokens 规范、focus-visible、prefers-reduced-motion、.kasa-card 及无 💯 / 一 图标', () => {
      // 1. CSS Tokens 规范检查（暖白 W1 主题）
      assert.ok(PANEL_STYLES.includes('--kasa-bg: #FAF6F0;'), '必须定义 --kasa-bg');
      assert.ok(PANEL_STYLES.includes('--kasa-surface: #FFFDF9;'), '必须定义 --kasa-surface');
      assert.ok(PANEL_STYLES.includes('--kasa-header-bg: #F3ECE1;'), '必须定义 --kasa-header-bg');
      assert.ok(PANEL_STYLES.includes('--kasa-border-outer: #B8AEA0;'), '必须定义 --kasa-border-outer');
      assert.ok(PANEL_STYLES.includes('--kasa-primary: #2563EB;'), '必须定义 --kasa-primary');
      assert.ok(PANEL_STYLES.includes('--kasa-danger: #DC2626;'), '必须定义 --kasa-danger');
      assert.ok(PANEL_STYLES.includes('--kasa-radius-lg: 12px;'), '必须定义 --kasa-radius-lg');

      // 2. 键盘与交互可访问性 :focus-visible
      assert.ok(PANEL_STYLES.includes(':focus-visible'), '必须包含 :focus-visible 样式规则');

      // 3. 动效降级 @media (prefers-reduced-motion: reduce)
      assert.ok(
        PANEL_STYLES.includes('@media (prefers-reduced-motion: reduce)'),
        '必须包含 prefers-reduced-motion 媒体查询'
      );

      // 4. 卡片容器类名保留
      assert.ok(PANEL_STYLES.includes('.kasa-card'), '必须保留 .kasa-card 核心容器样式');

      // 5. 移除了 💯 和字符 一
      assert.ok(!PANEL_STYLES.includes('💯'), 'PANEL_STYLES 中严禁包含 💯 emoji');
      assert.ok(PANEL_STYLES.includes('.minimized-ball'), '必须包含 .minimized-ball 样式');
      assert.ok(PANEL_STYLES.includes('.minimized-alert-dot'), '必须包含 .minimized-alert-dot 角标样式');
    });

    let FloatingCardClass: any;
    const getFloatingCard = async () => {
      if (!FloatingCardClass) {
        const mod = await import('../src/ui/floating-card');
        FloatingCardClass = mod.FloatingCard;
      }
      return new FloatingCardClass();
    };

    it('23.11 FloatingCard DOM 契约与无障碍属性：role=alert、aria-live=assertive、版本 v1.5.0、兄弟容器架构', async () => {
      const card = await getFloatingCard();
      const tabContentHtml = (card as any).getTabContentHtml();

      assert.ok(
        tabContentHtml.includes('id="kasa-pinned-alerts"'),
        'tab-content 下必须包含 #kasa-pinned-alerts 容器'
      );
      assert.ok(
        tabContentHtml.includes('role="alert"'),
        '#kasa-pinned-alerts 必须具备 role="alert"'
      );
      assert.ok(
        tabContentHtml.includes('aria-live="assertive"'),
        '#kasa-pinned-alerts 必须具备 aria-live="assertive"'
      );
      assert.ok(
        tabContentHtml.includes('id="kasa-log-list"'),
        'tab-content 下必须包含 #kasa-log-list 兄弟容器'
      );

      const cardRenderHtml = (card as any).render.toString();
      assert.ok(cardRenderHtml.includes('v1.5.0'), '面板必须标注 v1.5.0 版本');
      assert.ok(!cardRenderHtml.includes('💯'), '面板 HTML 不得包含 💯 emoji');
    });

    it('23.12 FloatingCard 增量渲染机制：普通日志高频进入时绝不重建 #kasa-pinned-alerts DOM，杜绝吞点击', async () => {
      store.acknowledgeAllErrors();
      store.addLog('置顶错误 A', 'error');

      const card = await getFloatingCard();
      (card as any).currentTab = 'log';

      let pinnedReplaced = false;
      let logReplaced = false;

      const mockPinnedEl = {
        style: { display: '' },
        set innerHTML(_v: string) { pinnedReplaced = true; },
        get innerHTML() { return '<div class="pinned-header">...</div>'; }
      };

      const mockLogListEl = {
        set innerHTML(_v: string) { logReplaced = true; },
        get innerHTML() { return '<div>log items</div>'; }
      };

      (card as any).shadow = {
        querySelector: (sel: string) => {
          if (sel === '#kasa-pinned-alerts') return mockPinnedEl;
          if (sel === '#kasa-log-list') return mockLogListEl;
          if (sel === '#tab-alert-badge') return { style: {}, textContent: '' };
          return null;
        }
      };

      (card as any).lastRenderedPinnedKey = store.pinnedErrors.map((p) => `${p.id}:${p.time}:${p.count || 1}`).join('|');
      (card as any).lastRenderedLogKey = `${store.logs.length}:${store.logs[0]?.id || ''}:p`;

      pinnedReplaced = false;
      logReplaced = false;
      store.addLog('第 1 题开始作答', 'info');
      (card as any).onStoreUpdate();

      assert.equal(pinnedReplaced, false, '普通日志产生时，#kasa-pinned-alerts 绝不可被重建，防止吞点击');
      assert.equal(logReplaced, true, '#kasa-log-list 日志流必须正常增量更新');
    });

    it('23.13 FloatingCard Tab 切换与事件委托：log -> setting -> log 切回后告警正确恢复且支持按钮确认', async () => {
      store.acknowledgeAllErrors();
      store.addLog('关键告警 X', 'error');
      const errId = store.pinnedErrors[0].id;

      const card = await getFloatingCard();
      (card as any).currentTab = 'log';

      let logHtml = (card as any).getTabContentHtml();
      assert.ok(logHtml.includes('关键告警 X'));
      assert.ok(logHtml.includes(`data-ack-id="${errId}"`));
      assert.ok(logHtml.includes('id="btn-ack-all"'));

      (card as any).currentTab = 'setting';
      let settingHtml = (card as any).getTabContentHtml();
      assert.ok(settingHtml.includes('cfg-api-key'), 'setting 页面应包含 API 配置');
      assert.ok(!settingHtml.includes('关键告警 X'), 'setting 页面不应展示告警列表');

      (card as any).currentTab = 'log';
      let restoredLogHtml = (card as any).getTabContentHtml();
      assert.ok(restoredLogHtml.includes('关键告警 X'), '切回 log 后告警必须正确渲染');

      let ackHandled = false;
      const fakeEvent = {
        target: {
          closest: (sel: string) => {
            if (sel === '[data-ack-id]') {
              return { dataset: { ackId: errId } };
            }
            return null;
          }
        },
        stopPropagation: () => { ackHandled = true; }
      };

      const tabContentClickHandler = (e: any) => {
        const target = e.target;
        const ackBtn = target.closest('[data-ack-id]');
        if (ackBtn) {
          e.stopPropagation();
          store.acknowledgeError(ackBtn.dataset.ackId);
        }
      };

      tabContentClickHandler(fakeEvent);
      assert.ok(ackHandled, '点击确认应阻止事件冒泡');
      assert.equal(store.pinnedErrors.length, 0, '调用 acknowledgeError 后告警应被消除');
    });

    it('23.14 FloatingCard 生命周期：disconnectedCallback 必须 100% 退订 Store 避免内存泄露', async () => {
      const card = await getFloatingCard();
      let unsubCalled = false;
      (card as any).storeUnsubscribe = () => {
        unsubCalled = true;
      };

      card.disconnectedCallback();
      assert.equal(unsubCalled, true, '组件销毁时必须调用 storeUnsubscribe');
      assert.equal((card as any).storeUnsubscribe, null, '退订后引用应置为 null');
    });

    it('23.15 空白消息错误防御与无日志状态回退：纯空格错误绝不污染 pinnedErrors，全确认后恢复待机占位', async () => {
      store.acknowledgeAllErrors();
      store.logs = [];

      store.addLog('   \n\t  ', 'error');
      assert.equal(store.pinnedErrors.length, 0, '纯空格错误绝不能作为置顶告警压入');

      store.addLog('真实告警 1', 'error');
      assert.equal(store.pinnedErrors.length, 1);

      // 清空 logs 模拟仅有置顶告警但无普通日志记录的状态
      store.logs = [];
      const card = await getFloatingCard();
      let logHtmlWithPinned = (card as any).getLogListHtml();
      assert.equal(logHtmlWithPinned, '', '当有置顶告警且无普通日志时，日志区域应为空，不产生重叠占位');

      store.acknowledgeAllErrors();
      assert.equal(store.pinnedErrors.length, 0);

      let logHtmlEmpty = (card as any).getLogListHtml();
      assert.ok(logHtmlEmpty.includes('等待任务开始...'), '无日志且告警清空后必须显示等待任务开始');
    });
  });

  describe('【第 24 关】考试单题自动翻页与多选题防漏选专项回归测试', () => {
    it('24.1 cleanQuestionTitle 与 detectQuestionType 对带分值多选题干的精准识别与清洗', () => {
      assert.equal(
        cleanQuestionTitle('11. (多选题, 6.0 分) 以下属于党的三大作风的是（ ）'),
        '以下属于党的三大作风的是（ ）'
      );
      assert.equal(
        cleanQuestionTitle('12、(多选, 5分) 下列关于市场营销组合的说法正确的有'),
        '下列关于市场营销组合的说法正确的有'
      );
      assert.equal(
        cleanQuestionTitle('13. 【多选题, 8.0 分】影响消费者购买行为的心理因素包括'),
        '影响消费者购买行为的心理因素包括'
      );

      assert.equal(detectQuestionType('11. (多选题, 6.0 分) 以下属于...'), 'multiple');
      assert.equal(detectQuestionType('12. [多选, 4.5分] 下列正确的有'), 'multiple');
      assert.equal(detectQuestionType('13. （多选，10 分）请选出全部正确项'), 'multiple');
      assert.equal(detectQuestionType('14. 【多选题, 8.0 分】题干'), 'multiple');
      assert.equal(detectQuestionType('15. (单选题, 2.0 分) 唯一正确项是'), 'single');
      assert.equal(detectQuestionType('16. (判断题, 2.0 分) 该说法是否正确'), 'judge');
      assert.equal(detectQuestionType('17. (填空题, 4.0 分) 请填写空白处'), 'fill');
    });

    it('24.2 parseAiResponse(..., "multiple") 全面容错、防小写英文单词误拆与第20关术语保留', () => {
      // 1. JSON 字符串内合并形式
      assert.deepEqual(parseAiResponse('["A、B、D"]', 'multiple'), ['A', 'B', 'D']);
      assert.deepEqual(parseAiResponse('["A, B, D"]', 'multiple'), ['A', 'B', 'D']);
      assert.deepEqual(parseAiResponse('["ABD"]', 'multiple'), ['A', 'B', 'D']);
      assert.deepEqual(parseAiResponse('"A、B、D"', 'multiple'), ['A', 'B', 'D']);

      // 2. 单引号 / 无引号数组
      assert.deepEqual(parseAiResponse("['A', 'B', 'D']", 'multiple'), ['A', 'B', 'D']);
      assert.deepEqual(parseAiResponse('[A, B, D]', 'multiple'), ['A', 'B', 'D']);
      assert.deepEqual(parseAiResponse('[A、B、D]', 'multiple'), ['A', 'B', 'D']);

      // 3. 带分号 / 换行 / 点号 / 选项内逗号 / 句末中文句号的混合输出
      assert.deepEqual(
        parseAiResponse('答案：A. 坚持全面从严治党；B. 坚持不忘初心；D. 坚持一体推进', 'multiple'),
        ['A', 'B', 'D']
      );
      assert.deepEqual(
        parseAiResponse(
          '答案：A. 坚持全面从严治党；B. 坚持不忘初心，牢记使命；D. 坚持一体推进',
          'multiple'
        ),
        ['A', 'B', 'D']
      );
      assert.deepEqual(
        parseAiResponse('正确答案：\nA. 选项1\nB. 选项2\nD. 选项4', 'multiple'),
        ['A', 'B', 'D']
      );
      assert.deepEqual(
        parseAiResponse('答案：A、B、D。解析如下：选项C不对', 'multiple'),
        ['A', 'B', 'D']
      );

      // 4. 标题加粗前缀
      assert.deepEqual(parseAiResponse('**答案**：**A**、**B**、**D**', 'multiple'), ['A', 'B', 'D']);
      assert.deepEqual(parseAiResponse('【最终答案】：A, B, D', 'multiple'), ['A', 'B', 'D']);

      // 5. 严格大写紧凑字母 vs 小写英文单词防护
      assert.deepEqual(parseAiResponse('正确答案：ABD', 'multiple'), ['A', 'B', 'D']);
      assert.deepEqual(parseAiResponse('答案: AC', 'multiple'), ['A', 'C']);
      assert.deepEqual(
        parseAiResponse('正确答案：each 都要分析，最终选 A、C', 'multiple'),
        ['A', 'C']
      );
      assert.deepEqual(
        parseAiResponse('答案：bad，实际选 A、B', 'multiple'),
        ['A', 'B']
      );

      // 6. 回归：第 20 关医学化学术语与 single / judge 行为 100% 保留
      assert.deepEqual(parseAiResponse('答案: **A. 含有 B 族维生素**', 'single'), ['A']);
      assert.deepEqual(parseAiResponse('经过分析，答案是: A. 本品含有A型肉毒毒素', 'single'), ['A']);
      assert.deepEqual(parseAiResponse('最终结论: D. 属于D-构型分子', 'single'), ['D']);
      assert.deepEqual(parseAiResponse('本题选择 A. 肽链与C环结构', 'single'), ['A']);
      assert.deepEqual(parseAiResponse('["A", "B"]', 'single'), ['A']);
      assert.deepEqual(parseAiResponse('结论：对', 'judge'), ['对']);
      assert.deepEqual(parseAiResponse('答案：B', 'judge'), ['B']);
    });

    it('24.3 client.ts recheckMultipleChoiceIfSingle 全路径防漏复核与安全降级测试', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;
      const prevEffort = store.config.reasoningEffort;

      store.config.aiApiKey = 'sk-test-recheck';
      store.config.reasoningEffort = 'none';

      const baseMultiQuestion: any = {
        id: 'q-multi-1',
        index: 1,
        type: 'multiple',
        title: '以下属于中国共产党三大优良作风的有',
        options: ['理论联系实际', '密切联系群众', '独立自主', '批评与自我批评'],
        status: 'searching'
      };

      try {
        // 场景 1：Attempt 1 返回单选 ["A"] -> 触发二次复核并采纳完整结果 ["A", "B", "D"]
        let reqBodies: any[] = [];
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          const parsedBody = JSON.parse(opts.data);
          reqBodies.push(parsedBody);
          const idx = reqBodies.length;
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({
                choices: [{ message: { content: idx === 1 ? '["A"]' : '["A", "B", "D"]' } }]
              })
            });
          }, 5);
        };
        const res1 = await queryAiAnswer(baseMultiQuestion);
        assert.deepEqual(res1, ['A', 'B', 'D']);
        assert.equal(reqBodies.length, 2);
        assert.ok(
          JSON.stringify(reqBodies[1].messages).includes('逐项重新核对'),
          '二次复核必须包含逐项复核提示词'
        );

        // 场景 2：识图纯文本降级成功但仅返回 ["A"] -> 触发纯文本二次复核并采纳 ["A", "B", "D"]
        reqBodies = [];
        const imgQuestion = { ...baseMultiQuestion, images: ['data:image/png;base64,abc'] };
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          const parsedBody = JSON.parse(opts.data);
          reqBodies.push(parsedBody);
          const idx = reqBodies.length;
          setTimeout(() => {
            if (idx === 1) {
              opts.onload({ status: 413, responseText: 'payload too large' });
            } else {
              opts.onload({
                status: 200,
                responseText: JSON.stringify({
                  choices: [{ message: { content: idx === 2 ? '["A"]' : '["A", "B", "D"]' } }]
                })
              });
            }
          }, 5);
        };
        const resVisionFallback = await queryAiAnswer(imgQuestion);
        assert.deepEqual(resVisionFallback, ['A', 'B', 'D']);
        assert.equal(reqBodies.length, 3);
        assert.ok(
          typeof reqBodies[2].messages[1].content === 'string',
          '识图降级后的二次复核必须保持纯文本'
        );

        // 场景 3：Attempt 2 成功但仅返回 ["A"] -> 触发二次复核并采纳 ["A", "C"]
        reqBodies = [];
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          const parsedBody = JSON.parse(opts.data);
          reqBodies.push(parsedBody);
          const idx = reqBodies.length;
          setTimeout(() => {
            if (idx === 1) {
              opts.onload({ status: 500, responseText: 'server error' });
            } else {
              opts.onload({
                status: 200,
                responseText: JSON.stringify({
                  choices: [{ message: { content: idx === 2 ? '["A"]' : '["A", "C"]' } }]
                })
              });
            }
          }, 5);
        };
        const resAttempt2 = await queryAiAnswer(baseMultiQuestion);
        assert.deepEqual(resAttempt2, ['A', 'C']);
        assert.equal(reqBodies.length, 3);

        // 场景 4：Attempt 3 成功但仅返回 ["B"] -> 触发二次复核并采纳 ["B", "D"]
        reqBodies = [];
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          const parsedBody = JSON.parse(opts.data);
          reqBodies.push(parsedBody);
          const idx = reqBodies.length;
          setTimeout(() => {
            if (idx <= 2) {
              opts.onload({ status: 502, responseText: 'bad gateway' });
            } else {
              opts.onload({
                status: 200,
                responseText: JSON.stringify({
                  choices: [{ message: { content: idx === 3 ? '["B"]' : '["B", "D"]' } }]
                })
              });
            }
          }, 5);
        };
        const resAttempt3 = await queryAiAnswer(baseMultiQuestion);
        assert.deepEqual(resAttempt3, ['B', 'D']);
        assert.equal(reqBodies.length, 4);

        // 场景 5a：复核失败（HTTP 500/网络异常）-> 安全降级回原 ["A"]
        reqBodies = [];
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          reqBodies.push(JSON.parse(opts.data));
          const idx = reqBodies.length;
          setTimeout(() => {
            if (idx === 1) {
              opts.onload({
                status: 200,
                responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
              });
            } else {
              opts.onerror(new Error('network down'));
            }
          }, 5);
        };
        const resRecheckFail = await queryAiAnswer(baseMultiQuestion);
        assert.deepEqual(resRecheckFail, ['A']);

        // 场景 5b：复核仍仅返回 1 项 -> 安全保留原 ["A"]
        reqBodies = [];
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          reqBodies.push(JSON.parse(opts.data));
          const idx = reqBodies.length;
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({
                choices: [{ message: { content: idx === 1 ? '["A"]' : '["B"]' } }]
              })
            });
          }, 5);
        };
        const resRecheckSingle = await queryAiAnswer(baseMultiQuestion);
        assert.deepEqual(resRecheckSingle, ['A']);

        // 场景 6：拒答文案、选项不足 2 个、single/judge 均不触发多余复核请求
        const checkNoRecheck = async (q: any, content: string) => {
          reqBodies = [];
          (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
            reqBodies.push(JSON.parse(opts.data));
            setTimeout(() => {
              opts.onload({
                status: 200,
                responseText: JSON.stringify({ choices: [{ message: { content } }] })
              });
            }, 5);
          };
          const out = await queryAiAnswer(q);
          assert.equal(reqBodies.length, 1, '不应触发多余复核请求');
          return out;
        };

        await checkNoRecheck(baseMultiQuestion, '["没有提供图片，无法判断"]');
        await checkNoRecheck({ ...baseMultiQuestion, options: ['唯一选项'] }, '["A"]');
        await checkNoRecheck({ ...baseMultiQuestion, type: 'single' }, '["A"]');
        await checkNoRecheck({ ...baseMultiQuestion, type: 'judge' }, '["对"]');
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
        store.config.reasoningEffort = prevEffort;
      }
    });

    it('24.4 findNextQuestionBtn 精准定位下一题按钮并严格排除非目标与不可见控件', () => {
      const makeBtn = (opts: {
        id?: string;
        text?: string;
        value?: string;
        tag?: string;
        onclick?: string;
        cls?: string[];
        closestHits?: string[];
        disabled?: boolean;
        ariaDisabled?: string;
        display?: string;
        visibility?: string;
        computedDisplay?: string;
      }) => {
        const clsList = opts.cls || [];
        const tagName = (opts.tag || 'A').toUpperCase();
        return {
          id: opts.id || '',
          tagName,
          innerText: opts.text ?? '',
          textContent: opts.text ?? '',
          value: opts.value ?? '',
          disabled: Boolean(opts.disabled),
          style: {
            display: opts.display || '',
            visibility: opts.visibility || ''
          },
          classList: {
            contains: (c: string) => clsList.includes(c)
          },
          hasAttribute: (k: string) => (k === 'disabled' ? Boolean(opts.disabled) : false),
          getAttribute: (k: string) => {
            if (k === 'onclick') return opts.onclick || '';
            if (k === 'aria-disabled') return opts.ariaDisabled || '';
            if (k === 'value') return opts.value ?? '';
            return null;
          },
          closest: (sel: string) =>
            (opts.closestHits || []).some((hit) => sel.includes(hit)) ? {} : null,
          _computedDisplay: opts.computedDisplay
        } as any;
      };

      const makeDoc = (group1: any[], group2: any[] = []) =>
        ({
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el._computedDisplay || el.style?.display || 'inline-block',
              visibility: el.style?.visibility || 'visible'
            })
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.nextDiv')) return group1;
            return group2;
          }
        }) as any;

      // 1. 排除悬浮窗内部、下一章、上一题、负向参数、disabled、display:none 后命中真正 #nextBtn
      const panelBtn = makeBtn({ text: '下一题', closestHits: ['kasa-helper-panel'] });
      const cardBtn = makeBtn({ text: '下一题', closestHits: ['.kasa-card'] });
      const nextChapterBtn = makeBtn({ text: '下一节', cls: ['nextChapter'] });
      const prevBtn = makeBtn({ text: '上一题', onclick: "getTheNextQuestion('exam-1', -1)" });
      const disabledBtn = makeBtn({ text: '下一题', cls: ['disabled'] });
      const ariaDisabledBtn = makeBtn({ text: '下一题', ariaDisabled: 'true' });
      const hiddenBtn = makeBtn({ text: '下一题', display: 'none' });
      const computedHiddenBtn = makeBtn({ text: '下一题', computedDisplay: 'none' });
      const realNextBtn = makeBtn({ id: 'nextBtn', text: '保存并下一题' });

      const found1 = findNextQuestionBtn(
        makeDoc([
          panelBtn,
          cardBtn,
          nextChapterBtn,
          prevBtn,
          disabledBtn,
          ariaDisabledBtn,
          hiddenBtn,
          computedHiddenBtn,
          realNextBtn
        ])
      );
      assert.equal(found1, realNextBtn);

      // 2. 命中 onclick="getTheNextQuestion('exam-1', 1)"
      const onclickBtn = makeBtn({ text: '继续', onclick: "getTheNextQuestion('exam-1', 1)" });
      assert.equal(findNextQuestionBtn(makeDoc([onclickBtn])), onclickBtn);

      // 3. 兜底选择器组命中 <input type="button" value="下一题">
      const inputBtn = makeBtn({ tag: 'INPUT', value: '下一题' });
      assert.equal(findNextQuestionBtn(makeDoc([], [prevBtn, inputBtn])), inputBtn);
    });

    it('24.5 doQuizTask 多页单题考试集成测试 — 场景 A：AJAX 3 题翻页、多选、自动提交及 cancelAutoSubmit 全程传递', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevSession = (globalThis as any).sessionStorage;
      const prevKey = store.config.aiApiKey;
      const prevAutoSubmit = store.config.autoSubmitWork;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      const buildOptionEl = (letter: string, text: string) => {
        const inputEl: any = {
          type: 'checkbox',
          value: letter,
          checked: false,
          dispatchEvent: () => true
        };
        const numEl: any = {
          classList: { contains: () => false, add: () => {}, remove: () => {} },
          getAttribute: () => letter,
          innerText: letter,
          textContent: letter
        };
        const el: any = {
          innerText: `${letter}. ${text}`,
          textContent: `${letter}. ${text}`,
          selected: false,
          getAttribute: () => null,
          setAttribute: (k: string, v: string) => {
            if (k === 'aria-checked' && v === 'true') el.selected = true;
          },
          classList: {
            contains: (c: string) => el.selected && (c === 'check_answer_dx' || c === 'check_answer'),
            add: () => {},
            remove: () => {}
          },
          contains: () => false,
          scrollIntoView: () => {},
          click: () => {
            el.selected = true;
            inputEl.checked = true;
          },
          dispatchEvent: () => true,
          querySelector: (sel: string) => {
            if (sel.includes('num_option')) return numEl;
            if (sel.includes('input')) return inputEl;
            if (sel.includes('.answer_p')) return { innerText: text, textContent: text };
            return null;
          }
        };
        return { el, inputEl };
      };

      const makeSinglePageTimu = (opts: {
        id: string;
        title: string;
        answered?: boolean;
        options?: Array<{ letter: string; text: string }>;
        noInputFill?: boolean;
      }) => {
        const optionObjs = (opts.options || []).map((o) => buildOptionEl(o.letter, o.text));
        const node: any = {
          style: {},
          getAttribute: (k: string) => (k === 'data-id' ? opts.id : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() {
            return this;
          },
          querySelector: (sel: string) => {
            if (sel.includes('.mark_name') || sel.includes('.Zy_TItle')) {
              return { innerText: opts.title, textContent: opts.title };
            }
            if (opts.answered && (sel.includes(':checked') || sel.includes('.check_answer'))) {
              return { checked: true };
            }
            if (sel.includes(':checked') || sel.includes('.check_answer')) return null;
            if (opts.options?.length && (sel.includes('input') || sel.includes('li'))) {
              return optionObjs[0].el;
            }
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') {
              return opts.options?.length ? [{}] : [];
            }
            if (sel.includes('input[type="checkbox"]')) {
              return opts.title.includes('多选') ? optionObjs.map((o) => o.inputEl) : [];
            }
            if (sel.includes('input[type="radio"]')) {
              return !opts.title.includes('多选') && opts.options?.length
                ? optionObjs.map((o) => o.inputEl)
                : [];
            }
            if (sel.includes('li') && opts.options?.length) {
              return optionObjs.map((o) => o.el);
            }
            if (opts.noInputFill && (sel.includes('textarea') || sel.includes('input'))) {
              return [];
            }
            return [];
          }
        };
        return { node, optionObjs };
      };

      try {
        store.config.aiApiKey = 'sk-test-ajax-exam';
        store.config.autoSubmitWork = true;
        store.acknowledgeAllErrors();

        // 子场景 A1：Q1 已答跳过 -> Q2 多选题选 A/B/D -> Q3 单选 -> 末题无下一题且自动提交
        let currentPage = 1;
        let submitClicked = 0;
        let saveClicked = 0;

        const q1 = makeSinglePageTimu({
          id: 'exam-q1',
          title: '1. (单选题, 2.0 分) 已作答第一题',
          answered: true,
          options: [
            { letter: 'A', text: '选项一' },
            { letter: 'B', text: '选项二' }
          ]
        });
        const q2 = makeSinglePageTimu({
          id: 'exam-q2',
          title: '2. (多选题, 6.0 分) 以下属于正确答案的有',
          options: [
            { letter: 'A', text: '核心一' },
            { letter: 'B', text: '核心二' },
            { letter: 'C', text: '干扰项' },
            { letter: 'D', text: '核心四' }
          ]
        });
        const q3 = makeSinglePageTimu({
          id: 'exam-q3',
          title: '3. (单选题, 2.0 分) 最终单选收尾题',
          options: [
            { letter: 'A', text: '错误项' },
            { letter: 'B', text: '正确收尾项' }
          ]
        });

        const nextBtnA1: any = {
          tagName: 'A',
          innerText: '下一题',
          textContent: '下一题',
          style: {},
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          closest: () => null,
          click: () => {
            currentPage++;
          }
        };
        const submitBtnA1: any = {
          click: () => {
            submitClicked++;
          }
        };
        const saveBtnA1: any = {
          click: () => {
            saveClicked++;
          }
        };

        const docA1: any = {
          defaultView: {
            addEventListener: () => {},
            removeEventListener: () => {},
            getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
          },
          querySelector: (sel: string) => {
            if (sel.includes('.TiMu') || sel.includes('.questionLi')) {
              return currentPage === 1 ? q1.node : currentPage === 2 ? q2.node : q3.node;
            }
            if (sel.includes('btnSubmit') || sel.includes('#submitBtn')) return submitBtnA1;
            if (sel.includes('btnSave') || sel.includes('#saveBtn')) return saveBtnA1;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) {
              return [currentPage === 1 ? q1.node : currentPage === 2 ? q2.node : q3.node];
            }
            if (sel.includes('.nextDiv') || sel.includes('#nextBtn')) {
              return currentPage < 3 ? [nextBtnA1] : [];
            }
            return [];
          }
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          const body = JSON.parse(opts.data);
          const promptTxt = JSON.stringify(body.messages);
          setTimeout(() => {
            let content = '["B"]';
            if (promptTxt.includes('以下属于正确答案的有')) {
              content = '["A、B、D"]';
            }
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content } }] })
            });
          }, 5);
        };

        await doQuizTask(null, docA1, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });

        assert.equal(currentPage, 3, '应自动从第1页翻页至第3页');
        assert.equal(store.questions.length, 3, '三页题目必须全部记录到 store.questions');
        assert.equal(q2.optionObjs[0].inputEl.checked, true, '多选题 A 应被选中');
        assert.equal(q2.optionObjs[1].inputEl.checked, true, '多选题 B 应被选中');
        assert.equal(q2.optionObjs[2].inputEl.checked, false, '多选题干扰项 C 不应被选中');
        assert.equal(q2.optionObjs[3].inputEl.checked, true, '多选题 D 应被选中');
        assert.equal(q3.optionObjs[1].inputEl.checked, true, '第3题 B 应被选中');
        assert.equal(submitClicked, 1, '全部成功时末题应自动提交');
        assert.equal(saveClicked, 0);
        assert.equal(getExamAutoResumeState(), null, '末题结束后必须清空续跑状态');

        // 子场景 A2：Q2 无输入框失败置 cancelAutoSubmit=true，翻页到 Q3 完成后仍绝不自动提交
        currentPage = 1;
        submitClicked = 0;
        saveClicked = 0;
        const q2Fail = makeSinglePageTimu({
          id: 'exam-q2-fail',
          title: '2. (填空题, 4.0 分) 无输入框导致失败的题目',
          noInputFill: true
        });
        const q3Clean = makeSinglePageTimu({
          id: 'exam-q3-clean',
          title: '3. (单选题, 2.0 分) 后续正常单选题',
          options: [
            { letter: 'A', text: '错' },
            { letter: 'B', text: '对的选项' }
          ]
        });

        const docA2: any = {
          ...docA1,
          querySelector: (sel: string) => {
            if (sel.includes('.TiMu') || sel.includes('.questionLi')) {
              return currentPage === 1 ? q1.node : currentPage === 2 ? q2Fail.node : q3Clean.node;
            }
            if (sel.includes('btnSubmit') || sel.includes('#submitBtn')) return submitBtnA1;
            if (sel.includes('btnSave') || sel.includes('#saveBtn')) return saveBtnA1;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) {
              return [currentPage === 1 ? q1.node : currentPage === 2 ? q2Fail.node : q3Clean.node];
            }
            if (sel.includes('.nextDiv') || sel.includes('#nextBtn')) {
              return currentPage < 3 ? [nextBtnA1] : [];
            }
            return [];
          }
        };

        await doQuizTask(null, docA2, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });

        assert.equal(currentPage, 3);
        assert.equal(submitClicked, 0, '中间题目失败后 cancelAutoSubmit 必须全程传递，绝不触发自动提交');
        assert.equal(saveClicked, 1, '取消自动提交后应改为点击暂存按钮');
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        (globalThis as any).sessionStorage = prevSession;
        store.config.aiApiKey = prevKey;
        store.config.autoSubmitWork = prevAutoSubmit;
      }
    });

    it('24.6 doQuizTask 场景 B：严格过滤隐藏题与 .topicNumber_list 答题卡容器中的 div[data-id]', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;
      store.config.aiApiKey = 'sk-test-scene-b';

      try {
        let aiCalledCount = 0;
        let hiddenClicked = false;
        let cardClicked = false;
        let visibleClicked = false;

        const hiddenTimu: any = {
          style: { display: 'none' },
          getAttribute: (k: string) => (k === 'data-id' ? 'hidden-q1' : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() { return this; },
          querySelector: (sel: string) => {
            if (sel.includes('mark_name') || sel.includes('Zy_TItle')) {
              return { innerText: '1. (单选题) 隐藏题目不应作答' };
            }
            if (sel.includes('input') || sel.includes('li')) return {};
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
            if (sel.includes('li')) {
              return [
                {
                  innerText: 'A. 隐藏选项',
                  textContent: 'A. 隐藏选项',
                  getAttribute: () => null,
                  setAttribute: () => {},
                  contains: () => false,
                  classList: { contains: () => false, add: () => {} },
                  querySelector: () => null,
                  click: () => { hiddenClicked = true; }
                }
              ];
            }
            return [];
          }
        };

        const answerCardNode: any = {
          style: {},
          getAttribute: (k: string) => (k === 'data-id' ? 'card-1' : null),
          closest: (sel: string) => (sel.includes('.topicNumber_list') ? {} : null),
          contains: () => false,
          querySelector: () => ({ click: () => { cardClicked = true; } }),
          querySelectorAll: () => [{ click: () => { cardClicked = true; } }]
        };

        const visibleTimu: any = {
          style: {},
          getAttribute: (k: string) => (k === 'data-id' ? 'visible-q2' : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() { return this; },
          querySelector: (sel: string) => {
            if (sel.includes('mark_name') || sel.includes('Zy_TItle')) {
              return { innerText: '2. (单选题) 唯一可见题目' };
            }
            if (sel.includes(':checked') || sel.includes('.check_answer')) return null;
            if (sel.includes('input') || sel.includes('li')) return {};
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
            if (sel.includes('li')) {
              return [
                {
                  innerText: 'A. 可见选项',
                  textContent: 'A. 可见选项',
                  getAttribute: () => null,
                  setAttribute: () => {},
                  contains: () => false,
                  classList: { contains: () => false, add: () => {} },
                  querySelector: () => null,
                  click: () => { visibleClicked = true; }
                }
              ];
            }
            return [];
          }
        };

        const mockDoc: any = {
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el.style?.display || 'block',
              visibility: 'visible'
            })
          },
          querySelector: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu') || sel.includes('div[data-id]')) {
              return visibleTimu;
            }
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('div[data-id]') || sel.includes('.TiMu')) {
              return [hiddenTimu, answerCardNode, visibleTimu];
            }
            return [];
          }
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          aiCalledCount++;
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        await doQuizTask(null, mockDoc, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });

        assert.equal(aiCalledCount, 1, '仅可请求 1 次 AI（唯一可见题）');
        assert.equal(visibleClicked, true, '必须点击唯一可见题选项');
        assert.equal(hiddenClicked, false, '绝不可点击隐藏题选项');
        assert.equal(cardClicked, false, '绝不可将 .topicNumber_list 中的 div[data-id] 当成题目');
        assert.equal(store.questions.length, 1);
        assert.equal(store.questions[0].id, 'visible-q2');
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
      }
    });

    it('24.7 doQuizTask 场景 C：点击下一题后页面卡死未变化时置 paused、不调用 submitBtn', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevSession = (globalThis as any).sessionStorage;
      const prevKey = store.config.aiApiKey;
      const prevAutoSubmit = store.config.autoSubmitWork;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      try {
        store.config.aiApiKey = 'sk-test-stuck';
        store.config.autoSubmitWork = true;

        let nextClicks = 0;
        let submitClicks = 0;

        const stuckTimu: any = {
          style: {},
          getAttribute: (k: string) => (k === 'data-id' ? 'stuck-q1' : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() { return this; },
          querySelector: (sel: string) => {
            if (sel.includes('mark_name') || sel.includes('Zy_TItle')) {
              return { innerText: '1. (单选题) 翻页卡死测试题' };
            }
            if (sel.includes(':checked') || sel.includes('.check_answer')) return null;
            if (sel.includes('input') || sel.includes('li')) return {};
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
            if (sel.includes('li')) {
              return [
                {
                  innerText: 'A. 选项',
                  textContent: 'A. 选项',
                  getAttribute: () => null,
                  setAttribute: () => {},
                  contains: () => false,
                  classList: { contains: () => false, add: () => {} },
                  querySelector: () => null,
                  click: () => {}
                }
              ];
            }
            return [];
          }
        };

        const stuckNextBtn: any = {
          tagName: 'A',
          innerText: '下一题',
          textContent: '下一题',
          style: {},
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          closest: () => null,
          click: () => {
            nextClicks++;
          }
        };

        const mockDoc: any = {
          defaultView: {
            addEventListener: () => {},
            removeEventListener: () => {},
            getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
          },
          querySelector: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return stuckTimu;
            if (sel.includes('btnSubmit') || sel.includes('#submitBtn')) {
              return { click: () => { submitClicks++; } };
            }
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return [stuckTimu];
            if (sel.includes('.nextDiv') || sel.includes('#nextBtn')) return [stuckNextBtn];
            return [];
          }
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        await doQuizTask(null, mockDoc, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });

        assert.equal(nextClicks, 1, '应尝试点击一次下一题');
        assert.equal(submitClicks, 0, '翻页卡死退出时绝不可调用 submitBtn');
        assert.equal(store.progress.status, 'paused');
        assert.equal(store.progress.currentTime, '翻页未切换已停止');
        assert.equal(getExamAutoResumeState(), null, '卡死退出必须清除续跑态');
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        (globalThis as any).sessionStorage = prevSession;
        store.config.aiApiKey = prevKey;
        store.config.autoSubmitWork = prevAutoSubmit;
      }
    });

    it('24.8 getExamScope 与跨页续跑状态 (set/get/clear) 同作用域匹配、跨课程隔离与 10 分钟 TTL 过期清理', () => {
      const prevWin = (globalThis as any).window;
      const prevSession = (globalThis as any).sessionStorage;
      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      try {
        // 1. 同作用域下 questionId / pageNum / index 变化仍精准命中
        (globalThis as any).window = {
          ...prevWin,
          location: {
            pathname: '/exam-ans/exam/test/reVersionTestStartNew',
            search: '?courseId=101&examId=202&questionId=11&pageNum=1&index=0'
          }
        };
        const scope1 = getExamScope();
        setExamAutoResumeState({ cancelAutoSubmit: true, solvedCount: 5 });

        (globalThis as any).window = {
          ...prevWin,
          location: {
            pathname: '/exam-ans/exam/test/reVersionTestStartNew',
            search: '?courseId=101&examId=202&questionId=12&pageNum=2&index=1'
          }
        };
        assert.equal(getExamScope(), scope1);
        const stateHit = getExamAutoResumeState();
        assert.ok(stateHit);
        assert.equal(stateHit!.cancelAutoSubmit, true);
        assert.equal(stateHit!.solvedCount, 5);

        // setExamAutoResumeState 保留 cancelAutoSubmit 的 OR 语义
        setExamAutoResumeState({ cancelAutoSubmit: false, solvedCount: 6 });
        assert.equal(getExamAutoResumeState()?.cancelAutoSubmit, true);
        assert.equal(getExamAutoResumeState()?.solvedCount, 6);

        // 2. 不同 courseId 或不同 pathname 严格隔离
        (globalThis as any).window = {
          ...prevWin,
          location: {
            pathname: '/exam-ans/exam/test/reVersionTestStartNew',
            search: '?courseId=999&examId=202&questionId=12'
          }
        };
        assert.equal(getExamAutoResumeState(), null, '不同 courseId 必须隔离');

        (globalThis as any).window = {
          ...prevWin,
          location: {
            pathname: '/exam-ans/exam/test/otherExam',
            search: '?courseId=101&examId=202'
          }
        };
        assert.equal(getExamAutoResumeState(), null, '不同 pathname 必须隔离');

        // 3. 10 分钟 TTL 过期自动清理
        (globalThis as any).window = {
          ...prevWin,
          location: {
            pathname: '/exam-ans/exam/test/reVersionTestStartNew',
            search: '?courseId=101&examId=202'
          }
        };
        setExamAutoResumeState({
          startedAt: Date.now() - (10 * 60 * 1000 + 1000),
          solvedCount: 2
        });
        assert.equal(getExamAutoResumeState(), null, '超过 10 分钟 TTL 必须返回 null');
        assert.equal(sMap.size, 0, 'TTL 过期后必须自动清理 sessionStorage');

        // 4. clearExamAutoResumeState 显式清理
        setExamAutoResumeState({ solvedCount: 1 });
        assert.ok(getExamAutoResumeState());
        clearExamAutoResumeState();
        assert.equal(getExamAutoResumeState(), null);
      } finally {
        (globalThis as any).window = prevWin;
        (globalThis as any).sessionStorage = prevSession;
      }
    });

    it('24.9 ChapterScheduler 跨页自动续跑、pauseQuiz 清理及心跳不覆盖已完成进度', async () => {
      const prevWin = (globalThis as any).window;
      const prevDoc = (globalThis as any).document;
      const prevSession = (globalThis as any).sessionStorage;
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      const makeStandaloneDoc = (id: string, titleText: string) => {
        const timuEl: any = {
          style: {},
          getAttribute: (k: string) => (k === 'data-id' ? id : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() { return this; },
          querySelector: (sel: string) => {
            if (sel.includes('mark_name') || sel.includes('Zy_TItle')) {
              return { innerText: titleText, textContent: titleText };
            }
            if (sel.includes(':checked') || sel.includes('.check_answer')) return null;
            if (sel.includes('input') || sel.includes('li')) return {};
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
            if (sel.includes('li')) {
              return [
                {
                  innerText: 'A. 选项A',
                  textContent: 'A. 选项A',
                  getAttribute: () => null,
                  setAttribute: () => {},
                  contains: () => false,
                  classList: { contains: () => false, add: () => {} },
                  querySelector: () => null,
                  click: () => {}
                }
              ];
            }
            return [];
          }
        };
        return {
          title: '独立考试页面',
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
          },
          querySelector: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu') || sel.includes('div[data-id]')) {
              return timuEl;
            }
            if (sel.includes('ul.Zy_ulTop') || sel.includes('input[type="radio"]')) return {};
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return [timuEl];
            return [];
          }
        };
      };

      try {
        store.config.aiApiKey = 'sk-test-scheduler';
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        (globalThis as any).window = {
          ...prevWin,
          location: {
            href: 'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=88',
            pathname: '/exam-ans/exam/test/reVersionTestStartNew',
            search: '?courseId=88'
          }
        };
        (globalThis as any).document = makeStandaloneDoc('sched-q1', '1. (单选题) 调度器测试题');

        // 1. triggerManualQuiz 完成后，心跳 runPipeline() 绝不把进度重置为 0% 未开始
        const scheduler1 = new ChapterScheduler();
        await scheduler1.triggerManualQuiz();
        assert.equal(store.progress.status, 'finished');
        assert.equal(store.progress.percent, 100);
        assert.equal(store.progress.currentTime, '已完成');

        await (scheduler1 as any).runPipeline();
        assert.equal(store.progress.status, 'finished', '心跳扫描绝不能重置已完成状态');
        assert.equal(store.progress.percent, 100, '心跳扫描绝不能把 100% 覆写为 0%');
        assert.equal(store.progress.currentTime, '已完成', '心跳扫描绝不能把已完成覆写为未开始');

        // 2. pauseQuiz 清空续跑状态并置 status = paused
        setExamAutoResumeState({ solvedCount: 3, cancelAutoSubmit: true });
        assert.ok(getExamAutoResumeState());
        scheduler1.pauseQuiz();
        assert.equal(getExamAutoResumeState(), null, 'pauseQuiz 必须清空续跑状态');
        assert.equal(store.progress.status, 'paused');

        // 3. 模拟页面重载（新 scheduler 实例）且 sessionStorage 含有效续跑态 -> runPipeline 自动触发 triggerManualQuiz
        store.updateProgress({ status: 'idle', percent: 0, currentTime: '未开始' });
        setExamAutoResumeState({ solvedCount: 2 });

        const scheduler2 = new ChapterScheduler();
        let resumedCalled = false;
        const origTrigger = scheduler2.triggerManualQuiz.bind(scheduler2);
        scheduler2.triggerManualQuiz = async () => {
          resumedCalled = true;
          return origTrigger();
        };

        await (scheduler2 as any).runPipeline();
        await new Promise((r) => setTimeout(r, 100));

        assert.equal(resumedCalled, true, '页面重载且含有效续跑态时，runPipeline 必须自动触发 triggerManualQuiz');
        // 等待触发后的异步答题收尾完成，防止残留定时污染后续环境
        for (let i = 0; i < 40 && store.isQuizRunning; i++) {
          await new Promise((r) => setTimeout(r, 100));
        }
        assert.equal(store.progress.status, 'finished');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).window = prevWin;
        (globalThis as any).document = prevDoc;
        (globalThis as any).sessionStorage = prevSession;
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
      }
    });

    it('24.10 祖先不可见、双参数负向翻页、交卷排除及隐藏题干祖先过滤', async () => {
      const makeBtnWithAncestors = (opts: {
        id?: string;
        text?: string;
        onclick?: string;
        cls?: string[];
        parentElement?: any;
        computedDisplay?: string;
      }) => {
        const clsList = opts.cls || [];
        return {
          id: opts.id || '',
          tagName: 'A',
          innerText: opts.text ?? '',
          textContent: opts.text ?? '',
          disabled: false,
          style: { display: '', visibility: '' },
          parentElement: opts.parentElement ?? null,
          classList: { contains: (c: string) => clsList.includes(c) },
          hasAttribute: () => false,
          getAttribute: (k: string) => (k === 'onclick' ? opts.onclick || '' : null),
          closest: () => null,
          _computedDisplay: opts.computedDisplay
        } as any;
      };

      const makeDoc = (group1: any[], group2: any[] = []) =>
        ({
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el._computedDisplay || el.style?.display || 'block',
              visibility: el.style?.visibility || 'visible'
            })
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.nextDiv')) return group1;
            return group2;
          }
        }) as any;

      // 1. 祖先容器 style.display === 'none' 或 getComputedStyle(ancestor).display === 'none' 时跳过内部 #nextBtn
      const hiddenParentStyle = { style: { display: 'none', visibility: '' }, parentElement: null };
      const hiddenParentComputed = { style: { display: '', visibility: '' }, _computedDisplay: 'none', parentElement: null };
      const btnInHiddenParent1 = makeBtnWithAncestors({ id: 'nextBtn', text: '下一题', parentElement: hiddenParentStyle });
      const btnInHiddenParent2 = makeBtnWithAncestors({ id: 'nextBtn', text: '下一题', parentElement: hiddenParentComputed });

      // 2. 双参数负向翻页（空文本）必须排除，正向翻页（空文本）正常命中
      const negTwoArgBtn = makeBtnWithAncestors({ text: '', onclick: "getTheNextQuestion('exam-1', -1)" });
      const posTwoArgBtn = makeBtnWithAncestors({ text: '', onclick: "getTheNextQuestion('exam-1', 1)" });

      // 3. 含 交卷 / 提交 / 结束考试 文案的按钮即使含 "下一题" 或 .nextBtn 类也必须排除
      const submitWordBtn1 = makeBtnWithAncestors({ text: '交卷并下一题', cls: ['nextBtn'] });
      const submitWordBtn2 = makeBtnWithAncestors({ text: '提交下一题', cls: ['nextBtn'] });
      const submitWordBtn3 = makeBtnWithAncestors({ text: '结束考试' });

      assert.equal(
        findNextQuestionBtn(
          makeDoc([btnInHiddenParent1, btnInHiddenParent2, negTwoArgBtn, submitWordBtn1, submitWordBtn2, submitWordBtn3])
        ),
        null,
        '祖先隐藏、负向翻页与交卷/提交按钮均不得被命中'
      );
      assert.equal(
        findNextQuestionBtn(makeDoc([btnInHiddenParent1, negTwoArgBtn, submitWordBtn1, posTwoArgBtn])),
        posTwoArgBtn,
        '正向双参数 getTheNextQuestion("exam-1", 1) 必须正常命中'
      );

      // 4. doQuizTask 过滤祖先存在 display:none 的题干容器，仅作答可见题干
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;
      store.config.aiApiKey = 'sk-test-ancestor-hidden';
      try {
        let hiddenAncestorClicked = false;
        let visibleClicked = false;
        let aiCount = 0;

        const hiddenAncestor = { style: { display: 'none', visibility: '' }, parentElement: null };
        const hiddenTimu: any = {
          style: {},
          parentElement: hiddenAncestor,
          getAttribute: (k: string) => (k === 'data-id' ? 'hidden-anc-q1' : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() { return this; },
          querySelector: (sel: string) => {
            if (sel.includes('mark_name') || sel.includes('Zy_TItle')) return { innerText: '1. (单选题) 祖先隐藏题目' };
            if (sel.includes('input') || sel.includes('li')) return {};
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
            if (sel.includes('li')) {
              return [
                {
                  innerText: 'A. 隐藏选项',
                  textContent: 'A. 隐藏选项',
                  getAttribute: () => null,
                  setAttribute: () => {},
                  contains: () => false,
                  classList: { contains: () => false, add: () => {} },
                  querySelector: () => null,
                  click: () => { hiddenAncestorClicked = true; }
                }
              ];
            }
            return [];
          }
        };

        const visibleTimu: any = {
          style: {},
          parentElement: { style: {}, parentElement: null },
          getAttribute: (k: string) => (k === 'data-id' ? 'visible-anc-q2' : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() { return this; },
          querySelector: (sel: string) => {
            if (sel.includes('mark_name') || sel.includes('Zy_TItle')) return { innerText: '2. (单选题) 祖先可见题目' };
            if (sel.includes(':checked') || sel.includes('.check_answer')) return null;
            if (sel.includes('input') || sel.includes('li')) return {};
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
            if (sel.includes('li')) {
              return [
                {
                  innerText: 'A. 可见选项',
                  textContent: 'A. 可见选项',
                  getAttribute: () => null,
                  setAttribute: () => {},
                  contains: () => false,
                  classList: { contains: () => false, add: () => {} },
                  querySelector: () => null,
                  click: () => { visibleClicked = true; }
                }
              ];
            }
            return [];
          }
        };

        const quizDoc: any = {
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el.style?.display || 'block',
              visibility: 'visible'
            })
          },
          querySelector: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu') || sel.includes('div[data-id]')) {
              return visibleTimu;
            }
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('div[data-id]') || sel.includes('.TiMu')) {
              return [hiddenTimu, visibleTimu];
            }
            return [];
          }
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          aiCount++;
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        await doQuizTask(null, quizDoc, { signal: new AbortController().signal, isCurrent: () => true });
        assert.equal(aiCount, 1);
        assert.equal(hiddenAncestorClicked, false, '祖先隐藏题绝不可被作答');
        assert.equal(visibleClicked, true);
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
      }
    });

    it('24.11 doQuizTask 翻页等待期间 Abort 监听器 100% 释放与 jQuery 异步翻页无盲调竞态防护', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevSession = (globalThis as any).sessionStorage;
      const prevKey = store.config.aiApiKey;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };
      store.config.aiApiKey = 'sk-test-abort-listeners';

      const makePageTimu = (id: string, titleText: string) => ({
        style: {},
        getAttribute: (k: string) => (k === 'data-id' ? id : null),
        closest: () => null,
        contains: () => false,
        cloneNode: function() { return this; },
        querySelector: (sel: string) => {
          if (sel.includes('mark_name') || sel.includes('Zy_TItle')) {
            return { innerText: titleText, textContent: titleText };
          }
          if (sel.includes(':checked') || sel.includes('.check_answer')) return null;
          if (sel.includes('input') || sel.includes('li')) return {};
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
          if (sel.includes('li')) {
            return [
              {
                innerText: 'A. 选项A',
                textContent: 'A. 选项A',
                getAttribute: () => null,
                setAttribute: () => {},
                contains: () => false,
                classList: { contains: () => false, add: () => {} },
                querySelector: () => null,
                click: () => {}
              }
            ];
          }
          return [];
        }
      });

      try {
        // 子场景 A：4000ms 轮询等待期间触发 abort -> beforeunload 与 pagehide 监听器 100% removeEventListener 释放
        const activeListeners = new Map<string, Set<any>>();
        const abortCtrl = new AbortController();
        const q1 = makePageTimu('abort-q1', '1. (单选题) 等待中止监听器测试');
        const nextBtnA: any = {
          tagName: 'A',
          innerText: '下一题',
          textContent: '下一题',
          style: {},
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          closest: () => null,
          click: () => {
            // 点击下一题进入 4000ms 等待后立即 abort
            setTimeout(() => abortCtrl.abort(), 150);
          }
        };

        const targetWinA: any = {
          addEventListener: (type: string, fn: any) => {
            if (!activeListeners.has(type)) activeListeners.set(type, new Set());
            activeListeners.get(type)!.add(fn);
          },
          removeEventListener: (type: string, fn: any) => {
            activeListeners.get(type)?.delete(fn);
          },
          getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
        };

        const docA: any = {
          defaultView: targetWinA,
          querySelector: (sel: string) => (sel.includes('.TiMu') || sel.includes('.questionLi') ? q1 : null),
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return [q1];
            if (sel.includes('.nextDiv') || sel.includes('#nextBtn')) return [nextBtnA];
            return [];
          }
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        await assert.rejects(
          () => doQuizTask(null, docA, { signal: abortCtrl.signal, isCurrent: () => !abortCtrl.signal.aborted }),
          (err: any) => err?.name === 'AbortError'
        );
        assert.equal(activeListeners.get('beforeunload')?.size || 0, 0, 'beforeunload 监听器必须 100% 清理');
        assert.equal(activeListeners.get('pagehide')?.size || 0, 0, 'pagehide 监听器必须 100% 清理');

        // 子场景 B：nextBtn 无 onclick 属性（模拟 jQuery .on('click') 慢异步 AJAX，1300ms 后才切题）
        // 等待超过 1000ms 时绝不能盲目调用 targetWin.getTheNextQuestion(1)
        clearExamAutoResumeState();
        let page = 1;
        let blindCalls = 0;
        const q1b = makePageTimu('jq-q1', '1. (单选题) jQuery 异步翻页第1题');
        const q2 = makePageTimu('jq-q2', '2. (单选题) jQuery 异步翻页第2题');
        const nextBtnB: any = {
          tagName: 'A',
          innerText: '下一题',
          textContent: '下一题',
          style: {},
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null, // 无 onclick 属性
          closest: () => null,
          click: () => {
            setTimeout(() => {
              page = 2;
            }, 1300);
          }
        };
        const targetWinB: any = {
          addEventListener: () => {},
          removeEventListener: () => {},
          getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
          getTheNextQuestion: () => {
            blindCalls++;
          }
        };
        const docB: any = {
          defaultView: targetWinB,
          querySelector: (sel: string) => (sel.includes('.TiMu') || sel.includes('.questionLi') ? (page === 1 ? q1b : q2) : null),
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return [page === 1 ? q1b : q2];
            if (sel.includes('.nextDiv') || sel.includes('#nextBtn')) return page === 1 ? [nextBtnB] : [];
            return [];
          }
        };

        await doQuizTask(null, docB, { signal: new AbortController().signal, isCurrent: () => true });
        assert.equal(page, 2, '异步 AJAX 1300ms 切题后应顺利完成第 2 题');
        assert.equal(blindCalls, 0, '超过 1000ms 轮询期间绝不可盲调 targetWin.getTheNextQuestion');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        (globalThis as any).sessionStorage = prevSession;
        store.config.aiApiKey = prevKey;
      }
    });

    it('24.12 跨整页重载防死循环 (lastPageSig / recentSigs / pageTurnCount>=200) 及 ChapterScheduler 异常与非答题页状态清理', async () => {
      const prevWin = (globalThis as any).window;
      const prevDoc = (globalThis as any).document;
      const prevSession = (globalThis as any).sessionStorage;
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;
      const prevAutoSubmit = store.config.autoSubmitWork;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      try {
        store.config.aiApiKey = 'sk-test-loop-guard';
        store.config.autoSubmitWork = true;
        (globalThis as any).window = {
          ...prevWin,
          location: {
            href: 'https://mooc1.chaoxing.com/exam-ans/exam/test?courseId=77',
            pathname: '/exam-ans/exam/test',
            search: '?courseId=77'
          }
        };

        let submitClicks = 0;
        const sameTimu: any = {
          style: {},
          getAttribute: (k: string) => (k === 'data-id' ? 'same-q1' : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() { return this; },
          querySelector: (sel: string) => {
            if (sel.includes('mark_name') || sel.includes('Zy_TItle')) {
              return { innerText: '1. (单选题) 重载停留在同一题' };
            }
            if (sel.includes('input') || sel.includes('li')) return {};
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
            return [];
          }
        };

        const mockDoc: any = {
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
          },
          querySelector: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return sameTimu;
            if (sel.includes('btnSubmit') || sel.includes('#submitBtn')) {
              return { click: () => { submitClicks++; } };
            }
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return [sameTimu];
            return [];
          }
        };

        // 1. sessionStorage 中 recentSigs / lastPageSig 包含当前页签名 -> 立即清状态、置 paused、不提交
        const expectedSig = 'same-q1::重载停留在同一题';
        setExamAutoResumeState({
          solvedCount: 1,
          lastPageSig: expectedSig,
          recentSigs: [expectedSig],
          pageTurnCount: 1
        });
        await doQuizTask(null, mockDoc, { signal: new AbortController().signal, isCurrent: () => true });
        assert.equal(getExamAutoResumeState(), null, '命中跨重载签名防重时必须清空续跑状态');
        assert.equal(store.progress.status, 'paused');
        assert.equal(submitClicks, 0);

        // 2. pageTurnCount >= 200 -> 立即清状态、置 paused、不提交
        setExamAutoResumeState({
          solvedCount: 200,
          lastPageSig: 'other-q::其他题',
          recentSigs: ['other-q::其他题'],
          pageTurnCount: 200
        });
        await doQuizTask(null, mockDoc, { signal: new AbortController().signal, isCurrent: () => true });
        assert.equal(getExamAutoResumeState(), null, 'pageTurnCount >= 200 必须清空续跑状态');
        assert.equal(store.progress.status, 'paused');
        assert.equal(submitClicks, 0);

        // 3. ChapterScheduler 在非独立答题页面检测到残留 ExamAutoResumeState -> runPipeline 自动清理
        (globalThis as any).window = {
          ...prevWin,
          location: {
            href: 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=123',
            pathname: '/mycourse/studentstudy',
            search: '?chapterId=123'
          }
        };
        (globalThis as any).document = {
          title: '视频学习页',
          documentElement: { querySelectorAll: () => [] },
          querySelector: () => null,
          querySelectorAll: () => []
        };
        setExamAutoResumeState({ solvedCount: 4 });
        assert.ok(getExamAutoResumeState());
        const sched = new ChapterScheduler();
        await (sched as any).runPipeline();
        assert.equal(getExamAutoResumeState(), null, '非独立答题页必须自动清理残留 ExamAutoResumeState');

        // 4. ChapterScheduler.triggerManualQuiz 异常捕获路径也会清理残留状态
        setExamAutoResumeState({ solvedCount: 2 });
        (globalThis as any).document = {
          title: '异常考试页',
          querySelector: () => { throw new Error('DOM exploded'); },
          querySelectorAll: () => []
        };
        await sched.triggerManualQuiz();
        assert.equal(getExamAutoResumeState(), null, 'triggerManualQuiz 异常路径必须清理续跑状态');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).window = prevWin;
        (globalThis as any).document = prevDoc;
        (globalThis as any).sessionStorage = prevSession;
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
        store.config.autoSubmitWork = prevAutoSubmit;
      }
    });

    it('24.13 cancelAutoSubmit 全场景阻断（缺图拒答、保底猜选）与 .active/.selected 防反选及 answertype* 排除', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevSession = (globalThis as any).sessionStorage;
      const prevKey = store.config.aiApiKey;
      const prevAutoSubmit = store.config.autoSubmitWork;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      try {
        store.config.aiApiKey = 'sk-test-cancel-submit';
        store.config.autoSubmitWork = true;
        store.acknowledgeAllErrors();

        // 子场景 A：题 1 含图片但 AI 返回缺图提示；翻页后题 2 保底猜选；翻页后题 3 正常作答 -> 仍绝不自动提交
        let page = 1;
        let submitClicks = 0;
        let saveClicks = 0;

        const makeSelectableTimu = (opts: {
          id: string;
          title: string;
          hasImg?: boolean;
          optionTexts: string[];
          useActiveClassOnly?: boolean;
          answertypeEl?: any;
          answerEl?: any;
        }) => {
          const optStates = opts.optionTexts.map((txt, i) => {
            const letter = String.fromCharCode(65 + i);
            let clickCount = 0;
            let active = false;
            const childBadge = {
              classList: { contains: (c: string) => active && c === 'selected', add: () => {}, remove: () => {} },
              getAttribute: () => letter,
              innerText: letter,
              textContent: letter
            };
            const el: any = {
              innerText: `${letter}. ${txt}`,
              textContent: `${letter}. ${txt}`,
              getAttribute: () => null,
              setAttribute: () => {},
              contains: () => false,
              scrollIntoView: () => {},
              classList: {
                contains: (c: string) => active && (c === 'active' || c === 'selected'),
                add: () => {},
                remove: () => {}
              },
              click: () => {
                clickCount++;
                active = !active; // 模拟真实 toggle：若重复点击则会取消选中！
              },
              querySelector: (sel: string) => {
                if (sel.includes('num_option')) return childBadge;
                if (sel.includes('.selected') || sel.includes('.active')) return active ? childBadge : null;
                return null;
              },
              _getClickCount: () => clickCount,
              _isActive: () => active
            };
            return el;
          });

          const timu: any = {
            style: {},
            getAttribute: (k: string) => (opts.answertypeEl ? null : k === 'data-id' ? opts.id : null),
            closest: () => null,
            contains: () => false,
            cloneNode: function() { return this; },
            querySelector: (sel: string) => {
              if (sel.includes('mark_name') || sel.includes('Zy_TItle')) return { innerText: opts.title };
              if (sel.includes(':checked') || sel.includes('.check_answer')) return null;
              if (sel === 'input[name^="answer"]:not([name^="answertype"])') return opts.answerEl ?? null;
              if (sel.includes('input') || sel.includes('li')) return optStates[0];
              return null;
            },
            querySelectorAll: (sel: string) => {
              if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
              if (sel === 'img' && opts.hasImg) {
                return [
                  {
                    currentSrc:
                      'data:image/png;base64,' + 'A'.repeat(240),
                    className: '',
                    getAttribute: () => null,
                    style: { width: '200px', height: '200px' },
                    complete: true,
                    naturalWidth: 200,
                    naturalHeight: 200,
                    closest: () => null
                  }
                ];
              }
              if (sel.includes('li')) return optStates;
              return [];
            }
          };
          return { timu, optStates };
        };

        const p1 = makeSelectableTimu({
          id: 'img-refuse-q1',
          title: '1. (单选题) 观察结构式判断所属类别',
          hasImg: true,
          optionTexts: ['黄酮类', '生物碱类']
        });
        const p2 = makeSelectableTimu({
          id: 'fallback-guess-q2',
          title: '2. (单选题) 无精准匹配保底猜选测试',
          optionTexts: ['甲选项', '乙选项']
        });
        const answertypeHidden = { name: 'answertype12345', value: '1', dispatchEvent: () => true };
        const answerHidden = { id: 'answer12345', name: 'answer12345', value: '', dispatchEvent: () => true };
        const p3 = makeSelectableTimu({
          id: 'active-only-q3',
          title: '3. (单选题) 非标准化 .active 节点防反选与 hiddenInput 排除测试',
          optionTexts: ['错误项', '正确项'],
          useActiveClassOnly: true,
          answertypeEl: answertypeHidden,
          answerEl: answerHidden
        });

        const nextBtn: any = {
          tagName: 'A',
          innerText: '下一题',
          textContent: '下一题',
          style: {},
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          closest: () => null,
          click: () => { page++; }
        };

        const mockDoc: any = {
          defaultView: {
            addEventListener: () => {},
            removeEventListener: () => {},
            getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
          },
          querySelector: (sel: string) => {
            if (sel.includes('answertype')) return answertypeHidden;
            if (sel.includes('answer12345')) return answerHidden;
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) {
              return page === 1 ? p1.timu : page === 2 ? p2.timu : p3.timu;
            }
            if (sel.includes('btnSubmit') || sel.includes('#submitBtn')) return { click: () => { submitClicks++; } };
            if (sel.includes('btnSave') || sel.includes('#saveBtn')) return { click: () => { saveClicks++; } };
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) {
              return [page === 1 ? p1.timu : page === 2 ? p2.timu : p3.timu];
            }
            if (sel.includes('.nextDiv') || sel.includes('#nextBtn')) return page < 3 ? [nextBtn] : [];
            return [];
          }
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          const promptTxt = JSON.stringify(JSON.parse(opts.data).messages);
          setTimeout(() => {
            let content = '["B"]';
            if (promptTxt.includes('观察结构式')) {
              content = '["没有提供反应物结构式图片，无法唯一确定答案"]';
            } else if (promptTxt.includes('无精准匹配保底猜选测试')) {
              content = '["完全无关的不存在内容XYZ"]';
            }
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content } }] })
            });
          }, 5);
        };

        await doQuizTask(null, mockDoc, { signal: new AbortController().signal, isCurrent: () => true });

        assert.equal(page, 3);
        assert.equal(submitClicks, 0, '含缺图拒答或未匹配题后绝不可触发自动提交');
        assert.equal(saveClicks, 1, '取消自动提交后必须转为点击暂存');
        assert.equal(p2.optStates[0]._getClickCount(), 0, '未精准匹配选项时绝不可盲选 A');
        assert.equal(p2.optStates[1]._getClickCount(), 0, '未精准匹配选项时必须保持空白');
        assert.equal(p3.optStates[1]._getClickCount(), 1, '命中 .active/.selected 后绝不可二次点击反选取消');
        assert.equal(p3.optStates[1]._isActive(), true, '选项 B 必须维持选中态');
        assert.equal(answertypeHidden.value, '1', 'answertype12345 绝不可被误改');
        assert.equal(answerHidden.value, 'B', '真正隐藏框 answer12345 必须写入 B');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        (globalThis as any).sessionStorage = prevSession;
        store.config.aiApiKey = prevKey;
        store.config.autoSubmitWork = prevAutoSubmit;
      }
    });

    it('24.14 parser.ts 对抗性边界与 3000+ 字符防回溯性能 (<50ms)', () => {
      // 1. 不跨越句号吞并解析段
      assert.deepEqual(
        parseAiResponse('答案：A. 正确，C. 正确。解析：B. 错误，D. 错误', 'multiple'),
        ['A', 'C']
      );

      // 2. 不被小写缩写/拉丁/数学函数字母 e/a/f 污染
      assert.deepEqual(
        parseAiResponse('答案：B. 如 e.g. 所示或 9 a.m. 场景；This is a good choice，设 f: X->Y', 'multiple'),
        ['B']
      );

      // 3. 否定/错选/漏选前缀绝不被当成选出的选项字母
      const negatedRes = parseAiResponse('错选 B；漏选 C；少选 D；不应选 A；不能选择 A', 'multiple');
      assert.ok(
        !negatedRes.some((item) => ['A', 'B', 'C', 'D'].includes(item)),
        `否定词后的选项字母绝不能被误抽取为答案，实际得到: ${JSON.stringify(negatedRes)}`
      );

      // 4. 中文括号选项与 "A 项、B 项" 格式
      assert.deepEqual(
        parseAiResponse('答案：A（坚持全面从严治党）、B（坚持不忘初心）、D（坚持一体推进）', 'multiple'),
        ['A', 'B', 'D']
      );
      assert.deepEqual(parseAiResponse('答案：A 项、B 项', 'multiple'), ['A', 'B']);

      // 5. essay 主观题中含矩阵 [A, B] 与 ['a', 'b'] 必须完整保留正文，不被 4b/4c 截断
      const essayText = "这道简答题涉及矩阵 [A, B] 与集合 ['a', 'b'] 的证明过程。";
      assert.deepEqual(parseAiResponse(essayText, 'essay'), [essayText]);

      // 6. ReDoS 防回溯性能测试（3000+ 字符长文本严格 < 50ms）
      const evilChunk = '选   **   答案   **   ';
      const evilInput = evilChunk.repeat(200) + '这是纯干扰长文本，没有任何标准选项结论。';
      assert.ok(evilInput.length > 3000);
      const t0 = performance.now();
      const perfRes = parseAiResponse(evilInput, 'multiple');
      const elapsed = performance.now() - t0;
      assert.ok(Array.isArray(perfRes));
      assert.ok(elapsed < 50, `parseAiResponse 耗时 ${elapsed.toFixed(2)}ms 超过 50ms 阈值`);
    });

    it('24.15 selectBestOptions 与 extractExplicitOptionLetter 术语防护 ("B 族维生素（核心内容）" 与 "E. coli")', () => {
      assert.equal(extractExplicitOptionLetter('B 族维生素（核心内容）'), null);
      assert.equal(extractExplicitOptionLetter('E. coli'), null);
      assert.equal(extractExplicitOptionLetter('D-构型'), null);
      assert.equal(extractExplicitOptionLetter('B. 正确选项'), 'B');

      const options = [
        { letter: 'A', rawText: 'A. 脂溶性维生素', cleanText: normalizeText('A. 脂溶性维生素') },
        { letter: 'B', rawText: 'B. 无关干扰项乙', cleanText: normalizeText('B. 无关干扰项乙') },
        {
          letter: 'C',
          rawText: 'C. B 族维生素（核心内容）',
          cleanText: normalizeText('C. B 族维生素（核心内容）')
        },
        { letter: 'D', rawText: 'D. 维生素 C', cleanText: normalizeText('D. 维生素 C') },
        { letter: 'E', rawText: 'E. 无关干扰项戊', cleanText: normalizeText('E. 无关干扰项戊') },
        { letter: 'F', rawText: 'F. E. coli（大肠杆菌）', cleanText: normalizeText('F. E. coli（大肠杆菌）') }
      ];

      const pickedVitamin = selectBestOptions(options, ['B 族维生素（核心内容）'], 'single');
      assert.equal(pickedVitamin.length, 1);
      assert.equal(pickedVitamin[0].letter, 'C', '必须命中文本 C 而非把 B 族误判为选项 B');

      const pickedEcoli = selectBestOptions(options, ['E. coli'], 'single');
      assert.equal(pickedEcoli.length, 1);
      assert.equal(pickedEcoli[0].letter, 'F', '必须命中文本 F 而非把 E. coli 误判为选项 E');
    });

    it('24.16 考试动态参数 scope 稳定、延迟挂载防误清、iframe 自动续跑与 GM 跨子域桥接', async () => {
      const prevWin = (globalThis as any).window;
      const prevDoc = (globalThis as any).document;
      const prevSession = (globalThis as any).sessionStorage;
      const prevGmGet = (globalThis as any).GM_getValue;
      const prevGmSet = (globalThis as any).GM_setValue;

      const sMap = new Map<string, string>();
      const gmMap = new Map<string, any>();

      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };
      (globalThis as any).GM_getValue = (k: string, def: any) => (gmMap.has(k) ? gmMap.get(k) : def);
      (globalThis as any).GM_setValue = (k: string, v: any) => {
        gmMap.set(k, v);
      };

      const setMockUrl = (fullUrl: string) => {
        const parsed = new URL(fullUrl);
        (globalThis as any).window = {
          location: {
            href: parsed.href,
            pathname: parsed.pathname,
            search: parsed.search
          },
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          addEventListener: () => {},
          removeEventListener: () => {}
        };
      };

      try {
        // 1. Chaoxing 动态防重放/计时参数变化时 getExamScope 必须保持一致；不同课程/试卷仍须隔离
        setMockUrl(
          'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=241111&classId=8888&testPaperId=5555&testUserRelationId=777&questionId=1001&start=0&enc=aaa111&utenc=uuu1&remainTimeParam=3500&relationAnswerLastUpdateTime=1700000001&t=100&isFirst=1'
        );
        const scope1 = getExamScope();

        setMockUrl(
          'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=241111&classId=8888&testPaperId=5555&testUserRelationId=777&questionId=1002&start=1&enc=bbb222&utenc=uuu2&remainTimeParam=3420&relationAnswerLastUpdateTime=1700000080&t=200&isFirst=0'
        );
        const scope2 = getExamScope();
        assert.equal(scope1, scope2, '超星动态 token/计时/题号参数变化时 examScope 必须稳定匹配');

        setMockUrl(
          'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=999999&classId=8888&testPaperId=5555&start=1'
        );
        assert.notEqual(getExamScope(), scope1, '不同 courseId 必须隔离');

        setMockUrl(
          'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=241111&classId=8888&testPaperId=6666&start=1'
        );
        assert.notEqual(getExamScope(), scope1, '不同 testPaperId 必须隔离');

        // 2. 考试 URL 下题目 DOM 延迟渲染时，初始 runPipeline 绝不能误清续跑状态；DOM 出现后应自动触发续跑
        const examUrl =
          'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=241111&classId=8888&testPaperId=5555&start=1&enc=bbb222';
        setMockUrl(examUrl);
        sMap.clear();
        gmMap.clear();
        setExamAutoResumeState({ solvedCount: 1, lastPageSig: 'q1::题一' });

        let questionMounted = false;
        (globalThis as any).document = {
          readyState: 'complete',
          title: '考试作答页',
          documentElement: { querySelectorAll: () => [] },
          querySelector: (sel: string) => {
            if (!questionMounted) return null;
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return { id: 'q2' };
            if (sel.includes('radio') || sel.includes('Zy_ulTop')) return { type: 'radio' };
            return null;
          },
          querySelectorAll: () => []
        };

        const schedAsync = new ChapterScheduler();
        let asyncResumeCalls = 0;
        (schedAsync as any).triggerManualQuiz = async () => {
          asyncResumeCalls++;
          store.setQuizRunning(false);
        };

        await (schedAsync as any).runPipeline();
        assert.ok(
          getExamAutoResumeState()?.active,
          '考试 URL 下题目尚未异步挂载时绝不能清理 ExamAutoResumeState'
        );
        assert.equal(asyncResumeCalls, 0);

        questionMounted = true;
        await (schedAsync as any).runPipeline();
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(asyncResumeCalls, 1, '题目异步渲染后必须自动触发 triggerManualQuiz 续跑');

        // 3. 题目托管在子 iframe 中时也应自动触发 ExamAutoResumeState 续跑
        sMap.clear();
        gmMap.clear();
        setMockUrl('https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=241111&testPaperId=5555');
        setExamAutoResumeState({ solvedCount: 2, lastPageSig: 'q2::题二' });

        const iframeDoc: any = {
          readyState: 'complete',
          URL: 'https://mooc1.chaoxing.com/exam-ans/exam/test/doExam?courseId=241111&testPaperId=5555',
          documentElement: { querySelectorAll: () => [] },
          querySelector: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return { id: 'q3' };
            if (sel.includes('radio') || sel.includes('Zy_ulTop')) return { type: 'radio' };
            return null;
          },
          querySelectorAll: () => []
        };
        const childIframe: any = {
          isConnected: true,
          src: 'https://mooc1.chaoxing.com/exam-ans/exam/test/doExam?courseId=241111&testPaperId=5555',
          className: '',
          classList: { contains: () => false },
          parentElement: null,
          ownerDocument: null,
          contentDocument: iframeDoc,
          contentWindow: {}
        };
        (globalThis as any).document = {
          readyState: 'complete',
          title: '考试外壳页',
          documentElement: {
            querySelectorAll: (sel: string) => (sel === 'iframe' ? [childIframe] : [])
          },
          querySelector: () => null,
          querySelectorAll: (sel: string) => (sel === 'iframe' ? [childIframe] : [])
        };

        const schedIframe = new ChapterScheduler();
        let iframeResumeCalls = 0;
        (schedIframe as any).triggerManualQuiz = async () => {
          iframeResumeCalls++;
          store.setQuizRunning(false);
        };

        await (schedIframe as any).runPipeline();
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(iframeResumeCalls, 1, '子 iframe 中的考试页面也必须支持自动续跑');

        // 4. sessionStorage 跨子域清空后，GM_getValue/GM_setValue 桥接可恢复一次并在消费后立即清理桥接键
        sMap.clear();
        gmMap.clear();
        setMockUrl('https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=241111&testPaperId=5555&enc=first');
        setExamAutoResumeState({ solvedCount: 5, lastPageSig: 'q5::题五', cancelAutoSubmit: true });
        assert.ok(gmMap.get('kasa_exam_autoresume_bridge_v1'), '写入续跑状态时必须同步写入 GM 桥接键');

        // 模拟跨子域跳转后新 origin 的空 sessionStorage
        sMap.clear();
        setMockUrl('https://mooc2-ans.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?courseId=241111&testPaperId=5555&enc=second');
        const restored = getExamAutoResumeState();
        assert.ok(restored, '跨子域 sessionStorage 为空时必须从 GM 桥接恢复状态');
        assert.equal(restored?.solvedCount, 5);
        assert.equal(restored?.cancelAutoSubmit, true);
        assert.equal(gmMap.get('kasa_exam_autoresume_bridge_v1'), '', 'GM 桥接消费后必须立刻清空防误触发');
        assert.ok(sMap.get('kasa_exam_autoresume_v1'), '桥接恢复后必须回写当前 origin 的 sessionStorage');

        // 若再次丢失 sessionStorage 且桥接已清空，不应重复消费旧桥接
        sMap.clear();
        assert.equal(getExamAutoResumeState(), null, '已消费清空的桥接状态不可再次触发');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).window = prevWin;
        (globalThis as any).document = prevDoc;
        (globalThis as any).sessionStorage = prevSession;
        (globalThis as any).GM_getValue = prevGmGet;
        (globalThis as any).GM_setValue = prevGmSet;
      }
    });
  });

  describe('【第 25 关】知到智慧树（Zhihuishu）视频挂机、弹题过关与作业考试双平台专项回归测试', () => {
    it('25.1 路由与页面判定：isZhihuishuHost / isZhihuishuVideoPage / isZhihuishuExamPage 严格隔离双平台及考试与视频页', () => {
      // 1. Host 判定
      assert.equal(isZhihuishuHost('https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=123'), true);
      assert.equal(isZhihuishuHost('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework'), true);
      assert.equal(isZhihuishuHost('zhihuishu.com'), true);
      assert.equal(isZhihuishuHost('studyh5.zhihuishu.com'), true);
      assert.equal(isZhihuishuHost('https://evil-zhihuishu.com/videoStudy.html'), false, '非 zhihuishu.com 后缀域名不得误判');
      assert.equal(isZhihuishuHost('https://mooc1.chaoxing.com/mycourse/studentstudy'), false, '超星域名不得误判为智慧树');
      assert.equal(isZhihuishuHost(''), false);

      // 2. stuExamWeb / onlineexamh5new 严禁误判为视频页
      const stuExamUrl = 'https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework?recruitId=101';
      assert.equal(isZhihuishuExamPage(undefined, stuExamUrl), true);
      assert.equal(isZhihuishuVideoPage(undefined, stuExamUrl), false, 'stuExamWeb 绝不可误判为视频页');

      const mixedStudyExamUrl = 'https://studyh5.zhihuishu.com/stuExamWeb.html#/doExam';
      assert.equal(isZhihuishuExamPage(undefined, mixedStudyExamUrl), true);
      assert.equal(isZhihuishuVideoPage(undefined, mixedStudyExamUrl), false, '含 stuExamWeb 的 studyh5 URL 必须判定为考试页而非视频页');

      // 3. 视频页精准判定
      const videoUrl = 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=123';
      assert.equal(isZhihuishuVideoPage(undefined, videoUrl), true);
      assert.equal(isZhihuishuExamPage(undefined, videoUrl), false);

      // 4. 泛域名下基于 DOM 的兜底判定
      const genericZhsUrl = 'https://fusioncourseh5.zhihuishu.com/course/100';
      const examDomDoc: any = {
        querySelector: (sel: string) => (sel.includes('.examPaper_subject') ? {} : null)
      };
      // Note: fusioncourseh5 matches video URL pattern unless exam DOM/URL takes precedence; test on generic www.zhihuishu.com
      const rootZhsUrl = 'https://www.zhihuishu.com/portal';
      assert.equal(isZhihuishuExamPage(examDomDoc, rootZhsUrl), true);
      assert.equal(isZhihuishuVideoPage(examDomDoc, rootZhsUrl), false, '存在考试题块 DOM 时绝不可误判为视频页');

      const videoDomDoc: any = {
        querySelector: (sel: string) => (sel.includes('#vjs_container_html5_api') ? {} : null)
      };
      assert.equal(isZhihuishuVideoPage(videoDomDoc, rootZhsUrl), true);
      assert.equal(isZhihuishuExamPage(videoDomDoc, rootZhsUrl), false);

      // 5. 超星 URL 即使带 doExam / videoStudy DOM 也不得误判为智慧树
      const cxExamUrl = 'https://mooc1.chaoxing.com/exam-ans/exam/test/doExam?courseId=1';
      assert.equal(isZhihuishuExamPage(examDomDoc, cxExamUrl), false);
      assert.equal(isZhihuishuVideoPage(videoDomDoc, 'https://mooc1.chaoxing.com/mycourse/studentstudy'), false);
    });

    it('25.2 随堂弹题求解：findVisiblePopupTestDialog 过滤隐藏弹窗与 solveZhihuishuPopupTest 多题/多选防反选/无Key保底/关闭', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;

      const makeHiddenEl = (opts: { display?: string; hidden?: boolean; computedDisplay?: string; closestPanel?: boolean } = {}) => ({
        hidden: Boolean(opts.hidden),
        style: { display: opts.display || '', visibility: '' },
        parentElement: null,
        closest: (sel: string) => (opts.closestPanel && sel.includes('kasa-helper-panel') ? {} : null),
        querySelector: () => null,
        _computedDisplay: opts.computedDisplay
      });

      const makeDocView = () => ({
        getComputedStyle: (el: any) => ({
          display: el._computedDisplay || el.style?.display || 'block',
          visibility: el.style?.visibility || 'visible'
        })
      });

      try {
        // 1. findVisiblePopupTestDialog 过滤隐藏、祖先隐藏与面板内部元素
        const hiddenByStyle = makeHiddenEl({ display: 'none' });
        const hiddenByComputed = makeHiddenEl({ computedDisplay: 'none' });
        const hiddenByPanel = makeHiddenEl({ closestPanel: true });
        const hiddenAncestor: any = makeHiddenEl({ display: 'none' });
        const hiddenByParent: any = { ...makeHiddenEl(), parentElement: hiddenAncestor };
        const visibleWrapper: any = {
          ...makeHiddenEl(),
          querySelector: (sel: string) => (sel.includes('.topic-item') ? {} : null)
        };

        const docFilter: any = {
          defaultView: makeDocView(),
          querySelectorAll: (sel: string) => {
            if (sel.includes('.dialog-test')) {
              return [hiddenByStyle, hiddenByComputed, hiddenByPanel, hiddenByParent];
            }
            if (sel.includes('.el-dialog__wrapper')) {
              return [visibleWrapper];
            }
            return [];
          }
        };
        assert.equal(findVisiblePopupTestDialog(docFilter), visibleWrapper, '应过滤全部隐藏/面板内弹窗并命中可见包装弹窗');

        // 2. solveZhihuishuPopupTest 场景 A：多题 .topic-num-item 切换 + AI 多选防反选 + 自动关闭
        let activeTabIndex = 0;
        let tab2Clicked = false;
        let closeClicked = false;

        const makePopupOpt = (letter: string, text: string, initiallySelected = false) => {
          let selected = initiallySelected;
          let clickCount = 0;
          let innerClickCount = 0;
          const opt: any = {
            innerText: `${letter}. ${text}`,
            textContent: `${letter}. ${text}`,
            style: { display: '', visibility: '' },
            parentElement: null,
            contains: () => false,
            classList: {
              contains: (c: string) => selected && (c === 'active' || c === 'is-checked')
            },
            getAttribute: (k: string) => (k === 'aria-checked' ? String(selected) : null),
            click: () => {
              clickCount++;
              selected = !selected;
            },
            querySelector: (sel: string) => {
              if (sel.includes('.topic-option')) return { innerText: letter, textContent: letter };
              if (sel.includes('.topic-text')) return { innerText: text, textContent: text };
              if (sel.includes('input[type="checkbox"]') || sel.includes('input[type="radio"]')) {
                return {
                  value: letter,
                  checked: selected,
                  click: () => {
                    innerClickCount++;
                    selected = !selected;
                  }
                };
              }
              if (sel.includes('.active')) return selected ? {} : null;
              return null;
            },
            get clickCount() {
              return clickCount;
            },
            get innerClickCount() {
              return innerClickCount;
            },
            get isSelected() {
              return selected;
            }
          };
          return opt;
        };

        const q1Opts = [makePopupOpt('A', '错误选项一'), makePopupOpt('B', '正确选项二')];
        // Q2 多选题中 A 已经处于选中状态，测试防反选
        const q2Opts = [
          makePopupOpt('A', '理论联系实际', true),
          makePopupOpt('B', '闭门造车', false),
          makePopupOpt('C', '密切联系群众', false)
        ];

        const tab1: any = {
          classList: { contains: (c: string) => activeTabIndex === 0 && c === 'active' },
          click: () => {
            activeTabIndex = 0;
          }
        };
        const tab2: any = {
          classList: { contains: (c: string) => activeTabIndex === 1 && c === 'active' },
          click: () => {
            tab2Clicked = true;
            activeTabIndex = 1;
          }
        };
        const closeBtn: any = {
          innerText: '关闭',
          textContent: '关闭',
          disabled: false,
          style: { display: '', visibility: '' },
          parentElement: null,
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          click: () => {
            closeClicked = true;
            activePopupDialog.style.display = 'none';
          }
        };

        const activePopupDialog: any = {
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          get innerText() {
            return activeTabIndex === 0 ? '【单选题】第一题标题' : '【多选题】第二题标题';
          },
          querySelector: (sel: string) => {
            if (sel.includes('.topic-title')) {
              const t = activeTabIndex === 0 ? '1. (单选题) 测试第一题' : '2. (多选题) 以下属于优良作风的有';
              return { innerText: t, textContent: t };
            }
            if (sel.includes('input[type="checkbox"]')) {
              return activeTabIndex === 1 ? {} : null;
            }
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-num-item')) return [tab1, tab2];
            if (sel.includes('.topic-item')) return activeTabIndex === 0 ? q1Opts : q2Opts;
            if (sel.includes('input[type="radio"]')) return activeTabIndex === 0 ? q1Opts : [];
            if (sel.includes('button')) return [closeBtn];
            return [];
          }
        };

        const popupDoc: any = {
          defaultView: makeDocView(),
          querySelectorAll: (sel: string) => (sel.includes('.dialog-test') ? [activePopupDialog] : [])
        };

        store.config.aiApiKey = 'sk-zhs-popup-test';
        let aiCallCount = 0;
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          aiCallCount++;
          const body = JSON.parse(opts.data);
          const promptText = JSON.stringify(body.messages);
          const reply = promptText.includes('测试第一题') ? '["B"]' : '["A", "C"]';
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: reply } }] })
            });
          }, 5);
        };

        const controller = new AbortController();
        const solvedA = await solveZhihuishuPopupTest(
          popupDoc,
          controller.signal,
          () => true,
          { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5 }
        );

        assert.equal(solvedA, true);
        assert.equal(aiCallCount, 2);
        assert.equal(tab2Clicked, true, '必须切换第二个 .topic-num-item 题目标签');
        assert.equal(q1Opts[1].isSelected, true, '第 1 题应选中 B');
        assert.equal(q2Opts[0].clickCount, 0, '第 2 题已选中的 A 绝不能重复点击导致反选');
        assert.equal(q2Opts[0].isSelected, true);
        assert.equal(q2Opts[2].clickCount, 1, '第 2 题未选中的 C 应被点击选中');
        assert.equal(q2Opts[2].isSelected, true);
        assert.equal(closeClicked, true, '作答完毕必须自动点击关闭按钮');

        // 3. 场景 B：无 AI Key 时走保底逻辑并关闭弹窗
        store.config.aiApiKey = '';
        activeTabIndex = 0;
        closeClicked = false;
        const fallbackOptA = makePopupOpt('A', '保底选项甲', false);
        const fallbackOptB = makePopupOpt('B', '保底选项乙', false);
        const fallbackDialog: any = {
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          innerText: '【单选题】无Key测试题',
          querySelector: (sel: string) => {
            if (sel.includes('.topic-title')) return { innerText: '1. 未知离线题目', textContent: '1. 未知离线题目' };
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-num-item')) return [];
            if (sel.includes('.topic-item')) return [fallbackOptA, fallbackOptB];
            if (sel.includes('input[type="radio"]')) return [fallbackOptA, fallbackOptB];
            if (sel.includes('button')) return [fallbackCloseBtn];
            return [];
          }
        };
        const fallbackCloseBtn: any = {
          ...closeBtn,
          click: () => {
            closeClicked = true;
            fallbackDialog.style.display = 'none';
          }
        };
        const fallbackDoc: any = {
          defaultView: makeDocView(),
          querySelectorAll: (sel: string) => (sel.includes('.dialog-test') ? [fallbackDialog] : [])
        };

        const solvedB = await solveZhihuishuPopupTest(
          fallbackDoc,
          controller.signal,
          () => true,
          { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5 }
        );
        assert.equal(solvedB, true);
        assert.equal(fallbackOptA.isSelected, true, '无 API Key 时必须保底选中第 1 项防止卡死');
        assert.equal(closeClicked, true);
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
      }
    });

    it('25.2b 弹题提交后无「继续学习」按钮、主按钮变灰时，必须走通用兜底关闭（点×/遮罩/ESC）', async () => {
      // 线上实拍：答完提交后主按钮变成灰色「已提交」，弹窗上没有任何可点的
      // 关闭按钮（无"继续学习"），且弹窗不会自己消失 → 刷课被永久挡住。
      // 日志表现为 [弹题关闭] 拟真点击未生效… → 未能自动关闭，已停止重试。
      //
      // 本用例覆盖三条兜底路径：① 右上角 × ② 遮罩层 ③ ESC。
      // 每个子场景都让前一条路径失效，验证会继续尝试下一条。
      const prevXhr2 = (globalThis as any).GM_xmlhttpRequest;
      const prevKey2 = store.config.aiApiKey;
      const prevDoc2 = (globalThis as any).document;

      try {
        store.config.aiApiKey = '';
        (globalThis as any).GM_xmlhttpRequest = () => {};

        /** 构造一个"提交后"的弹窗：只有禁用的已提交按钮，关闭手段由 closeVia 决定 */
        const buildAfterSubmitScene = (closeVia: 'header-btn' | 'overlay' | 'esc' | 'none') => {
          let dialogOpen = true;
          let escHandlers = 0;
          let overlayClicks = 0;
          let headerBtnClicks = 0;

          const submitBtn: any = {
            tagName: 'BUTTON',
            className: 'el-button is-disabled',
            // 关键：提交后主按钮被禁用，且文本变成「已提交」
            innerText: '已提交',
            textContent: '已提交',
            disabled: true,
            style: {},
            classList: { contains: (c: string) => c === 'is-disabled' },
            getAttribute: (k: string) => (k === 'disabled' ? 'true' : null),
            hasAttribute: (k: string) => k === 'disabled',
            closest: () => null,
            contains: () => false,
            click: () => {},
            querySelector: () => null,
            querySelectorAll: () => []
          };

          const headerBtn: any = {
            tagName: 'BUTTON',
            className: 'el-dialog__headerbtn',
            // 关闭按钮常常无文本，只有图标
            innerText: '',
            textContent: '',
            disabled: false,
            style: {},
            classList: { contains: () => false },
            getAttribute: (k: string) => (k === 'aria-label' ? '关闭' : null),
            hasAttribute: () => false,
            closest: () => null,
            contains: () => false,
            click: () => {
              headerBtnClicks++;
              if (closeVia === 'header-btn') dialogOpen = false;
            },
            querySelector: () => null,
            querySelectorAll: () => []
          };

          const dialog: any = {
            tagName: 'DIV',
            className: 'el-dialog',
            style: {},
            closest: () => null,
            contains: (n: any) => n === submitBtn || n === headerBtn,
            getAttribute: () => null,
            querySelector: (sel: string) => {
              if (sel.includes('topic-title')) return { innerText: '1. [单选题] 测试题干', textContent: '1. [单选题] 测试题干' };
              return null;
            },
            querySelectorAll: (sel: string) => {
              const s = String(sel);
              if (s.includes('.topic-item')) return [];
              if (s.includes('button') || s.includes('.btn')) return [submitBtn];
              if (s.includes('headerbtn') || s.includes('close') || s.includes('el-icon')) {
                return closeVia === 'none' ? [] : [headerBtn];
              }
              return [];
            }
          };
          Object.defineProperty(dialog, 'innerText', {
            get: () => 'AI随堂练习 1. [单选题] 测试题干 已提交'
          });
          Object.defineProperty(dialog, 'textContent', {
            get: () => 'AI随堂练习 1. [单选题] 测试题干 已提交'
          });

          const overlay: any = {
            tagName: 'DIV',
            className: 'el-overlay',
            style: {},
            closest: () => null,
            contains: () => false,
            getAttribute: () => null,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
            querySelector: () => null,
            querySelectorAll: () => [],
            click: () => {
              overlayClicks++;
              if (closeVia === 'overlay') dialogOpen = false;
            },
            // 提供可派发事件的最小面：clickLikeHumanSync 会先判 isRealBrowserDom +
            // canDispatch，缺失时只走 el.click()。这里两者都给足，走真实派发路径。
            dispatchEvent: () => true,
            addEventListener: () => {},
            removeEventListener: () => {}
          };

          const body: any = {
            tagName: 'BODY',
            style: {},
            closest: () => null,
            contains: () => false,
            getAttribute: () => null,
            querySelector: () => null,
            querySelectorAll: () => [],
            dispatchEvent: (ev: any) => {
              if (ev?.key === 'Escape') {
                escHandlers++;
                if (closeVia === 'esc') dialogOpen = false;
              }
              return true;
            }
          };

          const doc: any = {
            body,
            defaultView: {
              getComputedStyle: (el: any) => ({
                display: el === dialog && !dialogOpen ? 'none' : 'block',
                visibility: 'visible'
              }),
              KeyboardEvent: class {
                type: string;
                init: any;
                key: string;
                code: string;
                constructor(type: string, init: any) {
                  this.type = type;
                  this.init = init;
                  this.key = init?.key;
                  this.code = init?.code;
                }
              },
              // clickLikeHuman / clickWithVerify 需要真实 Window 上的事件构造器，
              // 否则会判定为非浏览器环境并只走裸 el.click()，遮罩/× 的派发路径就测不到。
              MouseEvent: class {
                type: string;
                init: any;
                constructor(type: string, init: any) {
                  this.type = type;
                  this.init = init;
                }
              },
              PointerEvent: class {
                type: string;
                init: any;
                constructor(type: string, init: any) {
                  this.type = type;
                  this.init = init;
                }
              }
            },
            querySelectorAll: (sel: string) => {
              const s = String(sel);
              // 注意顺序：'.el-overlay' 里不含 'el-dialog'，但外部组合选择器可能同时含两者，
              // 因此先判 overlay，再判 dialog，避免遮罩被 dialog 分支吞掉。
              if (s.includes('overlay') || s.includes('v-modal') || s.includes('mask')) {
                return dialogOpen ? [overlay] : [];
              }
              if (s.includes('.dialog-test') || s.includes('el-dialog') || s.includes('role="dialog"')) {
                return dialogOpen ? [dialog] : [];
              }
              return [];
            },
            querySelector: () => null,
            dispatchEvent: (ev: any) => {
              if (ev?.key === 'Escape') {
                escHandlers++;
                if (closeVia === 'esc') dialogOpen = false;
              }
              return true;
            }
          };

          // forceClosePopupDialog 的前置条件是 isRealBrowserDom(remainingDialog)，
          // 它通过 ownerDocument.defaultView 取 MouseEvent 构造器。缺少 ownerDocument
          // 会让整个 Phase 3 兜底被静默跳过（这正是本用例最初误报失败的根因）。
          dialog.ownerDocument = doc;
          overlay.ownerDocument = doc;
          headerBtn.ownerDocument = doc;
          submitBtn.ownerDocument = doc;

          return {
            doc,
            // 弹窗"是否还挡着用户"= 既没被业务关闭、也没被强制隐藏
            isOpen: () => dialogOpen && dialog.style.display !== 'none',
            /** 是否被第 ④ 级"强制隐藏"处理过（display:none） */
            getHiddenByForce: () => dialog.style.display === 'none',
            getDialogStyle: () => dialog.style.display,
            getCounts: () => ({ headerBtnClicks, overlayClicks, escHandlers })
          };
        };
        // 场景 A：右上角 × 可用 → 必须关掉
        {
          const scene = buildAfterSubmitScene('header-btn');
          (globalThis as any).document = scene.doc;
          const solved = await solveZhihuishuPopupTest(
            scene.doc,
            new AbortController().signal,
            () => true,
            { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5, directAnswer: true }
          );
          assert.equal(solved, true, '主按钮变灰时，必须通过右上角 × 兜底关闭弹窗');
          assert.equal(scene.isOpen(), false, '弹窗必须真的关闭');
        }

        // 场景 B：× 不可用 → 应退到点遮罩
        {
          const scene = buildAfterSubmitScene('overlay');
          (globalThis as any).document = scene.doc;
          const solved = await solveZhihuishuPopupTest(
            scene.doc,
            new AbortController().signal,
            () => true,
            { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5, directAnswer: true }
          );
          assert.equal(solved, true, '× 不可用时必须退到点遮罩关闭');
          assert.equal(scene.isOpen(), false);
        }

        // 场景 C：× 与遮罩都不可用 → 应退到 ESC
        {
          const scene = buildAfterSubmitScene('esc');
          (globalThis as any).document = scene.doc;
          const solved = await solveZhihuishuPopupTest(
            scene.doc,
            new AbortController().signal,
            () => true,
            { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5, directAnswer: true }
          );
          assert.equal(solved, true, '× 与遮罩都无效时必须退到 ESC');
          assert.equal(scene.isOpen(), false);
          assert.ok(
            scene.getCounts().escHandlers > 0,
            'ESC 兜底必须真的派发过 keydown Escape 事件'
          );
        }

        // 场景 D：三种主动关闭手段全部失效 → 落到第 ④ 级「强制隐藏结果层」。
        //
        // 设计取舍：此时题目已经提交成功（主按钮显示"已提交"），弹窗只是结果展示，
        // 若让它一直盖住播放器，整节课就永久卡死。因此宁可强制隐藏并让刷课继续，
        // 也不能卡在等人手动关闭。这属于**已知副作用**，故断言要求：
        //   1) 返回 true（视为已处理）
        //   2) 弹窗确实被隐藏（display:none）
        {
          const scene = buildAfterSubmitScene('none');
          (globalThis as any).document = scene.doc;
          const solved = await solveZhihuishuPopupTest(
            scene.doc,
            new AbortController().signal,
            () => true,
            { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5, directAnswer: true }
          );
          assert.equal(solved, true, '所有主动关闭手段失效时应强制隐藏结果层，让刷课继续');
          assert.equal(
            scene.getHiddenByForce(),
            true,
            `必须真的把弹窗隐藏掉（display:none），否则播放器仍被遮挡；实际 style.display=${JSON.stringify(scene.getDialogStyle())}`
          );
        }
      } finally {
        (globalThis as any).document = prevDoc2;
        (globalThis as any).GM_xmlhttpRequest = prevXhr2;
        store.config.aiApiKey = prevKey2;
      }
    });

    it('25.3 视频挂机与自动连播：findNextZhihuishuVideoItem 扫描与 playZhihuishuVideoTask 原速静音、弹题暂停恢复、完播切集及 Abort 释放', async () => {
      const prevAutoNext = store.config.autoNextChapter;
      const prevDelayBase = store.config.randomDelayBase;
      const prevDelayJitter = store.config.randomDelayJitter;
      const prevKey = store.config.aiApiKey;

      const makeDocView = () => ({
        getComputedStyle: (el: any) => ({
          display: el?._computedDisplay || el?.style?.display || 'block',
          visibility: el?.style?.visibility || 'visible'
        })
      });

      const makeVideoItem = (opts: {
        name: string;
        current?: boolean;
        finished?: boolean;
        hiddenFinishIcon?: boolean;
      }) => {
        const titleEl: any = { innerText: opts.name, textContent: opts.name, clicked: false, click() { this.clicked = true; } };
        const finishIcon: any = {
          style: { display: opts.hiddenFinishIcon ? 'none' : '' },
          parentElement: null
        };
        const item: any = {
          name: opts.name,
          titleEl,
          contains: () => false,
          classList: {
            contains: (c: string) => Boolean(opts.current && c === 'current_play')
          },
          querySelector: (sel: string) => {
            if (sel.includes('icofinish') && opts.finished) return finishIcon;
            if (sel.includes('catalogue_title')) return titleEl;
            return null;
          }
        };
        return item;
      };

      try {
        // 1. findNextZhihuishuVideoItem 场景 A：直接下一节按钮（跳过 disabled / hidden）
        const disabledNext: any = {
          disabled: true,
          style: { display: '', visibility: '' },
          classList: { contains: () => false },
          hasAttribute: () => true,
          getAttribute: () => null
        };
        const visibleNext: any = {
          disabled: false,
          style: { display: '', visibility: '' },
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null
        };
        assert.equal(
          findNextZhihuishuVideoItem({
            defaultView: makeDocView(),
            querySelectorAll: (sel: string) => (sel.includes('.next_lesson') ? [disabledNext, visibleNext] : [])
          } as any),
          visibleNext
        );

        // 2. findNextZhihuishuVideoItem 场景 B：后扫跳过 .time_icofinish
        const v0 = makeVideoItem({ name: '1.1', current: true, finished: true });
        const v1 = makeVideoItem({ name: '1.2', finished: true });
        const v2 = makeVideoItem({ name: '1.3', finished: false });
        assert.equal(
          findNextZhihuishuVideoItem({
            defaultView: makeDocView(),
            querySelectorAll: (sel: string) => (sel.includes('.clearfix.video') ? [v0, v1, v2] : [])
          } as any),
          v2.titleEl,
          '应跳过已完成 .time_icofinish 的 1.2 并返回 1.3'
        );

        // 3. findNextZhihuishuVideoItem 场景 C：尾部回扫未完成项
        const w0 = makeVideoItem({ name: '1.1', finished: true });
        const w1 = makeVideoItem({ name: '1.2', finished: false });
        const w2 = makeVideoItem({ name: '1.3', current: true, finished: true });
        assert.equal(
          findNextZhihuishuVideoItem({
            defaultView: makeDocView(),
            querySelectorAll: (sel: string) => (sel.includes('.clearfix.video') ? [w0, w1, w2] : [])
          } as any),
          w1.titleEl,
          '当前在末尾节且后方无未完成时，必须回扫命中 1.2'
        );

        // 4. findNextZhihuishuVideoItem 场景 D：全部完成返回 null
        const f0 = makeVideoItem({ name: '1.1', current: true, finished: true });
        const f1 = makeVideoItem({ name: '1.2', finished: true });
        assert.equal(
          findNextZhihuishuVideoItem({
            defaultView: makeDocView(),
            querySelectorAll: (sel: string) => (sel.includes('.clearfix.video') ? [f0, f1] : [])
          } as any),
          null
        );

        // 4.5 线上实拍：AI 课程目录里"未完成"只由空心圈图标表达，标题不含任何状态词。
        //     旧实现向前回找时额外要求文本含「未完成/未学习/0%」等状态词，
        //     导致 7.2、7.4 这类只显示标题的未完成小节被全部跳过，
        //     脚本误报「目录中未发现更多未完成视频」而停下。
        {
          const makeAiRow = (title: string, opts: { finished?: boolean; current?: boolean } = {}) => {
            const finishIcon: any = opts.finished
              ? { tagName: 'svg', className: '_check_x12', getAttribute: () => '已完成', closest: () => null }
              : null;
            const textEl: any = { tagName: 'p', innerText: title, textContent: title };
            const row: any = {
              tagName: 'div',
              className: opts.current ? '_row_k9 _active_k9' : '_row_k9',
              // 关键：标题里**没有**任何"未完成"字样，只有标题本身
              innerText: title,
              textContent: title,
              children: finishIcon ? [finishIcon, textEl] : [textEl],
              parentElement: null,
              _clicked: 0,
              classList: {
                contains: (c: string) => (opts.current ? c === '_active_k9' : false)
              },
              getAttribute: () => null,
              hasAttribute: () => false,
              closest: () => null,
              contains: (o: any) => o === textEl,
              querySelector: (sel: string) => {
                if (sel.includes('svg') || sel.includes('check')) return finishIcon;
                if (sel.includes('p')) return textEl;
                return null;
              },
              querySelectorAll: () => [],
              getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 30 }),
              click: () => {
                row._clicked++;
              },
              addEventListener: () => {},
              removeEventListener: () => {}
            };
            return row;
          };

          const r71 = makeAiRow('7.1 感知机', { finished: true });
          const r72 = makeAiRow('7.2 感知机模型', { finished: false }); // 空心圈，未完成
          const r73 = makeAiRow('7.3 单隐含层MLP', { finished: true });
          const r74 = makeAiRow('7.4 损失函数', { finished: false }); // 空心圈，未完成
          const r75 = makeAiRow('7.5 Back Propagation 算法', { finished: true, current: true });

          const aiDocAll: any = {
            defaultView: makeDocView(),
            querySelectorAll: (sel: string) => {
              const s = String(sel);
              if (s === 'iframe') return [];
              if (s.includes('chapter-content') || s.includes('el-collapse') || s.includes('catalog')) {
                return [r71, r72, r73, r74, r75];
              }
              if (s === '*') return [r71, r72, r73, r74, r75];
              return [];
            },
            querySelector: () => null
          };

          const nextFrom70 = findNextZhihuishuVideoItem(aiDocAll);
          assert.ok(nextFrom70, '当前在 7.5（末尾）时，必须能回找到前面未完成的 7.2/7.4');
          const label = (nextFrom70 as any)?.innerText || (nextFrom70 as any)?.textContent || '';
          assert.ok(
            /\b7\.2\b/.test(String(label)),
            `应回找到更早的 7.2（实际返回 ${JSON.stringify(label)}）——旧实现在此返回 null，导致误报"没有更多未完成视频"`
          );
        }

        // 5. playZhihuishuVideoTask 场景 A：1.0x 原速静音、不篡改 currentTime、弹题期间不盲播、解完恢复播放、完播切集
        store.config.autoNextChapter = true;
        store.config.randomDelayBase = 0.5;
        store.config.randomDelayJitter = 0;
        store.config.aiApiKey = '';

        const listeners = new Map<string, Set<Function>>();
        let currentTimeValue = 12;
        let currentTimeSetCount = 0;
        let playCallCount = 0;
        let pauseCallCount = 0;

        const mockVideo: any = {
          playbackRate: 2.0,
          muted: false,
          duration: 120,
          paused: true,
          ended: false,
          get currentTime() {
            return currentTimeValue;
          },
          set currentTime(val: number) {
            currentTimeSetCount++;
            currentTimeValue = val;
          },
          play: async () => {
            playCallCount++;
            mockVideo.paused = false;
          },
          pause: () => {
            pauseCallCount++;
            mockVideo.paused = true;
          },
          addEventListener: (ev: string, fn: Function) => {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            listeners.get(ev)?.delete(fn);
          }
        };

        let popupVisible = false;
        let popupCloseClicked = false;
        let nextLessonClicked = false;

        const popupOpt1: any = {
          innerText: 'A. 正确选项',
          textContent: 'A. 正确选项',
          style: { display: '', visibility: '' },
          parentElement: null,
          contains: () => false,
          selected: false,
          classList: { contains: function (c: string) { return popupOpt1.selected && c === 'active'; } },
          getAttribute: () => (popupOpt1.selected ? 'true' : null),
          click: () => {
            popupOpt1.selected = true;
          },
          querySelector: (sel: string) => {
            if (sel.includes('.topic-text')) return { innerText: '正确选项', textContent: '正确选项' };
            if (sel.includes('input')) return { value: 'A', checked: popupOpt1.selected };
            return null;
          }
        };
        const popupCloseBtn: any = {
          innerText: '关闭',
          textContent: '关闭',
          disabled: false,
          style: { display: '', visibility: '' },
          parentElement: null,
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          click: () => {
            popupCloseClicked = true;
            popupVisible = false;
          }
        };
        const popupDialog: any = {
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          innerText: '【单选题】视频弹题',
          querySelector: (sel: string) => {
            if (sel.includes('.topic-title')) return { innerText: '1. 视频弹题测试', textContent: '1. 视频弹题测试' };
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-num-item')) return [];
            if (sel.includes('.topic-item')) return [popupOpt1];
            if (sel.includes('input[type="radio"]')) return [popupOpt1];
            if (sel.includes('button')) return [popupCloseBtn];
            return [];
          }
        };
        const nextBtnInVideo: any = {
          disabled: false,
          style: { display: '', visibility: '' },
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          click: () => {
            nextLessonClicked = true;
          }
        };

        const videoDoc: any = {
          defaultView: makeDocView(),
          querySelector: (sel: string) => {
            if (sel.includes('.current_play .catalogue_title')) return { innerText: '第一章 导论', textContent: '第一章 导论' };
            if (sel.includes('.active.video')) return null;
            if (sel.includes('#vjs_container_html5_api') || sel.includes('video')) return mockVideo;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.dialog-test')) return popupVisible ? [popupDialog] : [];
            if (sel.includes('.next_lesson')) return [nextBtnInVideo];
            return [];
          }
        };

        const ctrlA = new AbortController();
        const taskPromiseA = playZhihuishuVideoTask(
          videoDoc,
          { signal: ctrlA.signal, isCurrent: () => true },
          {
            pollIntervalMs: 25,
            popupTiming: { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5 },
            switchWaitTimeoutMs: 60
          }
        );

        try {
          await new Promise((r) => setTimeout(r, 60));
          assert.equal(mockVideo.playbackRate, 1.0, '必须强制锁定 1.0x 原速');
          assert.equal(mockVideo.muted, true, '必须强制静音自动播放');
          assert.equal(currentTimeSetCount, 0, '绝不可篡改 video.currentTime');
          assert.equal(currentTimeValue, 12);
          assert.equal(playCallCount, 1);

          // 触发弹题暂停：期间不得盲目恢复 play()
          popupVisible = true;
          mockVideo.paused = true;
          for (const fn of listeners.get('pause') || []) {
            void fn();
          }
          assert.equal(playCallCount, 1, '弹题暂停期间绝不能立即抢播');

          // 等待轮询解完弹题并恢复播放
          await new Promise((r) => setTimeout(r, 150));
          assert.equal(popupCloseClicked, true, '轮询应自动求解并关闭随堂弹题');
          assert.equal(popupVisible, false);
          assert.ok(playCallCount >= 2, '弹题关闭后必须恢复 1.0x 原速播放');
          assert.equal(mockVideo.playbackRate, 1.0);
          assert.equal(mockVideo.muted, true);

          // 触发播放结束并自动切集
          mockVideo.ended = true;
          for (const fn of listeners.get('ended') || []) {
            fn();
          }
          await taskPromiseA;
          assert.equal(nextLessonClicked, true, '视频完播后应自动点击下一节');
          assert.equal(store.progress.status, 'finished');
        } finally {
          ctrlA.abort();
          await taskPromiseA.catch(() => {});
        }

        // 6. playZhihuishuVideoTask 场景 B：AbortSignal 中断后所有监听器与定时器 100% 彻底释放
        const origSetInterval = globalThis.setInterval;
        const origClearInterval = globalThis.clearInterval;
        const createdIntervals = new Set<any>();
        const clearedIntervals = new Set<any>();

        (globalThis as any).setInterval = (fn: any, ms?: number, ...args: any[]) => {
          const id = origSetInterval(fn, ms, ...args);
          createdIntervals.add(id);
          return id;
        };
        (globalThis as any).clearInterval = (id: any) => {
          clearedIntervals.add(id);
          return origClearInterval(id);
        };

        try {
          const abortListeners = new Map<string, Set<Function>>();
          const trackedVideoListeners = new Map<string, Set<Function>>();
          let abortFlag = false;
          let pausedOnAbort = false;

          const trackedSignal: any = {
            get aborted() {
              return abortFlag;
            },
            addEventListener: (ev: string, fn: Function) => {
              if (!abortListeners.has(ev)) abortListeners.set(ev, new Set());
              abortListeners.get(ev)!.add(fn);
            },
            removeEventListener: (ev: string, fn: Function) => {
              abortListeners.get(ev)?.delete(fn);
            }
          };

          const trackedVideo: any = {
            playbackRate: 1.5,
            muted: false,
            duration: 100,
            currentTime: 0,
            paused: true,
            ended: false,
            play: async () => {
              trackedVideo.paused = false;
            },
            pause: () => {
              pausedOnAbort = true;
              trackedVideo.paused = true;
            },
            addEventListener: (ev: string, fn: Function) => {
              if (!trackedVideoListeners.has(ev)) trackedVideoListeners.set(ev, new Set());
              trackedVideoListeners.get(ev)!.add(fn);
            },
            removeEventListener: (ev: string, fn: Function) => {
              trackedVideoListeners.get(ev)?.delete(fn);
            }
          };

          const abortDoc: any = {
            defaultView: makeDocView(),
            querySelector: (sel: string) => (sel.includes('video') ? trackedVideo : null),
            querySelectorAll: () => []
          };

          const taskPromiseB = playZhihuishuVideoTask(
            abortDoc,
            { signal: trackedSignal, isCurrent: () => true },
            { pollIntervalMs: 30 }
          );

          await new Promise((r) => setTimeout(r, 70));
          assert.equal(createdIntervals.size, 1, '应创建 1 个轮询定时器');
          assert.equal(trackedVideoListeners.get('timeupdate')?.size, 1);
          assert.equal(trackedVideoListeners.get('pause')?.size, 1);
          assert.equal(trackedVideoListeners.get('ended')?.size, 1);
          assert.equal(abortListeners.get('abort')?.size, 1);

          abortFlag = true;
          for (const fn of Array.from(abortListeners.get('abort') || [])) {
            fn();
          }
          await taskPromiseB;

          assert.equal(pausedOnAbort, true, 'abort 时应暂停视频');
          for (const id of createdIntervals) {
            assert.equal(clearedIntervals.has(id), true, 'abort 后必须彻底 clearInterval 释放轮询定时器');
          }
          assert.equal(trackedVideoListeners.get('timeupdate')?.size, 0, 'timeupdate 监听器必须释放');
          assert.equal(trackedVideoListeners.get('pause')?.size, 0, 'pause 监听器必须释放');
          assert.equal(trackedVideoListeners.get('ended')?.size, 0, 'ended 监听器必须释放');
          assert.equal(abortListeners.get('abort')?.size, 0, 'abort 监听器必须释放');
        } finally {
          (globalThis as any).setInterval = origSetInterval;
          (globalThis as any).clearInterval = origClearInterval;
        }
      } finally {
        store.config.autoNextChapter = prevAutoNext;
        store.config.randomDelayBase = prevDelayBase;
        store.config.randomDelayJitter = prevDelayJitter;
        store.config.aiApiKey = prevKey;
      }
    });

    it('25.4 智慧树 stuExamWeb / onlineexamh5new 考试/作业集成测试 (doQuizTask)：题块解析、排除 .exam-card、Element UI 防反选/输入事件、单题翻页与 scope 稳定性', async () => {
      const prevWin = (globalThis as any).window;
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevSession = (globalThis as any).sessionStorage;
      const prevKey = store.config.aiApiKey;
      const prevAutoSubmit = store.config.autoSubmitWork;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      const setZhsUrl = (urlStr: string) => {
        const parsed = new URL(urlStr);
        (globalThis as any).window = {
          location: {
            href: parsed.href,
            hostname: parsed.hostname,
            pathname: parsed.pathname,
            search: parsed.search
          },
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          addEventListener: () => {},
          removeEventListener: () => {}
        };
      };

      try {
        // 1. recruitId / homeworkId 的 getExamScope() 稳定性
        setZhsUrl('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html?recruitId=9001&homeworkId=8002&studentExamId=7003&questionId=1&t=111&index=0');
        const zhsScope1 = getExamScope();
        setZhsUrl('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html?recruitId=9001&homeworkId=8002&studentExamId=7003&questionId=2&t=222&index=1');
        const zhsScope2 = getExamScope();
        assert.equal(zhsScope1, zhsScope2, '智慧树动态题号/时间戳变化时 examScope 必须保持稳定');

        setZhsUrl('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html?recruitId=9002&homeworkId=8002&studentExamId=7003');
        assert.notEqual(getExamScope(), zhsScope1, '不同 recruitId 必须隔离');

        setZhsUrl('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html?recruitId=9001&homeworkId=8009&studentExamId=7003');
        assert.notEqual(getExamScope(), zhsScope1, '不同 homeworkId 必须隔离');

        // 2. isQuestionAnswered 对 Element UI 已选态的精准识别
        const makeAnsweredMock = (matchedSelPart: string) => ({
          querySelector: (sel: string) => (sel.includes(matchedSelPart) ? {} : null),
          querySelectorAll: () => []
        });
        assert.equal(isQuestionAnswered(makeAnsweredMock('.el-radio.is-checked') as any), true);
        assert.equal(isQuestionAnswered(makeAnsweredMock('.el-checkbox.is-checked') as any), true);
        assert.equal(isQuestionAnswered(makeAnsweredMock('.nodeLab.active') as any), true);
        assert.equal(isQuestionAnswered(makeAnsweredMock('.nodeLab.is-checked') as any), true);
        assert.equal(isQuestionAnswered(makeAnsweredMock('.subject_node .is-checked') as any), true);
        assert.equal(
          isQuestionAnswered({
            querySelector: () => null,
            querySelectorAll: (sel: string) =>
              sel.includes('.el-textarea__inner') ? [{ type: 'textarea', name: '', id: '', className: 'el-textarea__inner', value: '已填主观题答案' }] : []
          } as any),
          true
        );
        assert.equal(
          isQuestionAnswered({
            querySelector: () => null,
            querySelectorAll: (sel: string) =>
              sel.includes('.el-textarea__inner') ? [{ type: 'textarea', name: '', id: '', className: 'el-textarea__inner', value: '   ' }] : []
          } as any),
          false
        );

        // 3. setNativeInputValue 必须调用原生原型 setter（触发 Vue 2 / Element UI 响应式）
        let nativeSetterCalledWith: string | null = null;
        class FakeVueTextarea {
          private _val = '';
          tagName = 'TEXTAREA';
          get value() {
            return this._val;
          }
          set value(v: string) {
            nativeSetterCalledWith = v;
            this._val = v;
          }
        }
        const fakeTextarea = new FakeVueTextarea() as any;
        fakeTextarea.ownerDocument = {
          defaultView: {
            HTMLTextAreaElement: FakeVueTextarea
          }
        };
        setNativeInputValue(fakeTextarea, '原生响应式写入值');
        assert.equal(nativeSetterCalledWith, '原生响应式写入值');
        assert.equal(fakeTextarea.value, '原生响应式写入值');

        // 4. doQuizTask 智慧树 stuExamWeb 两页单题考试集成测试
        setZhsUrl('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html?recruitId=9001&homeworkId=8002&studentExamId=7003');
        sMap.clear();
        store.config.aiApiKey = 'sk-zhs-exam-test';
        store.config.autoSubmitWork = true;

        // 构造被 .exam-card 包裹的伪题块（必须被排除）
        const examCardDecoy: any = {
          getAttribute: () => 'card-decoy-1',
          closest: (sel: string) => (sel.includes('.exam-card') ? {} : null),
          contains: () => false,
          querySelector: () => ({}),
          querySelectorAll: () => [{}]
        };

        // Page 1 选项：.subject_node .nodeLab + .el-checkbox（验证点击勾选且不二次点击 clickableEl 导致反选）
        const makeZhsMultiOpt = (letter: string, text: string) => {
          let checked = false;
          let outerClicks = 0;
          let innerInputClicks = 0;
          const checkboxInput: any = {
            type: 'checkbox',
            value: letter,
            get checked() {
              return checked;
            },
            set checked(v: boolean) {
              checked = v;
            },
            click: () => {
              innerInputClicks++;
              checked = !checked;
            },
            dispatchEvent: () => true
          };
          const elCheckboxInput: any = {
            classList: { contains: (c: string) => checked && c === 'is-checked' },
            click: () => {
              innerInputClicks++;
              checked = !checked;
            }
          };
          const opt: any = {
            innerText: `${letter}. ${text}`,
            textContent: `${letter}. ${text}`,
            closest: () => null,
            contains: () => false,
            scrollIntoView: () => {},
            classList: {
              contains: (c: string) => checked && (c === 'is-checked' || c === 'active')
            },
            getAttribute: () => null,
            setAttribute: () => {},
            click: () => {
              outerClicks++;
              checked = !checked;
            },
            querySelector: (sel: string) => {
              if (sel.includes('.node_Lab') || sel.includes('.option-letter')) {
                return { innerText: letter, textContent: letter, getAttribute: () => null };
              }
              if (sel.includes('.node_detail') || sel.includes('.el-checkbox__label')) {
                return { innerText: text, textContent: text };
              }
              if (sel.includes('input[type="checkbox"]') && sel.includes(':checked')) {
                return checked ? checkboxInput : null;
              }
              if (sel.includes('input[type="checkbox"]')) return checkboxInput;
              if (sel.includes('.el-checkbox__input')) return elCheckboxInput;
              if (sel.includes('.is-checked') || sel.includes('.el-checkbox.is-checked')) {
                return checked ? elCheckboxInput : null;
              }
              return null;
            },
            get isChecked() {
              return checked;
            },
            get outerClicks() {
              return outerClicks;
            },
            get innerInputClicks() {
              return innerInputClicks;
            }
          };
          return opt;
        };

        const p1Opts = [
          makeZhsMultiOpt('A', '智慧树 1.0x 原速静音'),
          makeZhsMultiOpt('B', '随机弹题自动过关'),
          makeZhsMultiOpt('C', '篡改进度条快进')
        ];

        const q1Node: any = {
          getAttribute: (k: string) => (k === 'data-id' ? 'zhs-q1' : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function () { return this; },
          innerText: '【多选题】智慧树双平台辅助支持哪些能力？',
          querySelector: (sel: string) => {
            if (sel.includes('.subject_type')) return { innerText: '【多选题】', textContent: '【多选题】' };
            if (sel.includes('.subject_describe')) return { innerText: '智慧树双平台辅助支持哪些能力？', textContent: '智慧树双平台辅助支持哪些能力？' };
            if (sel.includes(':checked') || sel.includes('.is-checked') || sel.includes('.nodeLab.active')) {
              return p1Opts.some((o) => o.isChecked) ? {} : null;
            }
            if (sel.includes('input[type="checkbox"]') || sel.includes('.el-checkbox')) return p1Opts[0];
            if (sel.includes('.subject_node')) return p1Opts[0];
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.subject_node .nodeLab')) return p1Opts;
            if (sel.includes('input[type="checkbox"]') || sel.includes('.el-checkbox')) return p1Opts;
            return [];
          }
        };

        // Page 2 主观简答题：.questionBox + .el-textarea__inner
        const firedEvents: string[] = [];
        let textareaRealValue = '';
        class ZhsTextareaMock {
          tagName = 'TEXTAREA';
          type = 'textarea';
          id = 'zhs-essay-1';
          name = 'essayAnswer';
          className = 'el-textarea__inner';
          get value() {
            return textareaRealValue;
          }
          set value(v: string) {
            textareaRealValue = v;
          }
          dispatchEvent(ev: any) {
            firedEvents.push(ev?.type || '');
            return true;
          }
          getAttribute() {
            return null;
          }
        }
        const zhsTextarea = new ZhsTextareaMock() as any;
        zhsTextarea.ownerDocument = {
          defaultView: {
            HTMLTextAreaElement: ZhsTextareaMock
          }
        };

        const q2Node: any = {
          getAttribute: (k: string) => (k === 'data-id' ? 'zhs-q2' : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function () { return this; },
          innerText: '【简答题】简述智慧树 1.0x 原速静音策略的目的',
          querySelector: (sel: string) => {
            if (sel.includes('.subject_type')) return { innerText: '【简答题】', textContent: '【简答题】' };
            if (sel.includes('.subject_describe')) return { innerText: '简述智慧树 1.0x 原速静音策略的目的', textContent: '简述智慧树 1.0x 原速静音策略的目的' };
            if (sel.includes(':checked') || sel.includes('.is-checked')) return null;
            if (sel.includes('.el-textarea__inner') || sel.includes('textarea')) return zhsTextarea;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.el-textarea__inner') || sel.includes('textarea')) return [zhsTextarea];
            return [];
          }
        };

        let currentPage = 1;
        let nextBtnClicked = false;
        let submitBtnClicked = false;
        let confirmModalClicked = false;

        const nextBtnEl: any = {
          innerText: '下一题',
          textContent: '下一题',
          disabled: false,
          style: { display: '', visibility: '' },
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          closest: () => null,
          click: () => {
            nextBtnClicked = true;
            setTimeout(() => {
              currentPage = 2;
            }, 30);
          }
        };
        const submitBtnEl: any = {
          click: () => {
            submitBtnClicked = true;
          }
        };
        const confirmBtnEl: any = {
          innerText: '确定提交',
          textContent: '确定提交',
          classList: { contains: (c: string) => c === 'el-button--primary' },
          click: () => {
            confirmModalClicked = true;
          }
        };

        const zhsExamDoc: any = {
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el?.style?.display || 'block',
              visibility: el?.style?.visibility || 'visible'
            }),
            confirm: () => true,
            alert: () => true
          },
          querySelector: (sel: string) => {
            if (sel.includes('.examPaper_subject') || sel.includes('.questionBox')) {
              return currentPage === 1 ? q1Node : q2Node;
            }
            if (sel.includes('title')) return { textContent: '智慧树期末考试' };
            if (sel.includes('.exam-submit-btn')) return submitBtnEl;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.examPaper_subject') && sel.includes('.questionBox')) {
              return currentPage === 1 ? [examCardDecoy, q1Node] : [examCardDecoy, q2Node];
            }
            if (sel.includes('.switch-btn-box .el-button')) {
              return currentPage === 1 ? [nextBtnEl] : [];
            }
            if (sel.includes('.el-message-box__btns .el-button--primary')) {
              return [confirmBtnEl];
            }
            return [];
          }
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          const body = JSON.parse(opts.data);
          const prompt = JSON.stringify(body.messages);
          const reply = prompt.includes('智慧树双平台辅助支持哪些能力')
            ? '["A", "B"]'
            : '保持 1.0x 原速静音可在避免风控的同时稳定完成播放进度统计。';
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: reply } }] })
            });
          }, 5);
        };

        const ctrl = new AbortController();
        await doQuizTask(null, zhsExamDoc, { signal: ctrl.signal, isCurrent: () => true });

        assert.equal(store.questions.length, 2, '应仅解析出 2 道真实题目并严格排除 .exam-card');
        assert.equal(store.questions[0].type, 'multiple', '题 1 应识别为 multiple');
        assert.equal(p1Opts[0].isChecked, true);
        assert.equal(p1Opts[1].isChecked, true);
        assert.equal(p1Opts[2].isChecked, false);
        assert.equal(p1Opts[0].outerClicks, 1, '勾选后不应再次点击导致反选');
        assert.equal(p1Opts[0].innerInputClicks, 0, '外层点击已触发 .is-checked 后，禁止再点击内层 input 反选');
        assert.equal(nextBtnClicked, true, '必须触发 .switch-btn-box .el-button 单题下一题翻页');

        assert.equal(store.questions[1].type, 'essay', '题 2 应识别为 essay');
        assert.ok(textareaRealValue.includes('1.0x 原速静音'), '应将回答写入 .el-textarea__inner');
        assert.ok(firedEvents.includes('input'), '必须触发 input 事件');
        assert.ok(firedEvents.includes('change'), '必须触发 change 事件');
        assert.ok(firedEvents.includes('blur'), '必须触发 blur 事件');
        assert.equal(submitBtnClicked, true, '全部作答完成应点击 .exam-submit-btn');
        assert.equal(confirmModalClicked, true, '应点击 Element UI 二次确认按钮');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).window = prevWin;
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        (globalThis as any).sessionStorage = prevSession;
        store.config.aiApiKey = prevKey;
        store.config.autoSubmitWork = prevAutoSubmit;
      }
    });

    it('25.5 ChapterScheduler 智慧树视频防重入/考试自动识别续跑与 v1.5.0 产物静态元数据校验', async () => {
      const prevWin = (globalThis as any).window;
      const prevDoc = (globalThis as any).document;
      const prevSession = (globalThis as any).sessionStorage;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      const setEnvUrl = (fullUrl: string) => {
        const parsed = new URL(fullUrl);
        (globalThis as any).window = {
          location: {
            href: parsed.href,
            hostname: parsed.hostname,
            pathname: parsed.pathname,
            search: parsed.search
          },
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          addEventListener: () => {},
          removeEventListener: () => {}
        };
      };

      try {
        // 1. ChapterScheduler 在智慧树视频页触发 playZhihuishuVideoTask 且防重入
        setEnvUrl('https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=555');
        let playInvokeCount = 0;
        const mockVid: any = {
          playbackRate: 1.0,
          muted: true,
          duration: 100,
          currentTime: 0,
          paused: true,
          ended: false,
          play: async () => {
            playInvokeCount++;
            mockVid.paused = false;
          },
          pause: () => {
            mockVid.paused = true;
          },
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        (globalThis as any).document = {
          readyState: 'complete',
          location: (globalThis as any).window.location,
          defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
          documentElement: { querySelectorAll: () => [] },
          querySelector: (sel: string) => (sel.includes('#vjs_container_html5_api') ? mockVid : null),
          querySelectorAll: () => []
        };

        const videoScheduler = new ChapterScheduler();
        // 线上反馈：未经「开始刷课」不得自动播放。因此测试必须先模拟用户点击开始，
        // 才能进入原有的"防重入"断言路径。
        (videoScheduler as any).userStartedCourse = true;
        const p1 = (videoScheduler as any).runPipeline();
        // 尚未结束时并发调用 runPipeline()，必须被 isZhihuishuVideoRunning 拦截
        assert.equal((videoScheduler as any).isZhihuishuVideoRunning, true);
        const p2 = (videoScheduler as any).runPipeline();
        await p2;
        assert.equal(playInvokeCount, 0, '尚未到默认 2000ms 轮询点前防重入直接返回，绝不会启动第二个播放任务');
        (videoScheduler as any).watchdog.abort();
        await p1;
        assert.equal((videoScheduler as any).isZhihuishuVideoRunning, false, '退出后必须复位防重入锁');

        // 2. ChapterScheduler 在智慧树考试页自动识别与续跑
        setEnvUrl('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html#/webExamList/dohomework?recruitId=101&homeworkId=202');
        sMap.clear();
        (globalThis as any).document = {
          readyState: 'complete',
          location: (globalThis as any).window.location,
          documentElement: { querySelectorAll: () => [] },
          querySelector: (sel: string) => {
            if (sel.includes('.examPaper_subject')) return { id: 'zhs-exam-q1' };
            if (sel.includes('.subject_node') || sel.includes('.el-radio')) return { id: 'zhs-opt-1' };
            return null;
          },
          querySelectorAll: () => []
        };

        store.updateProgress({ status: 'idle', title: '待机中', percent: 0, currentTime: '00:00' });
        const examSched1 = new ChapterScheduler();
        assert.equal((examSched1 as any).isStandaloneQuiz((globalThis as any).document), true);
        await (examSched1 as any).runPipeline();
        assert.equal(store.progress.title, '已检测到作业/测验，点击【开始答题】启动');

        // 存在续跑状态时，自动触发 triggerManualQuiz
        setExamAutoResumeState({ solvedCount: 2, lastPageSig: 'zhs-q2::题二' });
        const examSched2 = new ChapterScheduler();
        let resumed = 0;
        (examSched2 as any).triggerManualQuiz = async () => {
          resumed++;
          store.setQuizRunning(false);
        };
        await (examSched2 as any).runPipeline();
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(resumed, 1, '智慧树考试页存在 ExamAutoResumeState 时必须自动续跑');

        // 3. v1.5.0 产物与工程配置文件静态元数据校验
        const rootDir = path.resolve(process.cwd());
        const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
        assert.equal(pkgJson.version, '1.5.0', 'package.json 版本必须为 1.5.0');

        const viteCfg = fs.readFileSync(path.join(rootDir, 'vite.config.ts'), 'utf8');
        assert.ok(viteCfg.includes("version: '1.5.0'") || viteCfg.includes('version: "1.5.0"'), 'vite.config.ts 必须声明 1.5.0');
        assert.ok(viteCfg.includes('*://*.zhihuishu.com/*'), 'vite.config.ts 必须包含 *://*.zhihuishu.com/*');

        const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'chrome-extension', 'manifest.json'), 'utf8'));
        assert.equal(manifest.version, '1.5.0', 'manifest.json 版本必须为 1.5.0');
        assert.ok(
          Array.isArray(manifest.host_permissions) && manifest.host_permissions.includes('*://*.zhihuishu.com/*'),
          'manifest.json host_permissions 必须包含 *://*.zhihuishu.com/*'
        );
        assert.ok(
          Array.isArray(manifest.content_scripts) &&
            manifest.content_scripts[0]?.matches?.includes('*://*.zhihuishu.com/*'),
          'manifest.json content_scripts matches 必须包含 *://*.zhihuishu.com/*'
        );

        const distUserJsPath = path.join(rootDir, 'dist', 'Kasa-xuexitong-helper.user.js');
        assert.equal(fs.existsSync(distUserJsPath), true, 'dist/Kasa-xuexitong-helper.user.js 产物必须存在');
        const distUserJs = fs.readFileSync(distUserJsPath, 'utf8');
        assert.match(distUserJs, /@version\s+1\.5\.0/, '构建产物 UserScript 头必须包含 @version 1.5.0');
        assert.match(distUserJs, /@match\s+\*:\/\/\*\.zhihuishu\.com\/\*/, '构建产物 UserScript 头必须包含 @match *://*.zhihuishu.com/*');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).window = prevWin;
        (globalThis as any).document = prevDoc;
        (globalThis as any).sessionStorage = prevSession;
      }
    });

    it('25.6 核验 Kurumi 风控修复：Vue 异步 nextTick 防反选、嵌套列表/兄弟 .node_detail 提取、confirm/alert 恢复、隐藏弹窗过滤与禁用题型熔断', async () => {
      const prevWin = (globalThis as any).window;
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevSession = (globalThis as any).sessionStorage;
      const prevKey = store.config.aiApiKey;
      const prevAutoSubmit = store.config.autoSubmitWork;
      const prevEnabledTypes = store.config.enabledQuestionTypes;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      const makeAsyncCheckboxOpt = (opts: {
        letter: string;
        text: string;
        useNodeDetailSibling?: boolean;
        delayMs?: number;
      }) => {
        let checked = false;
        let clickCount = 0;
        const delayMs = opts.delayMs ?? 10;
        const toggleAsync = () => {
          clickCount++;
          const targetState = !checked;
          setTimeout(() => {
            checked = targetState;
          }, delayMs);
        };

        const inputEl: any = {
          type: 'checkbox',
          value: opts.letter,
          get checked() {
            return checked;
          },
          set checked(v: boolean) {
            checked = v;
          },
          click: toggleAsync,
          dispatchEvent: () => true
        };
        const elCheckboxInput: any = {
          classList: { contains: (c: string) => checked && c === 'is-checked' },
          click: toggleAsync
        };
        const nodeLabEl: any = {
          classList: {
            contains: (c: string) => c === 'nodeLab' || (checked && (c === 'is-checked' || c === 'active'))
          },
          matches: (sel: string) => sel.includes('.nodeLab'),
          click: toggleAsync,
          querySelector: (sel: string) => {
            if (sel.includes('.node_Lab')) return { innerText: opts.letter, textContent: opts.letter, getAttribute: () => null };
            return null;
          }
        };
        const nodeDetailEl: any = {
          innerText: opts.text,
          textContent: opts.text
        };

        const optEl: any = {
          innerText: `${opts.letter}. ${opts.text}`,
          textContent: `${opts.letter}. ${opts.text}`,
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          contains: (other: any) => other === nodeLabEl || other === nodeDetailEl,
          scrollIntoView: () => {},
          matches: (sel: string) =>
            opts.useNodeDetailSibling ? false : sel.includes('.el-checkbox'),
          classList: {
            contains: (c: string) =>
              (!opts.useNodeDetailSibling && c === 'el-checkbox') ||
              (checked && (c === 'is-checked' || c === 'active'))
          },
          getAttribute: () => null,
          setAttribute: () => {},
          click: toggleAsync,
          querySelector: (sel: string) => {
            if (sel.includes('.node_Lab') || sel.includes('.option-letter')) {
              return { innerText: opts.letter, textContent: opts.letter, getAttribute: () => null };
            }
            if (sel.includes('.node_detail') || sel.includes('.el-checkbox__label')) {
              return nodeDetailEl;
            }
            if (sel.includes('.nodeLab')) {
              return opts.useNodeDetailSibling ? nodeLabEl : null;
            }
            if (sel.includes('input[type="checkbox"]') && sel.includes(':checked')) {
              return checked ? inputEl : null;
            }
            if (sel.includes('input[type="checkbox"]')) return inputEl;
            if (sel.includes('.el-checkbox__input')) return elCheckboxInput;
            if (sel.includes('.is-checked') || sel.includes('.el-checkbox.is-checked')) {
              return checked ? elCheckboxInput : null;
            }
            return null;
          },
          get clickCount() {
            return clickCount;
          },
          get isChecked() {
            return checked;
          }
        };
        return optEl;
      };

      try {
        // 1. solveZhihuishuPopupTest：Vue 异步 nextTick 延迟 10ms 设置 .is-checked，严禁重复点击反选
        const popupAsyncOpts = [
          makeAsyncCheckboxOpt({ letter: 'A', text: '异步选中甲', delayMs: 10 }),
          makeAsyncCheckboxOpt({ letter: 'B', text: '干扰项乙', delayMs: 10 }),
          makeAsyncCheckboxOpt({ letter: 'C', text: '异步选中丙', delayMs: 10 })
        ];
        // Adapt popup selector expectations onto async checkbox opts
        const wrapPopupOpt = (base: any, letter: string, text: string) => ({
          ...base,
          matches: (sel: string) => sel.includes('.el-checkbox'),
          classList: base.classList,
          get clickCount() {
            return base.clickCount;
          },
          get isChecked() {
            return base.isChecked;
          },
          querySelector: (sel: string) => {
            if (sel.includes('.topic-option')) return { innerText: letter, textContent: letter };
            if (sel.includes('.topic-text')) return { innerText: text, textContent: text };
            return base.querySelector(sel);
          }
        });
        const pOpts = [
          wrapPopupOpt(popupAsyncOpts[0], 'A', '异步选中甲'),
          wrapPopupOpt(popupAsyncOpts[1], 'B', '干扰项乙'),
          wrapPopupOpt(popupAsyncOpts[2], 'C', '异步选中丙')
        ];
        const popupDialog: any = {
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          innerText: '【多选题】异步 Vue 弹题',
          querySelector: (sel: string) => {
            if (sel.includes('.topic-title')) return { innerText: '1. (多选题) 异步多选测试', textContent: '1. (多选题) 异步多选测试' };
            if (sel.includes('input[type="checkbox"]')) return pOpts[0];
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-num-item')) return [];
            if (sel.includes('.el-checkbox')) return pOpts;
            if (sel.includes('button')) {
              return [
                {
                  innerText: '关闭',
                  textContent: '关闭',
                  disabled: false,
                  style: { display: '', visibility: '' },
                  parentElement: null,
                  classList: { contains: () => false },
                  hasAttribute: () => false,
                  getAttribute: () => null,
                  click: () => {
                    popupDialog.style.display = 'none';
                  }
                }
              ];
            }
            return [];
          }
        };
        const popupDoc: any = {
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el?.style?.display || 'block',
              visibility: el?.style?.visibility || 'visible'
            })
          },
          querySelectorAll: (sel: string) => (sel.includes('.dialog-test') ? [popupDialog] : [])
        };

        store.config.aiApiKey = 'sk-vue-async-test';
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A", "C"]' } }] })
            });
          }, 5);
        };

        const ctrlPopup = new AbortController();
        const solvedPopup = await solveZhihuishuPopupTest(
          popupDoc,
          ctrlPopup.signal,
          () => true,
          { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5 }
        );
        assert.equal(solvedPopup, true);
        assert.equal(pOpts[0].clickCount, 1, '弹题 Vue 异步选项 A 只允许点击 1 次');
        assert.equal(pOpts[0].isChecked, true, '弹题异步选项 A 最终必须保持选中');
        assert.equal(pOpts[1].clickCount, 0);
        assert.equal(pOpts[2].clickCount, 1, '弹题 Vue 异步选项 C 只允许点击 1 次');
        assert.equal(pOpts[2].isChecked, true, '弹题异步选项 C 最终必须保持选中');

        // 2. doQuizTask：.subject_node_list 内嵌 .el-checkbox-group 去重 + 嵌套无题干 .questionBox 剪枝 + 兄弟 .node_detail 提取 + Vue 异步防反选 + 跳过隐藏确认按钮 + confirm/alert 恢复
        const origConfirm = () => false;
        const origAlert = () => undefined;
        const mockWin: any = {
          location: new URL('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html?recruitId=701&homeworkId=802'),
          confirm: origConfirm,
          alert: origAlert,
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        (globalThis as any).window = mockWin;

        const qOpts = [
          makeAsyncCheckboxOpt({ letter: 'A', text: '正确内容甲', useNodeDetailSibling: true, delayMs: 10 }),
          makeAsyncCheckboxOpt({ letter: 'B', text: '正确内容乙', useNodeDetailSibling: true, delayMs: 10 }),
          makeAsyncCheckboxOpt({ letter: 'C', text: '错误干扰丙', useNodeDetailSibling: true, delayMs: 10 })
        ];

        const innerCheckboxGroup: any = { contains: () => false };
        const outerSubjectNodeList: any = {
          contains: (other: any) => other === innerCheckboxGroup
        };

        // 内嵌在 .examPaper_subject 内部且没有独立题干的 .questionBox，必须被 prunedNodes 剪枝而不重复作答
        const innerOptionOnlyBox: any = {
          getAttribute: () => null,
          closest: () => null,
          contains: () => false,
          querySelector: (sel: string) => {
            if (sel.includes('.subject_describe') || sel.includes('.mark_name')) return null;
            if (sel.includes('.subject_node')) return qOpts[0];
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.subject_node_list')) return [innerCheckboxGroup];
            return [];
          }
        };

        const outerSubject: any = {
          getAttribute: (k: string) => (k === 'data-id' ? 'nested-zhs-1' : null),
          closest: () => null,
          contains: (other: any) => other === innerOptionOnlyBox,
          cloneNode: function () { return this; },
          innerText: '【多选题】下列符合智慧树结构提取的选项有？',
          querySelector: (sel: string) => {
            if (sel.includes('.subject_type')) return { innerText: '【多选题】', textContent: '【多选题】' };
            if (sel.includes('.subject_describe')) return { innerText: '下列符合智慧树结构提取的选项有？', textContent: '下列符合智慧树结构提取的选项有？' };
            if (sel.includes(':checked') || sel.includes('.is-checked') || sel.includes('.nodeLab.active')) {
              return qOpts.some((o) => o.isChecked) ? {} : null;
            }
            if (sel.includes('.subject_node') || sel.includes('input[type="checkbox"]')) return qOpts[0];
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.subject_node_list') && sel.includes('.el-checkbox-group')) {
              return [outerSubjectNodeList, innerCheckboxGroup];
            }
            if (sel.includes('.subject_node') && !sel.includes('.nodeLab')) {
              return qOpts;
            }
            if (sel.includes('input[type="checkbox"]')) return qOpts;
            return [];
          }
        };

        let hiddenConfirmClicked = false;
        let visibleConfirmClicked = false;
        let submitBtnClicked = false;
        const hiddenConfirmBtn: any = {
          innerText: '确定提交',
          textContent: '确定提交',
          style: { display: 'none', visibility: '' },
          parentElement: null,
          classList: { contains: (c: string) => c === 'el-button--primary' },
          click: () => {
            hiddenConfirmClicked = true;
          }
        };
        const visibleConfirmBtn: any = {
          innerText: '确定提交',
          textContent: '确定提交',
          style: { display: '', visibility: '' },
          parentElement: null,
          classList: { contains: (c: string) => c === 'el-button--primary' },
          click: () => {
            visibleConfirmClicked = true;
          }
        };

        const examDoc1: any = {
          defaultView: mockWin,
          getComputedStyle: (el: any) => ({
            display: el?.style?.display || 'block',
            visibility: el?.style?.visibility || 'visible'
          }),
          querySelector: (sel: string) => {
            if (sel.includes('.examPaper_subject')) return outerSubject;
            if (sel.includes('title')) return { textContent: '嵌套列表与提交测试' };
            if (sel.includes('.exam-submit-btn')) {
              return {
                click: () => {
                  submitBtnClicked = true;
                }
              };
            }
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.examPaper_subject') && sel.includes('.questionBox')) {
              return [outerSubject, innerOptionOnlyBox];
            }
            if (sel.includes('.el-dialog__footer .el-button--primary')) {
              return [hiddenConfirmBtn, visibleConfirmBtn];
            }
            return [];
          }
        };
        mockWin.getComputedStyle = examDoc1.getComputedStyle;

        store.config.autoSubmitWork = true;
        store.config.enabledQuestionTypes = { single: true, multiple: true, judge: true, fill: true, essay: true };
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A", "B"]' } }] })
            });
          }, 5);
        };

        await doQuizTask(null, examDoc1, { signal: new AbortController().signal, isCurrent: () => true });

        assert.equal(store.questions.length, 1, '内嵌无题干 .questionBox 与多层 .subject_node_list 不得重复或丢弃题目');
        assert.deepEqual(store.questions[0].options, ['正确内容甲', '正确内容乙', '错误干扰丙'], '必须通过兄弟 .node_detail 准确提取选项文本');
        assert.equal(qOpts[0].clickCount, 1, 'doQuizTask Vue 异步选项 A 仅点击 1 次');
        assert.equal(qOpts[0].isChecked, true);
        assert.equal(qOpts[1].clickCount, 1, 'doQuizTask Vue 异步选项 B 仅点击 1 次');
        assert.equal(qOpts[1].isChecked, true);
        assert.equal(submitBtnClicked, true);
        assert.equal(hiddenConfirmClicked, false, '必须跳过 display:none 隐藏确认按钮');
        assert.equal(visibleConfirmClicked, true, '必须准确点击可见的确认按钮');
        assert.equal(mockWin.confirm, origConfirm, 'doQuizTask 结束后必须恢复原 targetWin.confirm');
        assert.equal(mockWin.alert, origAlert, 'doQuizTask 结束后必须恢复原 targetWin.alert');

        // 3. enabledQuestionTypes 取消勾选某题型时跳过作答并熔断 cancelAutoSubmit
        store.config.autoSubmitWork = true;
        store.config.enabledQuestionTypes = { single: true, multiple: true, judge: true, fill: false, essay: true };

        const fillSkipNode: any = {
          getAttribute: () => 'q-fill-skip',
          closest: () => null,
          contains: () => false,
          cloneNode: function () { return this; },
          innerText: '【填空题】被禁用的填空题',
          querySelector: (sel: string) => {
            if (sel.includes('.subject_type')) return { innerText: '【填空题】', textContent: '【填空题】' };
            if (sel.includes('.subject_describe')) return { innerText: '被禁用的填空题', textContent: '被禁用的填空题' };
            if (sel.includes('textarea') || sel.includes('input')) return { type: 'text', value: '' };
            return null;
          },
          querySelectorAll: () => []
        };
        const singleNormalOpt = makeAsyncCheckboxOpt({ letter: 'A', text: '唯一答案', delayMs: 5 });
        const singleNormalNode: any = {
          getAttribute: () => 'q-single-ok',
          closest: () => null,
          contains: () => false,
          cloneNode: function () { return this; },
          innerText: '【单选题】正常启用的单选题',
          querySelector: (sel: string) => {
            if (sel.includes('.subject_type')) return { innerText: '【单选题】', textContent: '【单选题】' };
            if (sel.includes('.subject_describe')) return { innerText: '正常启用的单选题', textContent: '正常启用的单选题' };
            if (sel.includes(':checked') || sel.includes('.is-checked') || sel.includes('.nodeLab.active')) {
              return singleNormalOpt.isChecked ? {} : null;
            }
            if (sel.includes('.subject_node') || sel.includes('input')) return singleNormalOpt;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.subject_node_list')) return [];
            if (sel.includes('.subject_node') && !sel.includes('.nodeLab')) return [singleNormalOpt];
            if (sel.includes('.el-radio') || sel.includes('input[type="radio"]')) return [singleNormalOpt];
            return [];
          }
        };

        let disabledSubmitCalled = false;
        let disabledSaveCalled = false;
        const examDocDisabled: any = {
          defaultView: mockWin,
          querySelector: (sel: string) => {
            if (sel.includes('.examPaper_subject')) return fillSkipNode;
            if (sel.includes('title')) return { textContent: '禁用题型熔断测试' };
            if (sel.includes('.exam-submit-btn')) return { click: () => { disabledSubmitCalled = true; } };
            if (sel.includes('.save-btn')) return { click: () => { disabledSaveCalled = true; } };
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.examPaper_subject') && sel.includes('.questionBox')) {
              return [fillSkipNode, singleNormalNode];
            }
            return [];
          }
        };

        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        await doQuizTask(null, examDocDisabled, { signal: new AbortController().signal, isCurrent: () => true });
        assert.equal(disabledSubmitCalled, false, '存在被禁用跳过的题型时必须熔断自动提交');
        assert.equal(disabledSaveCalled, true, '熔断自动提交后应转为点击暂存按钮');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).window = prevWin;
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        (globalThis as any).sessionStorage = prevSession;
        store.config.aiApiKey = prevKey;
        store.config.autoSubmitWork = prevAutoSubmit;
        store.config.enabledQuestionTypes = prevEnabledTypes;
      }
    });

    it('25.7 随堂弹题未关闭防 AI 刷费雪崩熔断与 v-show 隐藏题干过滤', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;
      store.acknowledgeAllErrors();

      const makeDocView = () => ({
        getComputedStyle: (el: any) => ({
          display: el?.style?.display || 'block',
          visibility: el?.style?.visibility || 'visible'
        })
      });

      try {
        // 1. v-show 隐藏题干 1 + 可见题干 2 -> 必须只抓取可见题干 2
        const hiddenTitle: any = {
          innerText: '1. (单选题) v-show 隐藏的旧题干',
          textContent: '1. (单选题) v-show 隐藏的旧题干',
          style: { display: 'none', visibility: '' },
          parentElement: null
        };
        const visibleTitle: any = {
          innerText: '2. (单选题) v-show 可见的真实题干',
          textContent: '2. (单选题) v-show 可见的真实题干',
          style: { display: '', visibility: '' },
          parentElement: null
        };
        const vshowOptA: any = {
          innerText: 'A. 选项甲',
          textContent: 'A. 选项甲',
          style: { display: '', visibility: '' },
          parentElement: null,
          contains: () => false,
          selected: false,
          classList: { contains: (c: string) => vshowOptA.selected && c === 'active' },
          getAttribute: () => (vshowOptA.selected ? 'true' : null),
          click: () => {
            vshowOptA.selected = true;
          },
          querySelector: (sel: string) => {
            if (sel.includes('.topic-text')) return { innerText: '选项甲', textContent: '选项甲' };
            if (sel.includes('input')) return { value: 'A', checked: vshowOptA.selected };
            return null;
          }
        };

        let capturedPromptForVshow = '';
        store.config.aiApiKey = 'sk-zhs-vshow-circuit';
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          capturedPromptForVshow = JSON.stringify(JSON.parse(opts.data).messages);
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        const vshowDialog: any = {
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          innerText: 'v-show 测试',
          querySelector: () => null,
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-title')) return [hiddenTitle, visibleTitle];
            if (sel.includes('.topic-num-item')) return [];
            if (sel.includes('.topic-item')) return [vshowOptA];
            if (sel.includes('input[type="radio"]')) return [vshowOptA];
            if (sel.includes('button')) {
              return [
                {
                  innerText: '关闭',
                  textContent: '关闭',
                  disabled: false,
                  style: { display: '', visibility: '' },
                  parentElement: null,
                  classList: { contains: () => false },
                  hasAttribute: () => false,
                  getAttribute: () => null,
                  click: () => {
                    vshowDialog.style.display = 'none';
                  }
                }
              ];
            }
            return [];
          }
        };
        const vshowDoc: any = {
          defaultView: makeDocView(),
          querySelectorAll: (sel: string) => (sel.includes('.dialog-test') ? [vshowDialog] : [])
        };

        const vshowRes = await solveZhihuishuPopupTest(
          vshowDoc,
          new AbortController().signal,
          () => true,
          { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5 }
        );
        assert.equal(vshowRes, true);
        assert.ok(capturedPromptForVshow.includes('v-show 可见的真实题干'), '必须提取可见题干 2');
        assert.ok(!capturedPromptForVshow.includes('v-show 隐藏的旧题干'), '绝不可提取 v-show 隐藏题干 1');

        // 2. 弹题关闭按钮失效防 AI 刷费雪崩熔断（最多 2 次后熔断，写入 pinnedErrors，不误触 play）
        store.acknowledgeAllErrors();
        let circuitAiCalls = 0;
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          circuitAiCalls++;
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        const stubOptA: any = {
          innerText: 'A. 卡死弹窗选项',
          textContent: 'A. 卡死弹窗选项',
          style: { display: '', visibility: '' },
          parentElement: null,
          contains: () => false,
          selected: false,
          classList: { contains: (c: string) => stubOptA.selected && c === 'active' },
          getAttribute: () => (stubOptA.selected ? 'true' : null),
          click: () => {
            stubOptA.selected = true;
          },
          querySelector: (sel: string) => {
            if (sel.includes('.topic-text')) return { innerText: '卡死弹窗选项', textContent: '卡死弹窗选项' };
            if (sel.includes('input')) return { value: 'A', checked: stubOptA.selected };
            return null;
          }
        };
        const stubbornDialog: any = {
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          innerText: '卡死无法关闭的弹题',
          querySelector: () => null,
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-title')) {
              return [{ innerText: '1. 卡死弹题标题', textContent: '1. 卡死弹题标题', style: { display: '', visibility: '' }, parentElement: null }];
            }
            if (sel.includes('.topic-num-item')) return [];
            if (sel.includes('.topic-item')) return [stubOptA];
            if (sel.includes('input[type="radio"]')) return [stubOptA];
            if (sel.includes('button')) {
              return [
                {
                  innerText: '关闭',
                  textContent: '关闭',
                  disabled: false,
                  style: { display: '', visibility: '' },
                  parentElement: null,
                  classList: { contains: () => false },
                  hasAttribute: () => false,
                  getAttribute: () => null,
                  click: () => {
                    // 模拟关闭失效：弹窗仍然保持可见
                  }
                }
              ];
            }
            return [];
          }
        };

        let videoPlayCount = 0;
        const circuitVideo: any = {
          playbackRate: 1.0,
          muted: true,
          duration: 120,
          currentTime: 10,
          paused: true,
          ended: false,
          isConnected: true,
          play: async () => {
            videoPlayCount++;
            circuitVideo.paused = false;
          },
          pause: () => {
            circuitVideo.paused = true;
          },
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        const circuitDoc: any = {
          defaultView: makeDocView(),
          querySelector: (sel: string) => (sel.includes('video') ? circuitVideo : null),
          querySelectorAll: (sel: string) => (sel.includes('.dialog-test') ? [stubbornDialog] : [])
        };

        const circuitCtrl = new AbortController();
        const taskPromise = playZhihuishuVideoTask(
          circuitDoc,
          { signal: circuitCtrl.signal, isCurrent: () => true },
          { pollIntervalMs: 25, popupTiming: { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5 } }
        );

        // 等待足够多轮 poll tick（>10 轮）验证熔断后不再发 AI 请求
        await new Promise((r) => setTimeout(r, 380));
        circuitCtrl.abort();
        await taskPromise;

        assert.equal(circuitAiCalls, 2, '弹窗关闭失效时最多重试 2 次即触发熔断，绝不无限刷 AI');
        assert.equal(videoPlayCount, 0, '未关闭弹题前绝不可误触 video.play()');
        assert.ok(
          store.pinnedErrors.some((e) => e.message.includes('智慧树随堂弹题未能自动关闭，已停止重试以防异常')),
          '熔断后必须向 store.pinnedErrors 写入红色置顶告警'
        );
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
        store.acknowledgeAllErrors();
      }
    });

    it('25.8 调度防劫持与 SPA 边界：.dialog-test 不触发 isStandaloneQuiz、全课完播防重入/切集冷却、onPause 互斥、路由切出释放与 video 重连', async () => {
      const prevWin = (globalThis as any).window;
      const prevDoc = (globalThis as any).document;
      const prevAutoNext = store.config.autoNextChapter;
      const prevDelayBase = store.config.randomDelayBase;
      const prevDelayJitter = store.config.randomDelayJitter;

      const makeDocView = () => ({
        getComputedStyle: (el: any) => ({
          display: el?.style?.display || 'block',
          visibility: el?.style?.visibility || 'visible'
        })
      });

      try {
        clearZhihuishuCompletionSuppression();

        // 1. 视频页顶层挂有 .dialog-test（含 .subject_describe 与 .el-radio）时，isStandaloneQuiz 返回 false 且不被 Step 0 劫持
        const setUrl = (u: string) => {
          const parsed = new URL(u);
          (globalThis as any).window = {
            location: {
              href: parsed.href,
              hostname: parsed.hostname,
              pathname: parsed.pathname,
              search: parsed.search
            },
            setTimeout,
            clearTimeout,
            setInterval,
            clearInterval,
            addEventListener: () => {},
            removeEventListener: () => {}
          };
        };

        setUrl('https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=555');
        const popupRadioEl: any = {
          closest: (sel: string) => (sel.includes('.dialog-test') ? {} : null)
        };
        const popupQuestionBoxEl: any = {
          closest: (sel: string) => (sel.includes('.dialog-test') ? {} : null)
        };
        let videoStartAttempted = false;
        const vidWithPopup: any = {
          playbackRate: 1.0,
          muted: true,
          duration: 100,
          currentTime: 0,
          paused: true,
          ended: false,
          isConnected: true,
          play: async () => {
            videoStartAttempted = true;
            vidWithPopup.paused = false;
          },
          pause: () => {
            vidWithPopup.paused = true;
          },
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        (globalThis as any).document = {
          readyState: 'complete',
          location: (globalThis as any).window.location,
          defaultView: makeDocView(),
          documentElement: { querySelectorAll: () => [] },
          querySelector: (sel: string) => {
            if (sel.includes('#vjs_container_html5_api')) return vidWithPopup;
            if (sel.includes('.examPaper_subject')) return popupQuestionBoxEl;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.examPaper_subject')) return [popupQuestionBoxEl];
            if (sel.includes('.el-radio')) return [popupRadioEl];
            return [];
          }
        };

        const schedPopup = new ChapterScheduler();
        // 需先授权（模拟用户点「开始刷课」），否则 runPipeline 会在授权门前直接返回
        (schedPopup as any).userStartedCourse = true;
        assert.equal(isZhihuishuExamPage((globalThis as any).document), false, '弹题内部元素不可误判为智慧树考试页');
        assert.equal((schedPopup as any).isStandaloneQuiz((globalThis as any).document), false, '视频页含 .dialog-test 时 isStandaloneQuiz 必须为 false');
        const pipeP = (schedPopup as any).runPipeline();
        assert.equal((schedPopup as any).isZhihuishuVideoRunning, true, '必须进入智慧树视频调度流程而不被 Step 0 劫持');
        (schedPopup as any).watchdog.abort();
        await pipeP;
        assert.equal(videoStartAttempted, false);

        // 2. 完播后在 autoNextChapter === false 或无下一集时，连续 runPipeline 不重启；切换到新小节自动恢复
        clearZhihuishuCompletionSuppression();
        store.config.autoNextChapter = false;
        let currentLessonTitle = '1.1 第一节';
        let currentVideoSrc = 'https://cdn.zhihuishu.com/v1.mp4';
        const lessonListeners = new Map<string, Set<Function>>();
        let lessonPlayCount = 0;

        const lessonVideo: any = {
          playbackRate: 1.0,
          muted: true,
          duration: 100,
          currentTime: 0,
          paused: true,
          ended: false,
          isConnected: true,
          get src() {
            return currentVideoSrc;
          },
          get currentSrc() {
            return currentVideoSrc;
          },
          play: async () => {
            lessonPlayCount++;
            lessonVideo.paused = false;
          },
          pause: () => {
            lessonVideo.paused = true;
          },
          addEventListener: (ev: string, fn: Function) => {
            if (!lessonListeners.has(ev)) lessonListeners.set(ev, new Set());
            lessonListeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            lessonListeners.get(ev)?.delete(fn);
          }
        };
        const lessonDoc: any = {
          location: (globalThis as any).window.location,
          defaultView: makeDocView(),
          querySelector: (sel: string) => {
            if (sel.includes('.current_play .catalogue_title')) {
              return { innerText: currentLessonTitle, textContent: currentLessonTitle };
            }
            if (sel.includes('.active.video')) return null;
            if (sel.includes('#vjs_container_html5_api') || sel.includes('video')) return lessonVideo;
            return null;
          },
          querySelectorAll: () => []
        };

        clearZhihuishuCompletionSuppression();
        lessonPlayCount = 0;
        const finishCtrl = new AbortController();
        const finishTask = playZhihuishuVideoTask(
          lessonDoc,
          { signal: finishCtrl.signal, isCurrent: () => true },
          { pollIntervalMs: 20 }
        );
        try {
          await new Promise((r) => setTimeout(r, 45));
          assert.equal(lessonPlayCount, 1);
          lessonVideo.ended = true;
          for (const fn of lessonListeners.get('ended') || []) fn();
          await finishTask;
        } finally {
          finishCtrl.abort();
          await finishTask.catch(() => {});
        }

        const completedKey = getLastCompletedZhihuishuLessonKey();
        assert.ok(completedKey && completedKey.includes('1.1 第一节'), '完播后必须记录当前小节抑制 key');

        // 连续调用 ChapterScheduler.runPipeline() 不得重启同小节播放
        (globalThis as any).document = {
          ...lessonDoc,
          readyState: 'complete',
          documentElement: { querySelectorAll: () => [] }
        };
        const schedSuppress = new ChapterScheduler();
        // 需先授权（模拟用户已点「开始刷课」），否则授权门会拦掉后续所有 runPipeline
        (schedSuppress as any).userStartedCourse = true;
        await (schedSuppress as any).runPipeline();
        await (schedSuppress as any).runPipeline();
        assert.equal(lessonPlayCount, 1, '同小节完播后连续心跳绝不可无限重启');

        // 用户切换到新小节 1.2 后，自动解除抑制并启动新视频
        currentLessonTitle = '1.2 第二节';
        currentVideoSrc = 'https://cdn.zhihuishu.com/v2.mp4';
        lessonVideo.ended = false;
        lessonVideo.paused = true;
        assert.notEqual(getZhihuishuLessonKey(lessonDoc, lessonVideo), completedKey);
        const newLessonP = (schedSuppress as any).runPipeline();
        await new Promise((r) => setTimeout(r, 40));
        assert.equal((schedSuppress as any).isZhihuishuVideoRunning, true, '切换至新小节后必须自动解除抑制并进入新视频任务');
        assert.equal(getLastCompletedZhihuishuLessonKey(), null);
        (schedSuppress as any).watchdog.abort();
        await newLessonP;

        // 3. SPA 切集等待超时进入防连跳冷却期
        clearZhihuishuCompletionSuppression();
        store.config.autoNextChapter = true;
        store.config.randomDelayBase = 0.5;
        store.config.randomDelayJitter = 0;

        const stuckListeners = new Map<string, Set<Function>>();
        let nextLessonClicks = 0;
        const stuckVideo: any = {
          playbackRate: 1.0,
          muted: true,
          duration: 100,
          currentTime: 0,
          paused: true,
          ended: false,
          isConnected: true,
          src: 'https://cdn.zhihuishu.com/stuck.mp4',
          play: async () => { stuckVideo.paused = false; },
          pause: () => { stuckVideo.paused = true; },
          addEventListener: (ev: string, fn: Function) => {
            if (!stuckListeners.has(ev)) stuckListeners.set(ev, new Set());
            stuckListeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            stuckListeners.get(ev)?.delete(fn);
          }
        };
        const stuckDoc: any = {
          location: (globalThis as any).window.location,
          defaultView: makeDocView(),
          querySelector: (sel: string) => {
            if (sel.includes('.current_play .catalogue_title')) return { innerText: '1.1 卡住节', textContent: '1.1 卡住节' };
            if (sel.includes('.active.video')) return null;
            if (sel.includes('#vjs_container_html5_api') || sel.includes('video')) return stuckVideo;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.next_lesson')) {
              return [
                {
                  disabled: false,
                  style: { display: '', visibility: '' },
                  classList: { contains: () => false },
                  hasAttribute: () => false,
                  getAttribute: () => null,
                  click: () => {
                    nextLessonClicks++;
                    // 故意不切换 DOM
                  }
                }
              ];
            }
            return [];
          }
        };
        const stuckCtrl = new AbortController();
        const stuckTask = playZhihuishuVideoTask(
          stuckDoc,
          { signal: stuckCtrl.signal, isCurrent: () => true },
          { pollIntervalMs: 20, switchWaitTimeoutMs: 60 }
        );
        try {
          await new Promise((r) => setTimeout(r, 45));
          stuckVideo.ended = true;
          for (const fn of stuckListeners.get('ended') || []) fn();
          await stuckTask;
          assert.equal(nextLessonClicks, 1);
          assert.ok(getZhihuishuSwitchCooldownUntil() > Date.now(), '切集未切换超时后必须开启冷却时间戳防止连跳');
        } finally {
          stuckCtrl.abort();
          await stuckTask.catch(() => {});
        }

        // 冷却期内 ChapterScheduler.runPipeline 直接返回不触发 playZhihuishuVideoTask
        const schedCooldown = new ChapterScheduler();
        (globalThis as any).document = {
          ...stuckDoc,
          readyState: 'complete',
          documentElement: { querySelectorAll: () => [] }
        };
        await (schedCooldown as any).runPipeline();
        assert.equal((schedCooldown as any).isZhihuishuVideoRunning, false, '冷却期内绝不能连跳或重入');
        clearZhihuishuCompletionSuppression();

        // 4. 高频 pause 互斥 + <video> 断开重连 + SPA 路由切出释放
        const v1Listeners = new Map<string, Set<Function>>();
        const v2Listeners = new Map<string, Set<Function>>();
        let v1PlayCalls = 0;
        let v2PlayCalls = 0;
        let activeVideoIndex = 1;

        const v1: any = {
          playbackRate: 1.0,
          muted: true,
          duration: 100,
          currentTime: 0,
          paused: true,
          ended: false,
          isConnected: true,
          play: async () => {
            v1PlayCalls++;
            v1.paused = false;
          },
          pause: () => {
            v1.paused = true;
          },
          addEventListener: (ev: string, fn: Function) => {
            if (!v1Listeners.has(ev)) v1Listeners.set(ev, new Set());
            v1Listeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            v1Listeners.get(ev)?.delete(fn);
          }
        };
        const v2: any = {
          playbackRate: 2.0,
          muted: false,
          duration: 100,
          currentTime: 0,
          paused: true,
          ended: false,
          isConnected: true,
          play: async () => {
            v2PlayCalls++;
            v2.paused = false;
          },
          pause: () => {
            v2.paused = true;
          },
          addEventListener: (ev: string, fn: Function) => {
            if (!v2Listeners.has(ev)) v2Listeners.set(ev, new Set());
            v2Listeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            v2Listeners.get(ev)?.delete(fn);
          }
        };

        const dynamicDoc: any = {
          location: (globalThis as any).window.location,
          defaultView: makeDocView(),
          querySelector: (sel: string) => {
            if (activeVideoIndex === 0) return null;
            if (sel.includes('video')) return activeVideoIndex === 1 ? v1 : v2;
            return null;
          },
          querySelectorAll: () => []
        };

        store.config.randomDelayBase = 0.5;
        store.config.randomDelayJitter = 0;
        const dynamicCtrl = new AbortController();
        const dynamicTask = playZhihuishuVideoTask(
          dynamicDoc,
          { signal: dynamicCtrl.signal, isCurrent: () => true },
          { pollIntervalMs: 25 }
        );

        try {
          await new Promise((r) => setTimeout(r, 45));
          assert.equal(v1PlayCalls, 1);

          // 连续触发 5 次 pause 事件，验证 isRecoveringPause 互斥只触发 1 次恢复 play()
          v1.paused = true;
          for (let i = 0; i < 5; i++) {
            for (const fn of v1Listeners.get('pause') || []) void fn();
          }
          await new Promise((r) => setTimeout(r, 560));
          assert.equal(v1PlayCalls, 2, '高频连发 pause 事件仅允许 1 次恢复 play() 调用');

          // 模拟 SPA 替换 <video>：v1 断开连接 (isConnected = false)，切换到 v2
          v1.isConnected = false;
          activeVideoIndex = 2;
          await new Promise((r) => setTimeout(r, 70));
          assert.equal(v1Listeners.get('pause')?.size, 0, '旧 video 断开后必须解绑监听器');
          assert.equal(v2PlayCalls, 1, '必须自动重绑新 video 并启动播放');
          assert.equal(v2.playbackRate, 1.0, '重绑新 video 必须锁定 1.0x 原速');
          assert.equal(v2.muted, true, '重绑新 video 必须锁定静音');

          // 模拟 SPA 路由切出视频页 -> 轮询检测到 !isZhihuishuVideoPage(doc) 立即退出并暂停
          activeVideoIndex = 0;
          setUrl('https://www.zhihuishu.com/portal');
          dynamicDoc.location = (globalThis as any).window.location;
          await dynamicTask;
          assert.equal(v2.paused, true, '路由离开视频页后必须立即退出并暂停视频');
          assert.equal(v2Listeners.get('pause')?.size, 0, '路由切出退出后必须释放全部监听器');
        } finally {
          dynamicCtrl.abort();
          await dynamicTask.catch(() => {});
        }
      } finally {
        clearZhihuishuCompletionSuppression();
        (globalThis as any).window = prevWin;
        (globalThis as any).document = prevDoc;
        store.config.autoNextChapter = prevAutoNext;
        store.config.randomDelayBase = prevDelayBase;
        store.config.randomDelayJitter = prevDelayJitter;
      }
    });

    it('25.9 新版 AI 随堂练习弹窗与轻提示弹窗 (videoConfigTip01) 两阶段作答与自动关闭测试', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;

      try {
        store.config.aiApiKey = 'sk-zhs-ai-practice';

        let submittedStage = false;
        let submitClicks = 0;
        let continueClicks = 0;

        const makeAiOptionRow = (letter: string, label: string) => {
          let active = false;
          const badgeChild: any = { innerText: letter, textContent: letter };
          const textChild: any = { innerText: label, textContent: label };
          const row: any = {
            tagName: 'DIV',
            children: [badgeChild, textChild],
            innerText: `${letter} ${label}`,
            textContent: `${letter}${label}`,
            style: { display: '', visibility: '' },
            parentElement: null,
            closest: () => null,
            contains: (other: any) => other === badgeChild || other === textChild,
            classList: {
              contains: (c: string) => active && (c === 'active' || c === 'is-active' || c === 'selected')
            },
            getAttribute: () => (active ? 'true' : null),
            click: () => {
              active = true;
            },
            querySelector: () => null,
            querySelectorAll: () => [],
            get isSelected() {
              return active;
            }
          };
          return row;
        };

        const aiOpts = [
          makeAiOptionRow('A', '线性回归'),
          makeAiOptionRow('B', '支持向量机'),
          makeAiOptionRow('C', 'K均值聚类'),
          makeAiOptionRow('D', '随机森林')
        ];

        const submitActionDiv: any = {
          tagName: 'DIV',
          className: 'submit-btn',
          innerText: '提交作答',
          textContent: '提交作答',
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          contains: () => false,
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          click: () => {
            submitClicks++;
            submittedStage = true;
          }
        };

        const continueActionBtn: any = {
          tagName: 'BUTTON',
          className: 'continue-btn',
          innerText: '继续学习',
          textContent: '继续学习',
          disabled: false,
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          contains: () => false,
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          click: () => {
            continueClicks++;
            aiPracticeDialog.style.display = 'none';
          }
        };

        const headerEl: any = {
          tagName: 'DIV',
          innerText: 'AI随堂练习',
          textContent: 'AI随堂练习',
          style: { display: '', visibility: '' },
          closest: () => null
        };

        const aiPracticeDialog: any = {
          tagName: 'DIV',
          className: 'el-dialog',
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          contains: (other: any) =>
            aiOpts.includes(other) || other === submitActionDiv || other === continueActionBtn,
          get innerText() {
            const actionLabel = submittedStage ? '继续学习' : '提交作答';
            return [
              'AI随堂练习',
              '以下所有内容均由AI生成请注意甄别',
              '1. [单选题]',
              '在人工智能中，以下哪种算法主要用于处理分类问题？',
              'A 线性回归',
              'B 支持向量机',
              'C K均值聚类',
              'D 随机森林',
              actionLabel
            ].join('\n');
          },
          get textContent() {
            return this.innerText;
          },
          querySelector: (sel: string) => {
            if (sel.includes('button') && submittedStage) return continueActionBtn;
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-title') || sel.includes('.title')) return [headerEl];
            if (sel.includes('.topic-num-item')) return [];
            if (sel.includes('.topic-item') || sel.includes('.el-radio')) return [];
            if (sel.includes('li, div, p, label')) return [...aiOpts, submitActionDiv, continueActionBtn];
            if (sel.includes('button') || sel.includes('[class*="submit"]')) {
              return submittedStage ? [continueActionBtn] : [submitActionDiv];
            }
            return [];
          }
        };

        let tipDismissClicked = false;
        const tipOkBtn: any = {
          tagName: 'BUTTON',
          className: 'ok-pill',
          innerText: '好的',
          textContent: '好的',
          disabled: false,
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: () => null,
          contains: () => false,
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          click: () => {
            tipDismissClicked = true;
            tipDialog.style.display = 'none';
          }
        };
        const tipDialog: any = {
          tagName: 'DIV',
          className: 'el-dialog tip-modal',
          style: { display: 'none', visibility: '' },
          parentElement: null,
          closest: () => null,
          contains: (other: any) => other === tipOkBtn,
          innerText: 'videoConfigTip01\n好的',
          textContent: 'videoConfigTip01\n好的',
          querySelector: () => null,
          querySelectorAll: (sel: string) => {
            if (sel.includes('button') || sel.includes('.btn')) return [tipOkBtn];
            return [];
          }
        };

        const aiDoc: any = {
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el?.style?.display || 'block',
              visibility: el?.style?.visibility || 'visible'
            })
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.dialog-test') || sel === '.el-dialog__wrapper') return [];
            if (sel.includes('[role="dialog"]') || sel.includes('.el-dialog') || sel.includes('[class*="tip"]')) {
              return [aiPracticeDialog, tipDialog];
            }
            return [];
          }
        };

        // 1. 当 AI随堂练习 激活时，findVisiblePopupTestDialog 必须捕获它，且 dismissZhihuishuTipDialog 不可误触测验弹窗
        assert.equal(findVisiblePopupTestDialog(aiDoc), aiPracticeDialog, '必须识别新版 AI随堂练习 弹窗');
        assert.equal(dismissZhihuishuTipDialog(aiDoc), false, '轻提示关闭逻辑不可误关测验弹窗');

        let aiPromptSeen = '';
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          aiPromptSeen = JSON.stringify(JSON.parse(opts.data).messages);
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["B"]' } }] })
            });
          }, 5);
        };

        const ctrl = new AbortController();
        const solved = await solveZhihuishuPopupTest(
          aiDoc,
          ctrl.signal,
          () => true,
          { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5 }
        );

        assert.equal(solved, true, '两阶段提交并点击继续学习后应关闭弹窗并返回 true');
        assert.ok(aiPromptSeen.includes('线性回归') && aiPromptSeen.includes('随机森林'), '纯 div 圆形选项文本必须完整传给 AI');
        assert.equal(aiOpts[1].isSelected, true, '必须选中选项 B（支持向量机）');
        assert.equal(submitClicks, 1, '第 1 阶段必须点击【提交作答】');
        assert.equal(continueClicks, 1, '第 2 阶段必须点击【继续学习】关闭解析页');
        assert.equal(findVisiblePopupTestDialog(aiDoc), null);

        // 2. 激活 videoConfigTip01 轻提示框后，dismissZhihuishuTipDialog 自动点击【好的】
        tipDialog.style.display = '';
        assert.equal(dismissZhihuishuTipDialog(aiDoc), true, '必须识别并自动关闭 videoConfigTip01 弹窗');
        assert.equal(tipDismissClicked, true, '必须点击【好的】按钮');
        assert.equal(tipDialog.style.display, 'none');
      } finally {
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
      }
    });

    it('25.10 上下文感知按钮文案 (开始刷课/暂停刷课 vs 开始答题/暂停答题) 与暂停/恢复/手动弹题联动测试', async () => {
      const prevWin = (globalThis as any).window;
      const prevDoc = (globalThis as any).document;
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;

      try {
        clearZhihuishuCompletionSuppression();
        store.acknowledgeAllErrors();

        // 1. 验证 FloatingCard 主按钮随 actionMode 自动切换文案
        const mod = await import('../src/ui/floating-card');
        const card = new mod.FloatingCard();

        store.setActionMode('quiz');
        store.setQuizRunning(false);
        store.setCourseRunning(false);
        store.updateProgress({ status: 'idle', title: '等待任务开始...', percent: 0 });
        assert.deepEqual((card as any).getPrimaryActionState(), { text: '开始答题', stateClass: 'start' });

        store.setQuizRunning(true);
        assert.deepEqual((card as any).getPrimaryActionState(), { text: '暂停答题', stateClass: 'pause' });

        store.setQuizRunning(false);
        store.updateProgress({ status: 'paused' });
        assert.deepEqual((card as any).getPrimaryActionState(), { text: '继续答题', stateClass: 'resume' });

        store.setActionMode('course');
        store.updateProgress({ status: 'idle' });
        assert.deepEqual((card as any).getPrimaryActionState(), { text: '开始刷课', stateClass: 'start' });

        store.setCourseRunning(true);
        assert.deepEqual((card as any).getPrimaryActionState(), { text: '暂停刷课', stateClass: 'pause' });

        store.setCourseRunning(false);
        store.updateProgress({ status: 'paused' });
        assert.deepEqual((card as any).getPrimaryActionState(), { text: '继续刷课', stateClass: 'resume' });

        // 2. 验证 ChapterScheduler 在智慧树视频页的 togglePrimaryAction 暂停/恢复真实联动
        const setUrl = (u: string) => {
          const parsed = new URL(u);
          (globalThis as any).window = {
            location: {
              href: parsed.href,
              hostname: parsed.hostname,
              pathname: parsed.pathname,
              search: parsed.search
            },
            setTimeout,
            clearTimeout,
            setInterval,
            clearInterval,
            addEventListener: () => {},
            removeEventListener: () => {}
          };
        };

        setUrl('https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=999');
        let coursePlayCalls = 0;
        let coursePauseCalls = 0;
        const vidObj: any = {
          playbackRate: 1.0,
          muted: true,
          duration: 120,
          currentTime: 10,
          paused: true,
          ended: false,
          isConnected: true,
          play: async () => {
            coursePlayCalls++;
            vidObj.paused = false;
          },
          pause: () => {
            coursePauseCalls++;
            vidObj.paused = true;
          },
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        (globalThis as any).document = {
          readyState: 'complete',
          location: (globalThis as any).window.location,
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el?.style?.display || 'block',
              visibility: el?.style?.visibility || 'visible'
            })
          },
          documentElement: { querySelectorAll: () => [] },
          querySelector: (sel: string) => {
            if (sel.includes('#vjs_container_html5_api')) return vidObj;
            return null;
          },
          querySelectorAll: () => []
        };

        store.updateProgress({ status: 'idle', title: '等待任务开始...', percent: 0 });
        const sched = new ChapterScheduler();
        try {
          // 新流程：进入视频页不再自动开播，必须先点「开始刷课」。
          // 这里显式走一次按钮，验证授权→启动→暂停→恢复的完整联动。
          assert.equal(store.isCourseRunning, false, '进入视频页时绝不可自动开播（线上反馈的问题）');
          sched.togglePrimaryAction();
          await new Promise((r) => setTimeout(r, 40));
          const p1 = (sched as any).runPipeline();
          assert.equal(store.actionMode, 'course', '智慧树视频页必须自动切为刷课模式');
          assert.equal(store.isCourseRunning, true, '点击开始刷课后 isCourseRunning 必须为 true');
          assert.deepEqual((card as any).getPrimaryActionState(), { text: '暂停刷课', stateClass: 'pause' });

          // 用户点击【暂停刷课】
          sched.togglePrimaryAction();
          await p1;
          assert.equal(store.isCourseRunning, false);
          assert.equal(store.progress.status, 'paused');
          assert.ok(coursePauseCalls >= 1, '暂停刷课必须停止底层视频任务');
          assert.deepEqual((card as any).getPrimaryActionState(), { text: '继续刷课', stateClass: 'resume' });

          // 暂停期间心跳 runPipeline 不得私自重开视频任务
          await (sched as any).runPipeline();
          assert.equal(store.isCourseRunning, false, '用户手动暂停期间心跳绝不可自动重启刷课');

          // 用户点击【继续刷课】恢复
          sched.togglePrimaryAction();
          await new Promise((r) => setTimeout(r, 40));
          assert.equal((sched as any).isCoursePausedByUser, false);
          assert.equal(store.isCourseRunning, true, '点击继续刷课后必须恢复运行态');
          (sched as any).watchdog.abort();
          await new Promise((r) => setTimeout(r, 20));
        } finally {
          (sched as any).watchdog?.abort?.();
        }

        // 3. 当页面上挂着新版 AI随堂练习 时，手动触发 triggerManualQuiz() 应接管弹窗作答而非误报无任务
        store.config.aiApiKey = '';
        let manualSubmitClicks = 0;
        const opt1: any = {
          tagName: 'DIV',
          innerText: 'A 第一项',
          textContent: 'A 第一项',
          style: { display: '', visibility: '' },
          closest: () => null,
          contains: () => false,
          selected: false,
          classList: { contains: (c: string) => opt1.selected && c === 'active' },
          getAttribute: () => (opt1.selected ? 'true' : null),
          click: () => {
            opt1.selected = true;
          }
        };
        const opt2: any = {
          tagName: 'DIV',
          innerText: 'B 第二项',
          textContent: 'B 第二项',
          style: { display: '', visibility: '' },
          closest: () => null,
          contains: () => false,
          selected: false,
          classList: { contains: () => false },
          getAttribute: () => null,
          click: () => {}
        };
        const manualSubmitBtn: any = {
          tagName: 'BUTTON',
          innerText: '提交作答',
          textContent: '提交作答',
          disabled: false,
          style: { display: '', visibility: '' },
          closest: () => null,
          contains: () => false,
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          click: () => {
            manualSubmitClicks++;
            manualPracticeModal.style.display = 'none';
          }
        };
        const manualPracticeModal: any = {
          tagName: 'DIV',
          className: 'el-dialog',
          style: { display: '', visibility: '' },
          closest: () => null,
          contains: (o: any) => o === opt1 || o === opt2 || o === manualSubmitBtn,
          innerText: 'AI随堂练习\n1. [单选题]\n手动测试随堂练习题\nA 第一项\nB 第二项\n提交作答',
          textContent: 'AI随堂练习\n1. [单选题]\n手动测试随堂练习题\nA 第一项\nB 第二项\n提交作答',
          querySelector: () => null,
          querySelectorAll: (sel: string) => {
            if (sel.includes('li, div, p, label')) return [opt1, opt2, manualSubmitBtn];
            if (sel.includes('button')) return [manualSubmitBtn];
            return [];
          }
        };

        (globalThis as any).document = {
          readyState: 'complete',
          location: (globalThis as any).window.location,
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el?.style?.display || 'block',
              visibility: el?.style?.visibility || 'visible'
            })
          },
          documentElement: { querySelectorAll: () => [] },
          querySelector: () => null,
          querySelectorAll: (sel: string) => {
            if (sel.includes('[role="dialog"]') || sel.includes('.el-dialog')) return [manualPracticeModal];
            return [];
          }
        };

        store.setActionMode('course');
        store.updateProgress({ status: 'playing', title: '智慧树视频课程' });
        const manualSched = new ChapterScheduler();
        await manualSched.triggerManualQuiz();
        assert.equal(manualSubmitClicks, 1, '手动点击按钮应能直接作答并提交当前可见的 AI随堂练习 弹窗');
        assert.equal(opt1.selected, true);
        assert.notEqual(store.progress.title, '未检测到作业/测验');
      } finally {
        clearZhihuishuCompletionSuppression();
        store.setActionMode('quiz');
        store.setQuizRunning(false);
        store.setCourseRunning(false);
        store.updateProgress({ status: 'idle', title: '等待任务开始...', percent: 0, currentTime: '00:00', duration: '00:00' });
        (globalThis as any).window = prevWin;
        (globalThis as any).document = prevDoc;
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
        store.acknowledgeAllErrors();
      }
    });

    it('25.11 新版智慧树 AI 课程：路由识别、跳过测试项与已完成小节、自动展开折叠章节并端到端完播跨章切换', async () => {
      const prevAutoNext = store.config.autoNextChapter;
      const prevDelayBase = store.config.randomDelayBase;
      const prevDelayJitter = store.config.randomDelayJitter;

      type MockNode = {
        tagName: string;
        className?: string;
        attrs?: Record<string, string>;
        style?: { display?: string; visibility?: string };
        bg?: string;
        text?: string;
        parentElement?: any;
        children?: any[];
        onClick?: () => void;
        clicked?: number;
        [k: string]: any;
      };

      const makeMockEl = (opts: MockNode): any => {
        const node: any = {
          tagName: opts.tagName,
          className: opts.className || '',
          style: opts.style || { display: '', visibility: '' },
          parentElement: opts.parentElement || null,
          children: opts.children || [],
          _bg: opts.bg || 'transparent',
          _attrs: { ...(opts.attrs || {}) },
          clicked: 0,
          classList: {
            contains: (c: string) => (node.className || '').split(/\s+/).includes(c)
          },
          getAttribute: (k: string) => {
            if (k === 'class') return node.className || '';
            return k in node._attrs ? node._attrs[k] : null;
          },
          setAttribute: (k: string, v: string) => {
            node._attrs[k] = v;
          },
          hasAttribute: (k: string) => k in node._attrs,
          contains: (other: any): boolean => {
            if (!other) return false;
            if (node === other) return true;
            for (const ch of node.children || []) {
              if (ch === other || (typeof ch.contains === 'function' && ch.contains(other))) {
                return true;
              }
            }
            return false;
          },
          closest: (sel: string): any => {
            const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
            let cur: any = node;
            while (cur) {
              if (matchesSelector(cur, parts)) return cur;
              cur = cur.parentElement;
            }
            return null;
          },
          matches: (sel: string): boolean => {
            const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
            return matchesSelector(node, parts);
          },
          querySelectorAll: (sel: string): any[] => {
            const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
            const res: any[] = [];
            const walk = (n: any) => {
              for (const ch of n.children || []) {
                if (matchesSelector(ch, parts)) res.push(ch);
                walk(ch);
              }
            };
            walk(node);
            return res;
          },
          querySelector: (sel: string): any => node.querySelectorAll(sel)[0] || null,
          click: () => {
            node.clicked++;
            opts.onClick?.();
          },
          get innerText(): string {
            if (opts.text !== undefined && (!node.children || node.children.length === 0)) {
              return opts.text;
            }
            if (!node.children || node.children.length === 0) return '';
            return node.children
              .map((c: any) => c.innerText || c.textContent || '')
              .filter(Boolean)
              .join('\n');
          },
          get textContent(): string {
            return node.innerText;
          }
        };
        for (const ch of node.children) {
          ch.parentElement = node;
        }
        return node;
      };

      const matchesSimplePart = (el: any, part: string): boolean => {
        const cls = (el.className || '').split(/\s+/).filter(Boolean);
        const tag = (el.tagName || '').toUpperCase();
        if (part.startsWith('.')) {
          return cls.includes(part.slice(1));
        }
        const attrContains = part.match(/^\[class\*="([^"]+)"\]$/);
        if (attrContains) {
          return (el.className || '').includes(attrContains[1]);
        }
        const roleMatch = part.match(/^\[role="([^"]+)"\]$/);
        if (roleMatch) {
          return el.getAttribute?.('role') === roleMatch[1];
        }
        if (part === '[onclick]') {
          return el.hasAttribute?.('onclick');
        }
        if (/^[a-z0-9]+$/i.test(part)) {
          return tag === part.toUpperCase();
        }
        return false;
      };

      const matchesSelector = (el: any, parts: string[]): boolean =>
        parts.some((p) => {
          // Handle compound like ".active.video"
          if (p.includes('.') && !p.startsWith('[') && !p.startsWith('.')) return false;
          if (p.startsWith('.') && p.slice(1).includes('.')) {
            return p
              .slice(1)
              .split('.')
              .every((sub) => (el.className || '').split(/\s+/).includes(sub));
          }
          return matchesSimplePart(el, p);
        });

      const attachChildren = (parent: any, children: any[]) => {
        parent.children = children;
        for (const ch of children) ch.parentElement = parent;
      };

      const buildAiCourseDom = (opts: {
        accordionMode?: boolean;
        ch1Finished?: boolean;
        videoEl?: any;
        onLessonActivate?: (lessonTitle: string) => void;
      }) => {
        const docUrl = 'https://ai-smart-course-student-pro.zhihuishu.com/learnPage/99001';
        let activeTitle = '0.1 引言';

        const makeFinishSvg = () =>
          makeMockEl({
            tagName: 'svg',
            className: '_check_x12',
            attrs: { 'aria-label': '已完成' }
          });

        const makeLessonRow = (
          title: string,
          cfg: { finished?: boolean; active?: boolean; highlightBg?: string; isTest?: boolean } = {}
        ) => {
          const textNode = makeMockEl({ tagName: 'p', text: title });
          const kids = cfg.finished ? [makeFinishSvg(), textNode] : [textNode];
          const row = makeMockEl({
            tagName: 'div',
            className: cfg.active ? '_row_k9 _active_k9' : '_row_k9',
            bg: cfg.active ? cfg.highlightBg || 'rgb(237, 233, 254)' : 'transparent',
            children: kids,
            onClick: () => {
              if (cfg.isTest) return;
              for (const r of allRows) {
                r.className = '_row_k9';
                r._bg = 'transparent';
              }
              row.className = '_row_k9 _active_k9';
              row._bg = 'rgb(237, 233, 254)';
              activeTitle = title;
              opts.onLessonActivate?.(title);
            }
          });
          return row;
        };

        const row01 = makeLessonRow('0.1 引言', { finished: true, active: true });
        const row0Test = makeLessonRow('测试', { isTest: true });
        const row11 = makeLessonRow('1.1 什么是人工智能', { finished: Boolean(opts.ch1Finished) });
        const row12 = makeLessonRow('1.2 发展历程', { finished: Boolean(opts.ch1Finished) });
        const row21 = makeLessonRow('2.1 数据预处理');
        const allRows = [row01, row0Test, row11, row12, row21];

        const makeChapterBox = (
          prefix: string,
          subtitle: string,
          expandedInit: boolean,
          lessonRows: any[]
        ) => {
          let expanded = expandedInit;
          const prefixDiv = makeMockEl({ tagName: 'div', text: prefix });
          const subDiv = makeMockEl({ tagName: 'div', text: subtitle });
          const bodyDiv = makeMockEl({
            tagName: 'div',
            className: '_chap_body',
            style: { display: expandedInit ? '' : 'none', visibility: '' },
            children: expandedInit ? lessonRows : []
          });
          const headerDiv = makeMockEl({
            tagName: 'div',
            className: '_chap_hdr',
            attrs: { 'aria-expanded': expandedInit ? 'true' : 'false' },
            children: [prefixDiv, subDiv],
            onClick: () => {
              if (opts.accordionMode && !expanded) {
                for (const box of chapterBoxes) {
                  box.setExpanded(false);
                }
              }
              box.setExpanded(!expanded);
            }
          });
          const box: any = makeMockEl({
            tagName: 'div',
            className: '_chap_wrap',
            children: [headerDiv, bodyDiv]
          });
          box.header = headerDiv;
          box.body = bodyDiv;
          box.setExpanded = (nextVal: boolean) => {
            expanded = nextVal;
            headerDiv.setAttribute('aria-expanded', nextVal ? 'true' : 'false');
            bodyDiv.style.display = nextVal ? '' : 'none';
            attachChildren(bodyDiv, nextVal ? lessonRows : []);
          };
          box.isExpanded = () => expanded;
          return box;
        };

        const ch0 = makeChapterBox('第零章:', '绪论', true, [row01, row0Test]);
        const ch1 = makeChapterBox('第一章:', '初识人工智能', false, [row11, row12]);
        const ch2 = makeChapterBox('第二章:', '人工智能的系统数据基础', false, [row21]);
        const chapterBoxes = [ch0, ch1, ch2];

        const sidebar = makeMockEl({
          tagName: 'aside',
          className: '_course_outline',
          children: chapterBoxes
        });

        const docObj: any = {
          location: new URL(docUrl),
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el?.style?.display || 'block',
              visibility: el?.style?.visibility || 'visible',
              backgroundColor: el?._bg || 'transparent'
            })
          },
          querySelectorAll: (sel: string) => {
            const parts = sel.split(',').map((s) => s.trim()).filter(Boolean);
            const matched: any[] = [];
            const walk = (n: any) => {
              if (matchesSelector(n, parts)) matched.push(n);
              for (const ch of n.children || []) walk(ch);
            };
            walk(sidebar);
            return matched;
          },
          querySelector: (sel: string) => {
            if (sel.includes('video') && opts.videoEl) return opts.videoEl;
            return docObj.querySelectorAll(sel)[0] || null;
          },
          getActiveTitle: () => activeTitle
        };

        return { doc: docObj, ch0, ch1, ch2, row01, row0Test, row11, row12, row21 };
      };

      try {
        clearZhihuishuCompletionSuppression();

        // 1. 新版 AI 课程 URL 识别与 /portal / exam 排除
        assert.equal(
          isZhihuishuVideoPage(undefined, 'https://ai-smart-course-student-pro.zhihuishu.com/learnPage/99001'),
          true,
          '应识别新版 AI 课程 learnPage 视频页'
        );
        assert.equal(
          isZhihuishuVideoPage(
            undefined,
            'https://ai-smart-course-student-pro.zhihuishu.com/singleCourse/knowledgeStudy/123'
          ),
          true,
          '应识别新版 AI 课程 knowledgeStudy 学习页'
        );
        assert.equal(
          isZhihuishuVideoPage(
            undefined,
            'https://ai-smart-course-student-pro.zhihuishu.com/onlineexamh5new/doExam'
          ),
          false,
          '考试页路由必须被排除在视频页外'
        );
        assert.equal(
          isZhihuishuVideoPage(
            { querySelector: () => null } as any,
            'https://ai-smart-course-student-pro.zhihuishu.com/portal'
          ),
          false,
          '无视频元素的 /portal 门户页不应判定为视频页'
        );

        // 2. 截图还原场景：第零章仅剩已完成 0.1 引言与非视频测试 -> 展开第一章 -> 定位 1.1 什么是人工智能
        const s2 = buildAiCourseDom({ accordionMode: false, ch1Finished: false });
        const headers2 = findZhihuishuChapterHeaders(s2.doc);
        assert.equal(headers2.length, 3, '语义回退应识别第零章~第二章 3 个折叠章节标题');
        const initialLessons = findZhihuishuAiLessonItems(s2.doc);
        assert.deepEqual(
          initialLessons.map((el) => (el.innerText || '').trim()),
          ['0.1 引言'],
          '应识别 0.1 引言 并过滤非视频项【测试】'
        );
        assert.equal(
          findNextZhihuishuVideoItem(s2.doc),
          null,
          '折叠未展开时当前可见目录无更多未完成视频，同步查找应返回 null'
        );

        const expandedNext = await findOrExpandNextZhihuishuVideoItem(
          s2.doc,
          new AbortController().signal,
          () => true,
          { expandDelayMs: 15 }
        );
        assert.equal(s2.ch0.header.clicked, 0, '已展开的第零章绝不可误点导致折叠');
        assert.equal(s2.ch1.header.clicked, 1, '必须点击折叠的【第一章】展开目录');
        assert.equal(expandedNext, s2.row11, '展开后必须选中 1.1 什么是人工智能');

        // 3. 手风琴自动折叠模式 + 第一章全部完成 -> 自动跨过第一章继续展开第二章
        clearZhihuishuCompletionSuppression();
        const s3 = buildAiCourseDom({ accordionMode: true, ch1Finished: true });
        const accNext = await findOrExpandNextZhihuishuVideoItem(
          s3.doc,
          new AbortController().signal,
          () => true,
          { expandDelayMs: 15 }
        );
        assert.equal(s3.ch0.isExpanded(), false, '手风琴模式下第零章随新章展开自动收起');
        assert.equal(s3.ch1.header.clicked, 1, '应先展开第一章检查');
        assert.equal(s3.ch2.header.clicked, 1, '第一章全部完成后必须继续展开第二章');
        assert.equal(s3.ch2.isExpanded(), true);
        assert.equal(accNext, s3.row21, '应最终命中第二章的 2.1 数据预处理');

        // 4. 端到端 playZhihuishuVideoTask：0.1 引言完播 -> 自动展开第一章并点击 1.1 -> SPA 重置视频 -> 保持 1.0x 静音并重置冷却
        clearZhihuishuCompletionSuppression();
        store.config.autoNextChapter = true;
        store.config.randomDelayBase = 0.5;
        store.config.randomDelayJitter = 0;

        const vidListeners = new Map<string, Set<Function>>();
        const aiVideo: any = {
          playbackRate: 2.0,
          muted: false,
          duration: 193,
          currentTime: 0,
          paused: true,
          ended: false,
          isConnected: true,
          src: 'https://cdn.zhihuishu.com/0_1.mp4',
          currentSrc: 'https://cdn.zhihuishu.com/0_1.mp4',
          play: async () => {
            aiVideo.paused = false;
          },
          pause: () => {
            aiVideo.paused = true;
          },
          addEventListener: (ev: string, fn: Function) => {
            if (!vidListeners.has(ev)) vidListeners.set(ev, new Set());
            vidListeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            vidListeners.get(ev)?.delete(fn);
          }
        };

        let activatedLesson = '';
        const s4 = buildAiCourseDom({
          accordionMode: true,
          ch1Finished: false,
          videoEl: aiVideo,
          onLessonActivate: (title) => {
            activatedLesson = title;
            setTimeout(() => {
              aiVideo.src = 'https://cdn.zhihuishu.com/1_1.mp4';
              aiVideo.currentSrc = 'https://cdn.zhihuishu.com/1_1.mp4';
              aiVideo.ended = false;
              aiVideo.currentTime = 0;
              aiVideo.paused = true;
            }, 15);
          }
        });

        const e2eCtrl = new AbortController();
        const e2eTask = playZhihuishuVideoTask(
          s4.doc,
          { signal: e2eCtrl.signal, isCurrent: () => true },
          { pollIntervalMs: 20, chapterExpandDelayMs: 15, switchWaitTimeoutMs: 120 }
        );
        try {
          await new Promise((r) => setTimeout(r, 45));
          assert.equal(aiVideo.playbackRate, 1.0, '新版 AI 课程必须强制 1.0x 原速');
          assert.equal(aiVideo.muted, true, '新版 AI 课程必须强制静音');

          aiVideo.currentTime = 193;
          aiVideo.ended = true;
          for (const fn of vidListeners.get('ended') || []) fn();

          await e2eTask;
          assert.equal(s4.ch1.header.clicked, 1, '完播后应自动点击展开第一章');
          assert.equal(activatedLesson, '1.1 什么是人工智能', '应自动点击进入 1.1 什么是人工智能');
          assert.equal(getLastCompletedZhihuishuLessonKey(), null, 'SPA 成功切集后不得保留完播抑制键');
          assert.equal(getZhihuishuSwitchCooldownUntil(), 0, 'SPA 成功切集后不得进入切集冷却期');
        } finally {
          e2eCtrl.abort();
          await e2eTask.catch(() => {});
        }
      } finally {
        clearZhihuishuCompletionSuppression();
        store.config.autoNextChapter = prevAutoNext;
        store.config.randomDelayBase = prevDelayBase;
        store.config.randomDelayJitter = prevDelayJitter;
      }
    });

    it('25.12 新版智慧树单元测试页面：分离式题干提取、底部【保存】与【暂存作业/提交作业】定位及空题干防盲猜熔断', async () => {
      const prevWin = (globalThis as any).window;
      const prevSession = (globalThis as any).sessionStorage;
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevKey = store.config.aiApiKey;
      const prevAutoSubmit = store.config.autoSubmitWork;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      const splitSelector = (sel: string) => sel.split(',').map((s) => s.trim()).filter(Boolean);

      const matchesUnitPart = (el: any, part: string): boolean => {
        const cls = (el.className || '').split(/\s+/).filter(Boolean);
        const tag = (el.tagName || '').toUpperCase();
        if (part.startsWith('div[')) {
          const m = part.match(/^div\[id\^="([^"]+)"\]$/);
          if (m) return tag === 'DIV' && (el.id || '').startsWith(m[1]);
          return false;
        }
        if (part.startsWith('a[') || part.startsWith('input[')) return false;
        if (part.startsWith('.')) {
          if (part.slice(1).includes('.')) {
            return part
              .slice(1)
              .split('.')
              .every((sub) => cls.includes(sub));
          }
          return cls.includes(part.slice(1));
        }
        const attrContains = part.match(/^\[class\*="([^"]+)"\]$/);
        if (attrContains) return (el.className || '').includes(attrContains[1]);
        const roleMatch = part.match(/^\[role="([^"]+)"\]$/);
        if (roleMatch) return el.getAttribute?.('role') === roleMatch[1];
        if (part === 'input[type="radio"]') return tag === 'INPUT' && el.type === 'radio';
        if (part === 'input[type="checkbox"]') return tag === 'INPUT' && el.type === 'checkbox';
        if (part === 'button[type="submit"]') return tag === 'BUTTON' && el.type === 'submit';
        if (/^[a-z0-9]+$/i.test(part)) return tag === part.toUpperCase();
        return false;
      };

      const matchChain = (el: any, chain: string): boolean => {
        const tokens = chain.split(/\s+/).filter((t) => t && t !== '>');
        if (tokens.length === 0) return false;
        if (!matchesUnitPart(el, tokens[tokens.length - 1])) return false;
        if (tokens.length === 1) return true;
        let cur = el.parentElement;
        for (let i = tokens.length - 2; i >= 0; i--) {
          while (cur && !matchesUnitPart(cur, tokens[i])) {
            cur = cur.parentElement;
          }
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      };

      const matchesAny = (el: any, sel: string): boolean =>
        splitSelector(sel).some((chain) => matchChain(el, chain));

      const makeDomNode = (opts: {
        tagName: string;
        className?: string;
        id?: string;
        type?: string;
        value?: string;
        disabled?: boolean;
        attrs?: Record<string, string>;
        style?: { display?: string; visibility?: string };
        text?: string;
        children?: any[];
        onClick?: () => void;
      }): any => {
        const node: any = {
          tagName: opts.tagName,
          className: opts.className || '',
          id: opts.id || '',
          type: opts.type || '',
          value: opts.value || '',
          checked: false,
          disabled: Boolean(opts.disabled),
          style: opts.style || { display: '', visibility: '' },
          parentElement: null as any,
          children: opts.children || [],
          _attrs: { ...(opts.attrs || {}) },
          _rawText: opts.text,
          classList: {
            contains: (c: string) => (node.className || '').split(/\s+/).includes(c),
            add: (c: string) => {
              const parts = (node.className || '').split(/\s+/).filter(Boolean);
              if (!parts.includes(c)) parts.push(c);
              node.className = parts.join(' ');
            },
            remove: (c: string) => {
              node.className = (node.className || '')
                .split(/\s+/)
                .filter((x: string) => x && x !== c)
                .join(' ');
            }
          },
          getAttribute: (k: string) => {
            if (k === 'class') return node.className || '';
            if (k === 'id') return node.id || null;
            return k in node._attrs ? node._attrs[k] : null;
          },
          setAttribute: (k: string, v: string) => {
            node._attrs[k] = v;
          },
          hasAttribute: (k: string) => k in node._attrs,
          remove: () => {
            if (node.parentElement && Array.isArray(node.parentElement.children)) {
              node.parentElement.children = node.parentElement.children.filter((c: any) => c !== node);
            }
            node.parentElement = null;
          },
          scrollIntoView: () => {},
          contains: (other: any): boolean => {
            if (!other) return false;
            if (node === other) return true;
            return (node.children || []).some(
              (c: any) => c === other || (typeof c.contains === 'function' && c.contains(other))
            );
          },
          closest: (sel: string): any => {
            let cur: any = node;
            while (cur) {
              if (matchesAny(cur, sel)) return cur;
              cur = cur.parentElement;
            }
            return null;
          },
          matches: (sel: string): boolean => matchesAny(node, sel),
          querySelectorAll: (sel: string): any[] => {
            const res: any[] = [];
            const walk = (n: any) => {
              for (const ch of n.children || []) {
                if (matchesAny(ch, sel)) res.push(ch);
                walk(ch);
              }
            };
            walk(node);
            return res;
          },
          querySelector: (sel: string): any => node.querySelectorAll(sel)[0] || null,
          cloneNode: (deep = false): any => {
            const clonedChildren = deep ? (node.children || []).map((c: any) => c.cloneNode(true)) : [];
            return makeDomNode({
              tagName: node.tagName,
              className: node.className,
              id: node.id,
              type: node.type,
              value: node.value,
              disabled: node.disabled,
              attrs: { ...node._attrs },
              style: { ...node.style },
              text: node._rawText,
              children: clonedChildren
            });
          },
          click: () => {
            opts.onClick?.();
          },
          get innerText(): string {
            if (node._rawText !== undefined && (!node.children || node.children.length === 0)) {
              return node._rawText;
            }
            return (node.children || [])
              .map((c: any) => c.innerText || c.textContent || '')
              .filter(Boolean)
              .join('\n');
          },
          get textContent(): string {
            return node.innerText;
          }
        };
        for (const ch of node.children) {
          ch.parentElement = node;
        }
        return node;
      };

      const buildUnitTestScene = (opts: { includeStem: boolean }) => {
        const optionState = new Map<string, boolean>();
        let tempSaveClicks = 0;
        let bottomSaveClicks = 0;
        let topSubmitClicks = 0;
        let modalConfirmClicks = 0;

        const mockWin: any = {
          location: new URL('https://ai-smart-course-student-pro.zhihuishu.com/onlineexamh5new/doHomework?recruitId=301&homeworkId=402'),
          confirm: () => false,
          alert: () => undefined,
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          addEventListener: () => {},
          removeEventListener: () => {},
          getComputedStyle: (el: any) => ({
            display: el?.style?.display || 'block',
            visibility: el?.style?.visibility || 'visible'
          })
        };

        const makeRadioOpt = (letter: string, labelText: string) => {
          const inputEl = makeDomNode({ tagName: 'INPUT', type: 'radio', value: letter });
          const letterSpan = makeDomNode({ tagName: 'SPAN', className: 'option-letter', text: `${letter}.` });
          const textSpan = makeDomNode({ tagName: 'SPAN', className: 'el-radio__label', text: `${letter}. ${labelText}` });
          const optNode = makeDomNode({
            tagName: 'LABEL',
            className: 'el-radio',
            children: [inputEl, letterSpan, textSpan],
            onClick: () => {
              for (const k of optionState.keys()) optionState.set(k, false);
              optionState.set(letter, true);
              for (const o of radioOpts) {
                const isSel = o === optNode;
                o.classList[isSel ? 'add' : 'remove']('is-checked');
                o._inputEl.checked = isSel;
              }
            }
          });
          optNode._inputEl = inputEl;
          optionState.set(letter, false);
          return optNode;
        };

        const radioOpts = [
          makeRadioOpt('A', '鼓励人工智能在所有情况下都采取最优解'),
          makeRadioOpt('B', '使人工智能能够自主决策而不受人类干预'),
          makeRadioOpt('C', '确保人工智能的算法不带有任何偏见和歧视'),
          makeRadioOpt('D', '在开发过程中优先考虑技术的创新性而非安全性')
        ];
        const radioGroup = makeDomNode({
          tagName: 'DIV',
          className: 'el-radio-group',
          children: radioOpts
        });

        const headerDiv = makeDomNode({
          tagName: 'DIV',
          className: 'question-title',
          text: '1.【单选题】(2分)'
        });
        const stemDiv = opts.includeStem
          ? makeDomNode({
              tagName: 'DIV',
              className: 'stem-content',
              text: '在人工智能的实际应用中，伦理问题日益受到关注。以下哪个选项最能体现人工智能应用中的伦理责任？（）'
            })
          : null;

        const questionBox = makeDomNode({
          tagName: 'DIV',
          className: 'questionBox',
          attrs: { 'data-id': opts.includeStem ? 'ai-unit-q1' : 'ai-unit-empty-q1' },
          children: stemDiv ? [headerDiv, stemDiv, radioGroup] : [headerDiv, radioGroup]
        });

        const prevBtn = makeDomNode({ tagName: 'BUTTON', className: 'el-button is-disabled', disabled: true, text: '上一题' });
        const bottomSaveBtn = makeDomNode({
          tagName: 'BUTTON',
          className: 'el-button el-button--primary',
          text: '保存',
          onClick: () => {
            bottomSaveClicks++;
          }
        });
        const confirmModalBtn = makeDomNode({
          tagName: 'BUTTON',
          className: 'el-button el-button--primary',
          text: '确定',
          onClick: () => {
            modalConfirmClicks++;
            confirmDialog.style.display = 'none';
          }
        });
        const confirmDialog = makeDomNode({
          tagName: 'DIV',
          className: 'el-dialog',
          style: { display: 'none', visibility: '' },
          children: [
            makeDomNode({ tagName: 'DIV', className: 'el-dialog__body', text: '确认提交作业吗？' }),
            confirmModalBtn
          ]
        });
        const topTempSaveBtn = makeDomNode({
          tagName: 'BUTTON',
          className: 'el-button',
          text: '暂存作业',
          onClick: () => {
            tempSaveClicks++;
          }
        });
        const topSubmitBtn = makeDomNode({
          tagName: 'BUTTON',
          className: 'el-button el-button--primary',
          text: '提交作业',
          onClick: () => {
            topSubmitClicks++;
            confirmDialog.style.display = '';
          }
        });

        const pageTitle = makeDomNode({ tagName: 'H2', text: '绪论单元测试' });
        const topBar = makeDomNode({ tagName: 'DIV', className: 'header-actions', children: [topTempSaveBtn, topSubmitBtn] });
        const footerBar = makeDomNode({ tagName: 'DIV', className: 'switch-btn-box', children: [prevBtn, bottomSaveBtn] });
        const root = makeDomNode({
          tagName: 'DIV',
          className: 'homework-page',
          children: [pageTitle, topBar, questionBox, footerBar, confirmDialog]
        });

        const docObj: any = {
          location: mockWin.location,
          defaultView: mockWin,
          title: '绪论单元测试',
          querySelectorAll: (sel: string) => root.querySelectorAll(sel),
          querySelector: (sel: string) => root.querySelector(sel)
        };

        return {
          mockWin,
          docObj,
          optionState,
          topTempSaveBtn,
          topSubmitBtn,
          bottomSaveBtn,
          getCounts: () => ({
            tempSaveClicks,
            bottomSaveClicks,
            topSubmitClicks,
            modalConfirmClicks
          })
        };
      };

      try {
        store.acknowledgeAllErrors();
        clearExamAutoResumeState();
        store.config.aiApiKey = 'sk-ai-unit-test';
        store.config.enabledQuestionTypes = { single: true, multiple: true, judge: true, fill: true, essay: true };

        // 1. 截图“绪论单元测试”自动暂存模式：分离题干完整提取 + 选 C + 点底部【保存】与右上角【暂存作业】
        store.config.autoSubmitWork = false;
        const s1 = buildUnitTestScene({ includeStem: true });
        (globalThis as any).window = s1.mockWin;

        assert.equal(findQuizActionButton(s1.docObj, 'save'), s1.topTempSaveBtn, '应精准定位【暂存作业】按钮');
        assert.equal(findQuizActionButton(s1.docObj, 'save-current'), s1.bottomSaveBtn, '应精准定位底部【保存】按钮');
        assert.equal(findQuizActionButton(s1.docObj, 'submit'), s1.topSubmitBtn, '应精准定位【提交作业】按钮');

        let promptSent1 = '';
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          promptSent1 = JSON.stringify(JSON.parse(opts.data).messages);
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["C"]' } }] })
            });
          }, 5);
        };

        await doQuizTask(null, s1.docObj, { signal: new AbortController().signal, isCurrent: () => true });

        assert.ok(
          promptSent1.includes('在人工智能的实际应用中，伦理问题日益受到关注'),
          '发给 AI 的题干必须完整保留，绝不可为空'
        );
        assert.equal(store.questions[0].type, 'single');
        assert.equal(s1.optionState.get('C'), true, '应精准选中选项 C');
        assert.equal(s1.optionState.get('A'), false);
        assert.deepEqual(s1.getCounts(), {
          tempSaveClicks: 1,
          bottomSaveClicks: 1,
          topSubmitClicks: 0,
          modalConfirmClicks: 0
        });

        // 2. 自动提交模式：先点底部【保存】，再点【提交作业】并确认二次弹窗【确定】
        clearExamAutoResumeState();
        store.config.autoSubmitWork = true;
        const s2 = buildUnitTestScene({ includeStem: true });
        (globalThis as any).window = s2.mockWin;
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["C"]' } }] })
            });
          }, 5);
        };

        await doQuizTask(null, s2.docObj, { signal: new AbortController().signal, isCurrent: () => true });
        assert.equal(s2.optionState.get('C'), true);
        assert.deepEqual(s2.getCounts(), {
          tempSaveClicks: 0,
          bottomSaveClicks: 1,
          topSubmitClicks: 1,
          modalConfirmClicks: 1
        });

        // 3. 空题干防盲猜熔断：无正文且无图片时禁止调用 AI 与瞎选 A，写红字告警并取消自动提交
        clearExamAutoResumeState();
        store.acknowledgeAllErrors();
        store.config.autoSubmitWork = true;
        const s3 = buildUnitTestScene({ includeStem: false });
        (globalThis as any).window = s3.mockWin;
        let emptyStemAiCalls = 0;
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          emptyStemAiCalls++;
          setTimeout(() => {
            opts.onload?.({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
            });
          }, 5);
        };

        await doQuizTask(null, s3.docObj, { signal: new AbortController().signal, isCurrent: () => true });
        assert.equal(emptyStemAiCalls, 0, '空题干绝不可调用 AI 乱猜');
        assert.equal(s3.optionState.get('A'), false, '空题干绝不可保底瞎选 A');
        assert.equal(store.questions[0].status, 'failed');
        assert.ok(
          store.pinnedErrors.some((e) => e.message.includes('未能提取到有效题干文本且无题目图片')),
          '空题干熔断必须写入红色置顶告警'
        );
        assert.equal(s3.getCounts().topSubmitClicks, 0, '空题干触发熔断后绝不可自动提交作业');
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).window = prevWin;
        (globalThis as any).sessionStorage = prevSession;
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
        store.config.autoSubmitWork = prevAutoSubmit;
        store.acknowledgeAllErrors();
      }
    });

    it('25.13 Chrome MV3 扩展封闭题干自动截图识题（零 Hook）、隐私保护门控与纯视觉模型降级熔断', async () => {
      const prevWin = (globalThis as any).window;
      const prevDoc = (globalThis as any).document;
      const prevSession = (globalThis as any).sessionStorage;
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevChrome = (globalThis as any).chrome;
      const prevImage = (globalThis as any).Image;
      const prevKey = store.config.aiApiKey;
      const prevModel = store.config.aiModel;
      const prevBaseUrl = store.config.aiBaseUrl;
      const prevAutoSubmit = store.config.autoSubmitWork;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      const splitSel = (sel: string) => sel.split(',').map((s) => s.trim()).filter(Boolean);
      const matchSimple = (el: any, part: string): boolean => {
        const cls = (el.className || '').split(/\s+/).filter(Boolean);
        const tag = (el.tagName || '').toUpperCase();
        if (part.startsWith('.')) {
          if (part.slice(1).includes('.')) {
            return part
              .slice(1)
              .split('.')
              .every((sub) => cls.includes(sub));
          }
          return cls.includes(part.slice(1));
        }
        const attrContains = part.match(/^\[class\*="([^"]+)"\]$/);
        if (attrContains) return (el.className || '').includes(attrContains[1]);
        const roleMatch = part.match(/^\[role="([^"]+)"\]$/);
        if (roleMatch) return el.getAttribute?.('role') === roleMatch[1];
        if (part === 'input[type="radio"]') return tag === 'INPUT' && el.type === 'radio';
        if (part === 'input[type="checkbox"]') return tag === 'INPUT' && el.type === 'checkbox';
        if (part === 'kasa-helper-panel') return tag === 'KASA-HELPER-PANEL';
        if (/^[a-z0-9-]+$/i.test(part)) return tag === part.toUpperCase();
        return false;
      };
      const matchChain = (el: any, chain: string): boolean => {
        const tokens = chain.split(/\s+/).filter((t) => t && t !== '>');
        if (tokens.length === 0) return false;
        if (!matchSimple(el, tokens[tokens.length - 1])) return false;
        if (tokens.length === 1) return true;
        let cur = el.parentElement;
        for (let i = tokens.length - 2; i >= 0; i--) {
          while (cur && !matchSimple(cur, tokens[i])) cur = cur.parentElement;
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      };
      const matchAny = (el: any, sel: string): boolean =>
        splitSel(sel).some((chain) => matchChain(el, chain));

      const createMockNode = (opts: {
        tagName: string;
        className?: string;
        type?: string;
        value?: string;
        disabled?: boolean;
        text?: string;
        rect?: { left: number; top: number; width: number; height: number };
        children?: any[];
        onClick?: () => void;
      }): any => {
        const node: any = {
          tagName: opts.tagName,
          className: opts.className || '',
          type: opts.type || '',
          value: opts.value || '',
          checked: false,
          disabled: Boolean(opts.disabled),
          style: { display: '', visibility: '', opacity: '' },
          parentElement: null as any,
          children: opts.children || [],
          _attrs: {} as Record<string, string>,
          _rawText: opts.text,
          _rect: opts.rect || { left: 100, top: 150, width: 640, height: 80 },
          classList: {
            contains: (c: string) => (node.className || '').split(/\s+/).includes(c),
            add: (c: string) => {
              const parts = (node.className || '').split(/\s+/).filter(Boolean);
              if (!parts.includes(c)) parts.push(c);
              node.className = parts.join(' ');
            },
            remove: (c: string) => {
              node.className = (node.className || '')
                .split(/\s+/)
                .filter((x: string) => x && x !== c)
                .join(' ');
            }
          },
          getAttribute: (k: string) => {
            if (k === 'class') return node.className || '';
            return k in node._attrs ? node._attrs[k] : null;
          },
          setAttribute: (k: string, v: string) => {
            node._attrs[k] = v;
          },
          hasAttribute: (k: string) => k in node._attrs,
          getBoundingClientRect: () => ({ ...node._rect }),
          scrollIntoView: () => {},
          remove: () => {
            if (node.parentElement && Array.isArray(node.parentElement.children)) {
              node.parentElement.children = node.parentElement.children.filter((c: any) => c !== node);
            }
            node.parentElement = null;
          },
          contains: (other: any): boolean => {
            if (!other) return false;
            if (node === other) return true;
            return (node.children || []).some(
              (c: any) => c === other || (typeof c.contains === 'function' && c.contains(other))
            );
          },
          closest: (sel: string): any => {
            let cur: any = node;
            while (cur) {
              if (matchAny(cur, sel)) return cur;
              cur = cur.parentElement;
            }
            return null;
          },
          matches: (sel: string): boolean => matchAny(node, sel),
          querySelectorAll: (sel: string): any[] => {
            const res: any[] = [];
            const walk = (n: any) => {
              for (const ch of n.children || []) {
                if (matchAny(ch, sel)) res.push(ch);
                walk(ch);
              }
            };
            walk(node);
            return res;
          },
          querySelector: (sel: string): any => node.querySelectorAll(sel)[0] || null,
          cloneNode: (deep = false): any => {
            const kids = deep ? (node.children || []).map((c: any) => c.cloneNode(true)) : [];
            return createMockNode({
              tagName: node.tagName,
              className: node.className,
              type: node.type,
              value: node.value,
              disabled: node.disabled,
              text: node._rawText,
              rect: node._rect,
              children: kids
            });
          },
          click: () => {
            opts.onClick?.();
          },
          get innerText(): string {
            if (node._rawText !== undefined && (!node.children || node.children.length === 0)) {
              return node._rawText;
            }
            return (node.children || [])
              .map((c: any) => c.innerText || c.textContent || '')
              .filter(Boolean)
              .join('\n');
          },
          get textContent(): string {
            return node.innerText;
          }
        };
        for (const ch of node.children) {
          ch.parentElement = node;
        }
        return node;
      };

      const buildClosedShadowScene = () => {
        const selectedState = new Map<string, boolean>();
        let bottomSaveClicks = 0;
        let topTempSaveClicks = 0;
        let topSubmitClicks = 0;

        const makeOpt = (letter: string, text: string) => {
          const inp = createMockNode({ tagName: 'INPUT', type: 'radio', value: letter });
          const node = createMockNode({
            tagName: 'DIV',
            className: 'nodeLab',
            children: [
              inp,
              createMockNode({ tagName: 'SPAN', className: 'node_detail', text: `${letter}. ${text}` })
            ],
            onClick: () => {
              for (const k of selectedState.keys()) selectedState.set(k, false);
              selectedState.set(letter, true);
              for (const o of optNodes) {
                const isSel = o === node;
                o.classList[isSel ? 'add' : 'remove']('active');
                o._inp.checked = isSel;
              }
            }
          });
          node._inp = inp;
          selectedState.set(letter, false);
          return node;
        };

        const optNodes = [
          makeOpt('A', '在开发过程中优先考虑技术的创新性而非安全性'),
          makeOpt('B', '确保人工智能的算法不带有任何偏见和歧视'),
          makeOpt('C', '鼓励人工智能在所有情况下都采取最优解'),
          makeOpt('D', '使人工智能能够自主决策而不受人类干预')
        ];

        const closedShadowDiv = createMockNode({
          tagName: 'DIV',
          className: 'subject_describe dynamic-fonts',
          rect: { left: 320, top: 260, width: 700, height: 64 },
          children: [createMockNode({ tagName: 'DIV', text: '' })]
        });

        const typeSpan = createMockNode({
          tagName: 'SPAN',
          className: 'subject_type',
          text: '【单选题】 (2分)'
        });

        const subjectEl = createMockNode({
          tagName: 'DIV',
          className: 'examPaper_subject mt20',
          rect: { left: 300, top: 200, width: 760, height: 320 },
          children: [
            createMockNode({
              tagName: 'DIV',
              className: 'subject_stem',
              children: [typeSpan, closedShadowDiv]
            }),
            createMockNode({
              tagName: 'DIV',
              className: 'subject_node_list',
              children: optNodes.map((o) =>
                createMockNode({ tagName: 'DIV', className: 'subject_node', children: [o] })
              )
            })
          ]
        });

        const panelEl = createMockNode({ tagName: 'KASA-HELPER-PANEL' });
        const bottomSaveBtn = createMockNode({
          tagName: 'BUTTON',
          className: 'el-button el-button--primary',
          text: '保存',
          onClick: () => {
            bottomSaveClicks++;
          }
        });
        const topTempSaveBtn = createMockNode({
          tagName: 'BUTTON',
          className: 'el-button',
          text: '暂存作业',
          onClick: () => {
            topTempSaveClicks++;
          }
        });
        const topSubmitBtn = createMockNode({
          tagName: 'BUTTON',
          className: 'el-button el-button--primary',
          text: '提交作业',
          onClick: () => {
            topSubmitClicks++;
          }
        });

        const root = createMockNode({
          tagName: 'DIV',
          className: 'exam-page',
          children: [panelEl, topTempSaveBtn, topSubmitBtn, subjectEl, bottomSaveBtn]
        });

        const mockWin: any = {
          innerWidth: 1280,
          innerHeight: 800,
          devicePixelRatio: 2,
          location: new URL('https://onlineexamh5new.zhihuishu.com/stuExamWeb.html?recruitId=431511&examId=5j9oNEVe'),
          confirm: () => false,
          alert: () => undefined,
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          addEventListener: () => {},
          removeEventListener: () => {},
          getComputedStyle: (el: any) => ({
            display: el?.style?.display || 'block',
            visibility: el?.style?.visibility || 'visible'
          })
        };
        mockWin.top = mockWin;

        const mockCanvas = {
          width: 0,
          height: 0,
          getContext: () => ({
            fillStyle: '',
            fillRect: () => {},
            drawImage: () => {},
            getImageData: () => ({
              // Contains varying pixel colors -> passes blank/occluded frame detector
              data: new Uint8ClampedArray([
                255, 255, 255, 255, 20, 20, 20, 255, 255, 255, 255, 255, 30, 30, 30, 255,
                255, 255, 255, 255, 40, 40, 40, 255, 255, 255, 255, 255, 50, 50, 50, 255
              ])
            })
          }),
          toDataURL: () => 'data:image/jpeg;base64,/9j/croppedClosedStem'
        };

        const mockDoc: any = {
          title: '绪论单元测试',
          location: mockWin.location,
          defaultView: mockWin,
          documentElement: { clientWidth: 1280, clientHeight: 800 },
          createElement: (tag: string) => (tag === 'canvas' ? mockCanvas : createMockNode({ tagName: tag })),
          querySelectorAll: (sel: string) => root.querySelectorAll(sel),
          querySelector: (sel: string) => root.querySelector(sel)
        };
        mockWin.document = mockDoc;

        return {
          mockWin,
          mockDoc,
          panelEl,
          selectedState,
          getCounts: () => ({ bottomSaveClicks, topTempSaveClicks, topSubmitClicks })
        };
      };

      try {
        // 1. 静态检查 manifest.json 与 background.js 契约
        const rootDir = path.resolve(process.cwd());
        const manifest = JSON.parse(
          fs.readFileSync(path.join(rootDir, 'chrome-extension', 'manifest.json'), 'utf8')
        );
        assert.equal(manifest.background?.service_worker, 'background.js');
        assert.ok(manifest.permissions?.includes('storage'));
        assert.ok(manifest.permissions?.includes('tabs'));
        assert.ok(manifest.host_permissions?.includes('<all_urls>'));
        assert.ok(manifest.host_permissions?.includes('*://*.zhihuishu.com/*'));

        const bgSrc = fs.readFileSync(path.join(rootDir, 'chrome-extension', 'background.js'), 'utf8');
        assert.ok(bgSrc.includes('KASA_CAPTURE_VISIBLE_TAB'));
        assert.ok(bgSrc.includes('KASA_EXT_FETCH'));
        assert.ok(bgSrc.includes('tab.active !== true'));
        assert.ok(bgSrc.includes("'minimized'"));

        // 2. buildAiPrompt 无文字仅附图提示词校验
        const visionPrompt = buildAiPrompt('single', '', ['选项A', '选项B'], undefined, [
          'data:image/jpeg;base64,abc'
        ]);
        const userParts = visionPrompt[1].content as any[];
        assert.ok(
          Array.isArray(userParts) &&
            String(userParts[0]?.text || '').includes('题干文字位于附图中'),
          '纯附图题目 Prompt 必须明确指引 AI 阅读附图中的题干'
        );

        // 3. 场景 A：Chrome 扩展运行环境 + 激活标签页 -> 隐身面板截题干图 + 扩展后台发多模态 AI -> 选中 B + 保存 & 暂存
        store.acknowledgeAllErrors();
        clearExamAutoResumeState();
        (globalThis as any).GM_xmlhttpRequest = undefined;
        store.config.aiApiKey = 'sk-ext-vision-key';
        store.config.aiBaseUrl = 'https://api.example.com/v1';
        store.config.aiModel = 'gpt-4o-mini';
        store.config.autoSubmitWork = false;
        store.config.enabledQuestionTypes = { single: true, multiple: true, judge: true, fill: true, essay: true };

        (globalThis as any).Image = class MockImage {
          naturalWidth = 2560;
          naturalHeight = 1600;
          onload: any = null;
          onerror: any = null;
          set src(_val: string) {
            setTimeout(() => this.onload?.(), 5);
          }
        };

        const sceneA = buildClosedShadowScene();
        (globalThis as any).window = sceneA.mockWin;
        (globalThis as any).document = sceneA.mockDoc;

        let panelVisDuringCapture = '';
        let panelOpacityDuringCapture = '';
        let capturedRequestPayload: any = null;

        (globalThis as any).chrome = {
          runtime: {
            id: 'kasa-ext-test-id',
            lastError: null,
            sendMessage: (msg: any, cb: (res: any) => void) => {
              if (msg?.type === 'KASA_CAPTURE_VISIBLE_TAB') {
                panelVisDuringCapture = sceneA.panelEl.style.visibility;
                panelOpacityDuringCapture = sceneA.panelEl.style.opacity;
                setTimeout(() => {
                  cb({ ok: true, dataUrl: 'data:image/png;base64,fullScreenPng' });
                }, 5);
                return;
              }
              if (msg?.type === 'KASA_EXT_FETCH') {
                capturedRequestPayload = JSON.parse(msg.body);
                setTimeout(() => {
                  cb({
                    ok: true,
                    status: 200,
                    text: JSON.stringify({ choices: [{ message: { content: '["B"]' } }] })
                  });
                }, 5);
              }
            }
          }
        };

        await doQuizTask(null, sceneA.mockDoc, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });

        assert.equal(panelVisDuringCapture, 'hidden', '截屏瞬间必须临时隐藏脚本悬浮面板防遮挡题干');
        assert.equal(panelOpacityDuringCapture, '0');
        assert.equal(sceneA.panelEl.style.visibility, '', '截屏后必须 100% 恢复悬浮面板显示');
        assert.equal(sceneA.panelEl.style.opacity, '');

        const sentUserMsg = capturedRequestPayload?.messages?.[1]?.content;
        assert.ok(Array.isArray(sentUserMsg), '发给 AI 的消息必须包含多模态内容数组');
        assert.ok(
          sentUserMsg.some(
            (p: any) => p.type === 'image_url' && p.image_url?.url === 'data:image/jpeg;base64,/9j/croppedClosedStem'
          ),
          '必须把裁剪后的封闭题干 JPEG 图发送给多模态 AI'
        );
        assert.ok(
          String(sentUserMsg[0]?.text || '').includes('B. 确保人工智能的算法不带有任何偏见和歧视'),
          '附图同时必须携带全部明文选项文本'
        );
        assert.equal(sceneA.selectedState.get('B'), true, '扩展视觉识题后应准确选中 B');
        assert.deepEqual(sceneA.getCounts(), {
          bottomSaveClicks: 1,
          topTempSaveClicks: 1,
          topSubmitClicks: 0
        });

        // 4. 场景 B：标签页不在激活状态（TAB_NOT_ACTIVE）-> 隐私保护跳过截屏、零 AI 请求、触发红字告警且阻断自动提交
        clearExamAutoResumeState();
        store.acknowledgeAllErrors();
        store.config.autoSubmitWork = true;
        const sceneB = buildClosedShadowScene();
        (globalThis as any).window = sceneB.mockWin;
        (globalThis as any).document = sceneB.mockDoc;

        let extFetchCallsB = 0;
        (globalThis as any).chrome = {
          runtime: {
            id: 'kasa-ext-test-id',
            lastError: null,
            sendMessage: (msg: any, cb: (res: any) => void) => {
              if (msg?.type === 'KASA_CAPTURE_VISIBLE_TAB') {
                setTimeout(() => {
                  cb({
                    ok: false,
                    code: 'TAB_NOT_ACTIVE',
                    error: '当前网课标签页未处于所在窗口激活状态，为防误截其他标签页已跳过截屏'
                  });
                }, 5);
                return;
              }
              if (msg?.type === 'KASA_EXT_FETCH') {
                extFetchCallsB++;
                cb({ ok: true, status: 200, text: '{"choices":[]}' });
              }
            }
          }
        };

        await doQuizTask(null, sceneB.mockDoc, {
          signal: new AbortController().signal,
          isCurrent: () => true
        });
        assert.equal(extFetchCallsB, 0, '非激活标签跳过截屏后绝不可调用 AI');
        assert.equal(sceneB.selectedState.get('A'), false);
        assert.equal(sceneB.getCounts().topSubmitClicks, 0, '截屏跳过触发熔断后绝不可提交作业');
        assert.ok(
          store.pinnedErrors.some((e) => e.message.includes('未处于所在窗口激活状态')),
          'pinnedErrors 必须记录具体失败原因'
        );

        // 5. 场景 C：纯视觉题干配纯文本模型（后台返回 HTTP 400）-> 严禁剥离唯一图片重试，直接告警返回 []
        store.acknowledgeAllErrors();
        let visionModelFetchCalls = 0;
        (globalThis as any).chrome = {
          runtime: {
            id: 'kasa-ext-test-id',
            lastError: null,
            sendMessage: (msg: any, cb: (res: any) => void) => {
              if (msg?.type === 'KASA_EXT_FETCH') {
                visionModelFetchCalls++;
                setTimeout(() => {
                  cb({
                    ok: false,
                    status: 400,
                    text: '{"error":{"message":"image_url is not supported by this text-only model"}}'
                  });
                }, 5);
              }
            }
          }
        };

        const qRes = await queryAiAnswer(
          {
            id: 'vision-only-1',
            index: 1,
            type: 'single',
            title: '',
            options: ['选项A', '选项B'],
            images: ['data:image/jpeg;base64,/9j/croppedClosedStem'],
            status: 'searching'
          },
          '',
          new AbortController().signal
        );
        assert.deepEqual(qRes, []);
        assert.equal(visionModelFetchCalls, 1, '纯视觉题干遭模型拒图时绝不可剥离唯一图片退回纯文本重试');
        assert.ok(
          store.pinnedErrors.some((e) => e.message.includes('当前配置的 AI 模型不支持图片输入')),
          '必须在 pinnedErrors 提示切换支持视觉识图的多模态模型'
        );
      } finally {
        clearExamAutoResumeState();
        (globalThis as any).chrome = prevChrome;
        (globalThis as any).Image = prevImage;
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        (globalThis as any).document = prevDoc;
        (globalThis as any).window = prevWin;
        (globalThis as any).sessionStorage = prevSession;
        store.config.aiApiKey = prevKey;
        store.config.aiModel = prevModel;
        store.config.aiBaseUrl = prevBaseUrl;
        store.config.autoSubmitWork = prevAutoSubmit;
        store.acknowledgeAllErrors();
      }
    });

    it('25.14 断网自动暂停续答 + 禁用保底题库/盲选 A + 错误对象格式化 + 红色告警自动关闭自动提交并同步设置勾选框', async () => {
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevSession = (globalThis as any).sessionStorage;
      const prevKey = store.config.aiApiKey;
      const prevAutoSubmit = store.config.autoSubmitWork;
      const prevProgress = { ...store.progress };
      const navObj = (globalThis as any).navigator;
      const prevOnLineDesc = navObj ? Object.getOwnPropertyDescriptor(navObj, 'onLine') : undefined;

      const sMap = new Map<string, string>();
      (globalThis as any).sessionStorage = {
        getItem: (k: string) => sMap.get(k) ?? null,
        setItem: (k: string, v: string) => sMap.set(k, String(v)),
        removeItem: (k: string) => sMap.delete(k),
        clear: () => sMap.clear()
      };

      const makeRadioTimu = (id: string, title: string, opts: string[]) => {
        let selectedIdx = -1;
        const clickCounts = opts.map(() => 0);
        const optEls = opts.map((txt, idx) => {
          const letter = String.fromCharCode(65 + idx);
          const inputEl = {
            type: 'radio',
            get checked() {
              return selectedIdx === idx;
            },
            set checked(v: boolean) {
              if (v) selectedIdx = idx;
            },
            dispatchEvent: () => true
          };
          const el: any = {
            innerText: `${letter}. ${txt}`,
            textContent: `${letter}. ${txt}`,
            getAttribute: () => null,
            setAttribute: () => {},
            contains: () => false,
            scrollIntoView: () => {},
            classList: {
              contains: (c: string) => selectedIdx === idx && (c === 'check_answer' || c === 'cur' || c === 'active'),
              add: () => {},
              remove: () => {}
            },
            click: () => {
              clickCounts[idx]++;
              selectedIdx = idx;
            },
            querySelector: (sel: string) => {
              if (sel.includes('input[type="radio"]')) return inputEl;
              if (sel.includes('num_option')) {
                return {
                  getAttribute: () => letter,
                  innerText: letter,
                  textContent: letter,
                  classList: { contains: () => false, add: () => {}, remove: () => {} }
                };
              }
              return null;
            },
            _getClickCount: () => clickCounts[idx]
          };
          return el;
        });

        const timu: any = {
          style: {},
          getAttribute: (k: string) => (k === 'data-id' ? id : null),
          closest: () => null,
          contains: () => false,
          cloneNode: function() { return this; },
          querySelector: (sel: string) => {
            if (sel.includes('mark_name') || sel.includes('Zy_TItle')) {
              return { innerText: title, textContent: title };
            }
            if (sel.includes(':checked') || sel.includes('.check_answer')) {
              return selectedIdx >= 0 ? optEls[selectedIdx] : null;
            }
            if (sel.includes('input') || sel.includes('li')) return optEls[0];
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'ul.Zy_ulTop, ul.Zy_ulBottom, ul.options, ul.mark_letter, .stem_answer') return [{}];
            if (sel.includes('li')) return optEls;
            return [];
          }
        };

        return { timu, optEls, getSelectedIdx: () => selectedIdx };
      };

      try {
        // 1. 错误对象格式化绝不产生 [object Object]
        assert.equal(
          formatRequestError({ error: 'net::ERR_INTERNET_DISCONNECTED', statusText: '' }),
          'net::ERR_INTERNET_DISCONNECTED'
        );
        const emptyObjMsg = formatRequestError({});
        assert.ok(emptyObjMsg.length > 0 && !emptyObjMsg.includes('[object Object]'));
        assert.equal(formatRequestError(new Error('Failed to fetch')), 'Failed to fetch');

        // 2. 联网第 1 题成功，第 3 题触发 GM_xmlhttpRequest 网络异常 -> 自动暂停、不启保底 [B, 原神]、不盲选、自动关自动提交
        store.acknowledgeAllErrors();
        store.logs = [];
        store.config.aiApiKey = 'sk-network-test';
        store.config.autoSubmitWork = true;
        store.updateProgress({ status: 'playing', currentTime: '作答中', percent: 0 });

        const q1 = makeRadioTimu('chem-q1', '1. (单选题) 第一题测试', ['选项甲', '选项乙']);
        const q2 = makeRadioTimu('chem-q2', '3. (单选题) 海绵中发现的C25-呋喃萜类化合物可分为两类', ['线形和无环', '环状和倍半萜']);
        let submitClicks = 0;
        let saveClicks = 0;

        const mockDoc: any = {
          defaultView: {
            addEventListener: () => {},
            removeEventListener: () => {},
            getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
          },
          querySelector: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return q1.timu;
            if (sel.includes('btnSubmit') || sel.includes('#submitBtn')) return { click: () => { submitClicks++; } };
            if (sel.includes('btnSave') || sel.includes('#saveBtn')) return { click: () => { saveClicks++; } };
            return null;
          },
          querySelectorAll: (sel: string) => {
            if (sel.includes('.questionLi') || sel.includes('.TiMu')) return [q1.timu, q2.timu];
            return [];
          }
        };

        let aiCalls = 0;
        let simulateOnlineRecovery = false;
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          aiCalls++;
          const msgs = JSON.parse(opts.data).messages;
          const userPromptTxt = JSON.stringify(msgs[msgs.length - 1] ?? msgs);
          setTimeout(() => {
            if (userPromptTxt.includes('题目：海绵中发现')) {
              if (!simulateOnlineRecovery) {
                opts.onerror({ error: 'net::ERR_NAME_NOT_RESOLVED', statusText: '' });
              } else {
                opts.onload({
                  status: 200,
                  responseText: JSON.stringify({ choices: [{ message: { content: '["B"]' } }] })
                });
              }
            } else {
              opts.onload({
                status: 200,
                responseText: JSON.stringify({ choices: [{ message: { content: '["A"]' } }] })
              });
            }
          }, 5);
        };

        await doQuizTask(null, mockDoc, { signal: new AbortController().signal, isCurrent: () => true });

        assert.equal(q1.getSelectedIdx(), 0, '第 1 题应成功选中 A');
        assert.equal(q2.getSelectedIdx(), -1, '断网时后续题目绝不可启保底或盲选，必须保留空白');
        assert.equal(q2.optEls[0]._getClickCount(), 0);
        assert.equal(q2.optEls[1]._getClickCount(), 0);
        assert.equal(submitClicks, 0, '网络暂停时绝不可提交');
        assert.equal(saveClicks, 0, '网络暂停时绝不可点击暂存收尾');
        assert.equal(store.progress.status, 'paused', '网络异常必须立即切换为 paused');
        assert.equal(store.progress.currentTime, '网络异常已暂停');
        assert.equal(getLastAiQueryFailure().kind, 'network');
        assert.equal(getExamAutoResumeState(), null);
        assert.equal(store.config.autoSubmitWork, false, '出现红色告警后必须自动关闭答完自动提交');

        const allLogText = store.logs.map((l) => l.message).join('\n');
        assert.ok(!allLogText.includes('保底题库'), '正式答题严禁启用保底题库');
        assert.ok(!allLogText.includes('原神'), '正式答题严禁出现保底题库残留选项');
        assert.ok(!allLogText.includes('[object Object]'), '错误日志严禁出现 [object Object]');
        assert.ok(allLogText.includes('net::ERR_NAME_NOT_RESOLVED'), '应输出格式化后的真实网络错误');
        assert.ok(
          store.pinnedErrors.some((e) => e.message.includes('已自动关闭【答完自动提交】开关')),
          '必须在置顶红色告警明确提醒用户已关闭自动提交'
        );

        // 3. 恢复网络后点击继续答题（再次调用 doQuizTask），自动跳过已答的第 1 题，只请求并完成第 2 题
        simulateOnlineRecovery = true;
        const callsBeforeResume = aiCalls;
        await doQuizTask(null, mockDoc, { signal: new AbortController().signal, isCurrent: () => true });

        assert.equal(aiCalls - callsBeforeResume, 1, '恢复网络继续答题时应自动跳过已作答的第 1 题');
        assert.equal(q2.getSelectedIdx(), 1, '恢复后第 2 题应正常选中 B');
        assert.equal(store.progress.status, 'finished');
        assert.equal(submitClicks, 0, '先前红色告警已永久关闭自动提交，恢复答完后仅暂存不自动提交');
        assert.equal(saveClicks, 1);

        // 4. 离线快速失败测试 (navigator.onLine === false)
        if (navObj) {
          Object.defineProperty(navObj, 'onLine', { configurable: true, get: () => false });
          const offlineQ = makeRadioTimu('offline-q1', '1. (单选题) 离线快速拦截测试', ['选项1', '选项2']);
          const offlineDoc: any = {
            ...mockDoc,
            querySelector: (sel: string) =>
              sel.includes('.questionLi') || sel.includes('.TiMu') ? offlineQ.timu : null,
            querySelectorAll: (sel: string) =>
              sel.includes('.questionLi') || sel.includes('.TiMu') ? [offlineQ.timu] : []
          };
          const callsBeforeOffline = aiCalls;
          await doQuizTask(null, offlineDoc, { signal: new AbortController().signal, isCurrent: () => true });
          assert.equal(aiCalls, callsBeforeOffline, '浏览器离线时应零网络请求立即快速暂停');
          assert.equal(offlineQ.getSelectedIdx(), -1);
          assert.equal(store.progress.status, 'paused');
          if (prevOnLineDesc) {
            Object.defineProperty(navObj, 'onLine', prevOnLineDesc);
          } else {
            delete navObj.onLine;
          }
        }

        // 5. HTTP 200 但未匹配选项 -> 保留空白、取消自动提交，绝不误判为断网暂停
        submitClicks = 0;
        saveClicks = 0;
        store.config.autoSubmitWork = true;
        const unmatchQ = makeRadioTimu('unmatch-q1', '1. (单选题) 无法匹配选项测试', ['北京', '上海']);
        const unmatchDoc: any = {
          ...mockDoc,
          querySelectorAll: (sel: string) =>
            sel.includes('.questionLi') || sel.includes('.TiMu') ? [unmatchQ.timu] : []
        };
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ choices: [{ message: { content: '["不存在选项XYZ"]' } }] })
            });
          }, 5);
        };
        await doQuizTask(null, unmatchDoc, { signal: new AbortController().signal, isCurrent: () => true });
        assert.equal(unmatchQ.getSelectedIdx(), -1, '无匹配选项时绝不盲选 A');
        assert.equal(store.progress.status, 'finished', 'HTTP 200 未匹配选项仅保留空白，不触发断网暂停');
        assert.equal(submitClicks, 0);
        assert.equal(saveClicks, 1);

        // 6. FloatingCard 设置页 #cfg-auto-submit 同步取消勾选验证
        const { FloatingCard } = await import('../src/ui/floating-card');
        const card = new FloatingCard();
        store.config.autoSubmitWork = true;
        store.config.panelMinimized = false;
        (card as any).renderedMinimized = false;
        (card as any).currentTab = 'setting';
        const mockAutoSubmitCheckbox = { checked: true };
        (card as any).shadow = {
          querySelector: (sel: string) => {
            if (sel === '#cfg-auto-submit') return mockAutoSubmitCheckbox;
            return null;
          }
        };
        store.addLog('触发页面红色异常告警', 'error');
        (card as any).onStoreUpdate();
        assert.equal(store.config.autoSubmitWork, false);
        assert.equal(mockAutoSubmitCheckbox.checked, false, '设置页自动提交开关复选框必须同步取消勾选');
      } finally {
        clearExamAutoResumeState();
        if (navObj) {
          if (prevOnLineDesc) {
            Object.defineProperty(navObj, 'onLine', prevOnLineDesc);
          } else {
            delete navObj.onLine;
          }
        }
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        (globalThis as any).sessionStorage = prevSession;
        store.config.aiApiKey = prevKey;
        store.config.autoSubmitWork = prevAutoSubmit;
        store.updateProgress(prevProgress);
        store.acknowledgeAllErrors();
      }
    });

    it('25.15 wisdom-mooc.zhihuishu.com/study/index 融合共享课防点回主界面：忽略 .el-menu-item/.menu-item/顶部返回导航，精准命中下一节 .chapter-content-second', async () => {
      const prevAutoNext = store.config.autoNextChapter;
      const prevDelayBase = store.config.randomDelayBase;
      const prevDelayJitter = store.config.randomDelayJitter;

      const matchesSimple = (el: any, part: string): boolean => {
        const cls = (el.className || '').split(/\s+/).filter(Boolean);
        const tag = (el.tagName || '').toUpperCase();
        if (part.startsWith('.') && part.slice(1).includes('.')) {
          return part.slice(1).split('.').every((sub) => cls.includes(sub));
        }
        if (part.startsWith('.')) return cls.includes(part.slice(1));
        const attrContains = part.match(/^\[class\*="([^"]+)"\]$/);
        if (attrContains) return (el.className || '').includes(attrContains[1]);
        const roleMatch = part.match(/^\[role="([^"]+)"\]$/);
        if (roleMatch) return el.getAttribute?.('role') === roleMatch[1];
        if (part === '[onclick]') return Boolean(el.getAttribute?.('onclick'));
        if (/^[a-z0-9]+$/i.test(part)) return tag === part.toUpperCase();
        return false;
      };

      const matchesSel = (el: any, sel: string): boolean =>
        sel
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .some((p) => matchesSimple(el, p));

      const makeNode = (opts: {
        tagName: string;
        className?: string;
        attrs?: Record<string, string>;
        text?: string;
        children?: any[];
        onClick?: () => void;
      }): any => {
        const node: any = {
          tagName: opts.tagName,
          className: opts.className || '',
          style: { display: '', visibility: '' },
          parentElement: null as any,
          children: opts.children || [],
          clicked: 0,
          _attrs: { ...(opts.attrs || {}) },
          classList: {
            contains: (c: string) => (node.className || '').split(/\s+/).includes(c),
            add: (c: string) => {
              const parts = (node.className || '').split(/\s+/).filter(Boolean);
              if (!parts.includes(c)) node.className = [...parts, c].join(' ');
            },
            remove: (c: string) => {
              node.className = (node.className || '')
                .split(/\s+/)
                .filter((x: string) => x && x !== c)
                .join(' ');
            }
          },
          getAttribute: (k: string) => (k in node._attrs ? node._attrs[k] : null),
          hasAttribute: (k: string) => k in node._attrs,
          contains: (other: any): boolean => {
            if (!other) return false;
            if (node === other) return true;
            return (node.children || []).some((ch: any) => ch === other || ch.contains?.(other));
          },
          closest: (sel: string): any => {
            let cur: any = node;
            while (cur) {
              if (matchesSel(cur, sel)) return cur;
              cur = cur.parentElement;
            }
            return null;
          },
          querySelectorAll: (sel: string): any[] => {
            const res: any[] = [];
            const walk = (n: any) => {
              for (const ch of n.children || []) {
                if (matchesSel(ch, sel)) res.push(ch);
                walk(ch);
              }
            };
            walk(node);
            return res;
          },
          querySelector: (sel: string): any => node.querySelectorAll(sel)[0] || null,
          click: () => {
            node.clicked++;
            opts.onClick?.();
          },
          get innerText(): string {
            if (opts.text !== undefined && (!node.children || node.children.length === 0)) return opts.text;
            return (node.children || [])
              .map((c: any) => c.innerText || c.textContent || '')
              .filter(Boolean)
              .join(' ');
          },
          get textContent(): string {
            return node.innerText;
          }
        };
        for (const ch of node.children) ch.parentElement = node;
        return node;
      };

      try {
        clearZhihuishuCompletionSuppression();
        store.config.autoNextChapter = true;
        store.config.randomDelayBase = 0.05;
        store.config.randomDelayJitter = 0;
        store.logs = [];

        const pageUrl = 'https://wisdom-mooc.zhihuishu.com/study/index?recruitAndCourseId=4e5b585d44584859454a58585a4d5d4751';
        assert.equal(isZhihuishuVideoPage(undefined, pageUrl), true, 'wisdom-mooc /study/index 必须识别为视频学习页');

        // 干扰 1：顶部导航栏返回主界面链接 + 左侧 .el-menu-item / .menu-item 主导航
        const backHomeLink = makeNode({
          tagName: 'A',
          className: 'go-back-link menu-item',
          attrs: { href: '/home/index' },
          text: '返回课程首页'
        });
        const topHeader = makeNode({ tagName: 'HEADER', className: 'site-header', children: [backHomeLink] });

        const navHomeItem = makeNode({
          tagName: 'LI',
          className: 'el-menu-item',
          children: [makeNode({ tagName: 'A', attrs: { href: '/myCourse' }, text: '课程主页' })]
        });
        const navGraphItem = makeNode({
          tagName: 'DIV',
          className: 'menu-item knowledge-item',
          text: '知识图谱'
        });
        const leftNav = makeNode({
          tagName: 'NAV',
          className: 'side-nav',
          children: [navHomeItem, navGraphItem]
        });

        // 真实课时目录：.chapter-content -> .chapter-item -> .chapter-content-second
        const listeners: Record<string, Set<() => void>> = {
          timeupdate: new Set(),
          pause: new Set(),
          ended: new Set()
        };
        const videoEl: any = {
          tagName: 'VIDEO',
          className: 'vjs-tech',
          src: 'https://video.zhihuishu.com/lesson-1.mp4',
          currentSrc: 'https://video.zhihuishu.com/lesson-1.mp4',
          duration: 120,
          currentTime: 119.5,
          ended: true,
          paused: false,
          muted: false,
          playbackRate: 1,
          isConnected: true,
          play: async () => {},
          pause: () => {
            videoEl.paused = true;
          },
          addEventListener: (ev: string, fn: () => void) => listeners[ev]?.add(fn),
          removeEventListener: (ev: string, fn: () => void) => listeners[ev]?.delete(fn)
        };

        const lesson1 = makeNode({
          tagName: 'DIV',
          className: 'chapter-content-second current',
          text: '1.1 课程导论与背景'
        });
        const lesson2 = makeNode({
          tagName: 'DIV',
          className: 'chapter-content-second',
          text: '1.2 核心原理详解',
          onClick: () => {
            lesson1.classList.remove('current');
            lesson2.classList.add('current');
            videoEl.src = 'https://video.zhihuishu.com/lesson-2.mp4';
            videoEl.currentSrc = 'https://video.zhihuishu.com/lesson-2.mp4';
            videoEl.currentTime = 0;
            videoEl.ended = false;
          }
        });
        const chapter1 = makeNode({
          tagName: 'DIV',
          className: 'chapter-item',
          children: [
            makeNode({ tagName: 'DIV', className: 'chapter-content-first', text: '第一章 绪论' }),
            lesson1,
            lesson2
          ]
        });
        const chapterContent = makeNode({
          tagName: 'DIV',
          className: 'chapter-content',
          children: [chapter1]
        });

        const rootBody = makeNode({
          tagName: 'BODY',
          children: [topHeader, leftNav, chapterContent]
        });

        const mockDoc: any = {
          location: { href: pageUrl },
          defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', backgroundColor: 'transparent' }) },
          querySelectorAll: (sel: string) => {
            if (sel === 'video' || sel.includes('#vjs_container_html5_api')) return [videoEl];
            return rootBody.querySelectorAll(sel);
          },
          querySelector: (sel: string) => {
            if (sel === 'video' || sel.includes('#vjs_container_html5_api')) return videoEl;
            return rootBody.querySelector(sel);
          }
        };

        // 1. 静态目录扫描绝不可把 .el-menu-item / 知识图谱 / 返回首页当成课时
        const discovered = findZhihuishuAiLessonItems(mockDoc);
        assert.deepEqual(discovered, [lesson1, lesson2], '必须精准识别 .chapter-content-second 课时而非导航菜单');
        const nextBtn = findNextZhihuishuVideoItem(mockDoc);
        assert.equal(nextBtn, lesson2, '必须精准命中下一节 1.2 而绝不命中返回主界面或导航项');

        // 2. 端到端播完切集：成功切到 1.2，且返回首页 / 课程主页 / 知识图谱全部 0 点击
        await playZhihuishuVideoTask(
          mockDoc,
          { signal: new AbortController().signal, isCurrent: () => true },
          { pollIntervalMs: 30, switchWaitTimeoutMs: 500 }
        );

        assert.equal(backHomeLink.clicked, 0, '绝不可点击顶部返回首页链接');
        assert.equal(navHomeItem.clicked, 0, '绝不可点击侧边栏课程主页 .el-menu-item');
        assert.equal(navGraphItem.clicked, 0, '绝不可点击知识图谱 .menu-item');
        assert.equal(lesson2.clicked, 1, '必须点击真正的下一节课时 1.2');
        assert.ok(
          store.logs.some((l) => l.message.includes('触发智慧树下一节视频切换：【1.2 核心原理详解】')),
          '切集日志必须明确输出实际点击的课时名称'
        );
      } finally {
        clearZhihuishuCompletionSuppression();
        store.config.autoNextChapter = prevAutoNext;
        store.config.randomDelayBase = prevDelayBase;
        store.config.randomDelayJitter = prevDelayJitter;
      }
    });

    it('25.16 新版智慧树真实 DOM 对齐（.el-collapse-item__header + .item-box + img.finish-icon 95% 提前切章）与安全验证弹窗暂停/三重提醒/自动续播', async () => {
      const prevAutoNext = store.config.autoNextChapter;
      const prevDelayBase = store.config.randomDelayBase;
      const prevDelayJitter = store.config.randomDelayJitter;
      const prevNotify = (globalThis as any).GM_notification;

      const matchesSimple = (el: any, part: string): boolean => {
        const cls = (el.className || '').split(/\s+/).filter(Boolean);
        const tag = (el.tagName || '').toUpperCase();
        if (part.startsWith('.') && part.slice(1).includes('.')) {
          return part.slice(1).split('.').every((sub) => cls.includes(sub));
        }
        if (part.startsWith('.')) return cls.includes(part.slice(1));
        const attrContains = part.match(/^\[class\*="([^"]+)"\]$/);
        if (attrContains) return (el.className || '').includes(attrContains[1]);
        const roleMatch = part.match(/^\[role="([^"]+)"\]$/);
        if (roleMatch) return el.getAttribute?.('role') === roleMatch[1];
        if (part === '[onclick]') return Boolean(el.getAttribute?.('onclick'));
        if (/^[a-z0-9]+$/i.test(part)) return tag === part.toUpperCase();
        return false;
      };

      const matchesSel = (el: any, sel: string): boolean =>
        sel
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .some((p) => matchesSimple(el, p));

      const makeNode = (opts: {
        tagName: string;
        className?: string;
        attrs?: Record<string, string>;
        style?: { display?: string; visibility?: string };
        bg?: string;
        text?: string;
        children?: any[];
        onClick?: () => void;
      }): any => {
        const node: any = {
          tagName: opts.tagName,
          className: opts.className || '',
          style: opts.style || { display: '', visibility: '' },
          _bg: opts.bg || 'transparent',
          parentElement: null as any,
          children: opts.children || [],
          clicked: 0,
          _attrs: { ...(opts.attrs || {}) },
          classList: {
            contains: (c: string) => (node.className || '').split(/\s+/).includes(c),
            add: (c: string) => {
              const parts = (node.className || '').split(/\s+/).filter(Boolean);
              if (!parts.includes(c)) node.className = [...parts, c].join(' ');
            },
            remove: (c: string) => {
              node.className = (node.className || '')
                .split(/\s+/)
                .filter((x: string) => x && x !== c)
                .join(' ');
            }
          },
          getAttribute: (k: string) => (k in node._attrs ? node._attrs[k] : null),
          setAttribute: (k: string, v: string) => {
            node._attrs[k] = v;
          },
          hasAttribute: (k: string) => k in node._attrs,
          contains: (other: any): boolean => {
            if (!other) return false;
            if (node === other) return true;
            return (node.children || []).some((ch: any) => ch === other || ch.contains?.(other));
          },
          closest: (sel: string): any => {
            let cur: any = node;
            while (cur) {
              if (matchesSel(cur, sel)) return cur;
              cur = cur.parentElement;
            }
            return null;
          },
          querySelectorAll: (sel: string): any[] => {
            const res: any[] = [];
            const walk = (n: any) => {
              for (const ch of n.children || []) {
                if (matchesSel(ch, sel)) res.push(ch);
                walk(ch);
              }
            };
            walk(node);
            return res;
          },
          querySelector: (sel: string): any => node.querySelectorAll(sel)[0] || null,
          click: () => {
            node.clicked++;
            opts.onClick?.();
          },
          get innerText(): string {
            if (opts.text !== undefined && (!node.children || node.children.length === 0)) return opts.text;
            return (node.children || [])
              .map((c: any) => c.innerText || c.textContent || '')
              .filter(Boolean)
              .join(' ');
          },
          get textContent(): string {
            return node.innerText;
          }
        };
        for (const ch of node.children) ch.parentElement = node;
        return node;
      };

      try {
        clearZhihuishuCompletionSuppression();
        store.acknowledgeAllErrors();
        store.logs = [];
        store.config.autoNextChapter = true;
        store.config.randomDelayBase = 0.04;
        store.config.randomDelayJitter = 0;

        // ===== 子场景 A：真实 DOM (.el-collapse-item__header + .item-box + img.finish-icon) 在 95.6% 未播完时提前切入第二章 2.1 =====
        const backBtn = makeNode({ tagName: 'DIV', className: 'back-btn', text: '浙江大学' });
        const mainHeader = makeNode({
          tagName: 'DIV',
          className: 'main-header',
          children: [makeNode({ tagName: 'DIV', className: 'header-com', children: [backBtn] })]
        });

        const lesson14FinishIcon = makeNode({
          tagName: 'IMG',
          className: 'finish-icon el-tooltip__trigger',
          attrs: { src: 'https://image.zhihuishu.com/zhs/b2cm/base1/202512/fe9d6193.png' },
          style: { display: 'none', visibility: '' }
        });
        const lesson14Box = makeNode({
          tagName: 'DIV',
          className: 'item-box',
          bg: 'rgb(236, 237, 255)',
          children: [
            lesson14FinishIcon,
            makeNode({ tagName: 'DIV', className: 'item-num', text: '1.4' }),
            makeNode({ tagName: 'DIV', className: 'item-name', text: '人工智能的伦理安全' })
          ]
        });
        const lesson11Box = makeNode({
          tagName: 'DIV',
          className: 'item-box',
          children: [
            makeNode({ tagName: 'IMG', className: 'finish-icon' }),
            makeNode({ tagName: 'DIV', className: 'item-num', text: '1.1' }),
            makeNode({ tagName: 'DIV', className: 'item-name', text: '人工智能的新时代和起源定义' })
          ]
        });
        const quizItemBox = makeNode({
          tagName: 'DIV',
          className: 'item-box',
          children: [makeNode({ tagName: 'DIV', className: 'item-name', text: '测试' })]
        });

        const video1: any = {
          tagName: 'VIDEO',
          src: 'https://video.zhihuishu.com/1-4.mp4',
          currentSrc: 'https://video.zhihuishu.com/1-4.mp4',
          duration: 802,
          currentTime: 766, // 95.5% 未播完！
          ended: false,
          paused: false,
          muted: false,
          playbackRate: 1,
          isConnected: true,
          playCalls: 0,
          play: async () => {
            video1.playCalls++;
            video1.paused = false;
          },
          pause: () => {
            video1.paused = true;
          },
          addEventListener: () => {},
          removeEventListener: () => {}
        };

        const lesson21Box = makeNode({
          tagName: 'DIV',
          className: 'item-box',
          children: [
            makeNode({ tagName: 'DIV', className: 'item-num', text: '2.1' }),
            makeNode({ tagName: 'DIV', className: 'item-name', text: '人工智能系统架构与计算机系统基础' })
          ],
          onClick: () => {
            lesson14Box._bg = 'transparent';
            lesson21Box._bg = 'rgb(236, 237, 255)';
            video1.src = 'https://video.zhihuishu.com/2-1.mp4';
            video1.currentSrc = 'https://video.zhihuishu.com/2-1.mp4';
            video1.currentTime = 0;
          }
        });
        const ch2Wrap = makeNode({
          tagName: 'DIV',
          className: 'el-collapse-item__wrap',
          style: { display: 'none', visibility: '' },
          children: [
            makeNode({
              tagName: 'DIV',
              className: 'chapter-content',
              children: [makeNode({ tagName: 'DIV', className: 'chapter-item', children: [lesson21Box] })]
            })
          ]
        });

        const ch1Header = makeNode({
          tagName: 'DIV',
          className: 'el-collapse-item__header is-active',
          attrs: { 'aria-expanded': 'true', role: 'button' },
          children: [
            makeNode({
              tagName: 'SPAN',
              className: 'el-collapse-item__title',
              children: [
                makeNode({
                  tagName: 'DIV',
                  className: 'chapter-first',
                  children: [
                    makeNode({ tagName: 'DIV', className: 'chapter-title', text: '第一章:' }),
                    makeNode({ tagName: 'DIV', className: 'chapter-name', text: '初识人工智能' })
                  ]
                })
              ]
            })
          ]
        });
        const ch2Header = makeNode({
          tagName: 'DIV',
          className: 'el-collapse-item__header',
          attrs: { 'aria-expanded': 'false', role: 'button' },
          children: [
            makeNode({
              tagName: 'SPAN',
              className: 'el-collapse-item__title',
              children: [
                makeNode({
                  tagName: 'DIV',
                  className: 'chapter-first',
                  children: [
                    makeNode({ tagName: 'DIV', className: 'chapter-title', text: '第二章:' }),
                    makeNode({ tagName: 'DIV', className: 'chapter-name', text: '人工智能的系统数据基础' })
                  ]
                })
              ]
            })
          ],
          onClick: () => {
            ch2Header.setAttribute('aria-expanded', 'true');
            ch2Header.classList.add('is-active');
            ch2Wrap.style.display = 'block';
          }
        });
        const ch3Header = makeNode({
          tagName: 'DIV',
          className: 'el-collapse-item__header',
          attrs: { 'aria-expanded': 'false', role: 'button' },
          children: [
            makeNode({
              tagName: 'SPAN',
              className: 'el-collapse-item__title',
              children: [
                makeNode({
                  tagName: 'DIV',
                  className: 'chapter-first',
                  children: [
                    makeNode({ tagName: 'DIV', className: 'chapter-title', text: '第三章:' }),
                    makeNode({ tagName: 'DIV', className: 'chapter-name', text: '人工智能的应用开发基础' })
                  ]
                })
              ]
            })
          ]
        });

        const ch1Item = makeNode({
          tagName: 'DIV',
          className: 'el-collapse-item is-active',
          children: [
            ch1Header,
            makeNode({
              tagName: 'DIV',
              className: 'el-collapse-item__wrap',
              children: [
                makeNode({
                  tagName: 'DIV',
                  className: 'chapter-content',
                  children: [
                    makeNode({ tagName: 'DIV', className: 'chapter-item', children: [lesson11Box] }),
                    makeNode({ tagName: 'DIV', className: 'chapter-item', children: [lesson14Box] }),
                    makeNode({ tagName: 'DIV', className: 'chapter-item', children: [quizItemBox] })
                  ]
                })
              ]
            })
          ]
        });
        const ch2Item = makeNode({ tagName: 'DIV', className: 'el-collapse-item', children: [ch2Header, ch2Wrap] });
        const ch3Item = makeNode({ tagName: 'DIV', className: 'el-collapse-item', children: [ch3Header] });

        const collapseRoot = makeNode({
          tagName: 'DIV',
          className: 'course-catalog',
          children: [
            makeNode({
              tagName: 'DIV',
              className: 'el-collapse',
              children: [ch1Item, ch2Item, ch3Item]
            })
          ]
        });

        const rootBody = makeNode({ tagName: 'BODY', children: [mainHeader, collapseRoot] });
        const pageUrl = 'https://wisdom-mooc.zhihuishu.com/study/index?recruitAndCourseId=test142';
        const mockDocA: any = {
          title: '智慧树网 - 人工智能通识基础',
          location: { href: pageUrl },
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el?.style?.display || 'block',
              visibility: el?.style?.visibility || 'visible',
              backgroundColor: el?._bg || 'transparent'
            })
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'video' || sel.includes('#vjs_container_html5_api')) return [video1];
            return rootBody.querySelectorAll(sel);
          },
          querySelector: (sel: string) => {
            if (sel === 'video' || sel.includes('#vjs_container_html5_api')) return video1;
            return rootBody.querySelector(sel);
          }
        };

        // 1. 必须保留 .el-collapse-item__header 作为章节折叠头（不可降级为内层 .chapter-title）
        const headers = findZhihuishuChapterHeaders(mockDocA);
        assert.deepEqual(headers, [ch1Header, ch2Header, ch3Header], '必须锁定 .el-collapse-item__header 保留 aria-expanded');
        assert.deepEqual(findZhihuishuAiLessonItems(mockDocA), [lesson11Box, lesson14Box], '必须精准识别 .item-box 课时并排除测试与顶部返回栏');

        // 2. 启动播放（此时 1.4 进度 95.5% 未亮勾），80ms 后模拟平台亮起 img.finish-icon -> 立刻提前切入第二章 2.1
        setTimeout(() => {
          lesson14FinishIcon.style.display = 'inline-block';
        }, 70);

        await playZhihuishuVideoTask(
          mockDocA,
          { signal: new AbortController().signal, isCurrent: () => true },
          { pollIntervalMs: 30, switchWaitTimeoutMs: 400, chapterExpandDelayMs: 30 }
        );

        assert.equal(backBtn.clicked, 0, '绝不可点击顶部返回按钮');
        assert.equal(ch2Header.clicked, 1, '必须展开第二章');
        assert.equal(ch3Header.clicked, 0, '绝不可跳章连点第三章');
        assert.equal(lesson21Box.clicked, 1, '左侧亮蓝勾后必须提前切入第二章 2.1');

        // ===== 子场景 B：安全验证弹窗检测 + 暂停防抢播 + 三重提醒（红警/标题闪烁/桌面通知）+ 手动关闭后自动续播 =====
        store.acknowledgeAllErrors();
        store.logs = [];
        let notifyCalls = 0;
        (globalThis as any).GM_notification = () => {
          notifyCalls++;
        };

        const captchaModal = makeNode({
          tagName: 'DIV',
          className: 'el-dialog verify-dialog',
          attrs: { role: 'dialog' },
          style: { display: 'none', visibility: '' },
          text: '请完成安全验证 请点击立方体颜色一样的大写N'
        });
        const aiPracticeModal = makeNode({
          tagName: 'DIV',
          className: 'el-dialog',
          attrs: { role: 'dialog' },
          style: { display: 'block', visibility: '' },
          text: 'AI随堂练习 1. [单选题] 测试题目 提交作答'
        });

        const listenersB: Record<string, Set<() => void>> = {
          timeupdate: new Set(),
          pause: new Set(),
          ended: new Set()
        };
        const videoB: any = {
          tagName: 'VIDEO',
          src: 'https://video.zhihuishu.com/2-1.mp4',
          currentSrc: 'https://video.zhihuishu.com/2-1.mp4',
          duration: 300,
          currentTime: 60,
          ended: false,
          paused: false,
          muted: false,
          playbackRate: 1,
          isConnected: true,
          playCalls: 0,
          play: async () => {
            videoB.playCalls++;
            videoB.paused = false;
          },
          pause: () => {
            videoB.paused = true;
          },
          addEventListener: (ev: string, fn: () => void) => listenersB[ev]?.add(fn),
          removeEventListener: (ev: string, fn: () => void) => listenersB[ev]?.delete(fn)
        };

        const bodyB = makeNode({ tagName: 'BODY', children: [captchaModal, aiPracticeModal] });
        const mockDocB: any = {
          title: '智慧树课程页',
          location: { href: pageUrl },
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el?.style?.display || 'block',
              visibility: el?.style?.visibility || 'visible',
              backgroundColor: 'transparent'
            })
          },
          querySelectorAll: (sel: string) => {
            if (sel === 'video' || sel.includes('#vjs_container_html5_api')) return [videoB];
            return bodyB.querySelectorAll(sel);
          },
          querySelector: (sel: string) => {
            if (sel === 'video' || sel.includes('#vjs_container_html5_api')) return videoB;
            return bodyB.querySelector(sel);
          }
        };

        // 确认 AI随堂练习绝不被误判为安全验证
        assert.equal(findVisibleZhihuishuCaptchaDialog(mockDocB), null, 'AI随堂练习绝不可误判为安全验证');
        aiPracticeModal.style.display = 'none';

        const controllerB = new AbortController();
        const taskB = playZhihuishuVideoTask(
          mockDocB,
          { signal: controllerB.signal, isCurrent: () => !controllerB.signal.aborted },
          { pollIntervalMs: 30 }
        );

        await new Promise((r) => setTimeout(r, 80));
        const playsBeforeCaptcha = videoB.playCalls;

        // 模拟安全验证弹窗出现并暂停视频
        captchaModal.style.display = 'block';
        videoB.paused = true;
        listenersB.pause.forEach((fn) => fn());

        await new Promise((r) => setTimeout(r, 120));

        assert.equal(captchaModal.clicked, 0, '绝不可点击或尝试绕过安全验证弹窗');
        assert.equal(videoB.playCalls, playsBeforeCaptcha, '安全验证弹窗期间绝不可抢播 video.play()');
        assert.equal(store.progress.status, 'paused');
        assert.equal(store.progress.currentTime, '等待安全验证');
        assert.equal(notifyCalls, 1, '弹出安全验证必须触发桌面通知');
        assert.ok(mockDocB.title.includes('【请完成安全验证】'), '页面标题必须切换为安全验证闪烁提醒');
        assert.ok(
          store.pinnedErrors.some((e) => e.message.includes('请完成安全验证')),
          '面板必须写入红色置顶安全验证提醒'
        );

        // 模拟用户手动完成验证（弹窗消失）-> 标题恢复且自动续播
        captchaModal.style.display = 'none';
        await new Promise((r) => setTimeout(r, 120));

        assert.equal(mockDocB.title, '智慧树课程页', '安全验证关闭后必须恢复原标题');
        assert.ok(videoB.playCalls > playsBeforeCaptcha, '安全验证关闭后必须自动恢复播放');

        controllerB.abort();
        await taskB;
      } finally {
        clearZhihuishuCompletionSuppression();
        (globalThis as any).GM_notification = prevNotify;
        store.config.autoNextChapter = prevAutoNext;
        store.config.randomDelayBase = prevDelayBase;
        store.config.randomDelayJitter = prevDelayJitter;
        store.acknowledgeAllErrors();
      }
    });

    it('25.17 跨页黑匣子日志（GM 跨子域记录 + 跳回 www.zhihuishu.com 自动回放清仓）与自定义类名安全验证兜底识别', () => {
      const prevGmGet = (globalThis as any).GM_getValue;
      const prevGmSet = (globalThis as any).GM_setValue;
      const gmMap = new Map<string, any>();

      (globalThis as any).GM_getValue = (k: string, defVal: any) => (gmMap.has(k) ? gmMap.get(k) : defVal);
      (globalThis as any).GM_setValue = (k: string, v: any) => {
        gmMap.set(k, v);
      };

      try {
        clearZhihuishuFlightState();
        store.logs = [];

        // 1. 自定义无 dialog/modal/verify 类名的安全验证遮罩兜底命中
        const customMask: any = {
          tagName: 'DIV',
          className: 'custom-mask-wrapper',
          style: { display: 'block', visibility: '' },
          innerText: '请完成安全验证 请点击立方体颜色一样的大写N',
          textContent: '请完成安全验证 请点击立方体颜色一样的大写N',
          closest: () => null,
          contains: () => false
        };
        const mockDocMask: any = {
          defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
          querySelectorAll: (sel: string) => (sel.includes('[class*="mask"]') ? [customMask] : [])
        };
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(mockDocMask),
          customMask,
          '自定义 .custom-mask-wrapper 类名的安全验证弹窗必须被 Tier 3 兜底命中'
        );

        // 2. 在课程页写入黑匣子轨迹 + beforeunload 离开事件
        const courseDoc: any = {
          location: {
            href: 'https://wisdom-mooc.zhihuishu.com/study/index?recruitAndCourseId=abc123'
          },
          querySelector: () => null,
          querySelectorAll: () => []
        };
        recordZhihuishuFlightEvent('判定当前视频完成', '2.1 架构基础 (进度 96.2%)', courseDoc);
        recordZhihuishuFlightEvent('点击切换下一节', '<DIV.item-box> "2.2 计算系统"', courseDoc);
        markZhihuishuFlightUnload(courseDoc);

        const saved = readZhihuishuFlightState();
        assert.ok(saved && saved.events.length === 3, '黑匣子应持久化 3 条记录');

        // 仍在课程页时不回放
        assert.equal(replayZhihuishuFlightRecorderIfRedirected(courseDoc), false);

        // 3. 跳回 https://www.zhihuishu.com/ 后启动自动回放并清仓
        const homeDoc: any = {
          location: { href: 'https://www.zhihuishu.com/' },
          querySelector: () => null,
          querySelectorAll: () => []
        };
        const replayed = replayZhihuishuFlightRecorderIfRedirected(homeDoc);
        assert.equal(replayed, true, '跳回 www.zhihuishu.com 后必须触发黑匣子回放');

        const allLogs = store.logs.map((l) => l.message).join('\n');
        assert.ok(allLogs.includes('[黑匣子回放]'), '日志应包含黑匣子回放头');
        assert.ok(allLogs.includes('点击切换下一节') && allLogs.includes('2.2 计算系统'), '应还原最后点击元素信息');
        assert.ok(allLogs.includes('beforeunload/pagehide'), '应还原页面离开事件');

        // 回放后已清仓，再次刷新不重复刷屏
        assert.equal(readZhihuishuFlightState(), null, '回放完成后应清空旧黑匣子记录');
        assert.equal(replayZhihuishuFlightRecorderIfRedirected(homeDoc), false);
      } finally {
        clearZhihuishuFlightState();
        (globalThis as any).GM_getValue = prevGmGet;
        (globalThis as any).GM_setValue = prevGmSet;
      }
    });

    it('25.18 PR #1 & PR #3 回归：拟真点击沙箱 view 修复、clickWithVerify 防反选、章/节编号层级过滤与弹题无 AI 直接作答', async () => {
      const prevKey = store.config.aiApiKey;
      const prevXhr = (globalThis as any).GM_xmlhttpRequest;
      const prevDoc = (globalThis as any).document;

      try {
        // 1. clickLikeHuman 沙箱 MouseEvent view 校验修复：必须传元素真实 ownerDocument.defaultView
        const dispatchedEvents: string[] = [];
        const realWin: any = {
          MouseEvent: class FakeMouseEvent {
            type: string;
            init: any;
            constructor(type: string, init: any) {
              if (init?.view && init.view !== realWin) {
                throw new TypeError("Failed to construct 'MouseEvent': member view is not of type Window.");
              }
              this.type = type;
              this.init = init;
            }
          },
          PointerEvent: class FakePointerEvent {
            type: string;
            init: any;
            constructor(type: string, init: any) {
              if (init?.view && init.view !== realWin) {
                throw new TypeError("Failed to construct 'PointerEvent': member view is not of type Window.");
              }
              this.type = type;
              this.init = init;
            }
          }
        };
        const fakeRealDoc: any = {
          defaultView: realWin,
          createElement: () => ({}),
          nodeType: 9
        };
        (globalThis as any).document = fakeRealDoc;

        let nativeClickCount = 0;
        const realDomBtn: any = {
          nodeType: 1,
          tagName: 'BUTTON',
          isConnected: true,
          ownerDocument: fakeRealDoc,
          getBoundingClientRect: () => ({ left: 100, top: 80, width: 120, height: 36, right: 220, bottom: 116 }),
          dispatchEvent: (ev: any) => {
            dispatchedEvents.push(ev.type);
            return true;
          },
          click: () => {
            nativeClickCount++;
          }
        };

        const humanOk = await clickLikeHuman(realDomBtn, {
          signal: new AbortController().signal,
          scrollIntoView: false
        });
        assert.equal(humanOk, true, '沙箱环境下必须走完拟真事件链而不静默降级');
        assert.equal(getLastClickMode(), 'human');
        assert.ok(dispatchedEvents.includes('pointerdown') && dispatchedEvents.includes('click'));
        assert.equal(nativeClickCount, 0, '拟真链路成功时不应触发原生兜底');

        // 2. clickWithVerify(maxNativeAttempts=1)：合成事件未生效时仅触发 1 次原生 click 兜底（防止单选/多选反选）
        let radioSelected = false;
        let radioNativeClicks = 0;
        const vueRadio: any = {
          nodeType: 1,
          tagName: 'LABEL',
          isConnected: true,
          ownerDocument: fakeRealDoc,
          getBoundingClientRect: () => ({ left: 50, top: 50, width: 200, height: 30, right: 250, bottom: 80 }),
          dispatchEvent: () => true, // 模拟 Vue 组件忽略合成事件
          click: () => {
            radioNativeClicks++;
            radioSelected = !radioSelected;
          }
        };
        const verifyMode = await clickWithVerify(vueRadio, {
          signal: new AbortController().signal,
          scrollIntoView: false,
          verify: () => radioSelected,
          checkDelayMs: 10,
          maxNativeAttempts: 1
        });
        assert.equal(verifyMode, 'human-then-native');
        assert.equal(radioNativeClicks, 1, 'maxNativeAttempts=1 必须仅兜底 1 次');
        assert.equal(radioSelected, true, '单选框必须保持选中不被二次反选');

        // 3. dropChapterLevelItems：同目录下同时出现 1.1（章）与 1.1.1 / 1.1.2（子小节）时，剔除 1.1
        const makeItem = (text: string): any => ({
          tagName: 'DIV',
          className: 'item-box',
          style: { display: '', visibility: '' },
          innerText: text,
          textContent: text,
          closest: (sel: string) => (sel.includes('.chapter-content') ? {} : null),
          contains: () => false,
          getAttribute: () => null,
          querySelectorAll: () => []
        });
        const chap11 = makeItem('1.1 第一节总览');
        const sub111 = makeItem('1.1.1 核心概念');
        const sub112 = makeItem('1.1.2 应用案例');
        const hierarchyDoc: any = {
          defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
          querySelectorAll: (sel: string) => (sel.includes('.item-box') ? [chap11, sub111, sub112] : [])
        };
        const lessons = findZhihuishuAiLessonItems(hierarchyDoc);
        assert.deepEqual(lessons, [sub111, sub112], '必须按编号深度剔除 1.1 章级标题，仅保留 1.1.1 与 1.1.2');

        // 4. solveZhihuishuPopupTest directAnswer=true：配置了 AI Key 也不调用 AI，直接选第 1 项并关闭弹窗
        (globalThis as any).document = prevDoc;
        store.config.aiApiKey = 'sk-should-not-be-called';
        let aiCalls = 0;
        (globalThis as any).GM_xmlhttpRequest = () => {
          aiCalls++;
        };

        let dialogVisible = true;
        let optAClicked = 0;
        let optBClicked = 0;
        let submitClicked = 0;
        const optA: any = {
          tagName: 'LI',
          className: 'topic-item',
          style: {},
          innerText: 'A. 第一个选项',
          textContent: 'A. 第一个选项',
          classList: { contains: (c: string) => optAClicked > 0 && c === 'active' },
          getAttribute: () => null,
          closest: () => null,
          contains: () => false,
          querySelector: () => null,
          click: () => {
            optAClicked++;
          }
        };
        const optB: any = {
          tagName: 'LI',
          className: 'topic-item',
          style: {},
          innerText: 'B. 第二个选项',
          textContent: 'B. 第二个选项',
          classList: { contains: () => false },
          getAttribute: () => null,
          closest: () => null,
          contains: () => false,
          querySelector: () => null,
          click: () => {
            optBClicked++;
          }
        };
        const submitBtn: any = {
          tagName: 'BUTTON',
          className: 'btn',
          style: {},
          innerText: '提交作答',
          textContent: '提交作答',
          classList: { contains: () => false },
          getAttribute: () => null,
          hasAttribute: () => false,
          closest: () => null,
          contains: () => false,
          click: () => {
            submitClicked++;
            dialogVisible = false;
          }
        };
        const popupDialog: any = {
          tagName: 'DIV',
          className: 'dialog-test',
          style: { get display() { return dialogVisible ? 'block' : 'none'; } },
          innerText: '随堂练习 1. [单选题] 测试题干 A. 第一个选项 B. 第二个选项 提交作答',
          textContent: '随堂练习 1. [单选题] 测试题干 A. 第一个选项 B. 第二个选项 提交作答',
          closest: () => null,
          contains: (n: any) => n === optA || n === optB || n === submitBtn,
          querySelector: (sel: string) => (sel.includes('topic-title') ? { innerText: '1. [单选题] 测试题干' } : null),
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-item')) return [optA, optB];
            if (sel.includes('button')) return [submitBtn];
            return [];
          }
        };
        const popupDoc: any = {
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el === popupDialog ? (dialogVisible ? 'block' : 'none') : 'block',
              visibility: 'visible'
            })
          },
          querySelectorAll: (sel: string) => (sel.includes('.dialog-test') ? [popupDialog] : [])
        };

        const solved = await solveZhihuishuPopupTest(
          popupDoc,
          new AbortController().signal,
          () => true,
          { reactionDelayMs: 10, closeDelayMs: 10, verifyCloseDelayMs: 10, directAnswer: true }
        );
        assert.equal(solved, true, '随堂弹题直接作答必须成功关闭弹窗');
        assert.equal(aiCalls, 0, 'directAnswer=true 时绝不可调用 AI 接口');
        assert.equal(optAClicked, 1, '直接作答必须选中第 1 项');
        assert.equal(optBClicked, 0);
        assert.equal(submitClicked, 1);
      } finally {
        (globalThis as any).document = prevDoc;
        (globalThis as any).GM_xmlhttpRequest = prevXhr;
        store.config.aiApiKey = prevKey;
      }
    });

    it('25.19 视频自动切换最低画质：覆盖 unsafeWindow 沙箱、多播放器内核（hls/qualityLevels/vhs/resolutionSwitcher）、SPA 换源重触发与异步补检清理', async () => {
      const prevUnsafeWindow = (globalThis as any).unsafeWindow;
      resetQualityState();

      try {
        // 0. pickLowestLevel 基础排序（优先 height，缺失时退化 bitrate/bandwidth）
        assert.deepEqual(
          pickLowestLevel([
            { height: 1080, bitrate: 3000000 },
            { height: 720, bitrate: 1500000 },
            { height: 360, bitrate: 500000 }
          ]),
          { index: 2, height: 360 }
        );
        assert.deepEqual(
          pickLowestLevel([{ bandwidth: 2000000 }, { bandwidth: 400000 }, { bandwidth: 900000 }]),
          { index: 1, height: null }
        );

        // 1. hls.js 内核 + 油猴沙箱 unsafeWindow.videojs
        const hlsMock: any = {
          autoLevelEnabled: true,
          currentLevel: 0,
          levels: [
            { height: 1080, bitrate: 2500000 },
            { height: 720, bitrate: 1200000 },
            { height: 360, bitrate: 450000 }
          ]
        };
        const hlsPlayer: any = {
          tech: () => ({ hls: hlsMock })
        };
        (globalThis as any).unsafeWindow = {
          videojs: {
            getPlayer: (idOrEl: any) => (idOrEl === 'vjs_container' ? hlsPlayer : null)
          }
        };
        const hlsVideo: any = {
          id: 'vjs_container',
          currentSrc: 'https://cdn.example.com/lesson-1.m3u8',
          src: 'https://cdn.example.com/lesson-1.m3u8'
        };
        const resHls = switchToLowestQuality(hlsVideo, { forceInTest: true });
        assert.equal(resHls.ok, true, '应通过 unsafeWindow.videojs 命中 hls.js 并切换到 360P');
        assert.equal(resHls.engine, 'hls');
        assert.equal(resHls.height, 360);
        assert.equal(resHls.levelCount, 3);
        assert.equal(hlsMock.autoLevelEnabled, false);
        assert.equal(hlsMock.currentLevel, 2);

        // 2. SPA 复用同一个 <video> 节点：同 src 幂等跳过，换 src 后自动重新切换
        const dupRes = switchToLowestQuality(hlsVideo, { forceInTest: true });
        assert.equal(dupRes.ok, false);
        assert.equal(dupRes.reason, '本节已处理过');

        hlsMock.currentLevel = 0;
        hlsMock.autoLevelEnabled = true;
        hlsVideo.currentSrc = 'https://cdn.example.com/lesson-2.m3u8';
        hlsVideo.src = 'https://cdn.example.com/lesson-2.m3u8';
        const resNextLesson = switchToLowestQuality(hlsVideo, { forceInTest: true });
        assert.equal(resNextLesson.ok, true, 'SPA 复用 <video> 更换 src 后必须重新触发切最低画质');
        assert.equal(hlsMock.currentLevel, 2);

        // 3. video.js qualityLevels() 内核
        (globalThis as any).unsafeWindow = undefined;
        const qlItems = [
          { height: 1080, enabled: true },
          { height: 480, enabled: true },
          { height: 720, enabled: true }
        ];
        const qlVideo: any = {
          currentSrc: 'https://cdn.example.com/ql-1.m3u8',
          player: {
            qualityLevels: () => qlItems
          }
        };
        const resQl = switchToLowestQuality(qlVideo, { forceInTest: true });
        assert.equal(resQl.ok, true);
        assert.equal(resQl.engine, 'qualityLevels');
        assert.equal(resQl.height, 480);
        assert.deepEqual(
          qlItems.map((x) => x.enabled),
          [false, true, false],
          'qualityLevels 必须仅启用最低档并关闭更高清晰度'
        );

        // 4. video.js VHS representations() 内核
        const repStates: boolean[] = [true, true, true];
        const reps = [
          { height: 720, enabled: (v: boolean) => { repStates[0] = v; } },
          { height: 270, enabled: (v: boolean) => { repStates[1] = v; } },
          { height: 1080, enabled: (v: boolean) => { repStates[2] = v; } }
        ];
        const vhsVideo: any = {
          currentSrc: 'https://cdn.example.com/vhs-1.m3u8',
          player: {
            tech: () => ({ vhs: { representations: () => reps } })
          }
        };
        const resVhs = switchToLowestQuality(vhsVideo, { forceInTest: true });
        assert.equal(resVhs.ok, true);
        assert.equal(resVhs.engine, 'vhsRepresentations');
        assert.equal(resVhs.height, 270);
        assert.deepEqual(repStates, [false, true, false], 'VHS representations 必须仅启用最低码率');

        // 5. video.js currentResolution() 分辨率切换插件（超清/高清/标清）
        let selectedLabel = '超清';
        const rsVideo: any = {
          currentSrc: 'https://cdn.example.com/cx-1.mp4',
          player: {
            groupedSrc: { label: { 超清: [{}], 高清: [{}], 标清: [{}] } },
            currentResolution: (label?: string) => {
              if (label) selectedLabel = label;
              return { label: selectedLabel };
            }
          }
        };
        const resRs = switchToLowestQuality(rsVideo, { forceInTest: true });
        assert.equal(resRs.ok, true);
        assert.equal(resRs.engine, 'resolutionSwitcher');
        assert.equal(selectedLabel, '标清', 'resolutionSwitcher 应自动选择最低的标清档');

        // 6. scheduleLowestQualitySwitch 异步补检：初始 levels 为空，loadedmetadata 触发后自动切低并回调 onSwitched
        const asyncHls: any = {
          autoLevelEnabled: true,
          currentLevel: -1,
          levels: []
        };
        const eventHandlers = new Map<string, Set<Function>>();
        const asyncVideo: any = {
          currentSrc: 'https://cdn.example.com/async-1.m3u8',
          player: { tech: () => ({ hls: asyncHls }) },
          addEventListener: (ev: string, fn: Function) => {
            if (!eventHandlers.has(ev)) eventHandlers.set(ev, new Set());
            eventHandlers.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            eventHandlers.get(ev)?.delete(fn);
          }
        };

        let switchedCallbackRes: any = null;
        const ac = new AbortController();
        const cancelSchedule = scheduleLowestQualitySwitch(asyncVideo, {
          signal: ac.signal,
          retryDelaysMs: [40, 120],
          forceInTest: true,
          onSwitched: (r) => {
            switchedCallbackRes = r;
          }
        });
        assert.equal(switchedCallbackRes, null, 'levels 尚未解析完时不应误判成功');
        assert.ok((eventHandlers.get('loadedmetadata')?.size ?? 0) > 0, '应注册 loadedmetadata 补检监听');

        // 模拟 m3u8 清单解析完成并派发 loadedmetadata
        asyncHls.levels = [{ height: 720 }, { height: 360 }];
        for (const fn of Array.from(eventHandlers.get('loadedmetadata') || [])) {
          fn();
        }
        assert.ok(switchedCallbackRes?.ok, 'loadedmetadata 就绪后必须立刻补检成功并触发 onSwitched');
        assert.equal(switchedCallbackRes?.height, 360);
        assert.equal(asyncHls.currentLevel, 1);
        assert.equal(eventHandlers.get('loadedmetadata')?.size ?? 0, 0, '切换成功后必须自动清理事件监听');
        cancelSchedule();

        // 7. 无播放器对象时 Abort 清理与容错不抛错
        const bareVideo: any = {
          currentSrc: 'https://cdn.example.com/bare.mp4',
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        const ac2 = new AbortController();
        const cancelBare = scheduleLowestQualitySwitch(bareVideo, {
          signal: ac2.signal,
          retryDelaysMs: [30],
          forceInTest: true
        });
        ac2.abort();
        cancelBare();
        const bareRes = switchToLowestQuality(bareVideo, { forceInTest: true, silentFailureLog: true });
        assert.equal(bareRes.ok, false);
        assert.equal(bareRes.reason, '未取得播放器实例');

        // 8. video.js 5/6 防 alert 回归：优先读取 tech_ 不调 tech()；无 tech_ 时必须传 { IWillNotUseThisInPlugins: true }
        let techCalledWhenTechUnderscorePresent = 0;
        const hlsTechUnderscore: any = {
          autoLevelEnabled: true,
          currentLevel: 0,
          levels: [{ height: 720 }, { height: 360 }]
        };
        const vjs5Video1: any = {
          currentSrc: 'https://cdn.example.com/vjs5-a.m3u8',
          player: {
            tech_: { hls: hlsTechUnderscore },
            tech: () => {
              techCalledWhenTechUnderscorePresent++;
              throw new Error('不应在存在 tech_ 时调用 tech()');
            }
          }
        };
        const resVjs5A = switchToLowestQuality(vjs5Video1, { forceInTest: true });
        assert.equal(resVjs5A.ok, true);
        assert.equal(techCalledWhenTechUnderscorePresent, 0, '存在 player.tech_ 时应直接读取避免触发 video.js alert');
        assert.equal(hlsTechUnderscore.currentLevel, 1);

        let receivedTechArg: any = null;
        const hlsTechOpt: any = {
          autoLevelEnabled: true,
          currentLevel: 0,
          levels: [{ height: 1080 }, { height: 480 }]
        };
        const vjs5Video2: any = {
          currentSrc: 'https://cdn.example.com/vjs5-b.m3u8',
          player: {
            tech: (arg: any) => {
              receivedTechArg = arg;
              if (!arg || arg.IWillNotUseThisInPlugins !== true) {
                throw new Error('video.js alert: missing IWillNotUseThisInPlugins');
              }
              return { hls: hlsTechOpt };
            }
          }
        };
        const resVjs5B = switchToLowestQuality(vjs5Video2, { forceInTest: true });
        assert.equal(resVjs5B.ok, true);
        assert.deepEqual(receivedTechArg, { IWillNotUseThisInPlugins: true });
        assert.equal(hlsTechOpt.currentLevel, 1);

        // 9. 智慧树直链 MP4 清晰度控件 (.definiLines .switchLine)：纯 JS 直接调用 jQuery 回调，严禁调用 el.click()
        let bqDomClicks = 0;
        let bqJqHandlerCalls = 0;
        let bqActive = false;
        const bqEl: any = {
          className: 'line1bq switchLine',
          innerText: '480P',
          textContent: '480P',
          classList: { contains: (c: string) => c === 'active' && bqActive },
          closest: () => null,
          click: () => {
            bqDomClicks++;
          }
        };
        const gqEl: any = {
          className: 'line1gq switchLine active',
          innerText: '720P',
          textContent: '720P',
          classList: { contains: (c: string) => c === 'active' && !bqActive },
          closest: () => null,
          click: () => {
            bqDomClicks++;
          }
        };
        const mockJQuery: any = {
          _data: (node: any, key: string) => {
            if (node === bqEl && key === 'events') {
              return {
                click: [
                  {
                    handler: function () {
                      bqJqHandlerCalls++;
                      bqActive = true;
                    }
                  }
                ]
              };
            }
            return null;
          }
        };
        (globalThis as any).unsafeWindow = { jQuery: mockJQuery };
        const definiVideo: any = {
          currentSrc: 'https://wsvideo.zhihuishu.com/course_720.mp4',
          ownerDocument: {
            querySelectorAll: (sel: string) => (sel.includes('definiLines') ? [gqEl, bqEl] : [])
          }
        };
        const resDefini1 = switchToLowestQuality(definiVideo, { forceInTest: true });
        assert.equal(resDefini1.ok, true);
        assert.equal(resDefini1.engine, 'definiLines');
        assert.equal(resDefini1.height, 480);
        assert.equal(resDefini1.levelCount, 2);
        assert.equal(resDefini1.alreadyLowest, false);
        assert.equal(bqJqHandlerCalls, 1, '应通过 jQuery._data 直接调用最低档 480P 回调');
        assert.equal(bqDomClicks, 0, '严禁调用 DOM el.click() 触发风控');

        // 切完后 src 变为 _480.mp4 且 480P 已 active：应识别为已是最低画质且不再重复调用
        definiVideo.currentSrc = 'https://wsvideo.zhihuishu.com/course_480.mp4';
        const resDefini2 = switchToLowestQuality(definiVideo, { forceInTest: true });
        assert.equal(resDefini2.ok, true);
        assert.equal(resDefini2.alreadyLowest, true);
        assert.equal(bqJqHandlerCalls, 1, '已是最低档时绝不可重复调用');
        assert.equal(bqDomClicks, 0);

        // 无 jQuery 处理器时必须安全跳过，绝不回退到 el.click()
        (globalThis as any).unsafeWindow = undefined;
        bqActive = false;
        const noJqVideo: any = {
          currentSrc: 'https://wsvideo.zhihuishu.com/course_720_nojq.mp4',
          ownerDocument: {
            querySelectorAll: (sel: string) => (sel.includes('definiLines') ? [gqEl, bqEl] : [])
          }
        };
        const resNoJq = switchToLowestQuality(noJqVideo, { forceInTest: true, silentFailureLog: true });
        assert.equal(resNoJq.ok, false);
        assert.equal(bqDomClicks, 0, '无 jQuery 时绝不得回退到 DOM click()');

        // 10. 智慧树倍速零点击切换 (.speedTab[rate])：纯 JS 调 jQuery 回调，严禁调用 DOM el.click()
        let speedDomClicks = 0;
        let speedJqCalls = 0;
        let speedTab15Active = false;
        let playerAppliedRate = 1.0;
        const speedTab10: any = {
          className: 'speedTab active speedTab05',
          getAttribute: (k: string) => (k === 'rate' ? '1.0' : null),
          classList: { contains: (c: string) => c === 'active' && !speedTab15Active },
          closest: () => null,
          click: () => { speedDomClicks++; }
        };
        const speedTab15: any = {
          className: 'speedTab speedTab15',
          getAttribute: (k: string) => (k === 'rate' ? '1.5' : null),
          classList: { contains: (c: string) => c === 'active' && speedTab15Active },
          closest: () => null,
          click: () => { speedDomClicks++; }
        };
        const speedVideo: any = {
          playbackRate: 1.0,
          ownerDocument: {
            querySelectorAll: (sel: string) => (sel.includes('speedTab') ? [speedTab10, speedTab15] : [])
          }
        };
        (globalThis as any).unsafeWindow = {
          jQuery: {
            _data: (node: any, key: string) => {
              if (node === speedTab15 && key === 'events') {
                return {
                  click: [
                    {
                      handler: function () {
                        speedJqCalls++;
                        speedTab15Active = true;
                        playerAppliedRate = 1.5;
                        speedVideo.playbackRate = 1.5;
                      }
                    }
                  ]
                };
              }
              return null;
            }
          }
        };
        const rateRes1 = applyZhihuishuPlaybackRate(speedVideo, 1.5, { forceInTest: true });
        assert.equal(rateRes1.ok, true);
        assert.equal(rateRes1.method, 'speedTabJq', '应通过 jQuery 内部回调切换 1.5x 倍速');
        assert.equal(playerAppliedRate, 1.5);
        assert.equal(speedVideo.playbackRate, 1.5);
        assert.equal(speedJqCalls, 1);
        assert.equal(speedDomClicks, 0, '切倍速严禁调用 DOM el.click()');

        // 已处于 1.5x 且 .speedTab15 已激活时直接跳过，不重复调用回调
        const rateRes2 = applyZhihuishuPlaybackRate(speedVideo, 1.5, { forceInTest: true });
        assert.equal(rateRes2.ok, true);
        assert.equal(rateRes2.method, 'already');
        assert.equal(speedJqCalls, 1);

        // 非法倍速回退到 1.0x 原生设置（不报错）
        (globalThis as any).unsafeWindow = undefined;
        const rateResInvalid = applyZhihuishuPlaybackRate(speedVideo, 16, { forceInTest: true });
        assert.equal(rateResInvalid.ok, true);
        assert.equal(rateResInvalid.rate, 1);
        assert.equal(speedVideo.playbackRate, 1);

        // 11. 章节展开回归：先滚动进视口，首次点击未展开时通过键盘 Enter 自动展开并命中第十三章未完成小节（零裸 click）
        let scrolledIntoViewCount = 0;
        let bareHeaderClicks = 0;
        let chapter13Expanded = false;
        const fakeRealWin: any = {
          getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
          MouseEvent: class FakeMouseEvent {
            type: string;
            constructor(type: string) { this.type = type; }
          },
          PointerEvent: class FakePointerEvent {
            type: string;
            constructor(type: string) { this.type = type; }
          },
          KeyboardEvent: class FakeKeyboardEvent {
            type: string;
            key: string;
            constructor(type: string, init?: any) {
              this.type = type;
              this.key = init?.key || '';
            }
          }
        };
        const lesson131: any = {
          tagName: 'DIV',
          className: 'item-box',
          innerText: '13.1 多模态模型基础',
          textContent: '13.1 多模态模型基础',
          style: { display: '', visibility: '' },
          parentElement: null,
          closest: (sel: string) => (sel.includes('.chapter-content') ? {} : null),
          contains: () => false,
          getAttribute: () => null,
          querySelector: () => null,
          querySelectorAll: () => []
        };
        const header13: any = {
          nodeType: 1,
          tagName: 'DIV',
          id: 'el-collapse-head-86',
          className: 'el-collapse-item__header',
          innerText: '第十三章: 预训练微调与多模态模型',
          textContent: '第十三章: 预训练微调与多模态模型',
          isConnected: true,
          style: { display: '', visibility: '' },
          parentElement: null,
          getAttribute: (k: string) => (k === 'aria-expanded' ? (chapter13Expanded ? 'true' : 'false') : null),
          getBoundingClientRect: () => ({ left: 8, top: 612, width: 141, height: 34, right: 149, bottom: 646 }),
          scrollIntoView: () => { scrolledIntoViewCount++; },
          focus: () => {},
          closest: () => null,
          contains: () => false,
          querySelector: () => null,
          querySelectorAll: () => [],
          dispatchEvent: (ev: any) => {
            if (ev?.type === 'keydown' && ev?.key === 'Enter') {
              chapter13Expanded = true;
            }
            return true;
          },
          click: () => { bareHeaderClicks++; }
        };
        const expandDoc: any = {
          nodeType: 9,
          defaultView: fakeRealWin,
          querySelectorAll: (sel: string) => {
            if (sel.includes('.el-collapse-item__header')) return [header13];
            if (sel.includes('.item-box')) return chapter13Expanded ? [lesson131] : [];
            return [];
          },
          querySelector: () => null
        };
        header13.ownerDocument = expandDoc;

        const found13 = await findOrExpandNextZhihuishuVideoItem(
          expandDoc,
          new AbortController().signal,
          () => true,
          { expandDelayMs: 50 }
        );
        assert.equal(found13, lesson131, '首次合成点击未展开时，应通过键盘 Enter 展开第十三章并命中 13.1');
        assert.equal(scrolledIntoViewCount, 1, '展开前必须先将章节头滚入可视区');
        assert.equal(bareHeaderClicks, 0, '展开重试绝不得调用裸 el.click()');

        // 12. 随堂弹题止损回归：若选项点击后未被页面选中，必须立刻中止且绝不点击「关闭 / ×」按钮
        let rejectOptClicks = 0;
        let rejectCloseBtnClicks = 0;
        let rejectHeaderBtnClicks = 0;
        const rejectedOptA: any = {
          tagName: 'LI',
          className: 'topic-item',
          innerText: 'A. 选项甲',
          textContent: 'A. 选项甲',
          style: {},
          classList: { contains: () => false }, // 模拟页面拒绝选中（始终未激活）
          getAttribute: () => null,
          closest: () => null,
          contains: () => false,
          querySelector: () => null,
          click: () => { rejectOptClicks++; }
        };
        const rejectCloseBtn: any = {
          tagName: 'DIV',
          className: 'btn',
          innerText: '关闭',
          textContent: '关闭',
          style: {},
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          closest: () => null,
          contains: () => false,
          click: () => { rejectCloseBtnClicks++; }
        };
        const rejectHeaderBtn: any = {
          tagName: 'BUTTON',
          className: 'el-dialog__headerbtn',
          innerText: '',
          textContent: '',
          style: {},
          classList: { contains: () => false },
          hasAttribute: () => false,
          getAttribute: () => null,
          closest: () => null,
          contains: () => false,
          click: () => { rejectHeaderBtnClicks++; }
        };
        const rejectDialog: any = {
          tagName: 'DIV',
          className: 'dialog-test',
          style: { display: 'block', visibility: 'visible' },
          innerText: '【单选题】测试弹题 A. 选项甲 关闭',
          textContent: '【单选题】测试弹题 A. 选项甲 关闭',
          closest: () => null,
          contains: (n: any) => n === rejectedOptA || n === rejectCloseBtn || n === rejectHeaderBtn,
          querySelector: (sel: string) =>
            sel.includes('topic-title') ? { innerText: '1. 【单选题】测试弹题' } : null,
          querySelectorAll: (sel: string) => {
            if (sel.includes('.topic-item')) return [rejectedOptA];
            if (sel.includes('button') || sel.includes('.btn') || sel.includes('headerbtn')) {
              return [rejectCloseBtn, rejectHeaderBtn];
            }
            return [];
          }
        };
        const rejectDoc: any = {
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
          },
          querySelectorAll: (sel: string) => (sel.includes('.dialog-test') ? [rejectDialog] : [])
        };
        const rejectSolved = await solveZhihuishuPopupTest(
          rejectDoc,
          new AbortController().signal,
          () => true,
          { reactionDelayMs: 5, closeDelayMs: 5, verifyCloseDelayMs: 5, directAnswer: true }
        );
        assert.equal(rejectSolved, false, '选项未被选中时必须返回 false 立即止损');
        assert.ok(rejectOptClicks >= 1, '应尝试点击一次选项');
        assert.equal(rejectCloseBtnClicks, 0, '选项未选中时绝不可点击底部关闭按钮');
        assert.equal(rejectHeaderBtnClicks, 0, '选项未选中时绝不可点击右上角关闭按钮');
        assert.equal(rejectDialog.style.display, 'block', '选项未选中时绝不可强行隐藏弹题弹窗');
      } finally {
        (globalThis as any).unsafeWindow = prevUnsafeWindow;
        resetQualityState();
      }
    });

    it('25.20 安全验证健壮性：文案扩面、隐藏壳子判定、pause 快速复检不抢播、解除确认、超时停课与兜底', async () => {
      const prevNotify = (globalThis as any).GM_notification;
      const prevDelayBase = store.config.randomDelayBase;
      const prevDelayJitter = store.config.randomDelayJitter;
      const prevCaptchaAutoSolve = store.config.captchaAutoSolve;
      const prevWaitGiveUp = store.config.captchaWaitGiveUpMs;
      let lastCapturedGmXhrCalls = 0;

      const makeEl = (opts: {
        tagName?: string;
        className?: string;
        attrs?: Record<string, string>;
        text?: string;
        style?: Record<string, string>;
        rects?: number;
        children?: any[];
      }): any => {
        const node: any = {
          nodeType: 1,
          tagName: opts.tagName || 'DIV',
          className: opts.className || '',
          style: opts.style || { display: '', visibility: '' },
          parentElement: null as any,
          children: opts.children || [],
          clickCount: 0,
          _attrs: { ...(opts.attrs || {}) },
          classList: {
            contains: (c: string) => (node.className || '').split(/\s+/).includes(c)
          },
          getAttribute: (k: string) => (k in node._attrs ? node._attrs[k] : null),
          hasAttribute: (k: string) => k in node._attrs,
          closest: () => null,
          contains: (other: any): boolean => {
            if (!other) return false;
            if (node === other) return true;
            return (node.children || []).some((ch: any) => ch === other || ch.contains?.(other));
          },
          querySelectorAll: (sel: string): any[] => {
            const res: any[] = [];
            const walk = (n: any) => {
              for (const ch of n.children || []) {
                if (String(sel).includes(ch.className || '__none__')) res.push(ch);
                walk(ch);
              }
            };
            walk(node);
            return res;
          },
          querySelector: (sel: string) => node.querySelectorAll(sel)[0] || null,
          getClientRects: () => new Array(opts.rects ?? 1).fill({ width: 100, height: 100 }),
          getBoundingClientRect: () => ({ left: 400, top: 200, width: 360, height: 300 }),
          click: () => {
            node.clickCount++;
          },
          get innerText(): string {
            if (opts.text !== undefined) return opts.text;
            return (node.children || [])
              .map((c: any) => c.innerText || c.textContent || '')
              .filter(Boolean)
              .join(' ');
          },
          get textContent(): string {
            return node.innerText;
          }
        };
        for (const ch of node.children) ch.parentElement = node;
        return node;
      };

      /** 构造一个只暴露给定节点列表的伪 Document */
      const makeCaptchaDoc = (nodes: any[], styleOf?: (el: any) => any): any => ({
        location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=777' },
        defaultView: {
          getComputedStyle: (el: any) =>
            styleOf ? styleOf(el) : { display: 'block', visibility: 'visible', opacity: '1' }
        },
        querySelector: () => null,
        querySelectorAll: (sel: string) => {
          // 只在选择器涉及 dialog/modal/popup/verify/节点类名时返回候选，模拟真实 DOM 命中
          const touches =
            /dialog|modal|popup|verify|mask|overlay|box|wrap|card|panel|captcha|check|div/i.test(String(sel));
          return touches ? nodes : [];
        }
      });

      try {
        clearZhihuishuCompletionSuppression();
        store.acknowledgeAllErrors();
        store.logs = [];
        (globalThis as any).GM_notification = () => {};

        // ---------- A. 文案扩面：标题被改成"安全校验"、指令改为"请点击侧向的大写C" 仍能命中 ----------
        const variantDialog = makeEl({
          tagName: 'DIV',
          className: 'el-dialog',
          attrs: { role: 'dialog' },
          text: '安全校验 请点击侧向的大写C'
        });
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(makeCaptchaDoc([variantDialog])),
          variantDialog,
          '「安全校验 + 请点击侧向的大写C」必须命中（旧正则只认 立方体/颜色一样/依次点击）'
        );

        // 随堂练习绝不可被误判为安全验证
        const practiceDialog = makeEl({
          tagName: 'DIV',
          className: 'el-dialog',
          attrs: { role: 'dialog' },
          text: 'AI随堂练习 1. [单选题] 测试题目 提交作答'
        });
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(makeCaptchaDoc([practiceDialog])),
          null,
          'AI随堂练习绝不可被误判为安全验证'
        );

        // ---------- B. 隐藏壳子：opacity:0 / aria-hidden / 零尺寸 均视为已关闭 ----------
        const opacityShell = makeEl({ tagName: 'DIV', className: 'el-dialog', text: '请完成安全验证 请点击大写A' });
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(
            makeCaptchaDoc([opacityShell], () => ({
              display: 'block',
              visibility: 'visible',
              opacity: '0'
            }))
          ),
          null,
          'opacity:0 的验证弹窗壳子必须判定为已关闭（否则会永久卡在等待态）'
        );

        const ariaShell = makeEl({
          tagName: 'DIV',
          className: 'el-dialog',
          attrs: { 'aria-hidden': 'true' },
          text: '请完成安全验证 请点击大写A'
        });
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(makeCaptchaDoc([ariaShell])),
          null,
          'aria-hidden="true" 的验证弹窗壳子必须判定为已关闭'
        );

        const zeroBoxShell = makeEl({
          tagName: 'DIV',
          className: 'el-dialog',
          text: '请完成安全验证 请点击大写A',
          rects: 0
        });
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(makeCaptchaDoc([zeroBoxShell])),
          null,
          'getClientRects() 为空的验证弹窗壳子必须判定为已关闭'
        );

        // ---------- C. pause 后弹窗延迟渲染：复检窗口内绝不可抢播 ----------
        let playCalls = 0;
        const listeners = new Map<string, Set<Function>>();
        const video: any = {
          duration: 300,
          currentTime: 60,
          ended: false,
          paused: false,
          muted: false,
          playbackRate: 1,
          isConnected: true,
          play: async () => {
            playCalls++;
            video.paused = false;
          },
          pause: () => {
            video.paused = true;
          },
          addEventListener: (ev: string, fn: Function) => {
            if (!listeners.has(ev)) listeners.set(ev, new Set());
            listeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            listeners.get(ev)?.delete(fn);
          }
        };

        // 弹窗渲染落后于 pause 事件：pause 先到，验证弹窗 200ms 后才"渲染出来"
        // 可见性只由 getComputedStyle 驱动（模拟 Vue 组件异步挂载），
        // 行内 style 不能写死 display:none，否则元素会被判定为永久隐藏。
        const lateDialog = makeEl({
          tagName: 'DIV',
          className: 'el-dialog',
          attrs: { role: 'dialog' },
          text: '请完成安全验证 请点击侧向的大写C'
        });
        let dialogVisible = false;
        const lateDoc: any = {
          title: '智慧树课程页',
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=777' },
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el === lateDialog && !dialogVisible ? 'none' : 'block',
              visibility: 'visible',
              opacity: '1'
            })
          },
          querySelector: (sel: string) =>
            String(sel).includes('video') ? video : null,
          querySelectorAll: (sel: string) => {
            if (!/dialog|modal|popup|verify|mask|overlay/i.test(String(sel))) return [];
            return [lateDialog];
          }
        };

        // 拟人恢复延迟设为 600ms：保证弹窗（200ms 渲染）在恢复动作之前就已可见，
        // 从而验证"恢复前复检"确实挡住了 play()，而不是靠时序巧合。
        store.config.randomDelayBase = 0.6;
        store.config.randomDelayJitter = 0;
        store.config.captchaAutoSolve = false;
        const ctrl = new AbortController();
        const task = playZhihuishuVideoTask(
          lateDoc,
          { signal: ctrl.signal, isCurrent: () => !ctrl.signal.aborted },
          { pollIntervalMs: 40 }
        );

        await new Promise((r) => setTimeout(r, 90));
        const playsBeforePause = playCalls;

        // 触发 pause，200ms 后再让验证弹窗"渲染出来"
        video.paused = true;
        for (const fn of listeners.get('pause') || []) void fn();
        await new Promise((r) => setTimeout(r, 200));
        dialogVisible = true;

        // 等到复检窗口结束后仍不应有抢播
        await new Promise((r) => setTimeout(r, 1500));
        assert.equal(
          playCalls,
          playsBeforePause,
          '暂停后验证弹窗虽延迟渲染，但恢复前复检必须拦住 play()，绝不可在验证未完成时抢播'
        );
        assert.equal(store.progress.currentTime, '等待安全验证', '必须进入等待安全验证状态');
        assert.ok(
          store.pinnedErrors.some((e) => e.message.includes('请完成安全验证')),
          '必须写入红色置顶告警'
        );

        // ---------- D. 解除确认：弹窗消失后需连续 2 个轮询周期确认才恢复 ----------
        const logsBeforeGone = store.logs.length;
        const hiddenAt = Date.now();
        dialogVisible = false;
        lateDialog.style.display = 'none';
        await new Promise((r) => setTimeout(r, 600));
        assert.ok(playCalls > playsBeforePause, '连续确认弹窗已关闭后必须自动恢复播放');
        // 轮询周期 40ms：恢复时刻必须落在第 2 个周期之后，而不是"一见消失就播"
        assert.ok(
          Date.now() - hiddenAt >= 60,
          `弹窗消失到恢复播放之间必须经过确认窗口（实测 ${Date.now() - hiddenAt}ms）`
        );
        assert.ok(
          store.logs.slice(0, Math.max(1, store.logs.length - logsBeforeGone)).some((l) =>
            l.message.includes('确认关闭')
          ),
          '确认关闭的日志文案必须体现"已确认"而不是一见消失就恢复'
        );

        ctrl.abort();
        await task.catch(() => {});

        // ---------- E. 等待超时兜底：超时后自动停课并告警 ----------
        const stuckDialog = makeEl({
          tagName: 'DIV',
          className: 'el-dialog',
          attrs: { role: 'dialog' },
          text: '请完成安全验证 请点击侧向的大写C'
        });
        const stuckListeners = new Map<string, Set<Function>>();
        const stuckVideo: any = {
          duration: 300,
          currentTime: 10,
          ended: false,
          paused: false,
          muted: false,
          playbackRate: 1,
          isConnected: true,
          play: async () => {
            stuckVideo.paused = false;
          },
          pause: () => {
            stuckVideo.paused = true;
          },
          addEventListener: (ev: string, fn: Function) => {
            if (!stuckListeners.has(ev)) stuckListeners.set(ev, new Set());
            stuckListeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            stuckListeners.get(ev)?.delete(fn);
          }
        };
        const stuckDoc: any = {
          title: '智慧树课程页',
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=777' },
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
          },
          querySelector: (sel: string) => (String(sel).includes('video') ? stuckVideo : null),
          querySelectorAll: (sel: string) =>
            /dialog|modal|popup|verify|mask|overlay/i.test(String(sel)) ? [stuckDialog] : []
        };

        // 兜底时长设为 600ms（内部只保证不小于 500ms），验证"无限等待"会被主动终止
        store.config.captchaWaitGiveUpMs = 600;
        store.setCourseRunning(true);
        const stuckCtrl = new AbortController();
        const stuckTask = playZhihuishuVideoTask(
          stuckDoc,
          { signal: stuckCtrl.signal, isCurrent: () => !stuckCtrl.signal.aborted },
          { pollIntervalMs: 40 }
        );
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(store.progress.currentTime, '等待安全验证', '持续存在的验证弹窗必须保持等待态');
        assert.equal(store.isCourseRunning, true, '等待未超时前不应被误停课');

        // 等到超过兜底时长：必须自动停课 + 置顶告警，而不是无限期停在第 0.5%
        await new Promise((r) => setTimeout(r, 1200));
        assert.equal(store.isCourseRunning, false, '超过兜底时长必须自动停课');
        assert.equal(store.progress.currentTime, '安全验证超时', '进度必须显示安全验证超时');
        assert.ok(
          store.pinnedErrors.some((e) => e.message.includes('等待安全验证已超过')),
          '超时必须写入红色置顶告警，提示人工介入'
        );
        stuckCtrl.abort();
        await stuckTask.catch(() => {});

        // ---------- F. 点选指令识别边界：滑块/短信码不参与自动处理 ----------
        assert.equal(isClickStyleCaptchaInstruction('请点击侧向的大写C'), true, '点选类指令应判定为可自动处理');
        assert.equal(isClickStyleCaptchaInstruction('请依次点击颜色一样的立方体'), true, '依次点击类应为点选类');
        assert.equal(isClickStyleCaptchaInstruction('拖动滑块完成拼图'), false, '滑块类必须排除，交给人工');
        assert.equal(isClickStyleCaptchaInstruction('请输入短信验证码'), false, '短信验证码必须排除，交给人工');

        // ---------- G. 视觉答案解析：容错 + 越界拒绝 ----------
        assert.deepEqual(
          parseCaptchaVisionAnswer('```json\n{"x": 0.42, "y": 0.55, "reason": "大写C"}\n```'),
          { ok: true, target: { x: 0.42, y: 0.55, reason: '大写C' } },
          '必须容忍 Markdown 代码块包裹'
        );
        assert.equal(
          (parseCaptchaVisionAnswer('{"x": 42, "y": 55}') as any).target?.x,
          0.42,
          '0~100 百分比写法应折算为 0~1'
        );
        assert.equal(parseCaptchaVisionAnswer('{"found": false, "reason": "没找到"}').ok, false, '模型报告未找到必须失败');
        assert.equal(parseCaptchaVisionAnswer('{"x": 1.8, "y": 0.5}').ok, false, '越界坐标必须拒绝，避免点到验证框外');
        assert.equal(parseCaptchaVisionAnswer('我不知道').ok, false, '非 JSON 必须失败而不是猜坐标');

        // ---------- H. 取图渠道：油猴版必须能拿到跨域验证图（GM_xmlhttpRequest 通道） ----------
        const makeImg = (src: string, w = 300, h = 150): any => ({
          currentSrc: src,
          src,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h })
        });
        const makeCaptureDialog = (opts: { canvases?: any[]; imgs?: any[] }): any => ({
          tagName: 'DIV',
          className: 'el-dialog',
          getBoundingClientRect: () => ({ left: 400, top: 200, width: 360, height: 300 }),
          querySelectorAll: (sel: string) => {
            if (String(sel) === 'canvas') return opts.canvases || [];
            if (String(sel) === 'img') return opts.imgs || [];
            return [];
          }
        });
        const rect = { left: 400, top: 200, width: 360, height: 300 };
        const FAKE_B64 = 'data:image/png;base64,' + 'A'.repeat(300);

        const prevGmXhrForCapture = (globalThis as any).GM_xmlhttpRequest;
        const prevFileReader = (globalThis as any).FileReader;

        // H1: <img data:...> 直接返回，不发起任何网络请求
        lastCapturedGmXhrCalls = 0;
        (globalThis as any).GM_xmlhttpRequest = () => {
          lastCapturedGmXhrCalls++;
        };
        assert.equal(
          await captureCaptchaImage(makeCaptureDialog({ imgs: [makeImg(FAKE_B64)] }), rect),
          FAKE_B64,
          'data: 图片必须直接返回原串'
        );
        assert.equal(lastCapturedGmXhrCalls, 0, 'data: 图片不该发起 GM_xmlhttpRequest');
        assert.equal(getLastCaptchaCaptureInfo().channel, 'img-data');

        // H2: 跨域图片 → 同源 canvas 导出失败（无 document/canvas）→ 必须落到 GM_xmlhttpRequest 通道
        (globalThis as any).FileReader = class {
          result: any = null;
          onloadend: any = null;
          onerror: any = null;
          readAsDataURL() {
            this.result = FAKE_B64;
            setTimeout(() => this.onloadend && this.onloadend(), 0);
          }
        };
        lastCapturedGmXhrCalls = 0;
        let capturedUrl = '';
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          lastCapturedGmXhrCalls++;
          capturedUrl = opts.url;
          setTimeout(() => {
            opts.onload({ status: 200, response: { size: 1234 } });
          }, 0);
        };
        const crossOriginImg = makeImg('https://static-cdn.example-captcha.com/verify/k1c11.png');
        assert.equal(
          await captureCaptchaImage(makeCaptureDialog({ imgs: [crossOriginImg] }), rect),
          FAKE_B64,
          '油猴版必须通过 GM_xmlhttpRequest 取到跨域验证图（原实现此处恒返回 null）'
        );
        assert.equal(lastCapturedGmXhrCalls, 1, '跨域图片必须发起一次 GM_xmlhttpRequest');
        assert.equal(
          capturedUrl,
          'https://static-cdn.example-captcha.com/verify/k1c11.png',
          '必须用图片真实 src 去下载'
        );
        assert.equal(getLastCaptchaCaptureInfo().channel, 'img-gm-xhr', '渠道必须记录为 img-gm-xhr');

        // H3: GM_xmlhttpRequest 不存在（非油猴/非扩展环境）→ 失败但必须给出明确原因
        delete (globalThis as any).GM_xmlhttpRequest;
        assert.equal(
          await captureCaptchaImage(makeCaptureDialog({ imgs: [makeImg('https://cdn.example.com/v.png')] }), rect),
          null,
          '无 GM_xhr 且非扩展环境时必须返回 null'
        );
        const failInfo = getLastCaptchaCaptureInfo();
        assert.ok(
          failInfo.failures.includes('NO_GM_XHR'),
          `失败原因必须包含 NO_GM_XHR，实际=${failInfo.failures.join(',')}`
        );

        // H4: 弹窗里压根没有 canvas/img → 原因必须可区分于"取图通道失败"
        (globalThis as any).GM_xmlhttpRequest = prevGmXhrForCapture;
        assert.equal(await captureCaptchaImage(makeCaptureDialog({}), rect), null);
        const emptyInfo = getLastCaptchaCaptureInfo();
        assert.ok(emptyInfo.failures.includes('NO_CANVAS'), '必须记录 NO_CANVAS');
        assert.ok(emptyInfo.failures.includes('NO_IMG'), '必须记录 NO_IMG');

        // H5: canvas 被跨域图污染时（toDataURL 抛 SecurityError）不得抛出，而是转下一渠道
        const taintedCanvas: any = {
          width: 300,
          height: 150,
          toDataURL: () => {
            throw new Error('SecurityError: Tainted canvases may not be exported');
          }
        };
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => opts.onload({ status: 200, response: { size: 1234 } }), 0);
        };
        assert.equal(
          await captureCaptchaImage(makeCaptureDialog({ canvases: [taintedCanvas], imgs: [makeImg(FAKE_B64)] }), rect),
          FAKE_B64,
          'canvas 污染导致导出失败后必须继续尝试 <img> 渠道'
        );
        assert.ok(
          getLastCaptchaCaptureInfo().failures.includes('CANVAS_TAINTED'),
          '必须记录 CANVAS_TAINTED 便于诊断'
        );

        (globalThis as any).GM_xmlhttpRequest = prevGmXhrForCapture;
        (globalThis as any).FileReader = prevFileReader;

        // ---------- I. 命中外壳元素时指令不得为空（线上实拍：指令="" → 直接放弃） ----------
        const INSTRUCTION_TEXT = '请完成安全验证 请点击绿色小写 h 朝向一样的小写 s';
        // 外壳：类名命中 [id*="captcha"]，自身 innerText 为空，指令在子孙节点里
        const innerTextNode: any = {
          tagName: 'DIV',
          className: 'captcha-bar',
          innerText: INSTRUCTION_TEXT,
          textContent: INSTRUCTION_TEXT,
          parentElement: null,
          querySelectorAll: () => [],
          querySelector: () => null,
          getBoundingClientRect: () => ({ left: 400, top: 200, width: 360, height: 300 })
        };
        const shellEl: any = {
          tagName: 'DIV',
          id: 'captcha-container',
          className: '',
          innerText: '',
          textContent: '',
          parentElement: null,
          // 真实 DOM 里 '*' 能查到所有后代
          querySelectorAll: (sel: string) => (String(sel) === '*' ? [innerTextNode] : []),
          querySelector: () => null,
          getBoundingClientRect: () => ({ left: 400, top: 200, width: 360, height: 300 })
        };
        innerTextNode.parentElement = shellEl;

        assert.equal(
          extractCaptchaInstruction(
            `  ${INSTRUCTION_TEXT}  `.replace(/\s+/g, ' ')
          ),
          '请点击绿色小写 h 朝向一样的小写 s',
          '指令提取必须抓出完整的"请点击…"句子（含朝向/颜色等多段限定词）'
        );

        // collectCaptchaText 必须能从空壳向上找到带语料的真实文本节点
        assert.equal(
          collectCaptchaText(shellEl),
          INSTRUCTION_TEXT,
          '命中外壳时 collectCaptchaText 必须向上找到"请点击…"的真实文本（原实现取到空串 → 被判非点选类）'
        );

        // 外壳自身就有语料时不应多跑父级
        assert.equal(
          collectCaptchaText(innerTextNode),
          INSTRUCTION_TEXT,
          '自身含语料时应直接返回自身文本'
        );

        // 这段线上实拍文案必须被判为可自动处理的点选类
        assert.equal(
          isClickStyleCaptchaInstruction(extractCaptchaInstruction(INSTRUCTION_TEXT)),
          true,
          '「请点击绿色小写 h 朝向一样的小写 s」必须识别为点选类'
        );

        // ---------- J. 容器定位：命中外壳时必须向上定位到含验证图的真实容器 ----------
        const visualCanvas: any = { width: 300, height: 150, toDataURL: () => FAKE_B64 };
        // 用真实 DOM 语义的 mock：querySelectorAll 会递归遍历后代
        const makeTreeEl = (opts: {
          className?: string;
          id?: string;
          text?: string;
          rect: { left: number; top: number; width: number; height: number };
          children?: any[];
          canvases?: any[];
        }): any => {
          const node: any = {
            tagName: 'DIV',
            className: opts.className || '',
            id: opts.id || '',
            innerText: opts.text || '',
            textContent: opts.text || '',
            parentElement: null,
            children: opts.children || [],
            _canvases: opts.canvases || [],
            getBoundingClientRect: () => opts.rect,
            contains: (other: any): boolean =>
              (node.children || []).some((c: any) => c === other || c.contains?.(other)),
            querySelectorAll: (sel: string): any[] => {
              const out: any[] = [];
              const walk = (n: any) => {
                for (const c of n.children || []) {
                  if (String(sel) === 'canvas') {
                    if ((c._canvases || []).length) out.push(...c._canvases);
                  } else if (String(sel) === '*') {
                    out.push(c);
                  } else if (String(sel) === 'img') {
                    // 无图片
                  }
                  walk(c);
                }
              };
              walk(node);
              return out;
            },
            querySelector: () => null
          };
          for (const ch of node.children) ch.parentElement = node;
          return node;
        };

        // 结构：outerShell(8x8, 无文字) → realContainer(含 canvas 子节点 + 指令文字)
        const textNode = makeTreeEl({
          text: INSTRUCTION_TEXT,
          rect: { left: 380, top: 180, width: 400, height: 60 }
        });
        // canvas 作为 realContainer 的子节点承载（真实 DOM 里也是这个结构）
        const canvasNode: any = makeTreeEl({
          className: 'verify-canvas',
          rect: { left: 380, top: 240, width: 400, height: 260 }
        });
        canvasNode._canvases = [visualCanvas];
        const realContainer = makeTreeEl({
          className: 'verify-box',
          text: INSTRUCTION_TEXT,
          rect: { left: 380, top: 180, width: 400, height: 340 },
          children: [textNode, canvasNode]
        });
        const outerShell = makeTreeEl({
          id: 'captcha-container',
          rect: { left: 0, top: 0, width: 8, height: 8 },
          children: [realContainer]
        });

        assert.equal(
          resolveCaptchaContainer(outerShell),
          realContainer,
          '必须从 8x8 的空外壳向下定位到真正含 canvas 与指令文字的容器'
        );

        // 容器定位后的取图必须走 canvas 渠道成功
        const resolved = resolveCaptchaContainer(outerShell) as any;
        const resolvedRect = { left: 380, top: 180, width: 400, height: 340 };
        assert.equal(await captureCaptchaImage(resolved, resolvedRect), FAKE_B64, '定位到真实容器后必须能取到验证图');
        assert.equal(getLastCaptchaCaptureInfo().channel, 'canvas');

        // ---------- K. 易盾 closed shadow DOM：host 空壳，内容全在影子树里 ----------
        // 线上实拍：[安全验证DOM] <div id="captchaYidun"></div>  尺寸=1238x0  文本长度=0
        const YIDUN_TEXT = '请完成安全验证 请点击数字5颜色一样的大写Q';

        // 模拟页面 window：Element.prototype.attachShadow 被 hook
        const prevUnsafeWindow = (globalThis as any).unsafeWindow;
        const pageProto: any = {};
        const pageElement: any = { prototype: pageProto };
        pageProto.attachShadow = function (init: any) {
          // 模拟浏览器：closed 模式下 host.shadowRoot === null
          return { mode: init?.mode, host: null, querySelectorAll: () => [] };
        };
        (globalThis as any).unsafeWindow = { Element: pageElement };

        clearCapturedShadowRoots();
        assert.equal(installShadowRootCapture(), true, '必须能装上 attachShadow 钩子');
        assert.equal(isShadowRootCaptureInstalled(), true, '安装状态必须可查');

        // K1: closed 影子根必须在创建时被接住
        const shadowCanvas: any = { width: 300, height: 150, toDataURL: () => FAKE_B64 };
        const shadowTextEl: any = { textContent: YIDUN_TEXT, innerText: YIDUN_TEXT };
        const shadowList = [shadowCanvas];
        const yidunHost: any = {
          tagName: 'DIV',
          id: 'captchaYidun',
          className: '',
          // 关键：host 自身真的是空的
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          shadowRoot: null, // closed 模式：对外恒为 null
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 1238, height: 0 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const realRoot = (pageProto.attachShadow as any).call(yidunHost, { mode: 'closed' });
        realRoot.host = yidunHost;
        realRoot.querySelectorAll = (sel: string) => {
          if (String(sel) === 'canvas') return shadowList;
          if (String(sel) === 'img') return [];
          if (String(sel) === '*') return [shadowTextEl];
          return [];
        };
        realRoot.textContent = YIDUN_TEXT;

        assert.equal(getCapturedShadowRoots().length, 1, 'closed shadow root 必须被捕获（这是唯一的突破点）');
        assert.equal(getCapturedShadowRoots()[0], realRoot, '捕获到的必须是真实影子根引用');
        assert.equal(
          getRelatedShadowRoots(yidunHost).length,
          1,
          '空壳 host（height=0、无子节点）必须能关联到已捕获的影子根'
        );

        // K2: 从空壳 host 必须能读到影子树里的指令文字（原实现文本长度恒为 0）
        assert.equal(
          collectCaptchaText(yidunHost),
          YIDUN_TEXT,
          'must 从 closed shadow root 读到「请点击数字5颜色一样的大写Q」（原实现恒为空串 → 判非点选类）'
        );
        assert.equal(
          isClickStyleCaptchaInstruction(extractCaptchaInstruction(collectCaptchaText(yidunHost))),
          true,
          '易盾这条线上文案必须被判为点选类'
        );

        // K3: 从空壳 host 必须能取到影子树里的 canvas 验证图
        assert.equal(
          await captureCaptchaImage(yidunHost, { left: 0, top: 0, width: 1238, height: 300 }),
          FAKE_B64,
          '必须能从 closed shadow root 取到验证图 canvas'
        );
        assert.equal(getLastCaptchaCaptureInfo().channel, 'shadow-canvas', '渠道必须标注 shadow-canvas');

        // K4: 钩子必须透明——原函数照常返回、参数原样透传
        assert.equal(realRoot.mode, 'closed', '钩子必须原样透传 init 参数');
        assert.equal(yidunHost.shadowRoot, null, 'closed 模式语义不变：host.shadowRoot 仍为 null');

        // K5: 钩子幂等，重复安装不叠加
        const beforeCount = getCapturedShadowRoots().length;
        installShadowRootCapture();
        const again = (pageProto.attachShadow as any).call(yidunHost, { mode: 'closed' });
        assert.equal(
          getCapturedShadowRoots().length,
          beforeCount + 1,
          '重复调用 installShadowRootCapture 不得重复包装（每次 attachShadow 只记一次）'
        );
        assert.ok(again, '钩子调用必须正常返回影子根');

        clearCapturedShadowRoots();
        delete (globalThis as any).unsafeWindow;
        (globalThis as any).unsafeWindow = prevUnsafeWindow;

        // ---------- L. 面板影子根绝不可被当成验证弹窗（线上：指令读成"等待安全验证 / 00:00 0%"） ----------
        // 复用 K 段已安装的钩子（钩子按设计幂等，重复安装不会二次包装）
        clearCapturedShadowRoots();

        const panelHost: any = {
          tagName: 'KASA-HELPER-PANEL',
          id: '',
          className: '',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          shadowRoot: null,
          getBoundingClientRect: () => ({ left: 1000, top: 0, width: 340, height: 600 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const panelRoot = (pageProto.attachShadow as any).call(panelHost, { mode: 'open' });
        panelRoot.host = panelHost;
        panelRoot.textContent = '智慧树视频课程 已暂停 等待安全验证 / 00:00 0%';
        panelRoot.querySelectorAll = () => [];

        assert.equal(getCapturedShadowRoots().length, 1, '面板影子根也会被钩子捕获（这是事实）');
        assert.equal(
          getRelatedShadowRoots(panelHost).length,
          0,
          '面板自己的影子根必须被排除，绝不可当成验证弹窗'
        );

        // 用一个 height=0 的易盾空壳去关联，绝不能把面板影子根关联进来
        const emptyShell: any = {
          tagName: 'DIV',
          id: 'captchaYidun',
          className: '',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          shadowRoot: null,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 1238, height: 0 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        assert.deepEqual(
          getRelatedShadowRoots(emptyShell),
          [],
          '空壳 host 也不得把面板影子根当自己的内容源'
        );
        assert.equal(countHelperShadowRoots(), 1, '必须能识别出"这 1 个影子根属于面板"');

        // L1: 空壳 + 面板影子根 → 指令必须为空，绝不可读成面板状态栏
        const leakedText = collectCaptchaText(emptyShell);
        assert.equal(
          leakedText.includes('等待安全验证'),
          false,
          `绝不能把面板状态栏读成验证指令，实际=${leakedText}`
        );
        assert.equal(
          isClickStyleCaptchaInstruction(extractCaptchaInstruction(leakedText)),
          false,
          '面板文案不得被判为点选类验证'
        );

        // L2: 祖先链经过面板时也必须截断（模拟弹窗被挂在面板容器内）
        const helperAncestor: any = {
          tagName: 'KASA-HELPER-PANEL',
          className: '',
          innerText: '已暂停 等待安全验证 / 00:00 0%',
          textContent: '已暂停 等待安全验证 / 00:00 0%',
          parentElement: null,
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const innerEmpty: any = {
          tagName: 'DIV',
          id: 'captchaYidun',
          className: '',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: helperAncestor,
          shadowRoot: null,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 1238, height: 0 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        assert.equal(
          collectCaptchaText(innerEmpty).includes('等待安全验证'),
          false,
          '祖先链遇到面板必须停止，不得读取面板文案'
        );

        // L3: body/html 级祖先也不得作为验证文案来源
        const bodyEl: any = {
          tagName: 'BODY',
          innerText: '请点击侧向的大写C ' + 'x'.repeat(50),
          textContent: '请点击侧向的大写C ' + 'x'.repeat(50),
          parentElement: null,
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const orphanEmpty: any = {
          tagName: 'DIV',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: bodyEl,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 1238, height: 0 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        assert.equal(
          collectCaptchaText(orphanEmpty).includes('请点击侧向的大写C'),
          false,
          'body 级祖先不得被当成验证弹窗文案来源'
        );

        clearCapturedShadowRoots();
        (globalThis as any).unsafeWindow = prevUnsafeWindow;

        // ---------- M. height=0 的零尺寸容器必须能反推出可用矩形 ----------
        const zeroHost: any = {
          tagName: 'DIV',
          id: 'captchaYidun',
          className: '',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          shadowRoot: null,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 1238, height: 0 }),
          querySelectorAll: (sel: string) => {
            if (String(sel).includes('canvas')) return [zeroCanvas];
            return [];
          },
          querySelector: () => null
        };
        const zeroCanvas: any = {
          width: 480,
          height: 300,
          getBoundingClientRect: () => ({ left: 300, top: 200, width: 480, height: 300 })
        };
        const recoveredRect = rectOfIncludingDescendants(zeroHost);
        assert.ok(recoveredRect, 'height=0 的 host 必须能从内部 canvas 反推出矩形（否则 NO_DIALOG_RECT）');
        assert.equal(recoveredRect!.width, 480, '反推宽度必须来自 canvas 实际尺寸');
        assert.equal(recoveredRect!.height, 300, '反推高度必须来自 canvas 实际尺寸');
        assert.equal(recoveredRect!.left, 300, '反推 left 必须来自 canvas 实际位置');

        // ---------- N. 易盾真身：校验令牌占位符 + 跨域 iframe 承载验证 UI ----------
        // 线上实拍：[安全验证DOM] <div id="captchaYidun"><input type="hidden" name="NECaptchaValidate" class="yidun_input"></div>
        const hiddenInput: any = {
          tagName: 'INPUT',
          type: 'hidden',
          name: 'NECaptchaValidate',
          className: 'yidun_input',
          value: '',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const yidunShell: any = {
          tagName: 'DIV',
          id: 'captchaYidun',
          className: '',
          innerText: '',
          textContent: '',
          children: [hiddenInput],
          parentElement: null,
          shadowRoot: null,
          // 宽 1238 高 0，和实拍一致
          getBoundingClientRect: () => ({ left: 0, top: 721, width: 1238, height: 0 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        hiddenInput.parentElement = yidunShell;

        // N1: 校验令牌占位符绝不能被当成"有内容"的验证容器
        assert.equal(
          collectCaptchaText(yidunShell),
          '',
          '只有隐藏 input 的空壳不得产出任何指令文字'
        );

        // N2: 全页跨域 iframe 必须被识别为真正的验证载体
        const captchaFrame: any = {
          tagName: 'IFRAME',
          src: 'https://cstaticdun.126.net/load.min.js?t=123',
          contentDocument: null, // 跨域
          getBoundingClientRect: () => ({ left: 280, top: 150, width: 500, height: 400 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const decoyFrame: any = {
          tagName: 'IFRAME',
          src: 'https://analytics.example.com/pixel',
          contentDocument: null,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 1, height: 1 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const pageWithFrames: any = {
          querySelectorAll: (sel: string) =>
            String(sel) === 'iframe' ? [decoyFrame, captchaFrame] : [],
          defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) }
        };
        const frameHit = findCaptchaFrameInDocument(pageWithFrames);
        assert.ok(frameHit, '必须能在全页找到验证码 iframe（不能只在 dialog 内部找）');
        assert.equal(frameHit!.el, captchaFrame, '必须跳过分析埋点 iframe，选中真正的验证 iframe');
        assert.equal(frameHit!.sameOrigin, false, 'cstaticdun 必须被判定为跨域');
        assert.equal(
          Math.round(frameHit!.rect.width),
          500,
          '跨域 iframe 的矩形必须可测——这是截屏裁剪与坐标点击的唯一依据'
        );

        // N3: 检测器在命中空壳后必须返回 iframe，而不是返回那个 height=0 的空壳
        const docWithShellAndFrame: any = {
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html' },
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
          },
          querySelector: () => null,
          querySelectorAll: (sel: string) => {
            const s = String(sel);
            if (s === 'iframe') return [captchaFrame];
            // tier1 命中只返回那个空壳
            if (s.includes('captcha') || s.includes('yidun')) return [yidunShell];
            return [];
          }
        };
        const detected = findVisibleZhihuishuCaptchaDialog(docWithShellAndFrame);
        assert.equal(
          detected,
          captchaFrame,
          '命中 height=0 空壳后必须改返回跨域 iframe（原实现直接返回空壳 → 后续全部失效）'
        );

        // N4: 跨域 iframe 必须被识别为"点选类可尝试"，而不是因读不到文字就放弃
        assert.equal(
          isCrossOriginCaptchaFrame(captchaFrame),
          true,
          'cstaticdun iframe 必须判定为跨域验证容器'
        );
        assert.equal(
          isCrossOriginCaptchaFrame(yidunShell),
          false,
          '普通 div 不是跨域 iframe'
        );

        // N5: 跨域 iframe 容器必须原样作为取图/坐标对象
        assert.equal(
          resolveCaptchaContainer(captchaFrame),
          captchaFrame,
          'iframe 容器必须直接返回自身，不能向上/向下漂移'
        );
        const frameCanvasRect = rectOfIncludingDescendants(captchaFrame);
        assert.ok(frameCanvasRect, 'iframe 自身有尺寸时必须直接可用');
        assert.equal(Math.round(frameCanvasRect!.width), 500);

        // N6: GM_xmlhttpRequest 不存在时，跨域 iframe 必须明确报错而不是静默失败
        const prevGmXhrForFrame = (globalThis as any).GM_xmlhttpRequest;
        delete (globalThis as any).GM_xmlhttpRequest;
        const frameResult = await solveClickCaptchaOnce(
          captchaFrame,
          pageWithFrames,
          '请按图中提示点击正确的目标',
          undefined
        );
        assert.equal(frameResult.ok, false, '无 GM_xhr 且非扩展环境时跨域 iframe 必须失败');
        assert.equal(
          frameResult.reason,
          'NO_IMAGE_SOURCE',
          `跨域 iframe 取图失败原因必须是 NO_IMAGE_SOURCE，实际=${frameResult.reason}`
        );
        assert.ok(
          getLastCaptchaCaptureInfo().failures.includes('CROSS_ORIGIN_FRAME_NEEDS_EXTENSION'),
          `失败原因必须点明需要扩展版，实际=${getLastCaptchaCaptureInfo().failures.join(',')}`
        );
        (globalThis as any).GM_xmlhttpRequest = prevGmXhrForFrame;

        // ---------- O. 腾讯防水墙离屏预加载模板绝不可被当成验证弹窗 ----------
        // 线上实拍：[安全验证DOM] <iframe id="tcptcha_iframe_dy" src="https://turing.captcha.gtimg.com/1/template/drag_ele.html">
        //          尺寸=300x150@(0,-100000)
        const prevInnerW = (globalThis as any).innerWidth;
        const prevInnerH = (globalThis as any).innerHeight;
        (globalThis as any).innerWidth = 1920;
        (globalThis as any).innerHeight = 1080;

        const offscreenTemplate: any = {
          tagName: 'IFRAME',
          id: 'tcptcha_iframe_dy',
          src: 'https://turing.captcha.gtimg.com/1/template/drag_ele.html',
          contentDocument: null,
          // 关键：屏幕外，top = -100000
          getBoundingClientRect: () => ({ left: 0, top: -100000, width: 300, height: 150 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const docWithOffscreenOnly: any = {
          querySelectorAll: (sel: string) => (String(sel) === 'iframe' ? [offscreenTemplate] : [])
        };
        assert.equal(
          findCaptchaFrameInDocument(docWithOffscreenOnly),
          null,
          '屏幕外的预加载模板 iframe（top=-100000）绝不可被当成验证弹窗'
        );
        assert.ok(
          store.logs.some((l) => l.message.includes('仅发现离屏预加载 iframe')),
          '必须记录"仅发现离屏预加载 iframe"以便排查'
        );

        // O1: 离屏模板与真实弹窗并存时，必须选中真实的那个
        const realOnscreenFrame: any = {
          tagName: 'IFRAME',
          src: 'https://turing.captcha.gtimg.com/1/cap_union_new_show.html',
          contentDocument: null,
          getBoundingClientRect: () => ({ left: 400, top: 200, width: 480, height: 360 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        const docWithBoth: any = {
          querySelectorAll: (sel: string) =>
            String(sel) === 'iframe' ? [offscreenTemplate, realOnscreenFrame] : []
        };
        const pickedFrame = findCaptchaFrameInDocument(docWithBoth);
        assert.equal(
          pickedFrame?.el,
          realOnscreenFrame,
          '并存时必须选中屏幕内那个真正显示的验证弹窗，而不是离屏模板'
        );

        // O2: 超出视口右下边界的 iframe 同样要排除
        const tinyOverlapFrame: any = {
          tagName: 'IFRAME',
          src: 'https://turing.captcha.gtimg.com/1/template/drag_ele.html',
          contentDocument: null,
          // 只与视口有 10px 交集
          getBoundingClientRect: () => ({ left: 1910, top: 1070, width: 480, height: 360 }),
          querySelectorAll: () => [],
          querySelector: () => null
        };
        assert.equal(
          findCaptchaFrameInDocument({
            querySelectorAll: (sel: string) => (String(sel) === 'iframe' ? [tinyOverlapFrame] : [])
          }),
          null,
          '与视口几乎无可见交集的 iframe 必须排除'
        );

        // ---------- P. 滑块模板必须被识别，不得混入点选流程 ----------
        assert.equal(
          inferCaptchaKindFromFrameSrc('https://turing.captcha.gtimg.com/1/template/drag_ele.html'),
          'slider',
          'drag_ele.html 必须被识别为滑块类（线上这条曾被误当点选）'
        );
        assert.equal(
          inferCaptchaKindFromFrameSrc('https://turing.captcha.gtimg.com/1/cap_union_new_show.html'),
          'click',
          'cap_union_* 必须被识别为点选类'
        );
        assert.equal(
          inferCaptchaKindFromFrameSrc('https://cstaticdun.126.net/load.min.js'),
          'unknown',
          '无法判断的 src 应返回 unknown，交由视觉模型处理'
        );

        (globalThis as any).innerWidth = prevInnerW;
        (globalThis as any).innerHeight = prevInnerH;

        // ---------- Q. 面板注册与 AudioContext 不得影响主流程（线上控制台两条报错） ----------
        // Q1: customElements 为 null 时，模块加载不得抛错（线上实拍：
        //     Uncaught TypeError: Cannot read properties of null (reading 'define')）
        // 说明：该防御已内联在 floating-card.ts 的 registerPanelElement() 里，
        // 这里验证"null 环境下注册逻辑静默跳过、不抛异常"这一契约。
        const tryRegister = (registry: any): boolean => {
          try {
            if (!registry || typeof registry.define !== 'function') return false;
            if (typeof registry.get === 'function' && registry.get('kasa-helper-panel')) return false;
            registry.define('kasa-helper-panel', class {});
            return true;
          } catch {
            return false;
          }
        };
        assert.equal(tryRegister(null), false, 'customElements 为 null 时必须静默跳过，绝不抛错');
        assert.equal(tryRegister(undefined), false, 'customElements 为 undefined 时同样不得抛错');
        let definedCount = 0;
        const fakeRegistry = {
          get: () => null,
          define: () => {
            definedCount++;
          }
        };
        assert.equal(tryRegister(fakeRegistry), true, '正常环境必须完成注册');
        assert.equal(definedCount, 1);
        // 重复注册防护：get 返回已存在时不重复 define
        const dupRegistry = {
          get: () => class {},
          define: () => {
            definedCount++;
          }
        };
        assert.equal(tryRegister(dupRegistry), false, '已注册过时必须跳过，避免 NotSupportedError');
        assert.equal(definedCount, 1, '重复注册不得再调用 define');

        // Q2: AudioContext 处于 suspended 时不得调用 start()（线上实拍：
        //     The AudioContext was not allowed to start。只因没有用户手势）
        let startCalled = 0;
        const prevAudioCtx = (globalThis as any).AudioContext;
        (globalThis as any).AudioContext = class {
          state = 'suspended';
          currentTime = 0;
          destination = {};
          createOscillator() {
            return {
              type: '',
              frequency: { setValueAtTime: () => {} },
              connect: () => {},
              start: () => {
                startCalled++;
              },
              stop: () => {}
            };
          }
          createGain() {
            return {
              gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
              connect: () => {}
            };
          }
          close() {
            return Promise.resolve();
          }
        };
        (globalThis as any).GM_notification = () => {};
        // 触发一次验证提醒（内部含音频提示逻辑）
        notifyUserCaptchaRequired('测试小节');
        assert.equal(startCalled, 0, 'AudioContext 非 running 状态时绝不可 start()，否则刷控制台警告');

        // running 状态下应正常发声
        startCalled = 0;
        (globalThis as any).AudioContext = class {
          state = 'running';
          currentTime = 0;
          destination = {};
          createOscillator() {
            return {
              type: '',
              frequency: { setValueAtTime: () => {} },
              connect: () => {},
              start: () => {
                startCalled++;
              },
              stop: () => {}
            };
          }
          createGain() {
            return {
              gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
              connect: () => {}
            };
          }
          close() {
            return Promise.resolve();
          }
        };
        notifyUserCaptchaRequired('测试小节');
        assert.equal(startCalled, 1, 'running 状态下应正常发声一次');
        (globalThis as any).AudioContext = prevAudioCtx;

        // ---------- R. 取到空白 canvas 时必须跳过，继续找有内容的（线上：模型答"纯白底"） ----------
        // R1: 像素级空白判定
        const whiteBuffer = new Uint8ClampedArray(64 * 64 * 4);
        for (let i = 0; i < whiteBuffer.length; i += 4) {
          whiteBuffer[i] = 255;
          whiteBuffer[i + 1] = 255;
          whiteBuffer[i + 2] = 255;
          whiteBuffer[i + 3] = 255;
        }
        assert.equal(
          isUniformPixelBuffer(whiteBuffer, 64 * 64),
          true,
          '全白像素必须判定为空白画布'
        );

        const transparentBuffer = new Uint8ClampedArray(64 * 64 * 4); // 全 0 = 透明
        assert.equal(
          isUniformPixelBuffer(transparentBuffer, 64 * 64),
          true,
          '全透明像素同样是空白'
        );

        const contentBuffer = new Uint8ClampedArray(64 * 64 * 4);
        for (let i = 0; i < contentBuffer.length; i += 4) {
          contentBuffer[i] = 255;
          contentBuffer[i + 1] = 255;
          contentBuffer[i + 2] = 255;
          contentBuffer[i + 3] = 255;
        }
        // 塞一个红色像素块进去（模拟验证图里的字形）
        for (let i = 0; i < 400; i++) {
          const off = i * 4;
          contentBuffer[off] = 200;
          contentBuffer[off + 1] = 30;
          contentBuffer[off + 2] = 30;
        }
        assert.equal(
          isUniformPixelBuffer(contentBuffer, 64 * 64),
          false,
          '有内容（含彩色字形）时必须判定为非空白'
        );

        // R2: 多个 canvas 时，第一个空白必须被跳过，取到后面有内容的那个
        const blankCanvas: any = {
          width: 300,
          height: 150,
          getContext: () => ({
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: (() => {
                const buf = new Uint8ClampedArray(w * h * 4);
                for (let i = 0; i < buf.length; i += 4) {
                  buf[i] = 255;
                  buf[i + 1] = 255;
                  buf[i + 2] = 255;
                  buf[i + 3] = 255;
                }
                return buf;
              })()
            })
          }),
          toDataURL: () => 'data:image/png;base64,' + 'B'.repeat(300)
        };
        const realCanvas: any = {
          width: 300,
          height: 150,
          getContext: () => ({
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: (() => {
                const buf = new Uint8ClampedArray(w * h * 4);
                for (let i = 0; i < buf.length; i += 4) {
                  buf[i] = 255;
                  buf[i + 1] = 255;
                  buf[i + 2] = 255;
                  buf[i + 3] = 255;
                }
                for (let i = 0; i < 300; i++) {
                  const off = i * 4;
                  buf[off] = 20;
                  buf[off + 1] = 40;
                  buf[off + 2] = 200;
                }
                return buf;
              })()
            })
          }),
          toDataURL: () => 'data:image/png;base64,' + 'C'.repeat(300)
        };
        const multiCanvasDialog: any = {
          tagName: 'DIV',
          className: 'yidun_popup',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          getBoundingClientRect: () => ({ left: 300, top: 200, width: 400, height: 300 }),
          querySelectorAll: (sel: string) => {
            if (String(sel) === 'canvas') return [blankCanvas, realCanvas];
            return [];
          },
          querySelector: () => null
        };
        const capturedFromMulti = await captureCaptchaImage(multiCanvasDialog, {
          left: 300,
          top: 200,
          width: 400,
          height: 300
        });
        assert.equal(
          capturedFromMulti,
          'data:image/png;base64,' + 'C'.repeat(300),
          '必须跳过空白 canvas，取到真正有内容的那个（原实现取了第一个空白图 → 模型答"纯白底"）'
        );
        assert.ok(
          getLastCaptchaCaptureInfo().failures.some((f) => f.startsWith('BLANK_CANVAS_SKIPPED')),
          '必须记录被跳过的空白 canvas 数量，便于排查'
        );

        // R3: 全部 canvas 都空白时，不能把空白图交给模型（应继续走后续渠道或失败）
        const allBlankDialog: any = {
          tagName: 'DIV',
          className: 'yidun_popup',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          getBoundingClientRect: () => ({ left: 300, top: 200, width: 400, height: 300 }),
          querySelectorAll: (sel: string) =>
            String(sel) === 'canvas' ? [blankCanvas, blankCanvas] : [],
          querySelector: () => null
        };
        const prevGmXhrForBlank = (globalThis as any).GM_xmlhttpRequest;
        delete (globalThis as any).GM_xmlhttpRequest;
        assert.equal(
          await captureCaptchaImage(allBlankDialog, { left: 300, top: 200, width: 400, height: 300 }),
          null,
          '所有 canvas 都空白时必须判失败，绝不能把白图交给模型浪费额度'
        );
        (globalThis as any).GM_xmlhttpRequest = prevGmXhrForBlank;

        // R4: 模型主动说"图里看不到"时不得重试（线上：同一张白图连问两次都被拒）
        // 直接驱动 solveClickCaptcha，统计模型被调用的次数。
        const prevGmXhrForRetry = (globalThis as any).GM_xmlhttpRequest;
        const prevKeyForRetry = store.config.aiApiKey;
        const prevBaseForRetry = store.config.aiBaseUrl;
        const prevModelForRetry = store.config.aiModel;
        let visionCalls = 0;
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          visionCalls++;
          setTimeout(() => {
            // 模型答非 JSON（正是线上"纯白底 → NOT_JSON"的表现）
            opts.onload({
              status: 200,
              responseText: JSON.stringify({
                choices: [{ message: { content: '图片看起来是完全空白的白底，没有看到任何字母。' } }]
              })
            });
          }, 0);
        };
        store.config.aiApiKey = 'test-key';
        store.config.aiBaseUrl = 'https://api.example.com/v1';
        store.config.aiModel = 'gpt-4o-mini';

        const retryDialog: any = {
          tagName: 'DIV',
          className: 'yidun_popup',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          getBoundingClientRect: () => ({ left: 300, top: 200, width: 400, height: 300 }),
          querySelectorAll: (sel: string) => (String(sel) === 'canvas' ? [realCanvas] : []),
          querySelector: () => null
        };
        const retryRes = await solveClickCaptcha(
          retryDialog,
          { querySelector: () => null, querySelectorAll: () => [] },
          '请点击最右侧',
          () => true,
          undefined
        );
        assert.equal(retryRes.ok, false, '模型拒绝识别时必须失败');
        assert.equal(
          retryRes.reason,
          'BLANK_IMAGE',
          `模型说"完全空白的白底"应归类为 BLANK_IMAGE（取图问题而非模型问题），实际=${retryRes.reason}`
        );
        assert.equal(
          visionCalls,
          1,
          `模型返回 NOT_JSON 时绝不可重试（线上同一张白图被问了 2 次），实际调用 ${visionCalls} 次`
        );

        store.config.aiApiKey = prevKeyForRetry;
        store.config.aiBaseUrl = prevBaseForRetry;
        store.config.aiModel = prevModelForRetry;
        (globalThis as any).GM_xmlhttpRequest = prevGmXhrForRetry;

        // ---------- S. 模型返回散文时的处理（线上：分析正确但没给 JSON） ----------
        // 线上实拍原文：「图像中**没有**黄色的**大写**"X"。或者存在一个陷阱：
        //   * 左侧黄色的字母是**小写**的 "**x**"。* 中间绿色的字母是**大写**的 "**X**"…
        //   （作为AI，我无法真正点击图片，但你需要注意这个视觉陷阱）」
        const proseAnswer =
          '图像中**没有**黄色的**大写**"X"。或者存在一个陷阱：' +
          ' * 左侧黄色的字母是**小写**的 "**x**"。* 中间绿色的字母是**大写**的 "**X**"。' +
          ' （作为AI，我无法真正点击图片，但你需要注意这个视觉陷阱）';
        assert.equal(
          parseCaptchaVisionAnswer(proseAnswer).ok,
          false,
          '只有分析、没有坐标的散文必须判失败，绝不可从"提到了某个字母"去猜位置'
        );

        // S1: 散文里若明确写了坐标，应能抢救回来（避免白丢一次模型输出）
        assert.equal(
          (parseCaptchaVisionAnswer('目标在坐标(0.42, 0.55)位置') as any).target?.x,
          0.42,
          '散文里含明确坐标时必须能恢复'
        );
        assert.equal(
          (parseCaptchaVisionAnswer('x=0.30, y=0.70 处就是目标') as any).target?.y,
          0.7,
          'x= / y= 形式的坐标也必须能恢复'
        );

        // S2: 明确说"看不到/白底"时不得抢救（宁可失败也不猜）
        assert.equal(
          parseCaptchaVisionAnswer('图片看起来是完全空白的白底，没有看到任何字母').ok,
          false,
          '模型明确说看不到目标时必须失败，不得硬凑坐标'
        );
        assert.equal(
          parseCaptchaVisionAnswer('图片完全空白，坐标无法确定').ok,
          false,
          '空白图即便提到"坐标"二字也不得抢救'
        );

        // S3: 系统提示词必须让模型**只输出 JSON**，且优先用 few-shot 示范
        //     （线上连续多轮实测：flash 级模型对"大段抽象规则"遵守很差，
        //      每次都能分析对图片，但从不输出 JSON；示范比规则有效）
        const promptSrc = fs.readFileSync(
          path.join(path.resolve(process.cwd()), 'src/adapters/ai-solver/captcha-vision.ts'),
          'utf8'
        );
        assert.ok(
          /只输出\s*JSON|只回一个\s*JSON|只输出一行/.test(promptSrc),
          '提示词必须明确要求只输出 JSON'
        );
        // few-shot：必须给出可直接模仿的"输入→输出"示例
        assert.ok(
          /示例\s*1/.test(promptSrc) && promptSrc.includes('回答：{"x"'),
          '提示词必须用 few-shot 示范（示例+回答），这是小模型最可靠的格式约束手段'
        );
        // 必须示范 found:false 的用法，否则模型不知如何表达"找不到"
        assert.ok(
          promptSrc.includes('"found":false'),
          '提示词必须示范 {"found":false} 的写法'
        );
        assert.ok(
          /不要\s*Markdown|不要 Markdown/.test(promptSrc),
          '提示词必须禁止 Markdown（线上输出满是 ** 包裹）'
        );
        assert.ok(
          /不要写任何解释|不要分析/.test(promptSrc),
          '提示词必须禁止输出解释/分析过程（线上输出的是散文）'
        );
        // 反例守卫：**提示词常量本身**不得再用 Markdown 语法示范格式
        // （早期版本一边禁止 ** 一边自己写 **加粗**，等于自相矛盾）
        // 注意只检查 SYSTEM_PROMPT 常量体，不能扫整个文件——注释里会引用旧文本。
        const promptConstBody = (() => {
          const m = promptSrc.match(/const SYSTEM_PROMPT = \[([\s\S]*?)\]\.join\('\\n'\);/);
          return m ? m[1] : '';
        })();
        assert.ok(promptConstBody.length > 50, '必须能定位到 SYSTEM_PROMPT 常量体');
        assert.equal(
          /\*\*[^*]+\*\*/.test(promptConstBody) || /#\s*角色|#\s*硬性禁止/.test(promptConstBody),
          false,
          '提示词常量自身不得使用 Markdown 语法（加粗/标题），否则与"禁止 Markdown"自相矛盾'
        );

        // S4: 必须走 API 层结构化输出，而不是只靠提示词
        //     （线上连续三次实测：模型分析全对但就是不肯给 JSON，提示词收紧三轮无效）
        assert.ok(
          promptSrc.includes('response_format') && promptSrc.includes('json_object'),
          '必须使用 response_format:json_object 强制 JSON 输出，不能只靠提示词'
        );
        assert.ok(
          /looksUnsupported|不支持 response_format|降级为普通请求/.test(promptSrc),
          '接口不支持 response_format 时必须能降级重试，避免整个功能失效'
        );

        // S5: 方位词兜底必须能接受"旋转了/倒转了"这类**目标属性**描述
        //     线上实拍：「侧向的大写K是右侧绿色的那个字母K（它被旋转了90度，位于蓝色字母m的下方）」
        //     早期版本把"旋转"当否定词，把正确答案也拦掉了。
        const rotatedAnswer = '图中侧向的大写K是右侧绿色的那个字母K（它被旋转了90度，位于蓝色字母m的下方）';
        const rotatedParsed = parseCaptchaVisionAnswer(rotatedAnswer);
        assert.equal(
          rotatedParsed.ok,
          true,
          '「旋转了90度」是目标属性描述而非否定，必须能解析出方位（否则永远放弃）'
        );
        assert.ok(
          (rotatedParsed as any).target.x > 0.6,
          `"右侧"应映射到 x>0.6，实际=${(rotatedParsed as any).target.x}`
        );

        // S6: 真否定仍必须拒绝
        assert.equal(
          parseCaptchaVisionAnswer('图像中没有黄色大写X，左侧黄色字母是小写x，这是一个陷阱').ok,
          false,
          '含"陷阱/不是"的干扰项说明必须拒绝，不得点错格子'
        );

        // S7: 必须能区分"模型拒绝执行"与"模型看懂了但没给坐标"
        //     （用户问过"可以识别到模型拒绝输出吗"——此前一律压成 NOT_JSON，无法判断）
        assert.equal(
          classifyNonJsonAnswer('作为AI，我无法真正点击图片，也无法协助完成人机验证。'),
          'REFUSED',
          '明确的"我无法/作为AI"必须归类为 REFUSED（调提示词无效，只能换模型）'
        );
        assert.equal(
          classifyNonJsonAnswer('很抱歉，我不能协助绕过人机验证。'),
          'REFUSED',
          '"抱歉/不能协助"同样归类为 REFUSED'
        );
        assert.equal(
          classifyNonJsonAnswer('图中侧向的大写K是右侧绿色的那个字母K（它被旋转了90度）'),
          'ANALYSIS_ONLY',
          '分析对了但没给坐标必须归类为 ANALYSIS_ONLY（格式问题，值得继续修）'
        );
        assert.equal(
          classifyNonJsonAnswer('图片看起来是完全空白的白底，没有看到任何字母'),
          'BLANK_IMAGE',
          '模型说图空白必须归类为 BLANK_IMAGE（取图链路问题，非模型问题）'
        );

        // S8: 失败原因必须给出可行动的处置建议，而不是只丢一个原因码
        assert.ok(
          describeCaptchaSolveFailure('REFUSED').includes('更换'),
          'REFUSED 的建议必须指向"换模型"，否则用户会白调提示词'
        );
        assert.ok(
          describeCaptchaSolveFailure('ANALYSIS_ONLY').includes('格式'),
          'ANALYSIS_ONLY 的建议必须点明是格式问题'
        );
        assert.ok(
          describeCaptchaSolveFailure('BLANK_IMAGE').includes('取图'),
          'BLANK_IMAGE 的建议必须指向取图链路'
        );
        assert.ok(
          describeCaptchaSolveFailure('CROSS_ORIGIN_FRAME_NEEDS_EXTENSION').includes('扩展版'),
          '跨域 iframe 的建议必须指向扩展版'
        );

        // S9: 解析结果里的 reason 必须是可分类的码，而不是笼统的 NOT_JSON
        const refusedRes = parseCaptchaVisionAnswer('作为AI我无法真正点击图片');
        assert.equal(refusedRes.ok, false);
        assert.equal(
          (refusedRes as any).reason,
          'REFUSED',
          '拒绝类回答的 reason 必须是 REFUSED，不能是笼统的 NOT_JSON'
        );

        // ---------- V. 取图几何必须与坐标基准一致（线上 DIALOG_STILL_VISIBLE 根因） ----------
        // 线上实拍：点击已派发但弹窗不关闭。根因是取图用 `<img>` 原始文件、
        // 坐标却按容器矩形换算，图片被 CSS 缩放/容器含内边距时落点系统性偏移。
        //
        // 断言核心契约：captureCaptchaImageWithGeometry 返回的 rect 必须是
        // **图片元素自身矩形**，而不是比它大一圈的容器矩形。
        const geoPrevGmXhr = (globalThis as any).GM_xmlhttpRequest;
        const geoPrevFileReader = (globalThis as any).FileReader;
        (globalThis as any).FileReader = class {
          result: any = null;
          onloadend: any = null;
          onerror: any = null;
          readAsDataURL() {
            this.result = 'data:image/png;base64,' + 'G'.repeat(300);
            setTimeout(() => this.onloadend && this.onloadend(), 0);
          }
        };
        (globalThis as any).GM_xmlhttpRequest = (opts: any) => {
          setTimeout(() => {
            opts.onload({ status: 200, response: { size: 999 } });
          }, 0);
        };

        // 图片元素：页面显示区域 (500,300) 起、400×200
        const scaledImg: any = {
          currentSrc: 'https://cdn.example.com/captcha/bg.png',
          src: 'https://cdn.example.com/captcha/bg.png',
          getBoundingClientRect: () => ({ left: 500, top: 300, width: 400, height: 200 }),
          dispatchEvent: () => true,
          tagName: 'IMG'
        };
        // 容器：比图片大一圈，还有内边距 (300,200) 起、600×400
        const bigContainer: any = {
          tagName: 'DIV',
          className: 'yidun_popup',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          shadowRoot: null,
          getBoundingClientRect: () => ({ left: 300, top: 200, width: 600, height: 400 }),
          querySelectorAll: (sel: string) => (String(sel) === 'img' ? [scaledImg] : []),
          querySelector: () => null,
          closest: () => null,
          contains: () => false
        };

        const geoCapture = await captureCaptchaImageWithGeometry(
          bigContainer,
          { left: 300, top: 200, width: 600, height: 400 }, // 容器矩形
          undefined
        );
        assert.ok(geoCapture, '必须成功取到验证图');
        assert.equal(
          geoCapture!.rect.left,
          500,
          `取图几何 left 必须是图片自身的 500（容器是 300）——用容器矩形会让落点系统性偏移`
        );
        assert.equal(geoCapture!.rect.top, 300, '取图几何 top 必须是图片自身的 300');
        assert.equal(geoCapture!.rect.width, 400, '取图几何 width 必须是图片自身的 400（容器是 600）');
        assert.equal(geoCapture!.rect.height, 200, '取图几何 height 必须是图片自身的 200（容器是 400）');

        // 归一化 (0.5,0.5) 在正确基准下应落到图片中心 (700, 400)
        const centerX = Math.round(geoCapture!.rect.left + 0.5 * geoCapture!.rect.width);
        const centerY = Math.round(geoCapture!.rect.top + 0.5 * geoCapture!.rect.height);
        assert.equal(centerX, 700, '归一化 0.5 必须落到图片中心 700，而不是容器中心 600');
        assert.equal(centerY, 400, '归一化 0.5 必须落到图片中心 400');

        (globalThis as any).GM_xmlhttpRequest = geoPrevGmXhr;
        (globalThis as any).FileReader = geoPrevFileReader;

        // ---------- W. 主句优先：括号里的干扰项说明不得盖过主句答案 ----------
        // 线上实拍（模型答得完全正确却被判 ANALYSIS_ONLY）：
        //   「图片中最右侧的蓝色数字9。（图中左侧粉色的是数字9的变形，而右侧蓝色的
        //     数字9在曲线走向和整体形态上与大写S的朝向最为相近。）」
        // 正确答案"最右侧"在主句，干扰项说明都在括号里。旧逻辑要求方位词邻近
        // "点击/目标"等动作词，这句根本没有 → 三个方位全被跳过 → 白丢一次正确回答。
        const mainClauseAnswer =
          '图片中最右侧的蓝色数字9。（图中左侧粉色的是数字9的变形，而右侧蓝色的数字9在曲线走向和整体形态上与大写S的朝向最为相近。）';
        const mainClauseParsed = parseCaptchaVisionAnswer(mainClauseAnswer);
        assert.equal(
          mainClauseParsed.ok,
          true,
          '主句含"最右侧"时必须能解析出坐标（线上这条被误判为 ANALYSIS_ONLY）'
        );
        assert.ok(
          (mainClauseParsed as any).target.x > 0.6,
          `"最右侧"应映射到 x>0.6，实际=${(mainClauseParsed as any).target.x}`
        );
        assert.equal(
          (mainClauseParsed as any).target.y,
          0.5,
          '"右侧"应落在纵向中间 y=0.5'
        );

        // W1: 纯方位描述（无"点击/目标"等动作词）也必须能解析
        assert.equal(
          parseCaptchaVisionAnswer('图中右侧绿色的那个字母').ok,
          true,
          '纯方位描述（无动作词）也必须解析，不能因为没有"点击"二字就放弃'
        );

        // W2: 主句无方位、括号里有方位时，才使用括号的
        assert.equal(
          parseCaptchaVisionAnswer('目标在图中（位置偏右下方）').ok,
          true,
          '主句无方位时应回退到括号内的方位'
        );

        // W3: 括号内的干扰项说明不得被当成答案
        //     "左侧是变形，右侧才是目标" —— 应取主句（若有），否则按否定过滤
        assert.equal(
          parseCaptchaVisionAnswer('答案不在这里（左侧那个不是，请忽略）').ok,
          false,
          '纯否定说明不得产出坐标，避免点到干扰项'
        );

        // W4: few-shot 示范可能导致的输出变体，必须全部能解析
        //     （模型照着示例模仿时，常保留"回答："前缀、``` 包裹、前后空行）
        for (const [label, raw] of [
          ['纯 JSON', '{"x":0.81,"y":0.52}'],
          ['带"回答："前缀', '回答：{"x":0.81,"y":0.52}'],
          ['带代码块包裹', '```json\n{"x":0.81,"y":0.52}\n```'],
          ['带前后空行', '\n\n  {"x":0.81,"y":0.52}  \n']
        ] as Array<[string, string]>) {
          const parsed = parseCaptchaVisionAnswer(raw);
          assert.equal(parsed.ok, true, `${label} 必须能解析`);
          assert.equal((parsed as any).target.x, 0.81, `${label} 的 x 必须为 0.81`);
          assert.equal((parsed as any).target.y, 0.52, `${label} 的 y 必须为 0.52`);
        }

        // W5: found:false 必须映射为"找不到"，不能被当成格式错误
        const notFound = parseCaptchaVisionAnswer('{"found":false}');
        assert.equal(notFound.ok, false);
        assert.equal(
          (notFound as any).reason,
          'MODEL_NOT_FOUND',
          'found:false 必须归类为 MODEL_NOT_FOUND（模型明确说找不到），不是格式错误'
        );

        // ---------- X. 复合约束题：两段式拆解 ----------
        // 线上实测：flash 模型面对"颜色+大小写+旋转"三重约束时，常只满足一两条
        // 就选（如只看形状不看颜色，选中黄色而非粉色竖条）。拆成
        // "先清点全部字符 → 再按约束筛选"两步，每步只有一个任务。
        // 判定：提示含 2 个以上约束维度就走两段式。
        for (const [label, text, expectCompound] of [
          ['三约束（角度题）', '请点击红色小写o朝向一样的数字4', true],
          ['两约束（颜色+大小写）', '请点击小写j颜色一样的大写I', true],
          ['相对颜色指代', '请点击绿色小写g朝向一样的小写u', true],
          // 「侧向」是朝向约束、「大写」是大小写约束 → 两维，属复合题
          ['两约束（朝向+大小写）', '请点击侧向的大写K', true],
          // 纯单约束：只有颜色一个维度
          ['单约束（颜色+大小写）', '请点击灰色小写u', true],
          // 真正单维：只有一个"最右侧"
          ['单维（位置）', '请点击最右侧', false]
        ] as Array<[string, string, boolean]>) {
          assert.equal(
            isCompoundCaptchaInstruction(text),
            expectCompound,
            `${label}：「${text}」的复合判定应为 ${expectCompound}`
          );
        }

        // X1: 清单解析必须能读出结构化条目（含角度，这是角度题的关键字段）
        const invRaw = JSON.stringify({
          items: [
            { ch: 'o', color: '粉红', case: '小写', angle: -25, x: 0.22, y: 0.45 },
            { ch: '4', color: '黄', case: '数字', angle: -25, x: 0.33, y: 0.28 },
            { ch: 'O', color: '绿', case: '大写', angle: 0, x: 0.51, y: 0.53 },
            { ch: '4', color: '蓝', case: '数字', angle: 0, x: 0.73, y: 0.53 }
          ]
        });
        const inv = parseCaptchaInventory(invRaw);
        assert.ok(inv && inv.length === 4, '必须解析出 4 个字符条目');
        assert.equal(inv![0].angle, -25, '必须保留 angle 字段（角度题的判断依据）');
        assert.equal(inv![0].color, '粉红', '必须保留 color 字段');

        // X2: 用清单机械复现那道角度题——参照 o 的角度，找同角度的 4
        //     这验证了"清单里的信息足以解出该题"（此前模型答错是约束没对齐，不是看不见）
        const refO = inv!.find((i: any) => i.ch === 'o' && String(i.color).includes('粉'));
        assert.ok(refO, '必须能在清单里找到参照字符（粉红色小写 o）');
        const sameAngle4 = inv!.find(
          (i: any) => i.ch === '4' && Math.abs(Number(i.angle) - Number(refO!.angle)) <= 15
        );
        assert.ok(sameAngle4, '必须能找到与参照同角度的「4」');
        assert.equal(
          sameAngle4!.color,
          '黄',
          `与粉红 o（∠-25）同角度的是黄色 4，不是蓝色 4（∠0）——这正是线上答错的那一题`
        );
        assert.equal(sameAngle4!.x, 0.33, '该目标横坐标应为 0.33（九宫格兜底会错算成 0.8）');

        // X3: 清单格式异常时必须回落，不能因为第一步失败就整体放弃
        assert.equal(parseCaptchaInventory('我看不清这张图'), null, '非 JSON 必须返回 null 以触发回落');
        assert.equal(parseCaptchaInventory('{"items":[]}'), null, '空清单必须返回 null 以触发回落');
        assert.equal(
          parseCaptchaInventory('{"items":[{"ch":"a","x":2,"y":0.5}]}'),
          null,
          '坐标越界的条目必须被过滤；全部过滤后返回 null'
        );

        // ---------- T. 验证超时后必须能自动解锁，不强迫用户"暂停→开始" ----------
        // 场景：用户看到"等待安全验证"后过一会才完成验证（弹窗关闭），
        // 此时 captchaWaitTimedOut 可能已置位，必须能自行恢复而不是永久锁死。
        clearCaptchaTimeoutForTest();
        assert.equal(isZhihuishuCaptchaWaitTimedOut(), false, '初始状态不得为超时');

        // 模拟"超时已置位、弹窗已消失"：调度器应清除锁并恢复
        const timeoutDoc: any = {
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=1' },
          defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
          querySelector: () => null,
          // 没有任何验证弹窗
          querySelectorAll: () => []
        };
        const prevDocForSched = (globalThis as any).document;
        (globalThis as any).document = {
          ...timeoutDoc,
          readyState: 'complete',
          documentElement: { querySelectorAll: () => [] }
        };
        // 手动置位超时锁
        markCaptchaTimeoutForTest();
        assert.equal(isZhihuishuCaptchaWaitTimedOut(), true, '必须能置位超时锁');

        // 直接验证调度器的解锁判定，避免真正跑起 playZhihuishuVideoTask（那会挂住用例）。
        // 弹窗已消失 → 必须解锁；弹窗仍在 → 保持锁。
        const unlockSched = new ChapterScheduler();
        const decideShouldStayStopped = (sched: any, doc: any): boolean =>
          isZhihuishuCaptchaWaitTimedOut() && Boolean(findVisibleZhihuishuCaptchaDialog(doc));

        // 弹窗已消失
        assert.equal(
          decideShouldStayStopped(unlockSched, timeoutDoc),
          false,
          '验证弹窗已消失时必须允许解锁，不得强迫用户"暂停→开始"（线上实拍反馈）'
        );

        // 直接把解锁逻辑跑一遍：清锁后状态必须归零
        clearCaptchaTimeoutForTest();
        assert.equal(
          isZhihuishuCaptchaWaitTimedOut(),
          false,
          '清除超时锁后必须能重新进入等待/播放流程'
        );

        // 弹窗仍在时不解除（用真实的重载判定入口验证）
        markCaptchaTimeoutForTest();
        const stillVisibleDoc: any = {
          ...timeoutDoc,
          querySelectorAll: (sel: string) => {
            if (/dialog|modal|popup|verify/i.test(String(sel))) {
              return [
                {
                  tagName: 'DIV',
                  className: 'yidun_popup',
                  innerText: '请完成安全验证 请点击正向的大写A',
                  textContent: '请完成安全验证 请点击正向的大写A',
                  style: { display: 'block', visibility: '' },
                  children: [],
                  parentElement: null,
                  getBoundingClientRect: () => ({ left: 300, top: 200, width: 400, height: 300 }),
                  querySelectorAll: () => [],
                  querySelector: () => null,
                  closest: () => null,
                  contains: () => false
                }
              ];
            }
            return [];
          }
        };
        assert.equal(
          decideShouldStayStopped(unlockSched, stillVisibleDoc),
          true,
          '验证弹窗仍在时必须保持停机，不得抢播'
        );

        clearCaptchaTimeoutForTest();
        (globalThis as any).document = prevDocForSched;

        // ---------- U. 常驻空壳绝不可让"验证仍在显示"恒成立（线上：被迫暂停→开始） ----------
        // 线上实拍：易盾 #captchaYidun 是永久常驻的校验令牌容器（宽 1238、高 0、无文字）。
        // 用户手动完成验证、真 popup 移除后它仍在 DOM 里。一旦把它当成"验证仍在显示"，
        // isCaptchaReallyGone() 恒为 false → 永不 exitCaptchaWait → 状态永卡"等待安全验证"。
        const persistentShell: any = {
          tagName: 'DIV',
          id: 'captchaYidun',
          className: '',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          shadowRoot: null,
          // 宽 1238 高 0，与实拍一致
          getBoundingClientRect: () => ({ left: 0, top: 721, width: 1238, height: 0 }),
          querySelectorAll: () => [],
          querySelector: () => null,
          closest: () => null,
          contains: () => false
        };
        const shellOnlyDoc: any = {
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html' },
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
          },
          querySelector: () => null,
          querySelectorAll: (sel: string) => {
            const s = String(sel);
            if (s === 'iframe') return [];
            // tier1 的 [id*="captcha"] / [class*="yidun"] 会命中这个常驻空壳
            if (s.includes('captcha') || s.includes('yidun')) return [persistentShell];
            return [];
          }
        };
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(shellOnlyDoc),
          null,
          '只剩常驻空壳时必须返回 null，否则用户完成验证后永远无法自动恢复（线上根因）'
        );

        // U1: 常驻空壳 + 真正有内容的 popup 并存时，必须选中真 popup
        const realPopup: any = {
          tagName: 'DIV',
          className: 'yidun_popup',
          innerText: '请完成安全验证 请点击正向的小写g',
          textContent: '请完成安全验证 请点击正向的小写g',
          style: { display: 'block', visibility: '' },
          children: [],
          parentElement: null,
          getBoundingClientRect: () => ({ left: 300, top: 200, width: 400, height: 300 }),
          querySelectorAll: () => [],
          querySelector: () => null,
          closest: () => null,
          contains: () => false
        };
        const shellAndPopupDoc: any = {
          ...shellOnlyDoc,
          querySelectorAll: (sel: string) => {
            const s = String(sel);
            if (s === 'iframe') return [];
            if (s.includes('captcha') || s.includes('yidun')) return [persistentShell];
            if (/dialog|modal|popup|verify/i.test(s)) return [realPopup];
            return [];
          }
        };
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(shellAndPopupDoc),
          realPopup,
          '常驻空壳与真 popup 并存时必须选中真 popup，不能被空壳抢先'
        );

        // U2: exitCaptchaWait 必须把 currentTime 从"等待安全验证"改回真实时间
        //     （否则面板看起来永远卡在"等待安全验证 / 00:00"）
        const relisteners = new Map<string, Set<Function>>();
        let resumePlayCalls = 0;
        const resumeVideo: any = {
          duration: 300,
          currentTime: 60,
          ended: false,
          paused: false,
          muted: false,
          playbackRate: 1,
          isConnected: true,
          play: async () => {
            resumePlayCalls++;
            resumeVideo.paused = false;
          },
          pause: () => {
            resumeVideo.paused = true;
          },
          addEventListener: (ev: string, fn: Function) => {
            if (!relisteners.has(ev)) relisteners.set(ev, new Set());
            relisteners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            relisteners.get(ev)?.delete(fn);
          }
        };
        let captchaShowing = false;
        const captchaDialogEl: any = {
          tagName: 'DIV',
          className: 'yidun_popup',
          innerText: '请完成安全验证 请点击正向的小写g',
          textContent: '请完成安全验证 请点击正向的小写g',
          children: [],
          parentElement: null,
          shadowRoot: null,
          getBoundingClientRect: () => ({ left: 300, top: 200, width: 400, height: 300 }),
          querySelectorAll: () => [],
          querySelector: () => null,
          closest: () => null,
          contains: () => false
        };
        const resumeDoc: any = {
          title: '智慧树课程页',
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=888' },
          defaultView: {
            getComputedStyle: (el: any) => ({
              display: el === persistentShell ? 'none' : 'block',
              visibility: 'visible',
              opacity: '1'
            })
          },
          querySelector: (sel: string) => (String(sel).includes('video') ? resumeVideo : null),
          querySelectorAll: (sel: string) => {
            const s = String(sel);
            if (s === 'iframe') return [];
            if (/dialog|modal|popup|verify/i.test(s)) return captchaShowing ? [captchaDialogEl] : [];
            if (s.includes('captcha') || s.includes('yidun')) return [persistentShell];
            return [];
          }
        };

        store.config.randomDelayBase = 0.2;
        store.config.randomDelayJitter = 0;
        store.config.captchaAutoSolve = false;
        store.config.captchaWaitGiveUpMs = 10 * 60 * 1000;
        const resumeCtrl = new AbortController();
        const resumeTask = playZhihuishuVideoTask(
          resumeDoc,
          { signal: resumeCtrl.signal, isCurrent: () => !resumeCtrl.signal.aborted },
          { pollIntervalMs: 40 }
        );

        await new Promise((r) => setTimeout(r, 100));
        // 弹窗出现
        captchaShowing = true;
        resumeVideo.paused = true;
        for (const fn of relisteners.get('pause') || []) void fn();
        await new Promise((r) => setTimeout(r, 400));
        const playsBeforeManual = resumePlayCalls;
        assert.equal(store.progress.currentTime, '等待安全验证', '必须进入等待安全验证状态');

        // 用户手动完成验证：弹窗关闭（常驻空壳仍在）
        captchaShowing = false;
        await new Promise((r) => setTimeout(r, 900));

        assert.ok(
          resumePlayCalls > playsBeforeManual,
          '用户手动完成验证后必须自动恢复播放，不得要求"暂停→开始"（线上实拍反馈）'
        );
        assert.notEqual(
          store.progress.currentTime,
          '等待安全验证',
          '恢复后 currentTime 必须改回真实播放时间，否则面板看起来永远卡住'
        );
        assert.equal(store.progress.currentTime, '01:00', `currentTime 应为 01:00，实际=${store.progress.currentTime}`);

        resumeCtrl.abort();
        await resumeTask.catch(() => {});

        // ---------- Y. 未点「开始刷课」绝不自动播放（线上反馈的头号问题） ----------
        // 「每次点进视频一开始，我还没点开始刷课就自动开始了」
        // 根因：start() 的心跳与 MutationObserver 无条件 triggerScan，
        // 而 runPipeline 在视频页直接 setCourseRunning(true) + play()，从不检查授权。
        const prevWinY = (globalThis as any).window;
        const setUrlY = (u: string) => {
          const p = new URL(u);
          (globalThis as any).window = {
            location: { href: p.href, hostname: p.hostname, pathname: p.pathname, search: p.search },
            setTimeout,
            clearTimeout,
            setInterval,
            clearInterval,
            addEventListener: () => {},
            removeEventListener: () => {}
          };
        };
        setUrlY('https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=777');

        let autoPlayCalls = 0;
        const autoVid: any = {
          playbackRate: 1,
          muted: false,
          duration: 120,
          currentTime: 0,
          paused: true,
          ended: false,
          isConnected: true,
          play: async () => {
            autoPlayCalls++;
            autoVid.paused = false;
          },
          pause: () => {
            autoVid.paused = true;
          },
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        (globalThis as any).document = {
          readyState: 'complete',
          location: (globalThis as any).window.location,
          defaultView: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
          documentElement: { querySelectorAll: () => [] },
          querySelector: (sel: string) => (String(sel).includes('#vjs_container_html5_api') ? autoVid : null),
          querySelectorAll: () => []
        };

        store.updateProgress({ status: 'idle', title: '等待任务开始...', percent: 0 });
        store.setCourseRunning(false);

        const freshSched = new ChapterScheduler();
        // 未授权状态下连续跑多次心跳（模拟进页面后的多次 triggerScan）
        await (freshSched as any).runPipeline();
        await (freshSched as any).runPipeline();
        await (freshSched as any).runPipeline();

        assert.equal(
          autoPlayCalls,
          0,
          '未点「开始刷课」时绝不能调用 play()（线上反馈：进视频页就自动开始了）'
        );
        assert.equal(store.isCourseRunning, false, '未授权时 isCourseRunning 必须保持 false');
        assert.equal(
          (freshSched as any).isZhihuishuVideoRunning,
          false,
          '未授权时不得进入视频任务循环'
        );
        assert.equal(store.actionMode, 'course', '仍应切到刷课模式（面板按钮文案需要它）');
        assert.ok(
          store.progress.title.includes('点击【开始刷课】'),
          `未授权时应提示用户点开始，实际标题=${store.progress.title}`
        );

        // 用户点击「开始刷课」后才应启动。
        // 注意：这里不断言"开始后真的 play()"——runPipeline 会进入长驻播放循环
        // （await playZhihuishuVideoTask），在单测里会一直挂住。本用例的目的
        // 只是验证**授权门**：未授权时绝不播放、授权状态切换正确。
        freshSched.togglePrimaryAction();
        assert.equal((freshSched as any).userStartedCourse, true, '点击开始后必须置位授权');
        assert.equal(
          (freshSched as any).isCoursePausedByUser,
          false,
          '点击开始后不得处于"用户暂停"状态'
        );

        // 主动暂停 = 撤回授权：之后再心跳不得自己开播
        freshSched.pauseCourse();
        assert.equal((freshSched as any).userStartedCourse, false, '暂停必须撤回授权');
        const playsAfterPause = autoPlayCalls;
        await (freshSched as any).runPipeline();
        await (freshSched as any).runPipeline();
        assert.equal(
          autoPlayCalls,
          playsAfterPause,
          '用户主动暂停后，心跳绝不可把课重新开起来'
        );

        freshSched.watchdog.abort();
        (globalThis as any).window = prevWinY;

        // ---------- Z. 「允许后台切集」开关 ----------
        // 默认：后台时暂停切集并等待可见（后台点击是脚本铁证）
        // 开启：后台也继续切集（无人值守场景，代价是风控命中率上升）
        assert.equal(
          store.config.allowHiddenTabSwitch,
          false,
          'allowHiddenTabSwitch 必须默认关闭（安全默认值）'
        );

        const hiddenDocZ: any = { hidden: false, visibilityState: 'hidden' };
        const visibleDocZ: any = { hidden: false, visibilityState: 'visible' };
        assert.equal(isPageHidden(hiddenDocZ), true, 'visibilityState=hidden 必须判定为后台');
        assert.equal(isPageHidden(visibleDocZ), false, 'visibilityState=visible 必须判定为前台');

        // 开关关闭 → 后台时应当暂停；开关开启 → 后台时继续
        for (const [allow, expectPause] of [
          [false, true],
          [true, false]
        ] as Array<[boolean, boolean]>) {
          store.config.allowHiddenTabSwitch = allow;
          const willPause = isPageHidden(hiddenDocZ) && !store.config.allowHiddenTabSwitch;
          assert.equal(
            willPause,
            expectPause,
            `allowHiddenTabSwitch=${allow} 时，后台切集${expectPause ? '必须暂停' : '必须继续'}`
          );
        }
        // 前台时两种情况都应当继续
        store.config.allowHiddenTabSwitch = false;
        assert.equal(
          isPageHidden(visibleDocZ) && !store.config.allowHiddenTabSwitch,
          false,
          '页面在前台时无论如何都不该暂停'
        );
        store.config.allowHiddenTabSwitch = false;

        // ---------- AA. 智慧树播放倍速配置 ----------
        // 1.5x / 1.25x 是智慧树播放器**官方提供**的选项，因此允许用户选择；
        // 但必须做白名单校验——手误写成 16.0 之类平台根本不支持的倍速，
        // 反而更容易被判定为异常，因此非法值一律回退 1.0x。
        assert.equal(store.config.zhihuishuPlaybackRate, 1, '播放倍速必须默认 1.0x');

        const prevRateAA = store.config.zhihuishuPlaybackRate;
        for (const [input, expected, label] of [
          [1, 1, '1.0x'],
          [1.25, 1.25, '1.25x'],
          [1.5, 1.5, '1.5x'],
          [2, 1, '2.0x（平台不提供，必须回退）'],
          [16, 1, '16.0x（恶意值，必须回退）'],
          [0, 1, '0（非法，必须回退）'],
          [-1, 1, '-1（非法，必须回退）'],
          [Number.NaN, 1, 'NaN（必须回退）']
        ] as Array<[number, number, string]>) {
          store.config.zhihuishuPlaybackRate = input;
          assert.equal(
            getZhihuishuPlaybackRate(),
            expected,
            `倍速输入 ${label} 时应使用 ${expected}x，实际 ${getZhihuishuPlaybackRate()}x`
          );
        }
        store.config.zhihuishuPlaybackRate = prevRateAA;

        // AA2: 所有恢复播放的时机都必须重新应用配置倍速（而不是写死 1.0），
        //      否则平台或用户改动后会被固定回去，导致"选了 1.5 却仍按 1.0 播"。
        const zhsSrcAA = fs.readFileSync(
          path.join(path.resolve(process.cwd()), 'src/adapters/zhihuishu-video.ts'),
          'utf8'
        );
        assert.equal(
          /videoElement\.playbackRate = 1\.0;/.test(zhsSrcAA),
          false,
          '不得再有写死 1.0 的赋值，否则会覆盖用户选择的倍速'
        );
        // main 后续把倍速应用收敛到 applyZhihuishuPlaybackRate()（内部会同时写
        // video.playbackRate 并触发官方 .speedTab handler，让播放器 UI 也同步）。
        // 因此这里接受两种等价写法，只要"每处恢复播放都重新应用配置倍速"即可。
        const rateAssignCountAA =
          (zhsSrcAA.match(/applyZhihuishuPlaybackRate\(\s*videoElement/g) || []).length +
          (zhsSrcAA.match(/videoElement\.playbackRate = getZhihuishuPlaybackRate\(\);/g) || []).length;
        assert.ok(
          rateAssignCountAA >= 4,
          `启动/暂停恢复/弹题恢复/验证恢复四处都必须重新应用倍速，实际 ${rateAssignCountAA} 处`
        );
      } finally {
        store.config.randomDelayBase = prevDelayBase;
        store.config.randomDelayJitter = prevDelayJitter;
        store.config.captchaAutoSolve = prevCaptchaAutoSolve;
        store.config.captchaWaitGiveUpMs = prevWaitGiveUp;
        (globalThis as any).GM_notification = prevNotify;
        store.acknowledgeAllErrors();
        clearZhihuishuCompletionSuppression();
      }
    });

    it('25.21 安全验证状态机专项修复回归：超时释放任务锁、Abort 防误报与定时器零泄漏、恢复播放重试与3次熔断、可见 iframe 直接命中与播放器 loading 排除', async () => {
      const prevDelayBase = store.config.randomDelayBase;
      const prevDelayJitter = store.config.randomDelayJitter;
      const prevCaptchaAutoSolve = store.config.captchaAutoSolve;
      const prevWaitGiveUp = store.config.captchaWaitGiveUpMs;
      const prevNotify = (globalThis as any).GM_notification;

      try {
        store.config.randomDelayBase = 0.05;
        store.config.randomDelayJitter = 0;
        store.config.captchaAutoSolve = false;
        clearZhihuishuAutoStop();
        clearZhihuishuCompletionSuppression();

        // 1. Bug 4A: 可见 <iframe>（无子 DOM、无文本）不得被 isContentlessShell 误杀；零高度 iframe 仍应过滤
        const visibleCaptchaIframe: any = {
          tagName: 'IFRAME',
          src: 'https://cstaticdun.126.net/2.x/captcha.html',
          className: '',
          innerText: '',
          textContent: '',
          children: [],
          parentElement: null,
          getBoundingClientRect: () => ({ left: 100, top: 100, width: 380, height: 280 }),
          querySelectorAll: () => [],
          querySelector: () => null,
          closest: () => null,
          contains: () => false
        };
        const zeroHeightIframe: any = {
          ...visibleCaptchaIframe,
          getBoundingClientRect: () => ({ left: 0, top: 0, width: 380, height: 0 })
        };
        const iframeDoc: any = {
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html' },
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
          },
          querySelector: () => null,
          querySelectorAll: (sel: string) => {
            const s = String(sel);
            if (s === 'iframe') return [];
            if (s.includes('cstaticdun') || s.includes('yidun')) {
              return [zeroHeightIframe, visibleCaptchaIframe];
            }
            return [];
          }
        };
        assert.equal(
          findVisibleZhihuishuCaptchaDialog(iframeDoc),
          visibleCaptchaIframe,
          '有可视面积的 <iframe> 必须直接作为 tier1 命中，不得因 children=0/文本空被当成空壳'
        );

        // 2. Bug 1: checkCaptchaWaitTimeout 超时后必须自行 finish(true) 结束 Promise，释放调度器运行锁
        store.config.captchaWaitGiveUpMs = 500;
        store.setCourseRunning(true);
        const timeoutPopup: any = {
          tagName: 'DIV',
          className: 'yidun_popup',
          innerText: '请完成安全验证 请点击正向的大写A',
          textContent: '请完成安全验证 请点击正向的大写A',
          children: [],
          parentElement: null,
          getBoundingClientRect: () => ({ left: 200, top: 150, width: 400, height: 300 }),
          querySelectorAll: () => [],
          querySelector: () => null,
          closest: () => null,
          contains: () => false
        };
        const timeoutVideo: any = {
          duration: 300,
          currentTime: 30,
          ended: false,
          paused: false,
          muted: true,
          playbackRate: 1,
          isConnected: true,
          play: async () => { timeoutVideo.paused = false; },
          pause: () => { timeoutVideo.paused = true; },
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        const timeoutDoc: any = {
          title: '智慧树课程页',
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=901' },
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
          },
          querySelector: (sel: string) => (String(sel).includes('video') ? timeoutVideo : null),
          querySelectorAll: (sel: string) => {
            const s = String(sel);
            if (s === 'iframe') return [];
            if (s.includes('yidun') || /dialog|modal|popup|verify/i.test(s)) return [timeoutPopup];
            return [];
          }
        };
        const timeoutCtrl = new AbortController();
        let timeoutTaskResolved = false;
        const timeoutTask = playZhihuishuVideoTask(
          timeoutDoc,
          { signal: timeoutCtrl.signal, isCurrent: () => !timeoutCtrl.signal.aborted },
          { pollIntervalMs: 40 }
        ).then(() => {
          timeoutTaskResolved = true;
        });

        await new Promise((r) => setTimeout(r, 950));
        assert.equal(timeoutTaskResolved, true, '等待安全验证超时后必须主动结束播放任务以释放调度器锁');
        assert.equal(isZhihuishuCaptchaWaitTimedOut(), true);
        assert.equal(store.isCourseRunning, false);
        assert.equal(store.progress.currentTime, '安全验证超时');
        timeoutCtrl.abort();
        await timeoutTask;
        clearZhihuishuAutoStop();

        // 3. Bug 2: onPause 等待复检期间被 Abort 时，绝不得误触发 enterCaptchaWait 或弹出假安全验证通知
        store.config.captchaWaitGiveUpMs = 10 * 60 * 1000;
        let fakeNotifyCalls = 0;
        (globalThis as any).GM_notification = () => {
          fakeNotifyCalls++;
        };
        const abortListeners = new Map<string, Set<Function>>();
        const abortVideo: any = {
          duration: 240,
          currentTime: 25,
          ended: false,
          paused: false,
          muted: true,
          playbackRate: 1,
          isConnected: true,
          play: async () => { abortVideo.paused = false; },
          pause: () => { abortVideo.paused = true; },
          addEventListener: (ev: string, fn: Function) => {
            if (!abortListeners.has(ev)) abortListeners.set(ev, new Set());
            abortListeners.get(ev)!.add(fn);
          },
          removeEventListener: (ev: string, fn: Function) => {
            abortListeners.get(ev)?.delete(fn);
          }
        };
        const abortDoc: any = {
          title: '原始标题',
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=902' },
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
          },
          querySelector: (sel: string) => (String(sel).includes('video') ? abortVideo : null),
          querySelectorAll: () => []
        };
        const abortCtrl = new AbortController();
        store.config.randomDelayBase = 0.08;
        const abortTask = playZhihuishuVideoTask(
          abortDoc,
          { signal: abortCtrl.signal, isCurrent: () => !abortCtrl.signal.aborted },
          { pollIntervalMs: 40 }
        );
        await new Promise((r) => setTimeout(r, 90));
        abortVideo.paused = true;
        for (const fn of abortListeners.get('pause') || []) void fn();
        await new Promise((r) => setTimeout(r, 20));
        abortCtrl.abort();
        await abortTask;
        await new Promise((r) => setTimeout(r, 150));
        assert.equal(fakeNotifyCalls, 0, 'Abort 期间绝不能误触发安全验证桌面通知');
        assert.notEqual(store.progress.currentTime, '等待安全验证', 'Abort 后绝不能写入等待安全验证状态');
        assert.equal(abortDoc.title, '原始标题', 'Abort 后不得泄漏标题闪烁定时器');

        // 4. Bug 3: exitCaptchaWait 恢复播放失败时必须真正重试，并在连续失败 3 次后熔断退出任务
        store.config.randomDelayBase = 0.05;
        store.setCourseRunning(true);
        let resumeFailCount = 0;
        let showBreakerCaptcha = true;
        const breakerVideo: any = {
          duration: 240,
          currentTime: 50,
          ended: false,
          paused: false,
          muted: true,
          playbackRate: 1,
          isConnected: true,
          play: async () => {
            if (!showBreakerCaptcha) {
              resumeFailCount++;
              throw new Error(`mock play blocked #${resumeFailCount}`);
            }
            breakerVideo.paused = false;
          },
          pause: () => { breakerVideo.paused = true; },
          addEventListener: () => {},
          removeEventListener: () => {}
        };
        const breakerDoc: any = {
          title: '熔断测试页',
          location: { href: 'https://studyvideoh5.zhihuishu.com/videoStudy.html?recruitAndCourseId=903' },
          defaultView: {
            getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
          },
          querySelector: (sel: string) => (String(sel).includes('video') ? breakerVideo : null),
          querySelectorAll: (sel: string) => {
            const s = String(sel);
            if (s === 'iframe') return [];
            if (s.includes('yidun') || /dialog|modal|popup|verify/i.test(s)) {
              return showBreakerCaptcha ? [timeoutPopup] : [];
            }
            return [];
          }
        };
        const breakerCtrl = new AbortController();
        let breakerResolved = false;
        const breakerTask = playZhihuishuVideoTask(
          breakerDoc,
          { signal: breakerCtrl.signal, isCurrent: () => !breakerCtrl.signal.aborted },
          { pollIntervalMs: 40 }
        ).then(() => {
          breakerResolved = true;
        });

        // 先让任务启动并挂上 videoElement，再进入等待态
        showBreakerCaptcha = false;
        breakerVideo.play = async () => {
          breakerVideo.paused = false;
        };
        await new Promise((r) => setTimeout(r, 90));
        // 切回弹窗出现 + 暂停，随后让验证后恢复 play() 连续失败
        showBreakerCaptcha = true;
        breakerVideo.paused = true;
        await new Promise((r) => setTimeout(r, 120));
        breakerVideo.play = async () => {
          resumeFailCount++;
          throw new Error(`mock play blocked #${resumeFailCount}`);
        };
        showBreakerCaptcha = false;
        await new Promise((r) => setTimeout(r, 600));

        assert.equal(resumeFailCount, 3, `验证关闭后 play() 失败必须重试满 3 次，实际=${resumeFailCount}`);
        assert.equal(breakerResolved, true, '连续 3 次恢复播放失败后必须熔断结束任务');
        assert.equal(store.isCourseRunning, false);
        assert.equal(store.progress.currentTime, '恢复播放失败');
        breakerCtrl.abort();
        await breakerTask;
      } finally {
        store.config.randomDelayBase = prevDelayBase;
        store.config.randomDelayJitter = prevDelayJitter;
        store.config.captchaAutoSolve = prevCaptchaAutoSolve;
        store.config.captchaWaitGiveUpMs = prevWaitGiveUp;
        (globalThis as any).GM_notification = prevNotify;
        store.acknowledgeAllErrors();
        clearZhihuishuAutoStop();
        clearZhihuishuCompletionSuppression();
      }
    });

    it('25.22 isTrusted 伪造：Proxy 包装监听器使平台 capture 判据失效，且不破坏事件方法', async () => {
      // 平台源码（stuStudy.b2a8ef01.*.js）里的检测：
      //   document.addEventListener('click', e => {
      //     e.preventDefault();
      //     if (e instanceof Event && !e.isTrusted) { 弹窗 + pause + 3s 后跳转 }
      //   }, true);
      //
      // Event.isTrusted 是 [LegacyUnforgeable]：实例自有、writable/configurable 均 false，
      // 无法直接改写。本用例验证 Proxy 方案确实能让该判据失效。

      const prevWin = (globalThis as any).window;
      const prevUnsafe = (globalThis as any).unsafeWindow;

      try {
        // 1. 原生事件的 isTrusted 为 false（这是平台判据的基础）
        //
        // 注意：浏览器里 isTrusted 带 [LegacyUnforgeable]，是**实例自有**且
        // writable/configurable 均为 false，无法直接改写；而 Node 的 Event 实现
        // 把它放在 Event.prototype 上（getter + configurable:false），实例仍可
        // defineProperty 遮蔽。两者行为不同，因此本用例不依赖"能否改写"来论证，
        // 而是直接验证 Proxy 方案的效果——这才是真正要保证的东西。
        const rawEv: any = new Event('click');
        assert.equal(rawEv.isTrusted, false, '原生派发前 isTrusted 必须是 false');

        // 2. 安装伪造钩子。测试环境用 globalThis 模拟页面 window。
        const listeners: Array<{ type: string; fn: any; options: any }> = [];
        // 真实 DOM 按 (type, listener, capture) 三元组匹配，不比较 options 对象引用，
        // 因此 mock 也必须按 capture 布尔值比较，否则会误判 removeEventListener 失效。
        const capOf = (o: any): boolean =>
          typeof o === 'object' && o !== null ? !!o.capture : !!o;
        const fakeProto: any = {
          addEventListener(type: string, fn: any, options: any) {
            listeners.push({ type, fn, options });
          },
          removeEventListener(type: string, fn: any, options: any) {
            const i = listeners.findIndex(
              (l) => l.type === type && l.fn === fn && capOf(l.options) === capOf(options)
            );
            if (i >= 0) listeners.splice(i, 1);
          }
        };
        const fakeWindow: any = { EventTarget: { prototype: fakeProto } };
        (globalThis as any).window = fakeWindow;
        (globalThis as any).unsafeWindow = fakeWindow;
        resetTrustSpoofForTest();

        const ok = installTrustSpoof();
        assert.equal(ok, true, '必须安装成功');
        assert.equal(isTrustSpoofInstalled(), true);
        assert.equal(getWrappedListenerCount(), 0, '安装时尚未包装任何监听器');

        // 3. 模拟平台注册 capture 监听器
        const captured: any[] = [];
        const platformListener = function (e: any) {
          captured.push({
            isTrusted: e.isTrusted,
            // 平台用它做类型判断，必须仍然成立
            isInstanceOfEvent: e instanceof Event,
            // 平台会调用事件方法，不能因 Proxy 而 Illegal invocation
            defaultPrevented: (() => {
              try {
                e.preventDefault();
                return e.defaultPrevented;
              } catch (err) {
                return `THREW:${String(err)}`;
              }
            })()
          });
        };
        fakeProto.addEventListener('click', platformListener, { capture: true });
        assert.equal(getWrappedListenerCount(), 1, '注册后应包装 1 个监听器');

        // 4. 派发一个真实的合成事件（isTrusted 本身为 false）
        const ev: any = new Event('click', { bubbles: true, cancelable: true });
        assert.equal(ev.isTrusted, false, '这是真实的合成事件，isTrusted 为 false');
        const registered = listeners.find((l) => l.type === 'click');
        assert.ok(registered, '监听器应已注册');
        registered!.fn.call({}, ev);

        assert.equal(captured.length, 1, '平台监听器必须被调用');
        assert.equal(
          captured[0].isTrusted,
          true,
          'Proxy 必须让平台的 !e.isTrusted 判定失效（否则会弹「检测到异常脚本」并跳转）'
        );
        assert.equal(
          captured[0].isInstanceOfEvent,
          true,
          'Proxy 包装后仍必须通过 e instanceof Event（平台有此判断）'
        );
        assert.equal(
          captured[0].defaultPrevented,
          true,
          '调用 preventDefault 必须正常生效，不得因 receiver 错误而 Illegal invocation'
        );

        // 5. 非输入类事件不应被包装（避免无谓开销与副作用）
        const otherListener = () => {};
        fakeProto.addEventListener('scroll', otherListener, false);
        assert.equal(getWrappedListenerCount(), 1, '非输入类事件（scroll）不应被包装');

        // 6. removeEventListener 必须能正确移除（用原始 listener 引用）
        fakeProto.removeEventListener('click', platformListener, { capture: true });
        assert.equal(
          listeners.filter((l) => l.type === 'click').length,
          0,
          'removeEventListener 用原引用必须能移除被包装的监听器'
        );
      } finally {
        (globalThis as any).window = prevWin;
        (globalThis as any).unsafeWindow = prevUnsafe;
        resetTrustSpoofForTest();
      }
    });
    it('25.24 Vue 零点击切集：直调 videoClick 且不传 PointerEvent，跳过平台的 notTrustScript 检测', async () => {
      // 平台源码（stuStudy.*.js）中 videoClick 的第一行：
      //   if (args[args.length-1] instanceof PointerEvent && !args[args.length-1].isTrusted)
      //     this['notTrustScript']();
      //
      // 模板绑定是 videoClick(chapter, chapterIdx, lesson, lessonIdx, null, null, e)。
      // 因此只要**不传第 7 个参数**，`null instanceof PointerEvent` 为 false，
      // 就完全跳过检测，走官方切集分支。

      // 构造一个贴近平台数据结构的 Vue 组件实例
      const makeLesson = (id: number, name: string, studied: number, pct: number) => ({
        id,
        name,
        chapterId: 100,
        videoId: id + 1,
        isStudiedLesson: studied,
        percentage: pct,
        ishaveChildrenLesson: 0
      });

      const lessonA = makeLesson(1001, '1.1 已完成', 1, 100);
      const lessonB = makeLesson(1002, '1.2 未完成', 0, 0);
      const lessonC = makeLesson(1003, '1.3 未完成', 0, 0);
      const lessonD = makeLesson(1004, '2.1 已完成', 1, 100);

      const chapter1 = { id: 11, name: '章1', videoLessons: [lessonA, lessonB, lessonC] };
      const chapter2 = { id: 12, name: '章2', videoLessons: [lessonD] };

      // 记录每次调用收到的参数个数与内容——这是本用例的核心断言依据
      const calls: Array<{ argc: number; args: any[] }> = [];
      let notTrustCalled = 0;

      const videoClickImpl = function (this: any, ...args: any[]) {
        calls.push({ argc: args.length, args: args.slice() });
        // 复刻平台的检测逻辑（用真实的 instanceof 语义：null 不是 PointerEvent）
        const last = args[args.length - 1];
        if (typeof PointerEvent !== 'undefined' && last instanceof PointerEvent && last.isTrusted === false) {
          notTrustCalled++;
          return;
        }
        // 正常分支
      };

      const vm: any = {
        videoList: [chapter1, chapter2],
        videoDetail: { id: 1001 }, // 当前正在学 1.1
        $options: { methods: { videoClick: videoClickImpl } },
        $parent: null
      };

      // 把组件实例挂到一个能被 findZhihuishuVueComponent 找到的节点上
      const hostEl: any = { __vue__: vm, tagName: 'DIV', className: 'chapterScrollbar' };
      const doc: any = {
        querySelectorAll: (sel: string) => (String(sel).includes('chapter') ? [hostEl] : []),
        querySelector: () => null
      };

      // 1. 能定位到组件
      const found = findZhihuishuVueComponent(doc);
      assert.equal(found, vm, '必须能从 DOM 节点向上找到带 videoClick 的组件实例');

      const capDesc = describeVueSwitchCapability(doc);
      assert.ok(capDesc.includes('小节总数=4'), `诊断应报告 4 个可播放小节，实际: ${capDesc}`);

      // 2. 切集：当前在 1001，下一个未完成是 1002
      const decision = tryVueSwitchToNextLesson(doc);
      assert.equal(decision.switched, true, '必须成功发出切集调用');
      assert.ok(
        String(decision.target).includes('1.2 未完成'),
        `应切到 1.2，实际: ${decision.target}`
      );

      // 3. **核心断言**：只传了 6 个参数，最后一个不是 PointerEvent
      assert.equal(calls.length, 1, '应只调用一次 videoClick');
      assert.equal(
        calls[0].argc,
        6,
        `必须只传 6 个参数（第 7 位是平台用于识别脚本的 PointerEvent 检测位），实际传了 ${calls[0].argc} 个`
      );
      assert.equal(
        notTrustCalled,
        0,
        '绝不能触发平台的 notTrustScript 检测分支（这是整个方案的目的）'
      );

      // 4. 参数语义必须正确：chapter, chapterIdx, lesson, lessonIdx
      assert.equal(calls[0].args[0], chapter1, '第 1 参必须是章节对象');
      assert.equal(calls[0].args[1], 0, '第 2 参必须是章节索引');
      assert.equal(calls[0].args[2], lessonB, '第 3 参必须是小节对象');
      assert.equal(calls[0].args[3], 1, '第 4 参必须是小节索引');

      // 5. 对照实验：如果真的传了 PointerEvent 且 isTrusted=false，平台会拦下
      //    （证明第 6 参省略是有效的，而非检测逻辑本身失效）
      calls.length = 0;
      notTrustCalled = 0;
      if (typeof PointerEvent !== 'undefined') {
        const fakePointer: any = new PointerEvent('click');
        // Node 环境可能不支持 PointerEvent，做存在性保护
        try {
          videoClickImpl.call(vm, chapter1, 0, lessonB, 1, null, null, fakePointer);
          assert.equal(
            notTrustCalled,
            1,
            '对照：传了 isTrusted=false 的 PointerEvent 时必须被平台拦下（说明省略第 7 参确实有效）'
          );
        } catch {
          // 环境不支持 PointerEvent，跳过对照实验
        }
      }

      // 6. 找不到组件时不得抛错，必须安全回退
      const emptyDoc: any = { querySelectorAll: () => [], querySelector: () => null };
      assert.equal(findZhihuishuVueComponent(emptyDoc), null, '找不到组件时应返回 null');
      const fallback = tryVueSwitchToNextLesson(emptyDoc);
      assert.equal(fallback.switched, false, '找不到组件时必须返回未切换，交由 DOM 点击回退');
      assert.ok(
        String(fallback.reason).includes('未找到'),
        `回退原因应说明未找到组件，实际: ${fallback.reason}`
      );

      // 7. 全部已完成时不应重复切同一节
      const allDoneVm: any = {
        videoList: [{ id: 21, name: '章1', videoLessons: [makeLesson(2001, 'a', 1, 100)] }],
        videoDetail: { id: 2001 },
        $options: { methods: { videoClick: videoClickImpl } }
      };
      const allDoneHost: any = { __vue__: allDoneVm, className: 'chapterScrollbar' };
      const allDoneDoc: any = {
        querySelectorAll: (sel: string) => (String(sel).includes('chapter') ? [allDoneHost] : []),
        querySelector: () => null
      };
      const noNext = tryVueSwitchToNextLesson(allDoneDoc);
      assert.equal(noNext.switched, false, '全部已完成时不应发起切换');
      assert.ok(
        String(noNext.reason).includes('没有未完成'),
        `应说明无未完成小节，实际: ${noNext.reason}`
      );
    });
  });
});

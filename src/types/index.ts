export interface RemoteModelItem {
  id: string;
  name?: string;
  supported_parameters?: string[];
  supported_reasoning_effort?: string[];
  capabilities?: Record<string, any>;
  reasoning?: boolean | Record<string, any>;
  [key: string]: any;
}

export interface EnabledQuestionTypes {
  single: boolean;
  multiple: boolean;
  judge: boolean;
  fill: boolean;
  essay: boolean;
}

export interface AppConfig {
  autoNextChapter: boolean;
  autoSubmitWork: boolean;
  minWorkAccuracy: number;
  randomDelayBase: number;
  randomDelayJitter: number;
  aiProvider: 'deepseek' | 'custom';
  aiApiKey: string;
  aiBaseUrl: string;
  aiModel: string;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'max' | string;
  cachedModelList?: string[];
  cachedModelItems?: RemoteModelItem[];
  enabledQuestionTypes?: EnabledQuestionTypes;
  /**
   * 是否允许脚本参与点选类安全验证（默认 false）。
   * 开启后遇到"请点击…"式验证图时会请求多模态模型定位目标并模拟点击，
   * 最多尝试 2 次，失败即回落为暂停并提示人工处理。
   */
  captchaAutoSolve?: boolean;
  /** 等待人工完成安全验证的最长时间（毫秒），超时自动停课并告警，默认 10 分钟 */
  captchaWaitGiveUpMs?: number;
  /**
   * 是否允许在页面处于后台时继续切集/展开章节（默认 false）。
   *
   * 默认会在后台时等待页面恢复可见（最多 90 秒），因为"页面看不见却发生点击"
   * 是平台判定脚本的强特征，容易触发安全验证甚至被踢回首页。
   * 无人值守场景可开启此项跳过等待，代价是风控命中率上升。
   */
  allowHiddenTabSwitch?: boolean;
  /**
   * 智慧树视频播放倍速（默认 1.0）。
   *
   * 1.5x / 1.25x 是智慧树播放器**官方提供**的选项，因此用它不属于伪造播放行为。
   * 但"播放器支持"不等于"服务端按该倍速折算学时"——若平台据心跳与进度上报
   * 反推实际观看时长，1.5x 可能导致学时记录偏少。是否启用，请自行实测确认。
   */
  zhihuishuPlaybackRate?: number;
  /**
   * 是否伪造合成事件的 `isTrusted` 读取值（默认 false）。
   *
   * **对抗性功能**，与拟人延时那类"让行为更自然"的优化性质不同：它让平台把
   * 脚本派发的事件当作真实用户操作。
   *
   * 背景：智慧树在 stuStudy.*.js 中注册了 capture 阶段的 click 监听，
   * 判据为 `!e.isTrusted`，命中即 preventDefault + 暂停播放 + 3 秒后
   * location.replace('/stuStudy') 踢回课程页。降低可疑度对它无效。
   *
   * 已知边界：必须早于平台注册监听（依赖 @run-at document-start）；
   * 覆盖不到内联属性 onclick；跨域 iframe 无法注入；不解决服务端校验。
   */
  spoofIsTrusted?: boolean;
  /**
   * 是否让页面读不到真实的标签页可见性（默认 false）。
   *
   * 智慧树使用的乐视播放器 SDK（bcloud.js）仅凭 `document.visibilityState`
   * 判定前后台，并通过 VPH/VPS 事件通知播放器，通常导致切到后台即暂停播放。
   * 开启后页面将恒读到 `visible`。
   *
   * 局限：不解除浏览器对后台标签页的定时器节流（心跳仍会变慢）；
   * 本脚本内部的诊断用 getRealPageHidden() 读取真实值，不会被此开关影响；
   * 服务端仍可能从心跳上报间隔推断真实状态。
   */
  spoofVisibility?: boolean;
  panelMinimized: boolean;
  panelPosition: { x: number; y: number };
}

export type LogLevel = 'info' | 'success' | 'warning' | 'error';

export interface LogItem {
  id: string;
  time: string;
  message: string;
  level: LogLevel;
  count?: number;
}

export type QuestionType = 'single' | 'multiple' | 'judge' | 'fill' | 'essay' | 'unknown';

export type QuestionSubType = 'definition' | 'short_answer' | 'discussion';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface Question {
  id: string;
  index: number;
  type: QuestionType;
  subType?: QuestionSubType;
  title: string;
  options: string[];
  images?: string[];
  answer?: string[];
  status: 'pending' | 'searching' | 'success' | 'failed';
}

export interface TaskProgress {
  title: string;
  percent: number;
  currentTime: string;
  duration: string;
  status: 'idle' | 'playing' | 'paused' | 'finished';
}

export interface IframeContext {
  signal: AbortSignal;
  isCurrent: () => boolean;
}

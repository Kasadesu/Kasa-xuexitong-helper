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

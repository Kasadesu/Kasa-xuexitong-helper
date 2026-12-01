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
   * 随堂弹题快速模式：跳过 AI 求解与拟人延时，直接选第一个选项并提交。
   *
   * 适用于"随堂弹题不计入成绩、任意作答即可通过"的场景。
   * 开启后会显著缩短弹题耗时，但答案不具备正确性——请确认课程
   * 的随堂弹题确实不影响成绩后再启用。
   */
  popupQuizFastMode?: boolean;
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

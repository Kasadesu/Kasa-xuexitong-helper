import { store } from '../store';
import { getAllNestedIframes, waitIframeLoaded, isFinishedTask, isInternalChildOfTask } from './iframe';
import { LifecycleWatchdog } from './lifecycle';
import { playMediaTask } from '../adapters/video';
import { readDocumentTask } from '../adapters/document';
import { doQuizTask, getExamAutoResumeState, clearExamAutoResumeState } from '../adapters/quiz';
import {
  isZhihuishuHost,
  isZhihuishuVideoPage,
  playZhihuishuVideoTask,
  findVisiblePopupTestDialog,
  solveZhihuishuPopupTest,
  getZhihuishuLessonKey,
  getZhihuishuSwitchCooldownUntil,
  getLastCompletedZhihuishuLessonKey,
  clearZhihuishuCompletionSuppression,
  isZhihuishuAutoStopped,
  isZhihuishuCaptchaWaitTimedOut,
  findVisibleZhihuishuCaptchaDialog,
  clearZhihuishuAutoStop
} from '../adapters/zhihuishu-video';
import { tryNavigateNextChapter } from './navigator';
import { IframeContext } from '../types';

export class ChapterScheduler {
  private watchdog = new LifecycleWatchdog();
  private isProcessing = false;
  private isAutoResuming = false;
  private isZhihuishuVideoRunning = false;
  private isCoursePausedByUser = false;
  private processedIframeDocs = new WeakSet<Document>();
  private scanDebounceTimer: number | null = null;

  /**
   * 用户是否**明确点击过**「开始刷课」。
   *
   * 事故背景（线上反馈）：「每次点进视频，我还没点开始刷课就自动开始了」。
   * 原因是 `start()` 里的心跳与 MutationObserver 会无条件 `triggerScan()`，
   * 而 `runPipeline` 在智慧树视频页会直接 `setCourseRunning(true)` 并调用
   * `play()` —— 从不检查用户是否授权。浏览器里的视频自动播放本身就是
   * 有副作用的行为（可能是用户只想看看页面、或者并不想现在就刷），
   * 因此必须有显式授权门。
   *
   * 该标志一旦置真，在本次页面生命周期内保持——用户点了开始就代表同意
   * 后续自动连播，不需要每节都点一次；只有他主动暂停才置回 false。
   */
  private userStartedCourse = false;

  public start() {
    store.addLog('脚本已启动，正在检测页面任务', 'info');

    // Force MOOC v2 modern layout if not already
    const url = window.location.href;
    if (url.includes('chaoxing.com') && !url.includes('&mooc2=1') && url.includes('mycourse/studentstudy')) {
      window.location.href = url + '&mooc2=1';
      return;
    }

    // Listen for primary action button toggle (quiz or course depending on current page)
    window.addEventListener('kasa:toggle-quiz', () => {
      this.togglePrimaryAction();
    });

    window.addEventListener('kasa:manual-quiz', () => {
      if (store.isQuizRunning) {
        this.pauseQuiz();
      } else {
        this.triggerManualQuiz();
      }
    });

    // Observe document mutations with 500ms debounce to catch async iframe insertions without thrashing
    const observer = new MutationObserver(() => {
      if (this.scanDebounceTimer) {
        window.clearTimeout(this.scanDebounceTimer);
      }
      this.scanDebounceTimer = window.setTimeout(() => {
        this.scanDebounceTimer = null;
        this.triggerScan();
      }, 500);
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src']
    });

    // Heartbeat check every 2 seconds
    window.setInterval(() => this.triggerScan(), 2000);
    this.triggerScan();
  }

  public async triggerManualQuiz() {
    store.addLog('启动答题流程，正在扫描全页题目...', 'info');
    store.setQuizRunning(true);
    store.updateProgress({ status: 'playing' });
    this.processedIframeDocs.delete(document);
    const taskId = this.watchdog.renew();
    const signal = this.watchdog.signal;
    const isCurrent = () => this.watchdog.isCurrent(taskId);

    const context: IframeContext = {
      signal,
      isCurrent: () => isCurrent()
    };

    let processed = false;
    try {
      if (this.isStandaloneQuiz(document)) {
        processed = true;
        await doQuizTask(null, document, context);
      } else {
        const allIframes = getAllNestedIframes(document.documentElement);
        let found = false;
        for (const iframe of allIframes) {
          if (!isCurrent() || signal.aborted) break;
          if (isInternalChildOfTask(iframe)) continue;
          const src = iframe.src || '';
          const looksLikeQuizFrame =
            src.includes('work') ||
            src.includes('quiz') ||
            src.includes('exam') ||
            iframe.classList.contains('ans-work-module') ||
            iframe.parentElement?.classList.contains('ans-work-module');
          if (looksLikeQuizFrame && !iframe.contentDocument) {
            await waitIframeLoaded(iframe, signal);
            if (!isCurrent() || signal.aborted) break;
          }
          const iframeDoc = iframe.contentDocument;
          if (!iframeDoc) continue;
          const isQuiz = looksLikeQuizFrame || this.isStandaloneQuiz(iframeDoc);
          if (isQuiz) {
            found = true;
            processed = true;
            await doQuizTask(iframe, iframeDoc, context);
          }
        }
        if (!found) {
          const hasAnyQuestions = !!document.querySelector(
            '.questionLi, .TiMu.newTiMu, .TiMu, div[data-id], .singleQues, div[id^="question"], .Zy_TItle, .examPaper_subject, .questionBox, .subject_item, .examQuestion_item'
          );
          if (hasAnyQuestions) {
            processed = true;
            await doQuizTask(null, document, context);
          } else if (findVisiblePopupTestDialog(document)) {
            processed = true;
            const solvedPopup = await solveZhihuishuPopupTest(document, signal, isCurrent);
            if (!solvedPopup) {
              store.addLog('随堂弹题未自动关闭，请检查页面弹窗', 'warning');
            }
          } else {
            clearExamAutoResumeState();
            store.addLog('当前页面未检测到任何作业或测验任务点', 'warning');
            store.updateProgress({
              title: '未检测到作业/测验',
              status: 'idle',
              percent: 0,
              currentTime: '无任务'
            });
            return;
          }
        }
      }
    } catch (err) {
      clearExamAutoResumeState();
      if ((err as Error)?.name !== 'AbortError') {
        store.addLog(`答题执行异常: ${String(err)}`, 'error');
      }
    } finally {
      if (isCurrent()) {
        store.setQuizRunning(false);
        if (processed && !signal.aborted) {
          if (this.isStandaloneQuiz(document)) {
            this.processedIframeDocs.add(document);
          }
          if (store.progress.status !== 'paused' && store.actionMode !== 'course') {
            store.updateProgress({ status: 'finished' });
          }
        }
      }
    }
  }

  public togglePrimaryAction() {
    if (store.actionMode === 'course') {
      if (store.isCourseRunning) {
        this.pauseCourse();
      } else if (store.progress.status === 'paused' || this.isCoursePausedByUser) {
        this.resumeCourse();
      } else {
        // 用户点击「开始刷课」——这是唯一能给刷课授权的入口
        this.isCoursePausedByUser = false;
        this.userStartedCourse = true;
        store.addLog('已开始刷课，正在检测课程任务...', 'info');
        void Promise.resolve().then(() => this.triggerScan());
      }
      return;
    }

    if (store.isQuizRunning) {
      this.pauseQuiz();
    } else {
      void this.triggerManualQuiz();
    }
  }

  public pauseCourse() {
    this.isCoursePausedByUser = true;
    // 主动暂停 = 撤回授权，之后再进视频页也不会自己开播
    this.userStartedCourse = false;
    this.isZhihuishuVideoRunning = false;
    this.watchdog.renew();
    try {
      const topVideo = document.querySelector<HTMLVideoElement>(
        '#vjs_container_html5_api, video.vjs-tech, .videoArea video, video'
      );
      topVideo?.pause?.();
    } catch {}
    store.setCourseRunning(false);
    store.updateProgress({ status: 'paused' });
    store.addLog('已暂停刷课', 'warning');
  }

  public resumeCourse() {
    this.isCoursePausedByUser = false;
    // 「继续刷课」同样属于明确授权
    this.userStartedCourse = true;
    clearZhihuishuCompletionSuppression();
    // 用户明确要求重新开始：清除切集失败自停状态，重新允许尝试
    clearZhihuishuAutoStop();
    this.processedIframeDocs = new WeakSet<Document>();
    store.updateProgress({ status: 'playing' });
    store.addLog('已继续刷课，正在检测课程任务...', 'info');
    void Promise.resolve().then(() => {
      if (!this.isCoursePausedByUser) {
        void this.triggerScan();
      }
    });
  }

  public pauseQuiz() {
    clearExamAutoResumeState();
    this.isAutoResuming = false;
    store.addLog('已暂停答题', 'warning');
    this.watchdog.renew();
    store.setQuizRunning(false);
    store.updateProgress({ status: 'paused' });
  }

  private isQuizPageUrl(url?: string): boolean {
    const loc = typeof window !== 'undefined' ? window.location : undefined;
    const targetUrl = url ?? (loc?.href || `${loc?.pathname || ''}${loc?.search || ''}`);
    return /work\/|exam\/|quiz|dowork|doHomeWork|reVersionTest|reVersionPaper|doExam|examId=|onlineexamh5new|stuExamWeb|examPaper|doHomework/i.test(
      targetUrl
    );
  }

  private isStandaloneQuiz(doc: Document): boolean {
    if (isZhihuishuHost() && isZhihuishuVideoPage(doc)) {
      return false;
    }

    const questionSel =
      '.questionLi, .TiMu.newTiMu, .TiMu, div[data-id], .singleQues, div[id^="question"], div[id^="q_"], .examPaper_subject, .questionBox, .subject_item, .examQuestion_item';
    const optionSel =
      'ul.Zy_ulTop, li.before-after, .num_option, input[type="radio"], input[type="checkbox"], textarea, .answerBg, .subject_node, .nodeLab, .el-radio, .el-checkbox, .el-textarea__inner';

    const isOutsidePopup = (el: Element | null): boolean =>
      !!el &&
      !(
        typeof (el as HTMLElement).closest === 'function' &&
        (el as HTMLElement).closest('.dialog-test, .el-dialog__wrapper, .el-dialog, [role="dialog"]')
      );

    const rawQuestions =
      typeof doc.querySelectorAll === 'function'
        ? Array.from(doc.querySelectorAll<HTMLElement>(questionSel))
        : [];
    const hasQuestions =
      rawQuestions.length > 0
        ? rawQuestions.some((el) => isOutsidePopup(el))
        : typeof doc.querySelector === 'function' && isOutsidePopup(doc.querySelector(questionSel));

    const rawOptions =
      typeof doc.querySelectorAll === 'function'
        ? Array.from(doc.querySelectorAll<HTMLElement>(optionSel))
        : [];
    const hasOptions =
      rawOptions.length > 0
        ? rawOptions.some((el) => isOutsidePopup(el))
        : typeof doc.querySelector === 'function' && isOutsidePopup(doc.querySelector(optionSel));

    return (hasQuestions && hasOptions) || (this.isQuizPageUrl() && hasQuestions);
  }

  private async triggerScan() {
    if (this.isProcessing || store.isQuizRunning) return;
    this.isProcessing = true;

    try {
      await this.runPipeline();
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        store.addLog(`调度异常: ${String(err)}`, 'error');
      }
    } finally {
      this.isProcessing = false;
    }
  }

  private async runPipeline() {
    const taskId = this.watchdog.taskId || this.watchdog.renew();
    const signal = this.watchdog.signal;

    const isCurrent = () => this.watchdog.isCurrent(taskId);

    // Step 0: Check if current top-level document is a standalone Homework / Exam page
    if (this.isStandaloneQuiz(document)) {
      store.setActionMode('quiz');
      const resumeState = getExamAutoResumeState();
      if (resumeState && resumeState.active) {
        if (!this.processedIframeDocs.has(document) && !this.isAutoResuming) {
          this.processedIframeDocs.add(document);
          this.isAutoResuming = true;
          store.addLog('检测到考试自动翻页续跑状态，正在继续下一题作答...', 'info');
          window.setTimeout(() => {
            this.isAutoResuming = false;
            if (!store.isQuizRunning && getExamAutoResumeState()?.active) {
              void this.triggerManualQuiz();
            }
          }, 50);
        }
        return;
      }

      if (!this.processedIframeDocs.has(document)) {
        this.processedIframeDocs.add(document);
        if (store.progress.status !== 'finished' && store.progress.status !== 'paused') {
          store.addLog('已检测到作业/测验页面，请点击右上角【开始答题】启动作答', 'info');
          store.updateProgress({
            title: '已检测到作业/测验，点击【开始答题】启动',
            status: 'idle',
            percent: 0,
            currentTime: '未开始'
          });
        }
      }
      return;
    }

    const clearStaleExamResumeIfSafe = () => {
      const isDocComplete =
        typeof document === 'undefined' ||
        document.readyState === undefined ||
        document.readyState === 'complete';
      if (
        isDocComplete &&
        !this.isQuizPageUrl() &&
        !store.isQuizRunning &&
        getExamAutoResumeState()?.active
      ) {
        clearExamAutoResumeState();
      }
    };

    // Step 0.5: Handle Zhihuishu H5 video learning pages directly (strict 1.0x muted playback & popup quiz handling)
    if (isZhihuishuVideoPage(document)) {
      store.setActionMode('course');
      if (this.isCoursePausedByUser) {
        return;
      }
      // 未经用户点「开始刷课」授权前，绝不自动播放。
      //
      // 线上反馈：「每次点进视频，我还没点开始刷课就自动开始了」。
      // 这里只把面板显示切到"待开始"，不动视频——用户点按钮后
      // togglePrimaryAction 会置位 userStartedCourse 并主动触发一次扫描。
      if (!this.userStartedCourse) {
        if (!store.isCourseRunning && store.progress.status === 'idle') {
          store.updateProgress({
            title: '已检测到智慧树视频，点击【开始刷课】启动',
            status: 'idle',
            percent: 0,
            currentTime: '未开始'
          });
        }
        return;
      }
      // 反复切集失败时已自动停机：不再重试，避免持续触发平台风控
      if (isZhihuishuAutoStopped()) {
        return;
      }
      // 安全验证等待超时后不再自动拉起播放任务，避免在验证页上反复 play()。
      //
      // 但不能变成"永久锁死"：用户把验证做完后必须能自动继续，否则会被迫
      // "暂停→开始"手动重启。因此这里检查一次：
      //   · 验证弹窗仍在 → 保持停机（原意）
      //   · 弹窗已消失   → 视为用户已完成验证，清除超时锁并恢复刷课
      if (isZhihuishuCaptchaWaitTimedOut()) {
        if (findVisibleZhihuishuCaptchaDialog(document)) {
          if (store.isCourseRunning) {
            store.setCourseRunning(false);
          }
          return;
        }
        // 只有用户仍在"刷课授权"状态时才自动恢复；
        // 他已主动暂停的话，不能因为验证弹窗消失就把课开起来。
        if (!this.userStartedCourse) {
          clearZhihuishuAutoStop();
          return;
        }
        clearZhihuishuAutoStop();
        store.setCourseRunning(true);
        store.addLog('检测到安全验证已关闭，刷课已自动恢复', 'success');
      }
      clearStaleExamResumeIfSafe();
      if (Date.now() < getZhihuishuSwitchCooldownUntil(document)) {
        return;
      }
      const completedKey = getLastCompletedZhihuishuLessonKey();
      if (completedKey) {
        const currentKey = getZhihuishuLessonKey(document);
        if (currentKey === completedKey) {
          return;
        }
        clearZhihuishuCompletionSuppression();
      }
      if (!this.isZhihuishuVideoRunning) {
        this.isZhihuishuVideoRunning = true;
        store.setCourseRunning(true);
        try {
          await playZhihuishuVideoTask(document, { signal, isCurrent });
        } finally {
          this.isZhihuishuVideoRunning = false;
          if (isCurrent()) {
            store.setCourseRunning(false);
          }
        }
      }
      return;
    }

    // 1. Gather all iframes on page
    const allIframes = getAllNestedIframes(document.documentElement);
    if (!allIframes.length) {
      clearStaleExamResumeIfSafe();
      return;
    }

    let pendingTasksCount = 0;
    let hasUnfinishedQuiz = false;

    // 2. Process tasks sequentially
    for (const iframe of allIframes) {
      if (!isCurrent() || signal.aborted) return;
      if (!iframe.isConnected) continue;

      const src = iframe.src || '';
      if (src.startsWith('javascript:')) continue;

      await waitIframeLoaded(iframe, signal);
      if (!isCurrent() || signal.aborted || !iframe.isConnected) return;

      const iframeDoc = iframe.contentDocument;
      const iframeWin = iframe.contentWindow;
      if (!iframeDoc || !iframeWin) continue;

      // Skip internal child iframes that belong to an outer task container
      if (isInternalChildOfTask(iframe)) {
        continue;
      }

      // Skip already finished tasks
      if (isFinishedTask(iframe)) {
        continue;
      }

      // Check if this is an active task point container
      const hasJobIcon = iframe.parentElement?.querySelector('.ans-job-icon');
      const isRecognizedTask =
        hasJobIcon ||
        src.includes('video') ||
        src.includes('audio') ||
        src.includes('work') ||
        src.includes('quiz') ||
        src.includes('exam') ||
        src.includes('modules/') ||
        iframe.classList.contains('ans-work-module') ||
        iframe.parentElement?.classList.contains('ans-work-module') ||
        this.isStandaloneQuiz(iframeDoc);

      if (!isRecognizedTask) {
        continue;
      }

      const isQuizIframe =
        src.includes('work') ||
        src.includes('quiz') ||
        src.includes('exam') ||
        iframe.classList.contains('ans-work-module') ||
        iframe.parentElement?.classList.contains('ans-work-module') ||
        this.isStandaloneQuiz(iframeDoc);

      if (isQuizIframe) {
        hasUnfinishedQuiz = true;
        if (pendingTasksCount === 0 && !store.isCourseRunning) {
          store.setActionMode('quiz');
        }
        const resumeState = getExamAutoResumeState();
        if (resumeState && resumeState.active) {
          if (!this.processedIframeDocs.has(iframeDoc) && !this.isAutoResuming) {
            this.processedIframeDocs.add(iframeDoc);
            this.isAutoResuming = true;
            store.addLog('检测到考试自动翻页续跑状态，正在继续下一题作答...', 'info');
            window.setTimeout(() => {
              this.isAutoResuming = false;
              if (!store.isQuizRunning && getExamAutoResumeState()?.active) {
                void this.triggerManualQuiz();
              }
            }, 50);
          }
          continue;
        }
        if (!this.processedIframeDocs.has(iframeDoc)) {
          store.addLog('已检测到章节测验任务点，请点击右上角【开始答题】启动作答', 'info');
          store.updateProgress({
            title: '已检测到章节测验，点击【开始答题】启动',
            status: 'idle',
            percent: 0,
            currentTime: '未开始'
          });
          this.processedIframeDocs.add(iframeDoc);
        }
        continue;
      }

      if (this.processedIframeDocs.has(iframeDoc)) {
        continue;
      }

      store.setActionMode('course');
      if (this.isCoursePausedByUser) {
        continue;
      }

      pendingTasksCount++;
      const context: IframeContext = {
        signal,
        isCurrent: () => isCurrent() && iframe.isConnected && iframe.contentDocument === iframeDoc
      };

      store.setCourseRunning(true);
      try {
        if (src.includes('video')) {
          await playMediaTask('video', iframe, iframeDoc, context);
        } else if (src.includes('audio')) {
          await playMediaTask('audio', iframe, iframeDoc, context);
        } else if (['ppt', 'doc', 'pptx', 'docx', 'pdf'].some((t) => src.includes('modules/' + t))) {
          await readDocumentTask(iframeWin, context);
        }
      } finally {
        if (isCurrent()) {
          store.setCourseRunning(false);
        }
      }

      this.processedIframeDocs.add(iframeDoc);
    }

    if (!hasUnfinishedQuiz) {
      clearStaleExamResumeIfSafe();
    }

    // 3. When all tasks in current chapter are finished, navigate to next chapter!
    if (pendingTasksCount > 0 && !hasUnfinishedQuiz && isCurrent() && !signal.aborted) {
      // Re-verify that all visible jobs and quizzes now have ans-job-finished
      const stillUnfinished = allIframes.some((ifr) => {
        if (isInternalChildOfTask(ifr)) return false;
        const ifrSrc = ifr.src || '';
        const hasJob = ifr.parentElement?.querySelector('.ans-job-icon');
        const isQuiz =
          ifrSrc.includes('work') ||
          ifrSrc.includes('quiz') ||
          ifrSrc.includes('exam') ||
          ifr.classList.contains('ans-work-module') ||
          ifr.parentElement?.classList.contains('ans-work-module');
        return (hasJob || isQuiz) && !isFinishedTask(ifr);
      });

      if (!stillUnfinished) {
        this.watchdog.renew(); // Renew abort controller for the new chapter
        await tryNavigateNextChapter(document, signal, isCurrent);
      }
    }
  }
}

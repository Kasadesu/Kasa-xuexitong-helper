import './ui/floating-card';
import { ChapterScheduler } from './core/scheduler';
import { store } from './store';
import { replayZhihuishuFlightRecorderIfRedirected } from './adapters/zhihuishu-video';
import { installClickTrustProbe } from './core/human-input';
import { installShadowRootCapture } from './core/shadow-capture';

/**
 * 影子根捕获必须在**脚本最早期**安装（@run-at document-start）。
 *
 * 易盾等验证码把弹窗渲染进 mode:'closed' 的 shadow root：host 的 outerHTML
 * 是空的（`<div id="captchaYidun"></div>`，height=0），页面侧永远查不到里面的
 * canvas / 图片 / 指令文字。唯一机会是在 attachShadow 调用的那一瞬间接住返回的
 * ShadowRoot 引用——晚于验证码自身创建就再也抓不到了。
 */
const shadowHookOk = installShadowRootCapture();

const init = () => {
  // 每个文档（含 iframe）都安装取证探针：智慧树的目录/播放器可能位于 iframe，
  // 事件不会冒泡到顶层 document，只在顶层装会导致取证恒为空。
  installClickTrustProbe(document);

  // Only mount UI and start top-level scheduler in top window to prevent duplicate iframe execution
  if (window.top !== window.self) {
    return;
  }

  const mountPanel = () => {
    if (!document.body) {
      window.addEventListener('DOMContentLoaded', mountPanel, { once: true });
      return;
    }
    if (!document.querySelector('kasa-helper-panel')) {
      const panel = document.createElement('kasa-helper-panel');
      document.body.appendChild(panel);
      store.addLog('面板已就绪', 'info');
      if (shadowHookOk) {
        store.addLog('已启用 closed shadow root 捕获（用于易盾类验证码取图）', 'info');
      } else {
        store.addLog(
          '未能安装 shadow root 捕获钩子，若遇易盾类验证码将无法自动取图（请手动完成验证）',
          'warning'
        );
      }
      replayZhihuishuFlightRecorderIfRedirected(document);
    }
  };

  mountPanel();

  // Start automation scheduler
  const scheduler = new ChapterScheduler();
  scheduler.start();
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}

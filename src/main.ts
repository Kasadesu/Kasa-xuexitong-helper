import './ui/floating-card';
import { ChapterScheduler } from './core/scheduler';
import { store } from './store';
import { replayZhihuishuFlightRecorderIfRedirected } from './adapters/zhihuishu-video';
import { installClickTrustProbe } from './core/human-input';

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

import './ui/floating-card';
import { ChapterScheduler } from './core/scheduler';
import { store } from './store';
import { replayZhihuishuFlightRecorderIfRedirected } from './adapters/zhihuishu-video';
import { installClickTrustProbe } from './core/human-input';
import { installShadowRootCapture } from './core/shadow-capture';

/**
 * 影子根捕获必须**按需安装**，不能默认开启。
 *
 * 它解决的问题：易盾等验证码把弹窗渲染进 mode:'closed' 的 shadow root，
 * host 的 outerHTML 是空的，页面侧永远查不到里面的 canvas / 图片 / 指令文字。
 * 唯一机会是在 attachShadow 调用那一瞬间接住返回的 ShadowRoot 引用。
 *
 * 但它付出的代价很高：**篡改 Element.prototype.attachShadow**，属于全局原型污染。
 * 线上实测：启用后平台反作弊报出「检测到异常脚本」（其检测链路走 eval 特征探测），
 * 即使用 toString 伪装成 native 也照样被抓。
 *
 * 因此改为：只有用户显式开启「自动处理点选式安全验证」时才安装。
 * 默认关闭 → 没有任何原型篡改，反作弊无可乘之机。
 */
const shadowHookOk = store.config.captchaAutoSolve ? installShadowRootCapture() : false;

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
      if (store.config.captchaAutoSolve) {
        if (shadowHookOk) {
          store.addLog(
            '已启用点选验证自动处理，同时安装了 closed shadow root 捕获钩子（注意：该钩子会篡改原型，可能被反作弊识别）',
            'warning'
          );
        } else {
          store.addLog(
            '点选验证自动处理已开启，但 closed shadow root 钩子安装失败；若遇易盾类验证码将无法自动取图',
            'warning'
          );
        }
      } else {
        store.addLog('未安装 shadow root 钩子（点选验证自动处理关闭时无需它，可避免原型篡改被检测）', 'info');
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

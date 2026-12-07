import './ui/floating-card';
import { ChapterScheduler } from './core/scheduler';
import { store } from './store';
import { replayZhihuishuFlightRecorderIfRedirected } from './adapters/zhihuishu-video';
import { installClickTrustProbe } from './core/human-input';
import { installShadowRootCapture } from './core/shadow-capture';
import { installTrustSpoof, getWrappedListenerCount } from './core/trust-spoof';
import { installVisibilitySpoof, getSpoofedVisibilityProps } from './core/visibility-spoof';

/**
 * 可见性伪造也必须在页面脚本读取之前就位：乐视播放器 SDK（bcloud.js）
 * 在初始化时就注册了 visibilitychange 监听并当场读取 visibilityState。
 * 因此与 trust-spoof 一样放在模块顶层、init() 之前。
 */
const visibilitySpoofOk = store.config.spoofVisibility ? installVisibilitySpoof() : false;

/**
 * isTrusted 伪造必须在**平台注册监听器之前**完成，否则装晚了无效
 * （智慧树的 capture 阶段 click 监听会先拿到原始事件）。
 * 因此放在模块顶层、init() 之前，并由 @run-at document-start 保证时序。
 *
 * 默认关闭：这是对抗性功能，仅在使用者显式开启时才安装。
 */
const trustSpoofOk = store.config.spoofIsTrusted ? installTrustSpoof() : false;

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
      // isTrusted 伪造的结果另起一条日志：它与 shadow 钩子相互独立，
      // 而且包装数量是判断"装得够不够早"的关键指标（为 0 说明平台监听器已先注册）。
      if (store.config.spoofIsTrusted) {
        if (trustSpoofOk) {
          store.addLog(
            `已启用 isTrusted 伪造：已包装 ${getWrappedListenerCount()} 个输入类监听器（对抗性功能，随平台更新可能失效）`,
            'warning'
          );
        } else {
          store.addLog(
            'isTrusted 伪造安装失败：未能接管 EventTarget.prototype，可能是执行时机晚于平台',
            'error'
          );
        }
      }
      if (store.config.spoofVisibility) {
        if (visibilitySpoofOk) {
          store.addLog(
            `已启用可见性伪造：页面恒读到 visible（覆盖 ${getSpoofedVisibilityProps().join(', ')}）。` +
              '后台定时器仍会被浏览器节流',
            'warning'
          );
        } else {
          store.addLog('可见性伪造安装失败：未能取得 Document.prototype', 'error');
        }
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

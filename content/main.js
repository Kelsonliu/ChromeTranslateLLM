/**
 * main.js — content script 入口
 *
 * 装配各模块；处理开关消息、黑白名单；页面卸载时清理。
 */

(function () {
  'use strict';

  /*
   * 代际守卫。
   *
   * 扩展重载后，旧 content script 仍留在页面的隔离世界里——它的 chrome.runtime
   * 已失效，但它设置的全局变量还在。若用"见到标记就 return"的写法，
   * background 补注入的新脚本会直接退出、不注册监听器，页面就再也开不了翻译
   * （只能刷新），补注入形同虚设。
   *
   * 改为递增代际、由最新一代接管：每个实例记住自己的代号，收到消息时先比对
   * 全局代号，旧实例主动让位。这样既让新实例生效，又不会重复响应同一条消息。
   */
  const GEN = (window.__ollamaTransGen = (window.__ollamaTransGen || 0) + 1);

  const T = window.__ollamaTrans;
  let settings = null;
  let active = false; // 本实例是否已启用，用于保证 enable() 幂等
  // 每次 enable/disable 递增。enable 里 await 读取设置期间用户可能已关闭翻译，
  // 回来时比对令牌，过期就放弃，避免"刚关掉又自己开起来"
  let enableToken = 0;

  /** 见 queue.js safeSend：扩展重载后 sendMessage 会同步抛错 */
  function safeSend(msg) {
    try { return chrome.runtime.sendMessage(msg).catch(() => undefined); } catch { return Promise.resolve(undefined); }
  }

  /** 站点黑白名单判断 */
  function siteAllowed(s) {
    const host = location.hostname;
    if (s.useWhitelist) {
      return (s.whitelist || []).some((h) => host === h || host.endsWith('.' + h));
    }
    return !(s.blacklist || []).some((h) => host === h || host.endsWith('.' + h));
  }

  async function enable() {
    // 幂等：background 补注入时，脚本启动时的状态查询与随后的 SET_ENABLED
    // 会双双触发 enable()，不拦住就会重复分析页面并泄漏一个 MutationObserver
    if (active) return;
    active = true;
    const token = ++enableToken;

    try {
      settings = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    } catch (e) {
      active = false;
      console.info('[Ollama翻译] 读取设置失败（扩展可能刚重新加载，刷新页面即可）:', e && e.message);
      return;
    }
    if (token !== enableToken) return; // 等待期间已被关闭
    if (!settings) { active = false; return; }
    if (!siteAllowed(settings)) {
      active = false;
      console.info(`[Ollama翻译] 当前站点 ${location.hostname} 被${settings.useWhitelist ? '白名单模式排除' : '黑名单屏蔽'}，不翻译`);
      return;
    }
    console.log(`[Ollama翻译] 已启用  模型: ${settings.model || '（未选择！）'}  目标语言: ${settings.targetLang}`);
    T.queue.setSettings(settings);
    T.queue.setEnabled(true);

    // ① 先分析页面结构，拿到正文容器与标题清单
    const struct = T.readability.analyzeStructure(settings.targetLang);
    console.log(
      `[Ollama翻译] 页面结构: ${struct.pageType}` +
      `（article 数 ${struct.articleCount}）  正文容器:`, struct.container,
      `\n  发现 ${struct.headings.length} 个待译标题`
    );

    // ② 视口观察器先启动（start 内部会先 stop，晚启动会清掉下面注册的标题观察）
    T.observer.start(settings, struct.container);

    // ③ 标题分流：主标题 + 首屏附近的抢先送译；其余标题**显式**纳入观察，
    //    因为标题可能落在正文容器之外，只靠容器扫描会漏掉，滚到也不翻。
    const nearLimit = window.innerHeight * 1.5;
    const near = [];
    const far = [];
    struct.headings.forEach((el, i) => {
      // 主标题始终抢先（确立全局术语）
      if (i === 0 || el.getBoundingClientRect().top < nearLimit) near.push(el);
      else far.push(el);
    });
    if (near.length) {
      T.queue.enqueue(near.map((el, i) => ({ el, priority: i === 0 ? -1 : 0 })));
    }
    if (far.length) T.observer.observeElements(far, 1);
    console.log(`[Ollama翻译] 标题共 ${struct.headings.length} 个：${near.length} 个抢先翻译，${far.length} 个待滚动到时翻译`);
  }

  /** @param {boolean} [keepTranslations] 保留已有译文（熔断自动停止时） */
  function disable(keepTranslations) {
    active = false;
    enableToken++;
    T.queue.setEnabled(false);
    T.queue.clear();
    T.observer.stop();
    if (keepTranslations) T.inject.removeMarkers();
    else T.inject.removeAll();
  }

  /**
   * 设置实时生效：在设置页保存后，已开启翻译的页面无需重新开关。
   *  - 译文样式：就地更新已有译文
   *  - 模型 / 目标语言 / 提示词 / 温度：作用于之后翻译的段落（已有译文不变，
   *    想全部按新设置重译，关闭再开启翻译即可）
   *  - 黑白名单：当前站点被排除时自动关闭
   */
  chrome.storage.onChanged.addListener((changes, area) => {
    if (GEN !== window.__ollamaTransGen) return;
    if (area !== 'local' || !changes.settings || !active || !settings) return;
    const prev = settings;
    settings = { ...prev, ...(changes.settings.newValue || {}) };

    if (!siteAllowed(settings)) {
      console.info(`[Ollama翻译] 设置变更：当前站点 ${location.hostname} 已被排除，关闭翻译`);
      safeSend({ type: 'SET_TAB_STATE', enabled: false });
      return;
    }
    T.queue.setSettings(settings);
    T.observer.setTargetLang(settings.targetLang);
    if (prev.translationStyle !== settings.translationStyle) {
      T.inject.restyle(settings.translationStyle || 'muted');
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    // 旧代际实例让位：同一条消息只由最新一代处理
    if (GEN !== window.__ollamaTransGen) return false;

    if (msg.type === 'PING_CS') {
      sendResponse({ pong: true }); // background 用来探测内容脚本是否就绪
    } else if (msg.type === 'SET_ENABLED') {
      msg.enabled ? enable() : disable(!!msg.keepTranslations);
      sendResponse({ ok: true });
    } else if (msg.type === 'GET_PAGE_STATUS') {
      sendResponse({
        enabled: T.queue.isEnabled(),
        pending: T.queue.pendingCount(),
        translated: document.querySelectorAll('[data-ol-translated]').length,
      });
    }
    return false;
  });

  // 页面加载时恢复该 tab 的开关状态（如刷新前已开启）
  safeSend({ type: 'GET_TAB_STATE' }).then((res) => { if (res && res.enabled) enable(); });
})();
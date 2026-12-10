/**
 * queue.js — 翻译队列
 *
 * 设计要点：
 *  - 取件时动态排序（而非入队时静态排序）：用户在滚动，入队时的顺序很快过期。
 *    三级排序 = 锚点标题 > 当前视口内 > 优先级(标题>正文>列表…)+文档序。
 *  - 并发上限默认 2（本地模型算力有限，请求堆积只会让所有段落一起变慢）。
 *  - 上下文按"文档位置就近"选取已译段落，而不是"最近完成的段落"——
 *    视口优先调度会打乱完成顺序，按时间取会串到无关章节。
 *  - 注入前做结构校验：元素仍在文档中、未被重复翻译、内容未被 SPA 重渲染。
 *  - 队列长度变化时上报 background（popup 徽标显示）。
 */

(function () {
  'use strict';

  // 补注入接管：扩展重载后旧实例的队列可能仍在跑（其 chrome.runtime 已失效），
  // 先让它停下，避免新旧两套队列同时处理同一批段落
  const prevQueue = window.__ollamaTrans && window.__ollamaTrans.queue;
  if (prevQueue) {
    try { prevQueue.setEnabled(false); prevQueue.clear(); } catch { /* 旧上下文失效，忽略 */ }
  }

  const MAX_CONCURRENT = 2;
  // 上下文越长，每段的提示词预处理越慢（此前最多 1500 字，常是正文的 2~3 倍）。
  // 指代与术语一致性主要靠紧邻的上一段 + 标题，更多收益有限
  const CONTEXT_PAIRS = 1;        // 携带最近 N 段 (原文,译文) 作为上下文
  const CONTEXT_CHAR_LIMIT = 600;  // 上下文总字符截断
  const CONTEXT_PIECE_LIMIT = 250; // 单段原文/译文过长时只取结尾这么多字（最贴近当前段）
  const MAX_RETRIES = 2;          // 每段自动重试次数（共 1+2=3 次尝试后停止）
  const FAILURE_CIRCUIT_LIMIT = 6; // 连续失败达到该次数 → 熔断，停止整页翻译
  const RETRY_BASE_DELAY = 1000;   // 自动重试退避：1s、2s…（服务抖动时立即重试多半还会失败）
  const STATUS_THROTTLE = 200;     // 队列状态上报节流（ms）

  const state = {
    items: [],            // { el, priority, text, rawText, tagMap, retries }
    running: 0,
    consecutiveFailures: 0,
    // 已完成的翻译，保留元素引用以便按"文档位置就近"取上下文
    // （视口优先调度打乱了完成顺序，按完成时间取上下文会串到无关章节）
    done: [],             // [{ el, src, dst }]
    titlePair: null,      // { src, dst } 页面主标题及其译文，作为全局术语锚点
    pageTitle: document.title || '',
    pageH1: (document.querySelector('h1') || {}).textContent || '',
    settings: null,       // main.js 启动时注入
    enabled: false,
    waiting: new Map(),   // el -> timer，处于重试退避中的段落
  };

  const DONE_KEEP = 60; // done 列表上限，超出丢弃最旧的

  /**
   * 安全发送消息。扩展重载后旧上下文里 chrome.runtime.sendMessage 会**同步抛出**
   * "Extension context invalidated"，单靠 .catch() 接不住，会变成未捕获异常。
   */
  function safeSend(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => undefined);
    } catch {
      return Promise.resolve(undefined);
    }
  }

  const pendingCount = () => state.items.length + state.running + state.waiting.size;

  // 节流上报：pump 循环里每取一件都会触发，逐次发送会刷爆消息通道与 storage 写入
  let statusTimer = null;
  function reportStatus() {
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      safeSend({ type: 'QUEUE_STATUS', pending: pendingCount() });
    }, STATUS_THROTTLE);
  }

  /**
   * 失败标记上"重试"按钮的行为：
   *  - 队列仍在运行 → 只重排这一段
   *  - 队列已停（熔断自动停止后）→ 单段入队不会被处理，改为重新开启整页翻译
   */
  function makeRetry(el) {
    return () => {
      delete el.dataset.olQueued;
      if (state.enabled) enqueue([{ el, priority: 0 }]);
      else safeSend({ type: 'SET_TAB_STATE', enabled: true });
    };
  }

  /** 缓存 key 中的"翻译配置"部分：模型/目标语言/提示词任一变化都应视为不同译文 */
  function cacheProfile() {
    const s = state.settings || {};
    // promptVersion：内置提示词/消息结构的版本，升级后旧译文不再命中
    return [s.model || '', s.targetLang || '', s.systemPrompt || '', s.promptVersion || 0].join('\n');
  }

  /** 入队。已在队列/已翻译/已标记跳过的元素由调用方过滤。 */
  function enqueue(blocks) {
    if (!state.enabled) return; // 已关闭（含熔断停止）时不再接收
    const fresh = [];
    for (const b of blocks) {
      if (b.el.dataset.olQueued || b.el.dataset.olTranslated) continue;
      // 二次结构查重：调用方漏掉时兜底（祖先已翻译 / 落在自己注入的译文里）
      if (b.el.closest('[data-ollama-trans]')) continue;
      if (b.el.parentElement && b.el.parentElement.closest('[data-ol-translated]')) continue;

      b.el.dataset.olQueued = '1';
      const { text, tagMap } = window.__ollamaTrans.placeholder.serialize(b.el);
      const item = {
        el: b.el,
        priority: b.priority,
        text,
        // 入队时的文本快照：注入前比对，SPA 若已重渲染该元素则丢弃这份译文
        rawText: b.el.textContent.trim(),
        tagMap,
        retries: b.retries || 0,
        isTitle: /^H[1-6]$/.test(b.el.tagName),
        cachePending: true, // 预查缓存完成前不参与调度
      };
      state.items.push(item);
      fresh.push(item);
    }
    reportStatus();
    if (fresh.length) precheckCache(fresh);
    pump();
  }

  /**
   * 入队时批量预查缓存。此前查缓存发生在 processOne 里，得先占到并发槽：
   * 两个槽都被模型请求占着时，已缓存的段落要干等几秒。现在命中项直接注入，
   * 未命中项解除 cachePending 后正常调度（processOne 不再重复查缓存）。
   */
  async function precheckCache(items) {
    const cache = window.__ollamaTrans.cache;
    const profile = cacheProfile();
    const hits = await cache.getMany(items.map((it) => it.text), profile);
    for (const it of items) {
      it.cachePending = false;
      it.cacheChecked = true;
      const idx = state.items.indexOf(it);
      if (idx < 0) continue; // 等待期间已被清空/取走
      const v = hits.get(it.text);
      if (v == null || !state.enabled || !it.el.isConnected) continue;
      state.items.splice(idx, 1);
      finishItem(it, v);
    }
    reportStatus();
    pump();
  }

  /**
   * 组装上下文：取该元素在**文档中紧邻其前面**的已翻译段落。
   * 不用"最近完成的段落"——视口优先调度会让完成顺序跳跃，
   * 按时间取会把无关章节的内容当成上文，反而干扰指代与术语。
   */
  function buildContext(el) {
    const preceding = [];
    for (const d of state.done) {
      if (!d.el.isConnected) continue;
      const pos = el.compareDocumentPosition(d.el);
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) preceding.push(d);
    }
    // 按文档顺序排序后取最靠近当前元素的 N 段
    preceding.sort((a, b) =>
      a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    );
    const near = preceding.slice(-CONTEXT_PAIRS);

    // 标题译文始终带上，作为全局术语锚点（不占用就近段落名额）
    const out = [];
    let total = 0;
    // 过长的原文/译文只保留结尾部分（最贴近当前段，指代多落在这里）
    const tail = (s) => (s && s.length > CONTEXT_PIECE_LIMIT ? '…' + s.slice(-CONTEXT_PIECE_LIMIT) : s);
    if (state.titlePair && state.titlePair.src !== undefined) {
      const t = state.titlePair;
      if (t.el !== el) {
        const src = tail(t.src), dst = tail(t.dst);
        total += src.length + (dst ? dst.length : 0);
        out.push({ src, dst });
      }
    }
    for (const p of near) {
      const src = tail(p.src), dst = tail(p.dst);
      const len = src.length + (dst ? dst.length : 0);
      if (total + len > CONTEXT_CHAR_LIMIT) break;
      total += len;
      out.push({ src, dst });
    }
    return out;
  }

  /** 元素当前是否在视口内（用户正在看的内容） */
  function isInViewport(el) {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight;
  }

  /**
   * 取出下一个条目。
   * 用户随时在滚动，入队时的排序会过期，所以取件时动态挑选，三级排序：
   *   ① 锚点标题（priority < 0，即页面主标题）—— 无视视口，最先译，
   *      它确立全局术语，后续段落都拿它当上下文
   *   ② 当前视口内的内容 —— 用户正在看的永远插队到预取内容前面
   *   ③ 同档内按优先级（标题 > 正文 > 列表 > …），再按文档顺序
   */
  function nextItem() {
    let bestIdx = -1;
    let bestRank = 9;
    let bestPri = 99;
    let bestEl = null;

    for (let i = 0; i < state.items.length; i++) {
      const it = state.items[i];
      // 顺带清理失效条目（已从 DOM 移除或已被翻译）
      if (!it.el.isConnected || it.el.dataset.olTranslated) {
        delete it.el.dataset.olQueued;
        state.items.splice(i, 1);
        i--;
        continue;
      }
      if (it.cachePending) continue;
      const rank = it.priority < 0 ? 0 : isInViewport(it.el) ? 1 : 2;
      if (rank > bestRank) continue;
      if (rank < bestRank || it.priority < bestPri) {
        bestRank = rank; bestPri = it.priority; bestIdx = i; bestEl = it.el;
        continue;
      }
      // 同档同优先级：取文档中更靠前的，保证阅读顺序自然
      if (it.priority === bestPri && bestEl &&
          (bestEl.compareDocumentPosition(it.el) & Node.DOCUMENT_POSITION_PRECEDING)) {
        bestIdx = i; bestEl = it.el;
      }
    }
    if (bestIdx < 0) return null;
    return state.items.splice(bestIdx, 1)[0];
  }

  async function processOne(item) {
    const { el, text } = item;
    const inject = window.__ollamaTrans.inject;
    const cache = window.__ollamaTrans.cache;
    const profile = cacheProfile();
    inject.clearFailed(el); // 之前失败留下的"重试"标记（如重新开启翻译后再次处理）

    // 1) 查缓存：入队时已预查过（precheckCache）则跳过。
    //    await 期间用户可能已关闭翻译，回来要再确认一次
    if (!item.cacheChecked) {
      const cached = await cache.get(text, profile);
      if (!state.enabled || !el.isConnected) { delete el.dataset.olQueued; return; }
      if (cached) {
        finishItem(item, cached);
        return;
      }
    }

    // 2) 请求 background 翻译
    inject.showLoading(el);
    let res;
    try {
      res = await chrome.runtime.sendMessage({
        type: 'TRANSLATE_REQUEST',
        payload: {
          text,
          contextBefore: buildContext(el),
          pageTitle: state.pageTitle,
          pageH1: state.pageH1.trim().slice(0, 200),
        },
      });
    } catch (e) {
      res = { error: 'RUNTIME', message: e.message };
    }
    inject.removeLoading(el);

    if (!state.enabled || !el.isConnected) { delete el.dataset.olQueued; return; }

    // 扩展已重载、本实例的通信通道失效：静默停止，等新实例接管（或用户刷新）
    if (res && res.error === 'RUNTIME' && /context invalidated/i.test(res.message || '')) {
      state.enabled = false;
      clear();
      delete el.dataset.olQueued;
      return;
    }
    // 关闭翻译时 background 主动中止的请求：不是失败
    if (res && res.error === 'ABORTED') { delete el.dataset.olQueued; return; }

    if (res && res.text) {
      state.consecutiveFailures = 0;
      cache.set(text, profile, res.text);
      finishItem(item, res.text);
    } else {
      const errCode = res ? res.error : 'NO_RESPONSE';
      const errMsg = res ? res.message || res.error : chrome.i18n.getMessage('unknownError');
      const attempt = item.retries + 1;
      console.error(
        `[Ollama翻译] 翻译失败（第 ${attempt}/${MAX_RETRIES + 1} 次尝试）`,
        '\n  错误码:', errCode,
        '\n  详情:', errMsg,
        '\n  原文:', text.slice(0, 120) + (text.length > 120 ? '…' : ''),
        '\n  元素:', el
      );

      // 熔断：连续失败过多说明是全局问题（服务挂了/OLLAMA_ORIGINS 未配置），
      // 继续排队只会刷一屏失败标记，直接停止整页翻译
      state.consecutiveFailures++;
      if (state.consecutiveFailures >= FAILURE_CIRCUIT_LIMIT) {
        console.error(
          `[Ollama翻译] 连续失败 ${state.consecutiveFailures} 次，已停止本页翻译。` +
          '常见原因：1) Ollama 未启动 2) OLLAMA_ORIGINS 未设置为 chrome-extension://* 3) 模型名无效。' +
          '最后错误：' + errMsg
        );
        const message = chrome.i18n.getMessage('qStopped', [String(state.consecutiveFailures), String(errMsg)]);
        // 本地立即停下（不等 background 回传关闭消息），已有译文保留
        state.enabled = false;
        clear();
        delete el.dataset.olQueued;
        // 队列已停，此处"重试"会重新开启整页翻译（见 makeRetry）
        inject.markFailed(el, chrome.i18n.getMessage('qStoppedRetry', [message]), makeRetry(el));
        safeSend({ type: 'QUEUE_ERROR', fatal: true, message });
        return;
      }

      if (item.retries < MAX_RETRIES) {
        // 自动重试：指数退避后重新入队（保留重试计数）。
        // 退避期间保留 olQueued 标记，防止观察器把它当新段落重复收集
        const delay = RETRY_BASE_DELAY * 2 ** item.retries;
        const timer = setTimeout(() => {
          state.waiting.delete(el);
          delete el.dataset.olQueued;
          if (!state.enabled || !el.isConnected) return;
          enqueue([{ el, priority: 0, retries: item.retries + 1 }]);
        }, delay);
        state.waiting.set(el, timer);
        reportStatus();
      } else {
        // 重试次数用尽：停止自动调用，仅保留手动重试按钮（点击后计数清零）
        inject.markFailed(el, chrome.i18n.getMessage('qRetried', [String(errMsg), String(MAX_RETRIES)]), makeRetry(el));
      }
    }
  }

  const norm = (s) => s.replace(/\s+/g, ' ').trim();

  function finishItem(item, translated) {
    const { el, text, rawText, tagMap, isTitle } = item;
    const ph = window.__ollamaTrans.placeholder;
    const inject = window.__ollamaTrans.inject;

    // 注入前的结构校验：
    // ① 元素还在文档里 ② 没有被别的流程抢先译过 ③ 内容未被 SPA 重渲染
    // 第 ③ 条最关键——X/Facebook 这类页面会复用 DOM 节点填充新内容，
    // 若不校验就会把上一条内容的译文贴到新内容下面。
    if (!el.isConnected) { delete el.dataset.olQueued; return; }
    if (el.dataset.olTranslated) { delete el.dataset.olQueued; return; }
    if (norm(el.textContent) !== norm(rawText)) {
      console.warn('[Ollama翻译] 元素内容在翻译期间已变化，丢弃该译文以免错位:', el);
      delete el.dataset.olQueued;
      delete el.dataset.olSkip; // 允许后续重新收集新内容
      return;
    }

    const frag = ph.deserialize(translated, tagMap);
    inject.injectTranslation(el, frag, state.settings.translationStyle || 'muted');
    delete el.dataset.olQueued;

    const pair = { el, src: ph.stripOrphanMarkers(text), dst: ph.stripOrphanMarkers(translated) };
    // 首个翻译完成的标题作为全局术语锚点
    if (isTitle && !state.titlePair) state.titlePair = pair;

    state.done.push(pair);
    if (state.done.length > DONE_KEEP) state.done.shift();
  }

  /** 调度循环：并发槽有空且队列非空就继续取 */
  function pump() {
    while (state.enabled && state.running < MAX_CONCURRENT) {
      const item = nextItem();
      if (!item) break;
      state.running++;
      reportStatus();
      processOne(item).finally(() => {
        state.running--;
        reportStatus();
        pump();
      });
    }
    reportStatus();
  }

  function clear() {
    for (const item of state.items) delete item.el.dataset.olQueued;
    for (const [el, timer] of state.waiting) { clearTimeout(timer); delete el.dataset.olQueued; }
    state.waiting.clear();
    state.items = [];
    state.done = [];
    state.titlePair = null;
    state.consecutiveFailures = 0;
    reportStatus();
  }

  window.__ollamaTrans = window.__ollamaTrans || {};
  window.__ollamaTrans.queue = {
    enqueue,
    clear,
    setSettings: (s) => { state.settings = s; },
    setEnabled: (v) => {
      state.enabled = v;
      if (v) {
        state.consecutiveFailures = 0;
        // SPA 路由切换后标题会变，每次开启时重新取
        state.pageTitle = document.title || '';
        state.pageH1 = (document.querySelector('h1') || {}).textContent || '';
        pump();
      }
    },
    isEnabled: () => state.enabled,
    pendingCount,
  };
})();
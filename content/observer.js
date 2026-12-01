/**
 * observer.js — 视口监听与动态内容监听
 *
 *  - IntersectionObserver: rootMargin 底部放宽 50%，即"当前视口 + 下方半屏"
 *    进入范围就入队，轻量预取、不抢占正在看的段落的算力。
 *  - MutationObserver: 监听新增节点（无限滚动/异步渲染）。只对**新增节点所在的
 *    子树**做增量收集，而不是每次都重扫整个正文容器——信息流页面（X、微博等）
 *    DOM 动辄上万节点，全量重扫每 500ms 一次会明显拖慢滚动。
 */

(function () {
  'use strict';

  // 补注入接管：扩展重载后旧实例的观察器仍在监听整棵 DOM，先断开它
  const prevObserver = window.__ollamaTrans && window.__ollamaTrans.observer;
  if (prevObserver) {
    try { prevObserver.stop(); } catch { /* 忽略 */ }
  }

  const MUTATION_DEBOUNCE = 500;  // 新增节点批量去抖（ms）
  const MAX_INCREMENTAL = 60;     // 一批新增节点超过该数量时，直接对正文容器全量重扫更划算
  // 兜底全量重扫的最小间隔：增量扫描只看新增节点，捕捉不到"原有元素由隐藏变为可见"
  // （如点击展开全文只切换了 class）。有 DOM 变动时最多每 5s 全量扫一次补漏
  const FULL_RESCAN_INTERVAL = 5000;

  // 增量扫描的起点：新增节点所在的块级/div 祖先。
  // 例如 <p> 里异步填入一个 <span>，必须从 <p> 开始扫，才能把整段作为一个翻译单元
  const SCAN_ANCESTOR_SELECTOR =
    'p, li, dd, dt, blockquote, td, th, figcaption, h1, h2, h3, h4, h5, h6, div, section, article';

  let io = null;
  let mo = null;
  let root = null;
  let targetLang = '简体中文';
  let flushTimer = null;
  let dirty = new Set();
  let fullRescan = false;
  let lastFullScan = 0;

  function ensureIO() {
    if (io) return io;
    io = new IntersectionObserver(
      (entries) => {
        const visible = [];
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          io.unobserve(el); // 只需触发一次
          if (el.dataset.olTranslated || el.dataset.olQueued || el.dataset.olSkip) continue;
          visible.push({ el, priority: Number(el.dataset.olPriority || 9) });
        }
        if (visible.length) window.__ollamaTrans.queue.enqueue(visible);
      },
      // 视口 + 下方半屏：滚动到哪翻到哪，只轻量预取，
      // 避免抢占算力导致"正在看的段落"排队等待
      { rootMargin: '0px 0px 50% 0px' }
    );
    return io;
  }

  /**
   * 收集 scope 下的翻译单元并交给 IntersectionObserver 盯着。
   * @param {Element} scope 扫描范围
   * @param {object}  [stats] 跳过原因统计
   * @returns {number} 新纳入观察的段落数
   */
  function observeBlocks(scope, stats) {
    const blocks = window.__ollamaTrans.readability.collectBlocks(scope, targetLang, stats, root);
    const observer = ensureIO();
    for (const b of blocks) {
      b.el.dataset.olPriority = String(b.priority);
      observer.observe(b.el);
    }
    return blocks.length;
  }

  /**
   * 首次扫描：正文容器扫不到内容时回退到整个 body 再扫一次
   * （容器识别偏差是最常见原因），仍为 0 再输出诊断信息。
   *
   * 注意：诊断用 console.info 而非 console.warn——内容脚本的 warn/error 会被
   * 收进 chrome://extensions 的"错误"面板，而"页面没有可翻译内容"（如本身就是中文页）
   * 是正常情况，不应显示为扩展错误。
   */
  function initialScan() {
    let stats = {};
    let count = observeBlocks(root, stats);
    if (!count && root !== document.body) {
      console.info('[Ollama翻译] 正文容器内未找到可翻译段落，回退到整个页面重新收集。原容器:', root);
      root = document.body;
      stats = {}; // 只统计最终这次扫描，避免同一元素被计两次
      count = observeBlocks(root, stats);
    }
    console.log(`[Ollama翻译] 收集到 ${count} 个可翻译段落（进入视口后开始翻译）`);
    if (!count) {
      const n = (k) => stats[k] || 0;
      console.info(
        '[Ollama翻译] 暂未找到可翻译内容（页面后续动态加载的内容仍会自动收集）。跳过统计：' +
        `已是目标语言 ${n('sameLang')}，文本过短/为空 ${n('short')}，` +
        `不可见 ${n('hidden')}，位于导航/侧栏/页脚等区域 ${n('region')}，此前已标记跳过 ${n('marked')}。` +
        '若均为 0，内容可能在 iframe/Shadow DOM 内（暂不支持）。'
      );
    }
  }

  /** 是否为插件自己注入的节点（译文块/loading/失败标记），这些不触发重扫 */
  function isOwnNode(n) {
    return n.nodeType === 1 &&
      (n.hasAttribute('data-ollama-trans') ||
        n.classList.contains('ollama-trans-loading-host') ||
        n.classList.contains('ollama-trans-fail-host'));
  }

  function onMutations(mutations) {
    for (const m of mutations) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1 && n.nodeType !== 3) continue; // 只关心元素与文本
        if (isOwnNode(n)) continue;
        const el = n.nodeType === 1 ? n : n.parentElement;
        if (!el) continue;
        if (dirty.size >= MAX_INCREMENTAL) { fullRescan = true; break; }
        dirty.add(el);
      }
      if (fullRescan) break;
    }
    if ((dirty.size || fullRescan) && !flushTimer) {
      flushTimer = setTimeout(flush, MUTATION_DEBOUNCE);
    }
  }

  function flush() {
    flushTimer = null;
    const targets = dirty;
    let full = fullRescan;
    dirty = new Set();
    fullRescan = false;

    const T = window.__ollamaTrans;
    if (!T.queue.isEnabled()) return;

    // 正文容器本身被替换（SPA 路由切换）→ 重新识别并全量扫描
    if (!root || !root.isConnected) {
      root = T.readability.findMainContent();
      full = true;
    }
    if (full || Date.now() - lastFullScan > FULL_RESCAN_INTERVAL) {
      lastFullScan = Date.now();
      observeBlocks(root);
      return;
    }

    // 映射到扫描起点 → 只保留正文容器内的 → 去掉被其他起点包含的（避免重复扫描）
    const scopes = new Set();
    for (const el of targets) {
      if (!el.isConnected || !root.contains(el)) continue;
      const anc = el.closest(SCAN_ANCESTOR_SELECTOR);
      scopes.add(anc && root.contains(anc) ? anc : el);
    }
    const list = Array.from(scopes);
    for (const scope of list) {
      if (list.some((o) => o !== scope && o.contains(scope))) continue;
      observeBlocks(scope);
    }
  }

  function start(settings, container) {
    // 幂等：重复 start 时先断开上一轮的观察器。
    // 否则下面的 mo 赋值会直接覆盖旧引用而从未 disconnect，
    // 留下一个仍在监听整棵 DOM 树、且再也无法被 stop() 断开的幽灵观察器。
    stop();

    targetLang = settings.targetLang || '简体中文';
    // 容器由 main.js 的结构分析传入，避免重复识别
    root = container || window.__ollamaTrans.readability.findMainContent();
    initialScan();
    lastFullScan = Date.now();

    mo = new MutationObserver(onMutations);
    mo.observe(document.body, { childList: true, subtree: true });
  }

  function stop() {
    if (io) { io.disconnect(); io = null; }
    if (mo) { mo.disconnect(); mo = null; }
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    dirty = new Set();
    fullRescan = false;
    document.querySelectorAll('[data-ol-priority]').forEach((el) => delete el.dataset.olPriority);
  }

  /** 设置变更时更新目标语言（影响后续收集时的"已是目标语言"判断） */
  function setTargetLang(lang) {
    targetLang = lang || '简体中文';
  }

  /**
   * 显式把一批元素纳入视口观察（用于正文容器**之外**的标题）。
   * 容器识别有偏差时，文章标题可能落在容器外，仅靠 observeBlocks 扫不到，
   * 滚动过去也不会被翻译。
   */
  function observeElements(els, priority) {
    const observer = ensureIO();
    for (const el of els) {
      if (el.dataset.olTranslated || el.dataset.olQueued) continue;
      el.dataset.olPriority = String(priority);
      observer.observe(el);
    }
  }

  window.__ollamaTrans = window.__ollamaTrans || {};
  window.__ollamaTrans.observer = { start, stop, observeElements, setTargetLang };
})();

/**
 * readability.js — 正文识别与翻译单元收集
 *
 * 两件事：
 *  1. findMainContent(): 用类 Readability 的启发式找到"正文容器"。
 *     优先语义化标签（article/main/[role=main]），否则对候选容器按
 *     文本密度 + <p> 占比打分取最高者，兜底 document.body。
 *  2. collectBlocks(root): 从容器里收集可翻译的块级单元并给出优先级，
 *     同时过滤导航/页脚/代码块/碎片文本等不该翻译的内容。
 */

(function () {
  'use strict';

  // 可作为翻译单元的块级标签 → 优先级（数字小者优先）
  // 标题排最前：先译标题能最快建立页面内容骨架，正文段落随后跟上
  const BLOCK_PRIORITY = {
    H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1,
    P: 2,
    LI: 3, DD: 3, DT: 3,
    BLOCKQUOTE: 4,
    TD: 5, TH: 5,
    FIGCAPTION: 6,
  };

  // 命中即整棵子树跳过
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'PRE', 'CODE',
    'NAV', 'FOOTER', 'ASIDE', 'IFRAME', 'SVG', 'CANVAS', 'FORM', 'BUTTON',
    'SELECT', 'TEXTAREA', 'INPUT', 'VIDEO', 'AUDIO']);

  // class/id 含这些词的容器视为非正文（广告、侧栏、评论工具条…）
  const SKIP_PATTERN = /(^|[-_ ])(nav|menu|sidebar|footer|header|banner|ad|ads|advert|promo|share|social|comment-tool|breadcrumb|pagination|related|widget)([-_ ]|$)/i;

  /*
   * 标题豁免规则。
   *
   * 文章标题几乎总是放在 <header class="entry-header">、<div class="article-header">
   * 这类容器里，而 header / banner 又在上面的跳过词表中——直接套用会把**文章标题
   * 整个漏掉**。所以对标题元素放宽：只有真正的站点框架区域（nav/footer/aside 标签，
   * 或侧栏、广告、分享条等）才跳过，仅凭 class 里有 header/banner 不算。
   */
  const SKIP_PATTERN_HEADING = /(^|[-_ ])(nav|menu|sidebar|footer|ad|ads|advert|promo|share|social|comment-tool|breadcrumb|pagination|related|widget)([-_ ]|$)/i;
  const isHeading = (el) => /^H[1-6]$/.test(el.tagName);

  /** 元素是否可见（display:none / 零尺寸的不翻译） */
  function isVisible(el) {
    if (!el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  /** 文本是否值得翻译：过滤纯数字/符号/URL/过短碎片 */
  function isTranslatableText(text) {
    const t = text.trim();
    if (t.length < 3) return false;
    // 少于 2 个"词"（连续字母串或单个 CJK 字符算一个词）
    const words = t.match(/[A-Za-z]+|[一-鿿぀-ヿ가-힯]/g);
    if (!words || words.length < 2) return false;
    // 纯 URL / 纯数字符号
    if (/^https?:\/\/\S+$/i.test(t)) return false;
    if (/^[\d\s\p{P}\p{S}]+$/u.test(t)) return false;
    return true;
  }

  /**
   * 简易语言检测：统计 CJK 字符占比。目标语言是中文且原文 CJK 占比 > 50%
   * 时视为"已是目标语言"，跳过。（非中文目标语言时该检测自动失效，交给模型）
   */
  function looksLikeTargetLang(text, targetLang) {
    if (!/中文|Chinese/i.test(targetLang)) return false;
    const cjk = (text.match(/[一-鿿]/g) || []).length;
    const letters = (text.match(/[A-Za-z一-鿿]/g) || []).length;
    return letters > 0 && cjk / letters > 0.5;
  }

  /** 该元素或其祖先是否命中跳过规则（标题走放宽后的词表，见上） */
  function inSkippedRegion(el, root) {
    const pattern = isHeading(el) ? SKIP_PATTERN_HEADING : SKIP_PATTERN;
    let node = el;
    while (node && node !== root && node !== document.body) {
      if (SKIP_TAGS.has(node.tagName)) return true;
      const idClass = (node.id || '') + ' ' + (node.className && typeof node.className === 'string' ? node.className : '');
      if (pattern.test(idClass)) return true;
      if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return true;
      node = node.parentElement;
    }
    return false;
  }

  /**
   * 找正文容器。
   * 打分规则：候选容器得分 = 文本总长 × (p 标签文本占比 + 0.2)，
   * 链接文本占比过高（>50%，典型导航/列表页）打折。
   */
  function findMainContent() {
    // 1) 唯一的 article 且内容充足 → 典型文章页
    const articles = document.querySelectorAll('article');
    if (articles.length === 1 && articles[0].textContent.trim().length > 100) {
      return articles[0];
    }
    // 多个 article = 信息流页面（X/Twitter、Mastodon 等），必须取外层容器
    // 才能覆盖所有条目；单 article 不成立时也先看 main
    for (const sel of ['main', '[role="main"]']) {
      const el = document.querySelector(sel);
      if (el && el.textContent.trim().length > 100) return el;
    }
    if (articles.length > 1) return document.body;

    // 2) 启发式打分
    const candidates = document.querySelectorAll('div, section');
    let best = null;
    let bestScore = 0;
    for (const el of candidates) {
      if (SKIP_PATTERN.test((el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : ''))) continue;
      const textLen = el.textContent.trim().length;
      if (textLen < 200) continue;

      let pTextLen = 0;
      for (const p of el.querySelectorAll(':scope > p, :scope > * > p')) {
        pTextLen += p.textContent.trim().length;
      }
      let linkTextLen = 0;
      for (const a of el.querySelectorAll('a')) linkTextLen += a.textContent.trim().length;

      const pRatio = pTextLen / textLen;
      const linkRatio = linkTextLen / textLen;
      let score = textLen * (pRatio + 0.2);
      if (linkRatio > 0.5) score *= 0.3;

      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best || document.body;
  }

  // 回退通道判断"叶子文本 div"用：内部再无任何块级结构
  const LEAF_BLOCK_SELECTOR =
    'div, p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, ul, ol, table, article, section, figure, dl';
  const LEAF_DIV_PRIORITY = 7; // 低于所有语义化标签

  /**
   * 收集翻译单元。
   * 注意 LI/TD 里往往还嵌套 P——遇到"内部还有其它块级单元"的元素时跳过
   * 外层、只收内层，避免同一段文本被翻译两次。
   */
  /** scope 自身 + 其后代中匹配 selector 的元素（querySelectorAll 不含自身） */
  function selfAndDescendants(scope, selector) {
    const list = Array.from(scope.querySelectorAll(selector));
    if (scope.matches && scope.matches(selector)) list.unshift(scope);
    return list;
  }

  /**
   * @param {Element} scope      扫描范围（全量扫描时为正文容器；增量扫描时为新增节点所在子树）
   * @param {string}  targetLang
   * @param {object}  [stats]    统计各类跳过原因，供"未找到可翻译内容"时诊断
   * @param {Element} [root]     判断导航/侧栏等跳过区域时向上回溯的边界，默认同 scope
   */
  function collectBlocks(scope, targetLang, stats, root) {
    root = root || scope;
    const st = stats || {};
    const bump = (k) => { st[k] = (st[k] || 0) + 1; };
    // 小写：HTML 中类型选择器本应大小写不敏感，但部分 DOM 实现的 matches() 只认小写
    const selector = Object.keys(BLOCK_PRIORITY).join(',').toLowerCase();
    const nodes = selfAndDescendants(scope, selector);
    const blocks = [];

    for (const el of nodes) {
      if (el.dataset.olTranslated || el.dataset.olQueued) continue;
      if (el.dataset.olSkip) { bump(el.dataset.olSkip === '1' ? 'marked' : el.dataset.olSkip); continue; }
      // 查重三连：自己注入的译文内部、祖先已翻译、祖先已在队列中 → 都不收
      if (el.closest('[data-ollama-trans]')) continue;
      if (el.parentElement && el.parentElement.closest('[data-ol-translated], [data-ol-queued]')) continue;
      if (inSkippedRegion(el, root)) { el.dataset.olSkip = 'region'; bump('region'); continue; }
      // 内部还有块级翻译单元 → 只翻内层
      if (el.querySelector(selector)) continue;
      if (!isVisible(el)) { bump('hidden'); continue; }

      const text = el.textContent;
      // 不打 olSkip：SPA/懒加载的段落可能稍后才填入文本，永久标记会导致永远不翻
      if (!isTranslatableText(text)) { bump('short'); continue; }
      if (looksLikeTargetLang(text, targetLang)) { el.dataset.olSkip = 'sameLang'; bump('sameLang'); continue; }

      blocks.push({ el, priority: BLOCK_PRIORITY[el.tagName] || 9 });
    }

    collectLeafDivs(scope, targetLang, blocks, st, root);
    return blocks;
  }

  /**
   * 回退通道：div-soup 页面（X/Twitter、Facebook 等 SPA）不用 <p> 等语义标签，
   * 文本都在层层 div/span 里。这里收集"叶子文本 div"——内部没有任何块级
   * 结构、但自身有可翻译文本的 div（如 X 的 [data-testid="tweetText"]）。
   */
  function collectLeafDivs(scope, targetLang, blocks, st, root) {
    const bump = (k) => { st[k] = (st[k] || 0) + 1; };
    for (const el of selfAndDescendants(scope, 'div')) {
      if (el.dataset.olTranslated || el.dataset.olSkip || el.dataset.olQueued) continue;
      // 查重：自己注入的译文、祖先已翻译/已排队 → 不收
      if (el.closest('[data-ollama-trans]')) continue;
      if (el.parentElement && el.parentElement.closest('[data-ol-translated], [data-ol-queued]')) continue;
      // 内部还有块级结构 → 不是叶子
      if (el.querySelector(LEAF_BLOCK_SELECTOR)) continue;
      // 已在语义化标签内的（如 li > div）由主通道覆盖，避免重复
      if (el.closest('p, li, blockquote, td, th, h1, h2, h3, h4, h5, h6, figcaption')) continue;
      if (inSkippedRegion(el, root)) continue;
      if (!isVisible(el)) continue;

      const text = el.textContent;
      // 注意：不满足条件时不打 olSkip 标记——SPA 的 div 内容可能后续被填充
      if (!isTranslatableText(text)) continue;
      if (looksLikeTargetLang(text, targetLang)) { el.dataset.olSkip = 'sameLang'; bump('sameLang'); continue; }

      blocks.push({ el, priority: LEAF_DIV_PRIORITY });
    }
  }

  /**
   * 页面结构分析：开启翻译时先跑一次，产出正文容器 + 页面类型 + 标题清单。
   * 标题清单交给队列做"抢先翻译"，让用户最快看到内容骨架。
   */
  function analyzeStructure(targetLang) {
    const container = findMainContent();
    const articles = document.querySelectorAll('article').length;

    let pageType = 'article';
    if (articles > 1) pageType = 'feed';                       // 信息流（X、Mastodon…）
    else if (container === document.body) pageType = 'generic'; // 未能识别出正文区

    // 标题在**全文档**范围收集，而不限于正文容器：
    // 容器识别一旦偏差（信息流、SPA、自定义布局），文章标题往往落在容器之外，
    // 只扫容器就会漏标题。非正文区域的标题由 inSkippedRegion 过滤掉。
    const headingEls = document.querySelectorAll('h1, h2, h3, h4, h5, h6');

    const headings = [];
    for (const el of headingEls) {
      if (el.dataset.olTranslated || el.dataset.olQueued) continue;
      if (el.closest('[data-ollama-trans]')) continue;
      if (inSkippedRegion(el, container)) continue;
      if (!isVisible(el)) continue;
      const text = el.textContent;
      if (!isTranslatableText(text)) continue;
      if (looksLikeTargetLang(text, targetLang)) continue;
      headings.push(el);
    }
    // 按文档顺序排列，h1 最先
    headings.sort((a, b) => {
      const levelDiff = Number(a.tagName[1]) - Number(b.tagName[1]);
      if (levelDiff !== 0 && (a.tagName === 'H1' || b.tagName === 'H1')) return levelDiff;
      return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

    return { container, pageType, headings, articleCount: articles };
  }

  window.__ollamaTrans = window.__ollamaTrans || {};
  window.__ollamaTrans.readability = {
    findMainContent, analyzeStructure, collectBlocks, isTranslatableText, looksLikeTargetLang,
  };
})();
/**
 * inject.js — 译文 DOM 注入与状态指示
 *
 * 策略：
 *  - 普通块级元素：译文容器由原文元素**浅克隆**而来（同标签/class/style），
 *    插到原文正下方（afterend）。克隆是为了让页面自己的定位规则
 *    （margin:0 auto 居中、max-width、text-align、flex 居中…）同样作用于译文，
 *    使译文与原文左右位置严格一致；裸建 div 会丢掉这些规则而贴到容器最左边。
 *  - 表格单元格 TD/TH、列表项 LI：译文放进元素内部，不新增行列/条目。
 *  - 绝对定位、浮动、行内元素，以及父容器为横向 flex / grid 时：同样放内部，
 *    因为这些情况下新增兄弟节点会脱离原文所在的位置。
 *  - loading 指示器用 Shadow DOM 隔离样式；译文本体用普通 DOM，
 *    以便继承原文的字体大小与行高（Shadow DOM 会切断继承，反而麻烦）。
 */

(function () {
  'use strict';

  const INNER_INJECT_TAGS = new Set(['TD', 'TH', 'LI', 'DT', 'DD']);

  /**
   * 结构检查：决定译文插到元素后面（afterend）还是元素内部（inner）。
   * afterend 在这些场景会打乱布局，必须改用 inner：
   *  - 表格单元格/列表项（新增兄弟节点会破坏表格/列表结构）
   *  - 父容器是横向 flex / grid（新增兄弟会被排成并排一列，挤压原文）
   *  - 元素本身是行内显示（译文块会截断文本流）
   *  - 元素是绝对/固定定位或浮动：它已脱离常规流，兄弟节点会掉回
   *    容器的流起点（表现为"译文跑到页面最前端"），必须放进元素内部
   */
  function chooseInsertMode(el) {
    if (INNER_INJECT_TAGS.has(el.tagName)) return 'inner';
    const parent = el.parentElement;
    if (!parent) return 'inner';
    try {
      const cs = getComputedStyle(el);
      if (cs.position === 'absolute' || cs.position === 'fixed' || cs.position === 'sticky') return 'inner';
      if (cs.float !== 'none') return 'inner';
      const d = cs.display;
      if (d === 'inline' || d === 'inline-flex' || d === 'inline-grid' || d === 'inline-block') return 'inner';

      const ps = getComputedStyle(parent);
      if (ps.display.includes('flex') && (ps.flexDirection || 'row').startsWith('row')) return 'inner';
      if (ps.display.includes('grid')) return 'inner';
    } catch { /* 计算样式失败时走默认路径 */ }
    return 'after';
  }

  // 克隆容器时要剥掉的属性前缀/名称：保留 class 与 style（布局所需），
  // 其余标识性、无障碍与页面脚本挂载点一律去掉，避免与原文冲突
  const KEEP_ATTRS = new Set(['class', 'style']);

  /**
   * 创建译文容器。
   *
   * afterend 模式下**浅克隆原文元素**（同标签、同 class、同 style）——
   * 这样页面自身针对该元素的布局规则（margin:0 auto 居中、max-width、
   * text-align、缩进、flex 居中…）会原封不动地作用到译文上，
   * 位置与原文保持一致。裸建 <div> 拿不到这些规则，正是
   * "原文居中、译文贴到最左边"的成因。
   */
  function createWrapper(el, mode) {
    if (mode === 'after') {
      const clone = el.cloneNode(false);
      for (const attr of Array.from(clone.attributes)) {
        if (!KEEP_ATTRS.has(attr.name)) clone.removeAttribute(attr.name);
      }
      // 克隆体可能带原文的固定高度、行数截断或位移，逐一中和，
      // 以免译文被裁切或整体偏移（保留左右边距/宽度约束，那是对齐的依据）
      clone.style.height = 'auto';
      clone.style.maxHeight = 'none';
      clone.style.overflow = 'visible';
      clone.style.webkitLineClamp = 'unset';
      clone.style.position = 'static';
      clone.style.transform = 'none';
      return clone;
    }

    // inner 模式：容器在原文内部，复制对齐相关属性保证与原文同侧
    const div = document.createElement('div');
    try {
      const cs = getComputedStyle(el);
      div.style.textAlign = cs.textAlign;
      div.style.direction = cs.direction;
    } catch { /* 忽略 */ }
    return div;
  }

  /** 给正在翻译的元素挂 loading 小圆点（Shadow DOM，样式零污染） */
  function showLoading(el) {
    removeLoading(el);
    const host = document.createElement('span');
    host.className = 'ollama-trans-loading-host';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { display: inline-block; margin-left: 6px; vertical-align: middle; }
        .dots { display: inline-flex; gap: 3px; }
        .dots i {
          width: 4px; height: 4px; border-radius: 50%;
          background: #4a7dbd; animation: b 1s infinite ease-in-out;
        }
        .dots i:nth-child(2) { animation-delay: .15s; }
        .dots i:nth-child(3) { animation-delay: .3s; }
        @keyframes b { 0%,80%,100% { opacity:.25 } 40% { opacity:1 } }
      </style>
      <span class="dots"><i></i><i></i><i></i></span>`;
    el.appendChild(host);
    el.dataset.olLoading = '1';
  }

  function removeLoading(el) {
    delete el.dataset.olLoading;
    el.querySelectorAll(':scope > .ollama-trans-loading-host').forEach((n) => n.remove());
  }

  /**
   * 插入译文。
   * @param {Element} el 原文块级元素
   * @param {DocumentFragment|string} content 已还原行内标签的译文片段
   * @param {string} style muted | border | underline
   */
  function injectTranslation(el, content, style) {
    // 查重兜底：该元素已有译文则先移除旧的再插新的，绝不叠加
    removeExisting(el);

    const mode = chooseInsertMode(el);
    const isInner = mode === 'inner';
    const wrapper = createWrapper(el, mode);
    // 追加自己的 class（克隆体要保留原有 class 才能继承页面布局）
    wrapper.classList.add('ollama-trans-block');
    if (isInner) wrapper.classList.add('ollama-trans-inner');
    wrapper.setAttribute('data-ollama-trans', '1');
    // 防止浏览器自带翻译 / 其他翻译插件再去翻译我们的译文
    wrapper.setAttribute('translate', 'no');
    applyStyle(wrapper, el, style);
    // 点击译文 → 折叠/展开
    wrapper.addEventListener('click', (e) => {
      // 不拦截译文里链接的点击
      if (e.target.closest('a')) return;
      e.stopPropagation();
      wrapper.classList.toggle('ollama-trans-collapsed');
    });

    // 内容包一层 span，便于折叠时只隐藏内容、保留折叠标记
    const inner = document.createElement('span');
    inner.className = 'ollama-trans-content';
    if (typeof content === 'string') {
      inner.textContent = content;
    } else {
      inner.appendChild(content);
    }
    wrapper.appendChild(inner);

    if (isInner) {
      el.appendChild(wrapper); // 单元格/列表项内部换行显示
    } else {
      el.insertAdjacentElement('afterend', wrapper);
    }
    el.dataset.olTranslated = '1';
  }

  const STYLE_CLASSES = ['muted', 'border', 'underline'].map((s) => 'ollama-trans-style-' + s);

  /**
   * 给译文容器套用样式（注入时与设置变更时共用）。
   * 竖线样式：原文本身没有左内边距时才补一点，避免竖线压住文字；
   * 原文已有缩进则保持不变，确保译文与原文左边缘对齐。
   */
  function applyStyle(wrapper, el, style) {
    wrapper.classList.remove(...STYLE_CLASSES);
    wrapper.classList.add('ollama-trans-style-' + (style || 'muted'));

    // 先撤销上一次为竖线样式补的内边距（还原克隆体原有的内联值）
    if (wrapper.dataset.olPad) {
      wrapper.style.paddingInlineStart = wrapper.dataset.olPadOrig || '';
      wrapper.style.boxSizing = wrapper.dataset.olBoxOrig || '';
      delete wrapper.dataset.olPad;
      delete wrapper.dataset.olPadOrig;
      delete wrapper.dataset.olBoxOrig;
    }
    if (style !== 'border' || wrapper.classList.contains('ollama-trans-inner') || !el) return;
    try {
      const pad = parseFloat(getComputedStyle(el).paddingInlineStart) || 0;
      if (pad < 8) {
        wrapper.dataset.olPad = '1';
        wrapper.dataset.olPadOrig = wrapper.style.paddingInlineStart;
        wrapper.dataset.olBoxOrig = wrapper.style.boxSizing;
        wrapper.style.paddingInlineStart = '0.6em';
        // content-box 下新增的内边距会把盒子整体撑宽，
        // 令 margin:0 auto 的居中偏移；改为 border-box 让外框宽度与原文一致
        wrapper.style.boxSizing = 'border-box';
      }
    } catch { /* 忽略 */ }
  }

  /** 设置页切换译文样式后，就地更新页面上已有的译文 */
  function restyle(style) {
    document.querySelectorAll('[data-ollama-trans]').forEach((w) => {
      const isInner = w.classList.contains('ollama-trans-inner');
      applyStyle(w, isInner ? w.parentElement : w.previousElementSibling, style);
    });
  }

  /** 标记失败：原文末尾放一个可点击重试的小标记 */
  function markFailed(el, message, onRetry) {
    removeLoading(el);
    removeFailed(el);
    const host = document.createElement('span');
    host.className = 'ollama-trans-fail-host';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { display: inline-block; margin-left: 6px; }
        button {
          all: initial; cursor: pointer; font: 11px/1.4 system-ui, sans-serif;
          color: #b3261e; border: 1px solid #b3261e; border-radius: 3px;
          padding: 0 5px; background: rgba(179,38,30,.06);
        }
        button:hover { background: rgba(179,38,30,.15); }
      </style>
      <button></button>`;
    const btn = shadow.querySelector('button');
    btn.textContent = chrome.i18n.getMessage('injFailBtn');
    // 错误信息可能含 Ollama 返回的原始响应体，用 setAttribute 写入，避免被当作 HTML 解析
    btn.setAttribute('title', message || chrome.i18n.getMessage('injFailTitle'));
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      host.remove();
      delete el.dataset.olFailed;
      onRetry();
    });
    el.appendChild(host);
    el.dataset.olFailed = '1';
  }

  function removeFailed(el) {
    el.querySelectorAll(':scope > .ollama-trans-fail-host').forEach((n) => n.remove());
  }

  function clearFailed(el) {
    removeFailed(el);
    delete el.dataset.olFailed;
  }

  function removeExisting(el) {
    // 内部注入的
    el.querySelectorAll(':scope > [data-ollama-trans]').forEach((n) => n.remove());
    // afterend 注入的
    const next = el.nextElementSibling;
    if (next && next.hasAttribute('data-ollama-trans')) next.remove();
  }

  /** 移除页面上所有译文与标记（关闭翻译时调用） */
  function removeAll() {
    document.querySelectorAll('[data-ollama-trans], .ollama-trans-loading-host, .ollama-trans-fail-host')
      .forEach((n) => n.remove());
    document.querySelectorAll('[data-ol-translated],[data-ol-skip],[data-ol-loading],[data-ol-failed],[data-ol-queued]')
      .forEach((el) => {
        delete el.dataset.olTranslated;
        delete el.dataset.olSkip;
        delete el.dataset.olLoading;
        delete el.dataset.olFailed;
        delete el.dataset.olQueued;
      });
  }

  /**
   * 停止翻译但保留已有译文（熔断自动停止时用）：清掉 loading 与排队状态，
   * 失败标记保留——其"重试"按钮会重新开启整页翻译。
   */
  function removeMarkers() {
    document.querySelectorAll('.ollama-trans-loading-host').forEach((n) => n.remove());
    document.querySelectorAll('[data-ol-loading],[data-ol-queued]').forEach((el) => {
      delete el.dataset.olLoading;
      delete el.dataset.olQueued;
    });
  }

  window.__ollamaTrans = window.__ollamaTrans || {};
  window.__ollamaTrans.inject = {
    showLoading, removeLoading, injectTranslation, markFailed, clearFailed,
    removeAll, removeMarkers, restyle,
  };
})();
/**
 * placeholder.js — 行内标签 <-> 占位符互转
 *
 * 翻译块级元素时，块内的 <a>/<strong>/<em>/<code> 等行内标签不能直接丢给模型
 * （会被吃掉或改坏）。做法：
 *
 *   序列化：  点击<a href="x">这里</a>查看  →  点击{1}这里{/1}查看
 *   还原：    模型返回 "Click {1}here{/1} to view" 后，按编号把 {n}...{/n}
 *            里的文本塞回对应标签的克隆体，重建 DOM 片段。
 *
 * 嵌套标签（<strong><a>…</a></strong>）按深度优先各自编号，还原时递归处理。
 */

(function () {
  'use strict';

  // 视为"行内格式"需要保留的标签；其余行内标签（span 等）直接取其文本
  const INLINE_KEEP = new Set(['A', 'STRONG', 'B', 'EM', 'I', 'CODE', 'MARK', 'SUP', 'SUB', 'U', 'S']);
  // 不可见/非文本内容：其文字不应送去翻译（脚本、样式、模板等）
  const IGNORE_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);

  /** 插件自己注入的节点（loading、失败标记、内部模式的译文）不参与序列化 */
  const isOwn = (el) =>
    el.hasAttribute('data-ollama-trans') ||
    el.classList.contains('ollama-trans-loading-host') ||
    el.classList.contains('ollama-trans-fail-host');

  /**
   * 把一个块级元素序列化为带占位符的纯文本。
   * @returns {{ text: string, tagMap: Map<number, Element> }}
   *   tagMap: 编号 -> 原始行内元素（还原时克隆其标签与属性）
   */
  function serialize(blockEl) {
    let counter = 0;
    const tagMap = new Map();

    function walk(node) {
      let out = '';
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          out += child.textContent;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          if (IGNORE_TAGS.has(child.tagName.toUpperCase()) || isOwn(child)) continue;
          if (child.tagName === 'BR') {
            out += '\n';
          } else if (INLINE_KEEP.has(child.tagName)) {
            const id = ++counter;
            tagMap.set(id, child);
            out += `{${id}}${walk(child)}{/${id}}`;
          } else {
            // 其它元素（span、img、行内容器等）：取其文本内容
            out += walk(child);
          }
        }
      }
      return out;
    }

    return { text: walk(blockEl), tagMap };
  }

  /**
   * 清洗译文里的占位符标记，只保留**位置上真正成对**且编号存在于 tagMap 的标记。
   *
   * 小模型经常把标记写坏：漏掉闭合标记、把 {1} 写两遍、编造不存在的编号。
   * 这些残标记会被当成正文显示出来（例如译文出现字面的 "{1}， {1}"）。
   * 这里用栈做位置级配对——按编号统一处理不行，因为同一编号可能一个配上了、
   * 另一个是多余的，必须按出现位置逐个判定。
   */
  function sanitizeMarkers(text, tagMap) {
    const tokens = [];
    const re = /\{(\/?)(\d+)\}/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      tokens.push({ start: m.index, end: m.index + m[0].length, close: m[1] === '/', id: m[2] });
    }
    if (!tokens.length) return text;

    const keep = new Set();
    const stack = []; // 已出现但尚未闭合的开标记下标
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (!tagMap.has(Number(t.id))) continue; // 模型编造的编号，直接丢弃
      if (!t.close) {
        stack.push(i);
      } else {
        // 与最近的同编号未闭合开标记配对
        for (let j = stack.length - 1; j >= 0; j--) {
          if (tokens[stack[j]].id === t.id) {
            keep.add(stack[j]);
            keep.add(i);
            stack.splice(j, 1);
            break;
          }
        }
      }
    }

    // 从后往前删，避免下标位移
    let out = text;
    for (let i = tokens.length - 1; i >= 0; i--) {
      if (keep.has(i)) continue;
      out = out.slice(0, tokens[i].start) + out.slice(tokens[i].end);
    }
    return out;
  }

  /**
   * 把带占位符的译文还原成 DOM 片段。
   * 入口先清洗残缺标记，再逐层还原（递归时内容已清洗过，不重复清洗）。
   * @param {string} translated  模型返回的译文
   * @param {Map<number, Element>} tagMap
   * @returns {DocumentFragment}
   */
  function deserialize(translated, tagMap) {
    return build(sanitizeMarkers(translated, tagMap), tagMap);
  }

  function build(translated, tagMap) {
    const frag = document.createDocumentFragment();
    // 用正则逐段切分：{n}...{/n} 或普通文本
    const re = /\{(\d+)\}([\s\S]*?)\{\/\1\}/g;
    let lastIndex = 0;
    let m;

    function appendText(target, text) {
      // 保留模型输出中的换行（来自原文的 <br>）
      const parts = text.split('\n');
      parts.forEach((p, i) => {
        if (p) target.appendChild(document.createTextNode(p));
        if (i < parts.length - 1) target.appendChild(document.createElement('br'));
      });
    }

    while ((m = re.exec(translated)) !== null) {
      if (m.index > lastIndex) appendText(frag, translated.slice(lastIndex, m.index));

      const id = Number(m[1]);
      const inner = m[2];
      const original = tagMap.get(id);
      if (original) {
        // 克隆原标签（含 href/class 等属性），内容换成译文；
        // 内层可能还有嵌套占位符，递归还原
        const clone = original.cloneNode(false);
        clone.appendChild(build(inner, tagMap)); // 已清洗过，递归时不再重复清洗
        frag.appendChild(clone);
      } else {
        appendText(frag, inner); // 模型编造的编号：降级为纯文本
      }
      lastIndex = re.lastIndex;
    }
    if (lastIndex < translated.length) appendText(frag, translated.slice(lastIndex));

    return frag;
  }

  /** 剥掉译文中残留的未闭合占位符（模型偶尔丢闭合标记），兜底清理 */
  function stripOrphanMarkers(text) {
    return text.replace(/\{\/?\d+\}/g, '');
  }

  window.__ollamaTrans = window.__ollamaTrans || {};
  window.__ollamaTrans.placeholder = { serialize, deserialize, sanitizeMarkers, stripOrphanMarkers };
})();
/**
 * shared/i18n.js — 界面文字本地化
 *
 * 文案在 _locales/<语言>/messages.json，Chrome 按浏览器界面语言自动选择，
 * 没有对应语言时回落到 manifest 的 default_locale（en）。
 *
 *  - t(key, ...subs)：取文案，subs 依次替换 $1、$2…
 *  - 页面里带 data-i18n 的元素替换 textContent，带 data-i18n-html 的替换 innerHTML
 *    （只用于本扩展自己的文案，不拼接外部内容）。
 *  - defaultTargetLang()：首次使用时的默认目标语言，跟随浏览器界面语言。
 */
(function (g) {
  'use strict';

  function t(key, ...subs) {
    const args = subs.length ? subs.map((s) => String(s == null ? '' : s)) : undefined;
    return chrome.i18n.getMessage(key, args) || key;
  }

  function defaultTargetLang() {
    const ui = (chrome.i18n.getUILanguage() || 'en').toLowerCase();
    if (/^zh-(tw|hk|mo|hant)/.test(ui)) return '繁體中文';
    if (ui.startsWith('zh')) return '简体中文';
    const map = { ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch', es: 'Español' };
    return map[ui.slice(0, 2)] || 'English';
  }

  function apply(root) {
    const doc = root || g.document;
    if (!doc) return;
    if (doc.documentElement) doc.documentElement.lang = chrome.i18n.getUILanguage();
    doc.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    doc.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
  }

  g.ollamaI18n = { t, apply, defaultTargetLang };
})(globalThis);

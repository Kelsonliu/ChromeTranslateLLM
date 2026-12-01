/**
 * cache.js — 译文缓存
 *
 * key = URL(去 query/hash) + 原文哈希 + 翻译配置哈希。
 * 翻译配置 = 模型 + 目标语言 + 提示词：任一项变化都会产出不同译文，必须进 key，
 * 否则切换目标语言后会命中旧语言的缓存。
 *
 * 存 chrome.storage.local；按时间戳做 LRU 式清理（超过上限删最旧的）。
 * 所有存储异常（配额写满、扩展重载导致上下文失效）都在本模块内吞掉，
 * 缓存失败只会退化为"不走缓存"，绝不影响翻译主流程。
 */

(function () {
  'use strict';

  const MAX_ENTRIES = 3000;     // 粗略上限
  const PREFIX = 'olc_';        // ollama cache
  const EVICT_EVERY = 50;       // 每写入 N 条才检查一次上限（检查需全量读取 storage，代价高）
  const TOUCH_INTERVAL = 3600e3; // 命中时最多每小时刷新一次时间戳，减少写放大

  /** 轻量字符串哈希（FNV-1a），够用且同步、无需 crypto.subtle 的异步开销 */
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    return h.toString(36);
  }

  function makeKey(text, profile) {
    const url = location.origin + location.pathname; // 去掉 query/hash 提高命中率
    // 32 位哈希外加原文长度，进一步降低不同原文碰撞到同一 key 的概率
    return PREFIX + hash(url) + '_' + hash(text) + text.length.toString(36) + '_' + hash(profile);
  }

  async function get(text, profile) {
    try {
      const key = makeKey(text, profile);
      const stored = await chrome.storage.local.get(key);
      const entry = stored[key];
      if (!entry) return null;
      if (Date.now() - (entry.t || 0) > TOUCH_INTERVAL) {
        chrome.storage.local.set({ [key]: { ...entry, t: Date.now() } }).catch(() => {});
      }
      return entry.v;
    } catch {
      return null; // 存储不可用时视为未命中
    }
  }

  /**
   * 批量查询：一次 storage 读取查多段原文，返回 Map<text, 译文>（只含命中项）。
   * 队列在入队时用它预查缓存，命中的段落不必等并发槽、立即显示。
   */
  async function getMany(texts, profile) {
    const hits = new Map();
    try {
      const keyOf = new Map(texts.map((t) => [makeKey(t, profile), t]));
      const stored = await chrome.storage.local.get(Array.from(keyOf.keys()));
      const touch = {};
      for (const [key, entry] of Object.entries(stored)) {
        if (!entry || entry.v == null) continue;
        hits.set(keyOf.get(key), entry.v);
        if (Date.now() - (entry.t || 0) > TOUCH_INTERVAL) touch[key] = { ...entry, t: Date.now() };
      }
      if (Object.keys(touch).length) chrome.storage.local.set(touch).catch(() => {});
    } catch { /* 存储不可用时视为全部未命中 */ }
    return hits;
  }

  let writes = 0;
  async function set(text, profile, translated) {
    try {
      await chrome.storage.local.set({ [makeKey(text, profile)]: { v: translated, t: Date.now() } });
      if (writes++ % EVICT_EVERY === 0) maybeEvict(false);
    } catch (e) {
      // 多半是配额写满：立即做一次更激进的清理
      console.info('[Ollama翻译] 译文缓存写入失败，尝试清理旧缓存:', e && e.message);
      maybeEvict(true);
    }
  }

  let evicting = false;
  async function maybeEvict(aggressive) {
    if (evicting) return;
    evicting = true;
    try {
      const all = await chrome.storage.local.get(null);
      const entries = Object.entries(all).filter(([k]) => k.startsWith(PREFIX));
      const limit = aggressive ? Math.floor(MAX_ENTRIES * 0.6) : MAX_ENTRIES;
      if (entries.length > limit) {
        entries.sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
        const toRemove = entries.slice(0, entries.length - limit).map(([k]) => k);
        await chrome.storage.local.remove(toRemove);
      }
    } catch { /* 忽略 */ } finally {
      evicting = false;
    }
  }

  window.__ollamaTrans = window.__ollamaTrans || {};
  window.__ollamaTrans.cache = { get, getMany, set, PREFIX };
})();

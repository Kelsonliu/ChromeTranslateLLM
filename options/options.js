/**
 * options.js — 设置页
 *
 *  - 打开时加载已保存设置，并尝试拉取模型列表填充下拉框。
 *  - 保存非 localhost 的 Ollama 地址时，动态申请对应 host permission。
 */

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const { t } = window.ollamaI18n;
  window.ollamaI18n.apply();

  const DEFAULTS = {
    ollamaUrl: 'http://localhost:11434',
    model: '',
    targetLang: window.ollamaI18n.defaultTargetLang(), // 跟随浏览器界面语言
    temperature: 0.1,
    translationStyle: 'muted',
    blacklist: [],
    whitelist: [],
    useWhitelist: false,
    enableThinking: false, // 推理模型的思考模式，默认关闭
    systemPrompt: '',      // 留空 = 使用内置默认提示词
  };

  let defaultPrompt = ''; // 从 background 取回的内置默认，用于预填与「恢复默认」

  async function loadSettings() {
    const stored = await chrome.storage.local.get('settings');
    return { ...DEFAULTS, ...(stored.settings || {}) };
  }

  function fillForm(s) {
    $('ollamaUrl').value = s.ollamaUrl;
    $('targetLang').value = s.targetLang;
    $('temperature').value = s.temperature;
    $('tempVal').textContent = s.temperature;
    $('enableThinking').checked = !!s.enableThinking;
    $('useWhitelist').checked = s.useWhitelist;
    $('whitelist').value = (s.whitelist || []).join('\n');
    $('blacklist').value = (s.blacklist || []).join('\n');
    // 未自定义时，输入框里直接摆出默认提示词，方便在其基础上改
    $('systemPrompt').value = (s.systemPrompt || '').trim() || defaultPrompt;
    checkPrompt();
    const radio = document.querySelector(`input[name="style"][value="${s.translationStyle}"]`);
    if (radio) radio.checked = true;
  }

  /** 表单里当前填写的服务地址 */
  const formUrl = () => $('ollamaUrl').value.trim().replace(/\/+$/, '') || DEFAULTS.ollamaUrl;

  function addOption(sel, value, label) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label || value;
    sel.appendChild(opt);
    return opt;
  }

  /**
   * 拉取模型列表填充下拉框；keepValue 为当前已保存的模型名。
   *
   * 连接失败或已保存的模型不在列表里时，仍把它保留为一个选项并选中——
   * 否则 Ollama 没启动时打开设置页改个黑名单再保存，已选模型会被清空。
   */
  async function refreshModels(keepValue) {
    const sel = $('model');
    sel.innerHTML = '';
    addOption(sel, '', t('optLoading'));
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'GET_MODELS', overrides: { ollamaUrl: formUrl() } });
    } catch (e) {
      res = { error: e.message };
    }
    sel.innerHTML = '';
    const models = (res && res.models) || [];
    if (res && res.error) {
      addOption(sel, '', t('optModelsConnFailed'));
    } else if (!models.length) {
      addOption(sel, '', t('optModelsNone'));
    }
    for (const name of models) addOption(sel, name);
    if (keepValue) {
      if (!models.includes(keepValue)) {
        addOption(sel, keepValue, t(res && res.error ? 'optModelKeptOffline' : 'optModelNotInstalled', keepValue));
      }
      sel.value = keepValue;
    }
    return !(res && res.error);
  }

  /**
   * 提示词软校验：自定义时若丢掉关键约束，翻译会明显退化——
   * 缺占位符规则会让行内标签（链接、加粗）错乱，缺"只输出译文"会让模型加前缀，
   * 缺 {{targetLang}} 则目标语言设置形同虚设。只提示不拦截。
   */
  function checkPrompt() {
    const v = $('systemPrompt').value;
    const el = $('promptWarn');
    const missing = [];
    if (!/\{1\}|\{\/1\}|占位符|placeholder/i.test(v)) missing.push(t('optPromptMissPlaceholder'));
    if (!/只输出|仅输出|不要[^\n]*解释|(output|return) only|only (output|return)|no explanation/i.test(v)) missing.push(t('optPromptMissOnly'));
    if (!v.includes('{{targetLang}}')) missing.push(t('optPromptMissVar'));
    if (missing.length) {
      el.className = 'hint error';
      el.textContent = t('optPromptWarn', missing.join(t('listSep')));
    } else {
      el.className = 'hint';
      el.textContent = '';
    }
  }

  function parseHostList(raw) {
    return raw
      .split('\n')
      .map((l) => l.trim().toLowerCase())
      .filter(Boolean)
      // 容错：用户粘贴了完整 URL 时提取 hostname
      .map((l) => {
        try { return l.includes('://') ? new URL(l).hostname : l; } catch { return l; }
      });
  }

  /** 非 localhost 地址需要动态申请 host permission */
  async function ensureHostPermission(urlStr) {
    let url;
    try { url = new URL(urlStr); } catch { throw new Error(t('optErrBadUrl')); }
    if (['localhost', '127.0.0.1'].includes(url.hostname)) return true;
    const originPattern = `${url.protocol}//${url.hostname}${url.port ? ':' + url.port : ''}/*`;
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) throw new Error(t('optErrNoPermission'));
    return true;
  }

  async function save() {
    const hint = $('saveHint');
    hint.textContent = '';
    hint.style.color = '';

    const ollamaUrl = $('ollamaUrl').value.trim().replace(/\/+$/, '') || DEFAULTS.ollamaUrl;
    try {
      await ensureHostPermission(ollamaUrl);
    } catch (e) {
      hint.textContent = e.message;
      hint.style.color = '#b3261e';
      return;
    }

    // 与默认完全一致时存空串，这样后续版本改进默认提示词能自动跟进
    const promptVal = $('systemPrompt').value.trim();

    const settings = {
      ollamaUrl,
      model: $('model').value,
      targetLang: $('targetLang').value,
      systemPrompt: promptVal === defaultPrompt.trim() ? '' : promptVal,
      temperature: parseFloat($('temperature').value),
      enableThinking: $('enableThinking').checked,
      translationStyle: (document.querySelector('input[name="style"]:checked') || {}).value || 'muted',
      useWhitelist: $('useWhitelist').checked,
      whitelist: parseHostList($('whitelist').value),
      blacklist: parseHostList($('blacklist').value),
    };

    await chrome.storage.local.set({ settings });
    hint.textContent = t('optSaved');
    setTimeout(() => { hint.textContent = ''; }, 2000);
  }

  async function testConnection() {
    const hintEl = $('connHint');
    const url = formUrl();
    // 远程地址需先获得访问权限（必须在点击手势内、任何 await 之前发起申请）
    try {
      await ensureHostPermission(url);
    } catch (e) {
      hintEl.className = 'hint error';
      hintEl.textContent = '✗ ' + e.message;
      return;
    }
    hintEl.className = 'hint';
    hintEl.textContent = t('optConnecting');

    // 用表单里的地址临时探活，不写入存储（点「保存设置」才真正生效）
    const res = await chrome.runtime.sendMessage({ type: 'PING_OLLAMA', overrides: { ollamaUrl: url } });
    if (res.ok) {
      hintEl.className = 'hint ok';
      hintEl.textContent = t(url !== (await loadSettings()).ollamaUrl ? 'optConnOkUnsaved' : 'optConnOk');
      refreshModels($('model').value);
    } else {
      hintEl.className = 'hint error';
      hintEl.textContent = t('optConnFail', res.error);
    }
  }

  // -------------------------------------------------------------------------
  // 翻译测试：完整走一遍 探活 → /api/chat 真实调用，失败时输出诊断日志
  // -------------------------------------------------------------------------

  function testLog(text, cls) {
    const logEl = $('testLog');
    logEl.classList.remove('hidden');
    const line = document.createElement('span');
    line.className = cls || '';
    const time = new Date().toLocaleTimeString(chrome.i18n.getUILanguage(), { hour12: false });
    line.textContent = `[${time}] ${text}\n`;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
    // 同步输出到控制台，便于复制完整信息
    (cls === 'err' ? console.error : console.log)('[Ollama翻译·测试] ' + text);
  }

  /** 按错误码给出具体排查建议 */
  function analyzeError(code, message) {
    const c = String(code || '');
    const keys = {
      NO_MODEL: 'anaNoModel', HTTP_403: 'ana403', HTTP_404: 'ana404', HTTP_500: 'ana500',
      TIMEOUT: 'anaTimeout', EMPTY: 'anaEmpty',
    };
    if (keys[c]) return t(keys[c]);
    if (c === 'NETWORK') return t('anaNetwork', message);
    return t('anaUnknown', c);
  }


  async function testTranslate() {
    const btn = $('testTranslate');
    const logEl = $('testLog');
    logEl.innerHTML = '';
    btn.disabled = true;
    btn.textContent = t('optTesting');

    try {
      const text = $('testText').value.trim() || 'Hello, world!';
      const url = formUrl();
      const model = $('model').value;
      const targetLang = $('targetLang').value;

      testLog(t('logUrl', url), 'dim');
      testLog(t('logModelLang', model || t('logNotSelected'), targetLang), 'dim');

      if (!model) {
        testLog(t('logAborted'), 'err');
        testLog(analyzeError('NO_MODEL'), 'err');
        return;
      }

      // 用当前表单值作为临时覆盖项发起测试，不写入存储（避免"测一下"就改了正在用的配置）
      const promptVal = $('systemPrompt').value.trim();
      const overrides = {
        ollamaUrl: url, model, targetLang,
        temperature: parseFloat($('temperature').value),
        enableThinking: $('enableThinking').checked,
        systemPrompt: promptVal === defaultPrompt.trim() ? '' : promptVal,
      };
      testLog(t('logThinkPrompt', t($('enableThinking').checked ? 'wordOn' : 'wordOff'),
        t(promptVal === defaultPrompt.trim() ? 'promptBuiltin' : 'promptCustom')), 'dim');

      testLog(t('logStep1'));
      const ping = await chrome.runtime.sendMessage({ type: 'PING_OLLAMA', overrides });
      if (!ping.ok) {
        testLog(t('logUnreachable', ping.error), 'err');
        testLog(analyzeError('NETWORK', ping.error), 'err');
        return;
      }
      testLog(t('logReachable'), 'ok');

      testLog(t('logStep2', text.slice(0, 60) + (text.length > 60 ? '…' : '')));
      testLog(t('logFirstSlow'), 'dim');
      const t0 = performance.now();
      const res = await chrome.runtime.sendMessage({
        type: 'TRANSLATE_REQUEST',
        payload: { text, contextBefore: [], pageTitle: '', pageH1: '' },
        overrides,
      });
      const elapsed = ((performance.now() - t0) / 1000).toFixed(1);

      if (res && res.text) {
        testLog(t('logOk', elapsed), 'ok');
        testLog(t('logResult', res.text), 'ok');
        testLog(t('logReady'), 'ok');
      } else {
        const code = res ? res.error : 'NO_RESPONSE';
        const msg = res ? res.message || '' : t('logInternalErr');
        testLog(t('logFail', elapsed, code), 'err');
        if (msg) testLog(t('logDetail', msg), 'err');
        testLog(analyzeError(code, msg), 'err');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = t('optTestBtn');
    }
  }

  // -------------------------------------------------------------------------
  // 译文缓存
  // -------------------------------------------------------------------------

  const CACHE_PREFIX = 'olc_'; // 与 content/cache.js 保持一致

  async function cacheKeys() {
    const all = await chrome.storage.local.get(null);
    return Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
  }

  async function refreshCacheInfo() {
    try {
      const keys = await cacheKeys();
      let bytes = 0;
      try { bytes = await chrome.storage.local.getBytesInUse(null); } catch { /* 旧版本无此 API */ }
      $('cacheInfo').textContent = bytes
        ? t('cacheInfoBytes', keys.length, (bytes / 1024 / 1024).toFixed(2))
        : t('cacheInfo', keys.length);
    } catch (e) {
      $('cacheInfo').textContent = t('cacheReadFail', e.message);
    }
  }

  async function clearCache() {
    if (!confirm(t('cacheConfirm'))) return;
    const keys = await cacheKeys();
    await chrome.storage.local.remove(keys);
    $('cacheInfo').textContent = t('cacheCleared', keys.length);
    setTimeout(refreshCacheInfo, 1500);
  }

  // --- 事件绑定 ---
  $('clearCache').addEventListener('click', clearCache);
  $('temperature').addEventListener('input', (e) => {
    $('tempVal').textContent = e.target.value;
  });
  $('testConn').addEventListener('click', testConnection);
  $('testTranslate').addEventListener('click', testTranslate);
  // Chrome 不允许扩展页面直接改快捷键，只能跳转到浏览器的快捷键管理页
  $('openShortcuts').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });
  $('refreshModels').addEventListener('click', async () => {
    const s = await loadSettings();
    refreshModels($('model').value || s.model);
  });
  $('save').addEventListener('click', save);
  $('systemPrompt').addEventListener('input', checkPrompt);
  $('resetPrompt').addEventListener('click', () => {
    $('systemPrompt').value = defaultPrompt;
    checkPrompt();
  });

  // --- 初始化 ---
  (async () => {
    // 默认提示词要先取回，fillForm 依赖它做预填
    try {
      const d = await chrome.runtime.sendMessage({ type: 'GET_DEFAULT_PROMPT' });
      defaultPrompt = (d && d.prompt) || '';
    } catch { /* 取不到时输入框留空，保存空串即用内置默认 */ }

    const s = await loadSettings();
    fillForm(s);
    refreshModels(s.model);
    refreshCacheInfo();

    // 读取当前实际绑定的快捷键（用户可能已在 chrome://extensions/shortcuts 改过）
    try {
      const commands = await chrome.commands.getAll();
      const cmd = commands.find((c) => c.name === 'toggle-translation');
      $('currentShortcut').textContent = cmd && cmd.shortcut ? cmd.shortcut : t('shortcutNotSet');
    } catch { /* 保留默认显示 */ }
  })();
})();
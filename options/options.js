/**
 * options.js — 设置页
 *
 *  - 打开时加载已保存设置，并尝试拉取模型列表填充下拉框。
 *  - 保存非 localhost 的 Ollama 地址时，动态申请对应 host permission。
 */

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const DEFAULTS = {
    ollamaUrl: 'http://localhost:11434',
    model: '',
    targetLang: '简体中文',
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
    sel.innerHTML = '<option value="">加载中…</option>';
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'GET_MODELS', overrides: { ollamaUrl: formUrl() } });
    } catch (e) {
      res = { error: e.message };
    }
    sel.innerHTML = '';
    const models = (res && res.models) || [];
    if (res && res.error) {
      addOption(sel, '', '— 连接失败，请检查服务 —');
    } else if (!models.length) {
      addOption(sel, '', '— 未安装任何模型 —');
    }
    for (const name of models) addOption(sel, name);
    if (keepValue) {
      if (!models.includes(keepValue)) {
        addOption(sel, keepValue, keepValue + (res && res.error ? '（未连接，保留当前选择）' : '（未安装）'));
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
    if (!/\{1\}|\{\/1\}|占位符/.test(v)) missing.push('占位符 {1}...{/1} 的保留规则（链接、加粗等行内格式会错乱）');
    if (!/只输出|仅输出|不要[^\n]*解释/.test(v)) missing.push('“只输出译文、不要解释”的约束（模型可能加上说明性前缀）');
    if (!v.includes('{{targetLang}}')) missing.push('{{targetLang}} 变量（上面的目标语言选择将不再生效）');
    if (missing.length) {
      el.className = 'hint error';
      el.textContent = '⚠ 提示词中似乎缺少：' + missing.join('；') + '。仍可保存。';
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
    try { url = new URL(urlStr); } catch { throw new Error('服务地址格式不正确'); }
    if (['localhost', '127.0.0.1'].includes(url.hostname)) return true;
    const originPattern = `${url.protocol}//${url.hostname}${url.port ? ':' + url.port : ''}/*`;
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) throw new Error('未授予该地址的访问权限，无法调用远程 Ollama');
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
    hint.textContent = '✓ 已保存';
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
    hintEl.textContent = '连接中…';

    // 用表单里的地址临时探活，不写入存储（点「保存设置」才真正生效）
    const res = await chrome.runtime.sendMessage({ type: 'PING_OLLAMA', overrides: { ollamaUrl: url } });
    if (res.ok) {
      hintEl.className = 'hint ok';
      hintEl.textContent = '✓ 连接成功' + (url !== (await loadSettings()).ollamaUrl ? '（地址尚未保存）' : '');
      refreshModels($('model').value);
    } else {
      hintEl.className = 'hint error';
      hintEl.textContent =
        '✗ 连接失败：' + res.error + '。请确认已运行 ollama serve，且已设置 OLLAMA_ORIGINS。';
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
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    line.textContent = `[${time}] ${text}\n`;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
    // 同步输出到控制台，便于复制完整信息
    (cls === 'err' ? console.error : console.log)('[Ollama翻译·测试] ' + text);
  }

  /** 按错误码给出具体排查建议 */
  function analyzeError(code, message) {
    const c = String(code || '');
    if (c === 'NO_MODEL') {
      return '原因分析：尚未选择模型。请在上方下拉框选择后重试。';
    }
    if (c === 'HTTP_403') {
      return '原因分析：Ollama 拒绝了扩展的请求（403）。这几乎总是 OLLAMA_ORIGINS 未配置：\n' +
        '  1. macOS App 版：终端执行 launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"\n' +
        '  2. 然后完全退出并重启 Ollama（菜单栏图标 → Quit Ollama）\n' +
        '  3. 命令行版：OLLAMA_ORIGINS="chrome-extension://*" ollama serve';
    }
    if (c === 'HTTP_404') {
      return '原因分析：接口或模型不存在（404）。\n' +
        '  1. 检查模型名是否与 ollama list 输出完全一致（点「刷新列表」重选）\n' +
        '  2. 若 Ollama 版本过旧可能没有 /api/chat 接口，请升级 Ollama';
    }
    if (c === 'HTTP_500') {
      return '原因分析：Ollama 内部错误（500），常见为内存不足导致模型加载失败。\n' +
        '  尝试换更小的模型（如 qwen2.5:3b），或查看 Ollama 日志。';
    }
    if (c === 'TIMEOUT') {
      return '原因分析：请求超过 60s 未返回。\n' +
        '  1. 首次调用需要把模型加载进内存，大模型可能超时——先在终端跑一次 ollama run <模型名> 预热\n' +
        '  2. 机器算力不足时换小模型（qwen2.5:3b）';
    }
    if (c === 'NETWORK') {
      return '原因分析：无法建立连接（' + message + '）。\n' +
        '  1. Ollama 服务未启动：终端执行 ollama serve 或打开 Ollama.app\n' +
        '  2. 服务地址错误：默认应为 http://localhost:11434\n' +
        '  3. 用 curl http://localhost:11434/api/tags 验证服务是否有响应';
    }
    if (c === 'EMPTY') {
      return '原因分析：模型返回了空内容。该模型可能不适合翻译任务，建议换 qwen2.5:7b 等模型。';
    }
    return '原因分析：未知错误（' + c + '）。请把上方日志和 Service Worker 控制台输出一起用于排查。';
  }

  async function testTranslate() {
    const btn = $('testTranslate');
    const logEl = $('testLog');
    logEl.innerHTML = '';
    btn.disabled = true;
    btn.textContent = '测试中…';

    try {
      const text = $('testText').value.trim() || 'Hello, world!';
      const url = formUrl();
      const model = $('model').value;
      const targetLang = $('targetLang').value;

      testLog(`服务地址: ${url}`, 'dim');
      testLog(`模型: ${model || '（未选择）'}   目标语言: ${targetLang}`, 'dim');

      if (!model) {
        testLog('✗ 测试中止', 'err');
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
      testLog(`思考模式: ${$('enableThinking').checked ? '开启' : '关闭'}` +
        `   提示词: ${promptVal === defaultPrompt.trim() ? '内置默认' : '自定义'}`, 'dim');

      testLog('① 检查服务连通性 (/api/tags) …');
      const ping = await chrome.runtime.sendMessage({ type: 'PING_OLLAMA', overrides });
      if (!ping.ok) {
        testLog(`✗ 服务不可达: ${ping.error}`, 'err');
        testLog(analyzeError('NETWORK', ping.error), 'err');
        return;
      }
      testLog('✓ 服务可达', 'ok');

      testLog(`② 调用 /api/chat 翻译: "${text.slice(0, 60)}${text.length > 60 ? '…' : ''}"`);
      testLog('（首次调用需加载模型，可能较慢，请稍候）', 'dim');
      const t0 = performance.now();
      const res = await chrome.runtime.sendMessage({
        type: 'TRANSLATE_REQUEST',
        payload: { text, contextBefore: [], pageTitle: '', pageH1: '' },
        overrides,
      });
      const elapsed = ((performance.now() - t0) / 1000).toFixed(1);

      if (res && res.text) {
        testLog(`✓ 翻译成功（耗时 ${elapsed}s）`, 'ok');
        testLog(`译文: ${res.text}`, 'ok');
        testLog('配置可用，可以正常翻译网页了。', 'ok');
      } else {
        const code = res ? res.error : 'NO_RESPONSE';
        const msg = res ? res.message || '' : '扩展内部通信失败';
        testLog(`✗ 翻译失败（耗时 ${elapsed}s）  错误码: ${code}`, 'err');
        if (msg) testLog(`详情: ${msg}`, 'err');
        testLog(analyzeError(code, msg), 'err');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '测试翻译';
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
      $('cacheInfo').textContent = `当前缓存 ${keys.length} 条译文` +
        (bytes ? `，扩展存储共占用约 ${(bytes / 1024 / 1024).toFixed(2)} MB` : '') + '（上限 3000 条，超出自动清理最旧的）。';
    } catch (e) {
      $('cacheInfo').textContent = '读取缓存信息失败：' + e.message;
    }
  }

  async function clearCache() {
    if (!confirm('确定清除全部译文缓存？已翻译过的页面再次打开时将重新调用模型翻译。')) return;
    const keys = await cacheKeys();
    await chrome.storage.local.remove(keys);
    $('cacheInfo').textContent = `✓ 已清除 ${keys.length} 条缓存`;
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
      $('currentShortcut').textContent = cmd && cmd.shortcut ? cmd.shortcut : '未设置';
    } catch { /* 保留默认显示 */ }
  })();
})();
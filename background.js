/**
 * background.js — MV3 Service Worker
 *
 * 职责：
 *  1. 所有对 Ollama 的 HTTP 请求都在这里发起（content script 直接 fetch 会命中
 *     页面自身的 CSP/CORS 限制）。请求发出前会去掉 Origin 头，因此不依赖
 *     Ollama 端的 OLLAMA_ORIGINS 配置（见 ensureOriginRule）。
 *  2. 维护每个 tab 的翻译开关状态（popup / 快捷键共用）。
 *  3. 转发队列状态给 popup。
 */

const DEFAULT_SETTINGS = {
  ollamaUrl: 'http://localhost:11434',
  model: '',
  targetLang: '简体中文',
  translationStyle: 'muted', // muted(浅色) | border(左侧竖线) | underline(淡下划线)
  blacklist: [],   // 站点黑名单（hostname 数组）
  whitelist: [],   // 非空时启用白名单模式
  useWhitelist: false,
  // 推理模型（qwen3、deepseek-r1 等）的思考模式，默认关闭：
  // 翻译是低推理任务，思考过程会让每段耗时翻数倍，还容易混进译文
  enableThinking: false,
  // 自定义 system prompt；留空则使用内置默认（见 DEFAULT_SYSTEM_PROMPT）
  systemPrompt: '',
};

// 单段请求超时。首次调用要把模型载入内存（7B 模型冷启动常超过 30s），给足余量
const REQUEST_TIMEOUT_MS = 60_000;
// 让 Ollama 在空闲期把模型多留在内存一会儿（默认 5 分钟后卸载），
// 浏览时段落间隔较长也不必反复冷启动
const MODEL_KEEP_ALIVE = '30m';
// 固定上下文窗口。Ollama 默认值随版本不同（2048/4096），system prompt + 示例 +
// 上下文 + 长段落可能超出而被**静默截断**。必须是常量：num_ctx 变化会让 Ollama
// 重新加载模型，按请求动态调整反而更慢
const NUM_CTX = 4096;
// 输出 token 上限 = 原文字符数 × 系数 + 余量，夹在区间内。
// 防止模型失控（重复输出/续写）时一直生成到超时
const PREDICT_PER_CHAR = 1.5;
const PREDICT_MIN = 256;
const PREDICT_MAX = 2048;
// 内置提示词与消息结构的版本号。修改 DEFAULT_SYSTEM_PROMPT / FEW_SHOT / buildMessages
// 时递增，内容脚本把它并入缓存 key，旧提示词产出的译文不再命中
const PROMPT_VERSION = 2;
// 固定为 0：译文最稳定。调高只会让措辞更随机，不提升质量，也不影响速度。
// 不读取 settings，因此旧版本存下的 temperature 会被忽略
const TEMPERATURE = 0;

// 部分 Ollama 版本 / 非推理模型对 think 参数直接报错，探测到一次后本次
// service worker 生命周期内不再发送该字段（见 translate 的降级重试）
let thinkParamUnsupported = false;

// tabId -> boolean，记录每个 tab 的翻译开关（service worker 可能被回收，
// 因此同时落一份到 chrome.storage.session）
const tabEnabled = new Map();
// 已熔断停止的 tab（徽标显示红色「!」，重新开启时清除）
const errorTabs = new Set();

// ---------------------------------------------------------------------------
// 设置读写
// ---------------------------------------------------------------------------

/**
 * @param {object} [overrides] 临时覆盖项（仅设置页的「测试连接/测试翻译」使用），
 *   让测试直接用表单里尚未保存的值，而不必先偷偷写入存储
 */
async function getSettings(overrides) {
  const stored = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(stored.settings || {}), ...(overrides || {}) };
}

/** 只信任扩展自身页面（设置页/popup）发来的覆盖项，内容脚本不得借此改地址 */
function isExtensionPage(sender) {
  return !!(sender && sender.url && sender.url.startsWith(chrome.runtime.getURL('')));
}

/** 从消息中提取允许的覆盖字段 */
function pickOverrides(msg, sender) {
  if (!isExtensionPage(sender) || !msg.overrides) return undefined;
  const allow = ['ollamaUrl', 'model', 'targetLang', 'enableThinking', 'systemPrompt'];
  const out = {};
  for (const k of allow) if (msg.overrides[k] !== undefined) out[k] = msg.overrides[k];
  return out;
}

// ---------------------------------------------------------------------------
// Ollama API
// ---------------------------------------------------------------------------

// Ollama 会以 403 拒绝不在 OLLAMA_ORIGINS 里的来源，而该变量在 macOS 开机自启时
// 可能来不及生效。不带 Origin 头的请求不做来源检查，所以直接把它去掉。
// initiatorDomains 限定只作用于本扩展自己发起的请求，不影响任何网页。
const ORIGIN_RULE_ID = 1;
let originRuleReady = null;

function ensureOriginRule() {
  if (!originRuleReady) {
    originRuleReady = chrome.declarativeNetRequest
      .updateDynamicRules({
        removeRuleIds: [ORIGIN_RULE_ID],
        addRules: [
          {
            id: ORIGIN_RULE_ID,
            action: {
              type: 'modifyHeaders',
              requestHeaders: [{ header: 'origin', operation: 'remove' }],
            },
            condition: {
              initiatorDomains: [chrome.runtime.id],
              resourceTypes: ['xmlhttprequest'],
            },
          },
        ],
      })
      .catch((e) => {
        originRuleReady = null; // 下次请求再试；本次照常发送
        console.warn('[Ollama翻译] 注册 Origin 规则失败，将依赖 OLLAMA_ORIGINS:', e.message);
      });
  }
  return originRuleReady;
}

/** 所有 Ollama 请求的统一入口：确保规则已生效后再发送 */
async function ollamaFetch(url, init) {
  await ensureOriginRule();
  return fetch(url, init);
}

/** 拉取本地已安装模型列表（options 页下拉框用） */
async function fetchModels(overrides) {
  const settings = await getSettings(overrides);
  const res = await ollamaFetch(`${settings.ollamaUrl}/api/tags`, { method: 'GET' });
  if (!res.ok) throw new Error(`Ollama 返回 ${res.status}`);
  const data = await res.json();
  return (data.models || []).map((m) => m.name);
}

/** 探活：popup 打开时检查 Ollama 是否可达 */
async function pingOllama(overrides) {
  const settings = await getSettings(overrides);
  try {
    const res = await ollamaFetch(`${settings.ollamaUrl}/api/tags`, { method: 'GET' });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * 内置默认 system prompt 模板。
 * {{targetLang}} 会被替换为设置里的目标语言。
 * 用双花括号而非单花括号，是为了不和译文占位符 {1}...{/1} 的语法撞车。
 */
const DEFAULT_SYSTEM_PROMPT = [
  '你是一个专业的网页翻译引擎，把 <source> 标签内的文本翻译成{{targetLang}}。',
  '严格遵守以下规则：',
  '1. 只输出译文本身，不要任何解释、前缀、引号、标签或 Markdown 包裹。',
  '2. <context> 标签内是背景信息（页面标题、上文及其译文），只用于统一术语和理解指代，绝不翻译或输出它。',
  '3. 文本中形如 {1}...{/1}、{2}...{/2} 的占位符标记必须原样保留在译文的对应位置，不得删除、改写或翻译标记本身。',
  '   标记必须成对出现：有 {n} 就必须有对应的 {/n}，数量与原文完全一致，不得只写开始标记、不得重复同一个编号、不得凭空编造新编号。',
  '4. 专有名词、人名、产品名、代码标识符保留原文或采用业界通用译法；数字、单位、日期、网址保持原样。',
  '5. 语气与文体贴合原文：新闻用书面语，技术文档求准确，论坛帖子可口语化。',
  '6. 如原文是省略主语或含代词的句子，可依据背景信息补全语义，使译文独立可读。',
  '7. 如果原文本身已经是{{targetLang}}，原样返回。',
  '8. 目标语言为中文时：使用全角标点（，。：；？！“”），中文与英文/数字之间不加多余空格；避免翻译腔，按中文习惯调整语序，不逐词硬译。',
  '9. 直接给出最终译文，不要输出思考过程、推理步骤或自我检查内容。',
].join('\n');

/**
 * 固定的 few-shot 示例：演示占位符的保留方式，对小模型守住 {n}...{/n} 最有效。
 * 只在使用内置提示词且目标语言为简体中文时附带（示例译文是简体中文，
 * 用于其他目标语言会误导模型）。它位于每个请求的固定前缀里，Ollama 可复用 KV 缓存。
 */
const FEW_SHOT_ZH = [
  {
    role: 'user',
    content: '<source>\nClick {1}here{/1} to download the {2}latest release{/2} (v2.3, 15 MB).\n</source>',
  },
  { role: 'assistant', content: '点击{1}此处{/1}下载{2}最新版本{/2}（v2.3，15 MB）。' },
];

/** 渲染 system prompt：自定义为空时回落到内置默认 */
function renderSystemPrompt(settings) {
  const tpl = (settings.systemPrompt || '').trim() || DEFAULT_SYSTEM_PROMPT;
  return tpl.split('{{targetLang}}').join(settings.targetLang);
}

/** 是否附带 few-shot 示例：内置提示词 + 简体中文目标 */
function useFewShot(settings) {
  return !(settings.systemPrompt || '').trim() && /简体|^中文$/.test(settings.targetLang || '');
}

/**
 * 构造翻译请求的 messages。
 *
 * 结构：system → [few-shot 示例] → user。前两部分对同一设置完全固定，
 * Ollama 能复用这段前缀的 KV 缓存，只需处理最后的 user 消息。
 * user 消息内用 <context> / <source> 标签区分背景与待译文本——此前用中文方括号
 * 标注，小模型有时会把背景也一起翻译输出。背景里先放页面标题（同页内不变），
 * 再放就近上文。
 */
function buildMessages({ text, contextBefore, pageTitle, pageH1, system, fewShot }) {
  const contextParts = [];
  if (pageTitle) contextParts.push(`页面标题：${pageTitle}`);
  if (pageH1 && pageH1 !== pageTitle) contextParts.push(`主标题：${pageH1}`);
  if (contextBefore && contextBefore.length) {
    contextParts.push('上文：');
    for (const c of contextBefore) {
      contextParts.push(`原文：${c.src}`);
      if (c.dst) contextParts.push(`译文：${c.dst}`);
    }
  }

  const messages = [{ role: 'system', content: system }];
  if (fewShot) messages.push(...FEW_SHOT_ZH);
  let content = '';
  if (contextParts.length) content += '<context>\n' + contextParts.join('\n') + '\n</context>\n';
  content += '<source>\n' + text + '\n</source>';
  messages.push({ role: 'user', content });
  return messages;
}

/** 去掉模型偶尔照抄的 <source> 外壳 */
function stripWrapper(out) {
  return out.replace(/^\s*<source>\s*/i, '').replace(/\s*<\/source>\s*$/i, '').trim();
}

/**
 * 清洗推理模型残留的思考内容。
 *
 * 关掉 think 只是第一道防线：部分模型无视该参数，仍会把 <think>…</think>
 * 混在 content 里；Ollama 把开标签收进 message.thinking 字段时，content 还
 * 可能只剩一个孤立的闭合标签。这三种形态都要处理，否则思考内容会被当成
 * 译文注入网页。
 */
function stripThinking(raw) {
  let out = raw;
  // ① 完整成对的思考块
  out = out.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '');
  // ② 只剩闭合标签：它之前的内容都是思考，丢弃
  const closer = out.match(/<\/(think|thinking|reasoning)>/i);
  if (closer) out = out.slice(out.indexOf(closer[0]) + closer[0].length);
  // ③ 只剩开标签（思考被截断）：其后内容全部丢弃
  out = out.replace(/<(think|thinking|reasoning)>[\s\S]*$/i, '');
  return out.trim();
}

/** 组装 /api/chat 请求体 */
function buildRequestBody(settings, messages, srcLen) {
  const options = { temperature: TEMPERATURE, num_ctx: NUM_CTX };
  // 思考内容也计入输出 token，无法按原文长度估算：开启思考、或 Ollama 不接受
  // think 参数（模型可能照常思考）时不设上限，以免译文还没出来就被截断
  if (!settings.enableThinking && !thinkParamUnsupported) {
    options.num_predict = Math.min(
      PREDICT_MAX,
      Math.max(PREDICT_MIN, Math.ceil(srcLen * PREDICT_PER_CHAR) + 64)
    );
  }
  const body = {
    model: settings.model,
    messages,
    stream: false,
    keep_alive: MODEL_KEEP_ALIVE,
    options,
  };
  // think: false 让支持思考的模型直接产出答案（Ollama 0.9+）
  if (!thinkParamUnsupported) body.think = !!settings.enableThinking;
  return body;
}

// tabId -> Set<AbortController>：某个 tab 关闭翻译 / 被关掉时，
// 中止它仍在进行的请求，不让本地模型继续为已无人需要的段落白白耗算力
const inflight = new Map();

function abortTab(tabId) {
  const set = inflight.get(tabId);
  if (!set) return;
  for (const c of set) c.abort('cancel');
  inflight.delete(tabId);
}

/** 单段翻译，超时见 REQUEST_TIMEOUT_MS */
async function translate(payload, { tabId, overrides } = {}) {
  const settings = await getSettings(overrides);
  if (!settings.model) {
    return { error: 'NO_MODEL', message: '尚未选择模型，请在插件设置中选择。' };
  }

  const messages = buildMessages({
    ...payload,
    system: renderSystemPrompt(settings),
    fewShot: useFewShot(settings),
  });
  const srcLen = (payload.text || '').length;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), REQUEST_TIMEOUT_MS);
  if (tabId != null) {
    if (!inflight.has(tabId)) inflight.set(tabId, new Set());
    inflight.get(tabId).add(controller);
  }
  const apiUrl = `${settings.ollamaUrl}/api/chat`;

  const post = () =>
    ollamaFetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(buildRequestBody(settings, messages, srcLen)),
    });

  try {
    let res = await post();

    // 老版本 Ollama 或不具备思考能力的模型会因 think 字段直接报错，
    // 识别到就摘掉该字段重试一次，并记住，后续请求不再发送
    if (!res.ok && !thinkParamUnsupported) {
      const peek = await res.clone().text().catch(() => '');
      if (/think/i.test(peek)) {
        console.warn('[Ollama翻译] 当前 Ollama/模型不接受 think 参数，改为不发送该字段:', peek.slice(0, 160));
        thinkParamUnsupported = true;
        res = await post();
      }
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.error(
        `[Ollama翻译] API 请求失败: ${apiUrl}`,
        `\n  状态码: ${res.status}`,
        `\n  模型: ${settings.model}`,
        `\n  响应体: ${body.slice(0, 300)}`,
        res.status === 403 ? '\n  ⚠ 403 表示请求来源被拒绝：请在 chrome://extensions 重新加载本扩展；若服务前有反向代理，请检查其访问控制' : ''
      );
      return { error: 'HTTP_' + res.status, message: body.slice(0, 200) || ('HTTP ' + res.status) };
    }

    const data = await res.json();
    const rawOut = (data.message && data.message.content ? data.message.content : '').trim();
    // 模型无视 think:false 时，思考内容会混在 content 里，清洗掉
    const out = stripWrapper(stripThinking(rawOut));
    if (data.done_reason === 'length') {
      // 触达 num_predict 上限：多半是模型失控重复，译文可能不完整
      console.warn('[Ollama翻译] 输出达到长度上限，译文可能被截断。原文长度:', srcLen);
    }
    if (!out) {
      console.error(
        '[Ollama翻译] 模型返回为空' + (rawOut ? '（内容全为思考过程，已丢弃）' : '') + ':',
        JSON.stringify(data).slice(0, 300)
      );
      return { error: 'EMPTY', message: rawOut ? '模型只输出了思考过程，未给出译文' : '模型返回为空' };
    }
    return { text: out };
  } catch (e) {
    if (controller.signal.aborted) {
      // 用户关闭了翻译/关闭了标签页：属正常取消，不算失败
      if (controller.signal.reason === 'cancel') return { error: 'ABORTED', message: '已取消' };
      const sec = REQUEST_TIMEOUT_MS / 1000;
      console.error(`[Ollama翻译] 请求超时(${sec}s): ${apiUrl} 模型: ${settings.model}`);
      return { error: 'TIMEOUT', message: `翻译超时（${sec}s）` };
    }
    console.error(`[Ollama翻译] 网络错误: ${apiUrl}`, e, '\n  ⚠ 请确认 Ollama 服务已启动（ollama serve）');
    return { error: 'NETWORK', message: e.message };
  } finally {
    clearTimeout(timer);
    const set = tabId != null && inflight.get(tabId);
    if (set) { set.delete(controller); if (!set.size) inflight.delete(tabId); }
  }
}

// ---------------------------------------------------------------------------
// tab 开关状态
// ---------------------------------------------------------------------------

// content script 文件列表（与 manifest.content_scripts 保持一致，用于手动注入）
const CONTENT_FILES = [
  'content/placeholder.js',
  'content/readability.js',
  'content/cache.js',
  'content/inject.js',
  'content/queue.js',
  'content/observer.js',
  'content/main.js',
];

/**
 * 确保目标 tab 里有可用的 content script。
 * 扩展重新加载后，之前已打开的页面里的内容脚本会失效/缺失，
 * 此时通过 chrome.scripting 手动补注入，避免用户必须刷新页面。
 */
async function ensureContentScript(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'PING_CS' });
    if (res && res.pong) return; // 已就绪
  } catch {
    /* 未注入或已失效，走手动注入 */
  }
  console.log(`[Ollama翻译] tab ${tabId} 无内容脚本，手动注入`);
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/styles.css'] });
  await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.keepTranslations] 关闭时保留已注入的译文（熔断自动停止时用，
 *   避免因为后续段落失败就把用户已经读到的译文全部抹掉）
 */
async function setTabEnabled(tabId, enabled, opts = {}) {
  if (!enabled) abortTab(tabId);
  if (enabled) {
    try {
      await ensureContentScript(tabId);
    } catch (e) {
      // chrome:// 页、Web Store、PDF 查看器等无法注入
      console.error(`[Ollama翻译] 无法在 tab ${tabId} 注入内容脚本:`, e.message);
      tabEnabled.set(tabId, false);
      await chrome.storage.session.set({ ['tabEnabled_' + tabId]: false });
      updateBadge(tabId, 0); // 清掉可能残留的队列徽标
      return { ok: false, error: '无法在此页面运行翻译（浏览器内置页面/受保护页面不支持）。普通网页请刷新后重试。' };
    }
  }

  tabEnabled.set(tabId, enabled);
  if (enabled) errorTabs.delete(tabId);
  await chrome.storage.session.set({ ['tabEnabled_' + tabId]: enabled });
  if (enabled) chrome.storage.session.remove('queueErr_' + tabId); // 重新开启时清掉旧错误

  try {
    await chrome.tabs.sendMessage(tabId, { type: 'SET_ENABLED', enabled, keepTranslations: !!opts.keepTranslations });
  } catch (e) {
    console.error(`[Ollama翻译] 向 tab ${tabId} 发送开关消息失败:`, e.message);
    if (enabled) return { ok: false, error: '内容脚本无响应，请刷新页面后重试。' };
  }
  updateBadge(tabId, enabled ? null : 0);
  return { ok: true };
}

async function getTabEnabled(tabId) {
  if (tabEnabled.has(tabId)) return tabEnabled.get(tabId);
  const stored = await chrome.storage.session.get('tabEnabled_' + tabId);
  return !!stored['tabEnabled_' + tabId];
}

/** 徽标显示队列中待翻译段数 */
function updateBadge(tabId, count) {
  const text = count && count > 0 ? String(count > 99 ? '99+' : count) : '';
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#4a7dbd' }).catch(() => {});
}

/** 熔断停止后用红色「!」提示用户打开 popup 查看原因 */
function setErrorBadge(tabId) {
  chrome.action.setBadgeText({ tabId, text: '!' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#b3261e' }).catch(() => {});
}

// ---------------------------------------------------------------------------
// 消息路由
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab ? sender.tab.id : msg.tabId;

  switch (msg.type) {
    case 'TRANSLATE_REQUEST':
      translate(msg.payload, { tabId: sender.tab ? sender.tab.id : null, overrides: pickOverrides(msg, sender) })
        .then(sendResponse);
      return true; // 异步响应

    case 'GET_MODELS':
      fetchModels(pickOverrides(msg, sender))
        .then((models) => sendResponse({ models }))
        .catch((e) => sendResponse({ error: e.message }));
      return true;

    case 'PING_OLLAMA':
      pingOllama(pickOverrides(msg, sender)).then(sendResponse);
      return true;

    case 'GET_SETTINGS':
      // 附带提示词版本，内容脚本并入缓存 key
      getSettings().then((s) => sendResponse({ ...s, promptVersion: PROMPT_VERSION }));
      return true;

    case 'GET_DEFAULT_PROMPT':
      // 设置页用它预填输入框、以及「恢复默认」
      sendResponse({ prompt: DEFAULT_SYSTEM_PROMPT });
      return false;

    case 'GET_TAB_STATE':
      getTabEnabled(tabId).then((enabled) => sendResponse({ enabled }));
      return true;

    case 'SET_TAB_STATE':
      setTabEnabled(tabId, msg.enabled).then(sendResponse);
      return true;

    case 'QUEUE_STATUS':
      // content script 上报队列长度 → 更新徽标；popup 打开时也能查询
      // （熔断后的「!」徽标保留，直到用户重新开启）
      if (tabId != null && !errorTabs.has(tabId)) {
        updateBadge(tabId, msg.pending);
        chrome.storage.session.set({ ['queue_' + tabId]: msg.pending });
      }
      sendResponse({ ok: true });
      return false;

    case 'GET_QUEUE_STATUS':
      chrome.storage.session
        .get('queue_' + msg.tabId)
        .then((s) => sendResponse({ pending: s['queue_' + msg.tabId] || 0 }));
      return true;

    case 'QUEUE_ERROR':
      // content script 上报的熔断错误：记录下来供 popup 展示；
      // fatal 时顺带关掉该 tab 的翻译开关，避免继续排队
      if (tabId != null) {
        chrome.storage.session.set({ ['queueErr_' + tabId]: msg.message });
        if (msg.fatal) {
          errorTabs.add(tabId);
          setTabEnabled(tabId, false, { keepTranslations: true }).then(() => setErrorBadge(tabId));
        }
      }
      sendResponse({ ok: true });
      return false;

    case 'GET_QUEUE_ERROR':
      chrome.storage.session
        .get('queueErr_' + msg.tabId)
        .then((s) => sendResponse({ message: s['queueErr_' + msg.tabId] || null }));
      return true;
  }
});

// 快捷键（默认 Alt+1，Mac 上即 Option+1）：切换当前 tab 翻译
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-translation') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) return;
  const enabled = await getTabEnabled(tab.id);
  await setTabEnabled(tab.id, !enabled);
});

// tab 关闭时清理状态
chrome.tabs.onRemoved.addListener((tabId) => {
  abortTab(tabId);
  tabEnabled.delete(tabId);
  errorTabs.delete(tabId);
  chrome.storage.session.remove(['tabEnabled_' + tabId, 'queue_' + tabId, 'queueErr_' + tabId]);
});
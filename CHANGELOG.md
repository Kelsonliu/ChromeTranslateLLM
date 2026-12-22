# 变更日志（CHANGELOG）

## [1.3.1] — 2026-12-22

- **改名**：中文名「Ollama 沉浸式翻译」→「LLM 沉浸式翻译」，英文名「Ollama Web Translator」→「LLM Web Translator」（短名 LLM 翻译 / LLM Translator）。控制台日志前缀同步改为 `[LLM翻译]`。
- 功能不变，仍调用本机 Ollama；内部标识（`ollama-trans-*` 样式类、缓存 key 前缀等）保持不变，已有设置和缓存继续有效。

## [1.3.0] — 2026-12-22

- **修复 HTTP 403**：Ollama 开机自启时可能拿不到 `OLLAMA_ORIGINS`，于是拒绝带 `Origin: chrome-extension://…` 的 POST 请求，需手动重启 Ollama 才恢复。扩展的 GET 请求不带 `Origin`，所以「测试连接」正常、翻译却失败。现在用 `declarativeNetRequest` 去掉本扩展请求的 `Origin` 头，不再依赖该变量（新增权限 `declarativeNetRequestWithHostAccess`）。
- **自定义端口**：`host_permissions` 由仅 11434 放宽到本机所有端口，否则换端口后上述规则不生效，仍会 403。
- **403 提示**：popup、设置页和页面日志中的排查建议同步更新。
- **移除温度选项**：请求固定使用 `temperature: 0`。实测 0 与 1.0 耗时基本相同，调高只会让措辞更随机。已保存的温度值会被忽略。
- **默认快捷键**：由 `Alt+T` 改为 `Option+1`（Windows/Linux 为 `Alt+1`）；popup 显示实际绑定的快捷键。

## 2026-12-10 改名（随 1.3.0 发布）

- 中文名统一为「Ollama 沉浸式翻译」，英文名定为「Ollama Web Translator」（短名 Ollama 翻译 / Ollama Translator）。
- 新增 `_locales/en`、`_locales/zh_CN`，`manifest.json` 的 name / short_name / description / 工具栏标题 / 快捷键说明改为 `__MSG_*__`，`default_locale` 为 `en`：中文 Chrome 显示中文名，其他语言显示英文名。描述均 ≤132 字符，满足 Chrome 应用商店限制。
- 弹窗、设置页标题改为新名称；README 中英文版更新标题与一句话介绍。
- GitHub 首页优先显示英文：`README.md` 改为英文版，中文版改名为 `README.zh-CN.md`（原 `README.en.md` 移除）。

## [1.2.0] — 2026-12-01 翻译速度与质量

| 项目 | 说明 |
|---|---|
| 版本 | 1.1.0 → 1.2.0 |
| 涉及文件 | `background.js`、`content/queue.js`、`content/cache.js`、`options/options.js`、`options/options.html`、`manifest.json`、`README.md` |
| 修改前备份 | `/mnt/project-files/backups/ChromeTranslaeLLM_before_speed_2026-12-01` |
| 验证方式 | Node + jsdom 模拟（background 请求体、上下文选取、缓存二次命中零请求）；**尚未在真实 Chrome + Ollama 中实测** |

### 速度

| 改动 | 由来 | 文件 |
|---|---|---|
| 入队时批量预查缓存（`cache.getMany`），命中项立即注入；预查期间条目不参与调度，未命中项在 `processOne` 中不再重复查缓存 | 原先查缓存要先占到并发槽，两个槽被模型请求占着时，已缓存段落也要等几秒 | `queue.js`、`cache.js` |
| 上下文 `CONTEXT_PAIRS` 2 → 1，`CONTEXT_CHAR_LIMIT` 1500 → 600；单段原文/译文超过 250 字只取结尾 | 上下文常是正文的 2～3 倍长，提示词预处理在 Mac/CPU 上很明显；原逻辑遇到超长上一段会直接丢掉全部上文 | `queue.js` |
| 消息结构改为 system →（few-shot）→ user，页面标题放在背景最前 | 固定前缀让 Ollama 复用 KV 缓存 | `background.js` |

### 稳定性

| 改动 | 由来 | 文件 |
|---|---|---|
| 固定 `options.num_ctx = 4096` | Ollama 默认上下文随版本不同，长段落 + 上下文可能被静默截断。保持常量，因为 num_ctx 变化会触发模型重载 | `background.js` |
| `options.num_predict = clamp(原文长度×1.5+64, 256, 2048)`；开启思考或 Ollama 不接受 think 参数时不设上限 | 防止模型失控重复输出一直跑到 60 秒超时 | `background.js` |
| `done_reason === 'length'` 时输出警告 | 便于排查被截断的译文 | `background.js` |

### 质量

| 改动 | 由来 | 文件 |
|---|---|---|
| user 消息用 `<context>…</context>` 与 `<source>…</source>` 包裹；输出若照抄 `<source>` 外壳会被剥掉 | 原先用中文方括号标注背景，小模型有时把背景也翻译输出 | `background.js` |
| 使用内置提示词且目标为简体中文时，附带一组演示 `{1}…{/1}` 保留方式的 few-shot 示例 | 示例是让小模型守住占位符最有效的手段；其他目标语言不附带，避免误导 | `background.js` |
| 提示词新增：数字/单位/日期/网址保持原样；中文全角标点、避免翻译腔 | 中文译文质量 | `background.js` |
| 默认温度 0.3 → 0.1 | 翻译追求确定性。**已保存过设置的用户不受影响**，需在设置页手动调整 | `background.js`、`options/*` |

### 缓存

| 改动 | 由来 | 文件 |
|---|---|---|
| 新增 `PROMPT_VERSION`，经 `GET_SETTINGS` 下发并入缓存 key | 修改内置提示词后，旧提示词的译文不再命中 | `background.js`、`queue.js` |
| 缓存 key 的原文哈希后追加原文长度 | 降低 32 位哈希碰撞导致贴错译文的概率 | `cache.js` |

> 注意：缓存 key 格式变化，升级后旧缓存不会命中（会按 LRU 自然淘汰，也可在设置页手动清除）。

---

## [1.1.0] — 2026-12-01

### 概览

| 项目 | 说明 |
|---|---|
| 版本 | 1.0.0 → 1.1.0 |
| 触发原因 | Chrome 扩展「错误」面板出现调用栈 `content/observer.js:45 (observeBlocks)` ← `observer.js:68 (start)` ← `main.js:61 (enable)`，随后对全工程做了一次检视和完善 |
| 改动规模 | 15 个文件；第三轮（全工程完善）新增 675 行、删除 192 行，不含前两轮 |
| 修改前备份 | `/Users/kelson/WorkBuddy/spaces/2026_12_01_11-11-35/ChromeTranslaeLLM_backup`（备份时间在第二轮之后、第三轮之前，已包含第 1、2 轮的修复） |
| 验证方式 | Node + jsdom 模拟内容脚本运行环境，用 vm 沙箱模拟 Service Worker；**尚未在真实 Chrome 中实测** |

本次修改分三轮：

1. **第一轮**：定位并修复「错误面板」问题（第 1 节）
2. **第二轮**：模拟测试时发现诊断统计重复计数，补充修复（第 2 节）
3. **第三轮**：全工程检视，修复 bug、优化性能、补充功能（第 3～6 节）

---

## 1. 第一轮：错误面板中的 observer.js:45

### 1.1 现象

开启翻译后，chrome://extensions 的「错误」面板出现以下调用栈：

```
content/observer.js:45 (observeBlocks)
content/observer.js:68 (start)
content/main.js:61 (enable)
```

### 1.2 由来（根因）

- `observer.js:45` 不是异常，而是 `observeBlocks` 在**一个可翻译段落都没收集到**时主动打印的 `console.warn('未找到可翻译内容…')`。
- Chrome 会把内容脚本的 `console.warn` / `console.error` 连同调用栈收进扩展的「错误」面板，因此一条诊断提示看起来像程序报错。
- 收集到 0 段本身多数是正常情况（页面已是中文），但也可能是真实问题：
  - **正文容器识别偏差**：`findMainContent()` 选错容器后只在该容器里收集，没有任何兜底；
  - **懒加载段落被永久跳过**：`collectBlocks` 对「文本过短/为空」的元素打上 `data-ol-skip` 标记。SPA 页面里先渲染空的 `<p>`、稍后才填入文字，这种段落在第一次扫描时就被标记，之后的重扫都会跳过它，**永远不会被翻译**。

### 1.3 修改

| 文件 | 修改 |
|---|---|
| `content/observer.js` | 诊断日志由 `console.warn` 改为 `console.info`，不再进入错误面板 |
| `content/observer.js` | 新增 `initialScan()`：正文容器内收集到 0 段时，自动退回 `document.body` 再扫一次；仍为 0 时输出带分类统计的诊断信息 |
| `content/readability.js` | `collectBlocks(root, targetLang, stats)` 新增 `stats` 参数，按原因计数：已是目标语言、文本过短/为空、不可见、位于导航/侧栏等区域、此前已标记跳过 |
| `content/readability.js` | 「文本过短/为空」**不再打 `olSkip` 标记**，后续重扫时会重新判断 |
| `content/main.js` | 「当前站点被黑/白名单排除」提示同样由 `warn` 改为 `info`（属预期行为，不是错误） |

---

## 2. 第二轮：诊断统计修正

### 2.1 由来

用 jsdom 模拟「中文页面」时，诊断输出为「此前已标记跳过 2」，实际应是「已是目标语言 2」。原因有两个：

1. 退回 `document.body` 重扫时沿用了同一个 `stats` 对象，正文容器里的元素被统计了两次；
2. `olSkip` 只记了 `'1'`，第二次扫描时只能归入「此前已标记跳过」，原始原因丢了。

### 2.2 修改

| 文件 | 修改 |
|---|---|
| `content/observer.js` | 退回整页扫描前重置 `stats = {}`，只统计最终这一次扫描 |
| `content/readability.js` | `olSkip` 改为记录原因：`'region'`（导航/侧栏等区域）、`'sameLang'`（已是目标语言）；再次遇到时按原因计数，`'1'`（旧值）仍归为「此前已标记跳过」 |

验证：模拟了 4 种场景（中文页、正文容器识别错误、正常英文页、空段落），均无 warn/error，统计数字正确。

---

## 3. 第三轮：缺陷修复

以下问题都是逐文件审读代码时发现的，标明了现象、根因和修复方式。

### 3.1 连续失败自动停止时清空了全部已有译文

- **现象**：Ollama 中途掉线，连续失败 6 次触发熔断后，页面上**之前已经翻好的译文全部消失**。
- **由来**：熔断流程是 `queue.js` 发 `QUEUE_ERROR(fatal)` → background 调 `setTabEnabled(tabId, false)` → 内容脚本走普通的 `disable()` → `inject.removeAll()`。「用户主动关闭」和「出错自动停止」用的是同一条路径，后者也把译文清掉了。同时，熔断时挂上的「译失败·重试」按钮也被 `removeAll()` 一并移除，失败提示根本看不到。
- **修复**：
  - `background.js`：`setTabEnabled(tabId, enabled, { keepTranslations })`；收到 fatal 时以 `keepTranslations: true` 关闭，并通过 `SET_ENABLED` 消息传给内容脚本。
  - `content/main.js`：`disable(keepTranslations)`，为 true 时调用新增的 `inject.removeMarkers()`（只清 loading 和排队标记，保留译文和失败标记），否则仍调用 `removeAll()`。
  - `content/queue.js`：熔断时**本地立即停止**（`state.enabled = false` + `clear()`），不再等 background 回传关闭消息，避免等待期间继续发出请求。

### 3.2 熔断后点「重试」没有任何反应

- **现象**：（即使失败标记能保留）点击熔断时留下的「译失败·重试」按钮，什么也不会发生。
- **由来**：按钮回调是 `enqueue([{ el, priority: 0 }])`，但熔断后队列已是 `enabled = false`，条目入队后 `pump()` 不会处理。
- **修复**：`queue.js` 新增 `makeRetry(el)`，统一失败按钮的行为：队列仍在运行时只重排这一段；队列已停止时发送 `SET_TAB_STATE(enabled: true)`，**重新开启整页翻译**。同时 `enqueue()` 在队列关闭时直接返回，不再积压无人处理的条目。

### 3.3 切换目标语言后仍显示旧语言译文

- **现象**：目标语言从「简体中文」改为「English」后重新开启翻译，页面仍显示中文译文；修改提示词后同样没有效果。
- **由来**：缓存 key 为「URL + 原文哈希 + **模型名**」，没有包含目标语言和提示词，切换后直接命中旧缓存。
- **修复**：`queue.js` 新增 `cacheProfile()`，取「模型 + 目标语言 + 提示词」拼接作为缓存 key 的第三段；`cache.js` 参数由 `model` 更名为 `profile`。
- **兼容性**：旧版缓存 key 不再命中，第一次打开时会重新翻译。旧条目会按 LRU 规则自然淘汰，也可在设置页手动清除。

### 3.4 Ollama 未启动时打开设置页并保存，已选模型被清空

- **现象**：Ollama 没运行时打开设置页，只改黑名单然后保存，原本选好的模型变成空，翻译提示「尚未选择模型」。
- **由来**：`refreshModels()` 拉取模型列表失败时，下拉框只剩一个 `value=""` 的「连接失败」选项；保存时读取 `$('model').value`，结果把空串写入了配置。已保存的模型不在当前列表中时（例如已被删除）也是同样的结果。
- **修复**：`options.js` 的 `refreshModels()` 在任何情况下都把已保存的模型保留为一个选项并选中，并标注「（未连接，保留当前选择）」或「（未安装）」。

### 3.5 「测试连接」「测试翻译」会悄悄改写已保存的配置

- **现象**：在设置页填一个新地址或换个模型点「测试」，即使最后没点「保存」，正在使用的配置也已被修改。
- **由来**：background 只读取 `chrome.storage` 里的已保存设置，所以原实现在测试前先把表单值**写进存储**再发起请求。
- **修复**：
  - `background.js`：`getSettings(overrides)` 支持临时覆盖项；`TRANSLATE_REQUEST`、`GET_MODELS`、`PING_OLLAMA` 都能携带 `overrides`。
  - **安全约束**：`pickOverrides()` 只接受来自扩展自身页面（`sender.url` 以 `chrome-extension://<本扩展ID>/` 开头）的覆盖项，并限定字段白名单（`ollamaUrl / model / targetLang / temperature / enableThinking / systemPrompt`）。网页里的内容脚本不能借此改写请求地址。
  - `options.js`：测试连接、测试翻译、刷新模型列表都改为传 `overrides`，不再写存储；连接成功但地址与已保存的不同时，提示「（地址尚未保存）」。
  - 顺带修正：测试连接前先调用 `ensureHostPermission()`。原来只有保存时才申请远程地址的访问权限，测试远程 Ollama 必然失败。

### 3.6 错误信息未转义直接拼入 HTML

- **由来**：
  - `popup.js` 把 `ping.error`、熔断消息 `qe.message`、开启失败原因直接拼进 `innerHTML`。其中熔断消息包含 Ollama 返回的**原始响应体**片段（`body.slice(0, 200)`），属于外部输入。
  - `inject.js` 的失败按钮用模板字符串把错误信息写进 Shadow DOM 的 `title="…"`，手工只转义了双引号。在属性值这个上下文里暂时够用，但很脆弱，上下文一变就会出问题。
- **修复**：`popup.js` 新增 `esc()` 统一转义 `& < > " '`；`inject.js` 改为 `btn.setAttribute('title', message)`，从根本上不经过 HTML 解析。测试中用 `<img src=x onerror=…>` 作为错误内容，确认只作为纯文本出现。

### 3.7 扩展重载后新旧两套内容脚本同时运行

- **现象**：开发时在 chrome://extensions 点「重新加载」后，页面上的翻译可能重复处理，控制台出现 `Extension context invalidated` 未捕获异常。
- **由来**：
  - `main.js` 已有代际（GEN）机制，保证只有最新一代响应消息，但**旧一代的队列、MutationObserver、IntersectionObserver 仍在运行**，继续处理 DOM 变化。
  - 旧上下文里 `chrome.runtime.sendMessage()` 会**同步抛出**异常，原代码的 `.catch(() => {})` 只能捕获异步拒绝，接不住同步异常。
- **修复**：
  - `queue.js`、`observer.js`：脚本加载时检查 `window.__ollamaTrans` 上是否已有旧实例；有就先调用旧实例的 `setEnabled(false) / clear() / stop()` 让它停下。
  - `queue.js`、`main.js`：新增 `safeSend()`，用 try/catch 包住同步异常；队列处理中识别到 context invalidated 时静默停止，不计入失败、不触发熔断。
  - `main.js`：`enable()` 中读取设置的 `GET_SETTINGS` 加上异常处理，失败时复位状态并给出「刷新页面即可」的 info 提示。

### 3.8 开启后立即关闭，翻译会自己重新开起来

- **由来**：`enable()` 先设 `active = true`，然后 `await` 读取设置。在这段等待期间执行的 `disable()` 把 `active` 置为 false；但 `enable()` 恢复后没有检查这一点，继续启动了队列和观察器。
- **修复**：`main.js` 新增 `enableToken`，每次 enable/disable 都递增；`enable()` 在 await 之后比对令牌，过期就放弃。`queue.js` 的 `processOne()` 在查缓存的 await 之后也会重新检查 `state.enabled`。

### 3.9 缓存写入失败抛出未捕获异常

- **由来**：`cache.set()` 被调用时没有 await、也没有 catch；存储配额写满或扩展上下文失效时会产生未处理的 Promise 拒绝，进入错误面板。`cache.get()` 同样没有异常保护，一旦出错会中断整段翻译流程。
- **修复**：`cache.js` 所有存储操作都加了 try/catch。读取失败视为未命中，写入失败时立即做一次激进清理（降到上限的 60%）。缓存出问题只会退化为「不走缓存」，不影响翻译。

### 3.10 序列化可能把脚本内容或插件自己的节点送去翻译

- **由来**：`placeholder.serialize()` 遍历段落的所有子节点取文本，段内的 `<script>/<style>/<noscript>/<template>/<svg>` 文本会被一起送给模型。重试时，段落内部还可能残留插件注入的 loading、失败标记或 inner 模式的译文。
- **修复**：`placeholder.js` 新增 `IGNORE_TAGS`，并跳过带 `data-ollama-trans` / `ollama-trans-loading-host` / `ollama-trans-fail-host` 的节点；`queue.js` 在处理每段前先调用 `inject.clearFailed(el)` 清掉旧的失败标记。

### 3.11 SPA 路由切换后上下文仍用旧页面标题

- **由来**：`queue.js` 只在脚本加载时读取一次 `document.title` 和 `<h1>` 作为翻译上下文。单页应用切换路由后，模型拿到的仍是上一页的标题。
- **修复**：每次 `setEnabled(true)` 时重新读取。

### 3.12 选择器大小写（防御性修复）

- **由来**：模拟测试中发现新增的 `<p>` 始终收集不到。原因是 `collectBlocks` 用 `Object.keys(BLOCK_PRIORITY)` 拼出大写选择器 `'H1,…,P,…'`，而 jsdom 的 `Element.matches('P')` 返回 false。Chrome 对 HTML 文档中的类型选择器大小写不敏感，**真实浏览器中原代码不受影响**；但第三轮新增的增量扫描依赖 `matches()` 判断扫描起点本身，统一改小写更稳妥。
- **修复**：`readability.js` 中选择器改为 `.toLowerCase()`。

### 3.13 注释与实现不一致

- `observer.js` 文件头注释写的是「rootMargin 底部放宽 100%，预加载一屏」，代码实际为 `50%`（半屏）。注释已按实现更正，README 中「下方一屏」同步改为「下方半屏」。

---

## 4. 第三轮：性能与稳定性优化

### 4.1 动态内容改为增量扫描（`observer.js`、`readability.js`）

- **由来**：原实现在任何 DOM 新增后（去抖 500ms）都对**整个正文容器**全量重跑 `collectBlocks`，其中每个候选元素都要调用 `getBoundingClientRect` / `getComputedStyle`。X、微博这类信息流页面 DOM 上万节点、持续加载新内容，每 0.5 秒全量扫描一次会明显拖慢滚动。
- **修改**：
  - MutationObserver 把新增节点收进 `dirty` 集合，去抖后只扫描这些节点所在的子树。扫描起点取最近的块级或 div 祖先（例如 `<p>` 里异步插入一个 `<span>`，从 `<p>` 开始扫，保证整段作为一个翻译单元），并去掉互相包含的起点，避免重复扫描。
  - 一批新增超过 60 个节点，或正文容器本身被替换（SPA 路由切换）时，改为全量重扫。
  - **兜底**：增量扫描发现不了「原有元素由隐藏变为可见」（例如点「展开全文」只切换了 class），所以有 DOM 变动时最多每 5 秒做一次全量重扫补漏。
  - `collectBlocks(scope, targetLang, stats, root)` 拆分出 `scope`（扫描范围）和 `root`（判断导航/侧栏区域时向上回溯的边界）。新增 `selfAndDescendants()`，扫描时包含 scope 自身。
  - `stop()` 会一并清理去抖定时器和待处理集合。

### 4.2 队列状态上报节流（`queue.js`）

- **由来**：`pump()` 每取一个条目、每完成一个条目都会调用 `reportStatus()`，每次都是一条跨进程消息；background 收到后还要写一次 `storage.session` 并更新徽标。
- **修改**：200ms 节流合并。测试中熔断场景的上报次数降为 3 次。

### 4.3 缓存清理与 LRU 刷新降频（`cache.js`）

- **由来**：原实现在**每次写入**后调用 `maybeEvict()`，而它要 `storage.local.get(null)` 读出全部存储（最多 3000 条译文）；每次命中缓存时也会写回一次时间戳。
- **修改**：每 50 次写入才检查一次上限；命中时距上次刷新超过 1 小时才写回时间戳。

### 4.4 自动重试改为指数退避（`queue.js`）

- **由来**：原实现失败后立即以最高优先级重新入队。服务短暂抖动或模型正在加载时，立即重试多半还是失败，几次重试很快就用光了，还会加速触发熔断。
- **修改**：第 1 次重试等 1 秒，第 2 次等 2 秒。退避期间保留 `olQueued` 标记，防止被观察器当成新段落重复收集。退避中的段落计入「待翻译」数量；`clear()` 会清理退避定时器。

### 4.5 超时放宽 + 模型常驻内存（`background.js`）

- **由来**：单段超时 30 秒。7B 级模型冷启动（从磁盘载入内存）常常就超过 30 秒，所以**第一段几乎必然超时**。Ollama 默认在模型空闲 5 分钟后卸载，阅读停顿稍长就要重新冷启动。
- **修改**：超时改为 60 秒（常量 `REQUEST_TIMEOUT_MS`）；请求体加上 `keep_alive: '30m'`（常量 `MODEL_KEEP_ALIVE`）。设置页的超时诊断文字同步改为 60 秒。

### 4.6 关闭翻译时中止进行中的请求（`background.js`、`queue.js`）

- **由来**：关闭翻译或关闭标签页后，已发出的 `/api/chat` 请求仍会跑完，本地模型继续为没人需要的段落耗费算力，拖慢其他标签页的翻译。
- **修改**：background 按 tabId 记录进行中的 `AbortController`（`inflight`）。`setTabEnabled(false)` 和 `tabs.onRemoved` 时调用 `abortTab()`，以 `abort('cancel')` 中止。被取消的请求返回新错误码 `ABORTED`，与超时（`abort('timeout')` → `TIMEOUT`）区分开。队列收到 `ABORTED` 不算失败、不重试。

### 4.7 防止译文被二次翻译（`inject.js`）

- 译文容器加上 `translate="no"`，避免 Chrome 自带翻译或其他翻译插件再去翻译插件注入的译文。

---

## 5. 第三轮：新增功能

### 5.1 设置实时生效（`main.js`、`inject.js`、`observer.js`）

- **由来**：原实现在开启翻译时读取一次设置，之后不再更新。在设置页改样式、换模型后，必须关闭再开启翻译才生效。
- **实现**：内容脚本监听 `chrome.storage.onChanged`（只由最新一代实例处理）：
  - 译文样式：调用新增的 `inject.restyle()`，就地更新页面上已有的译文。竖线样式补的内边距会记录原值（`data-ol-pad-orig` 等），切换到其他样式时还原。原注入逻辑中的样式代码因此抽取为 `applyStyle()`，注入和切换共用。
  - 模型、目标语言、提示词、温度：作用于之后翻译的段落；`observer.setTargetLang()` 同步更新「已是目标语言」的判断。已有译文不会重译，需要全部按新设置重译时，关闭再开启即可。
  - 黑白名单：当前站点被排除时，自动发送 `SET_TAB_STATE(false)` 关闭翻译。

### 5.2 popup 显示已翻译段数和空页提示（`popup.*`、`main.js`）

- **由来**：第一轮的问题说明，「开了翻译但什么都没发生」时用户无从判断原因，只能去翻控制台。
- **实现**：`GET_PAGE_STATUS` 增加 `translated` 字段；popup 新增「已翻译 N 段」一行。已开启但待翻译和已翻译都是 0 时，显示蓝色 info 提示「本页暂未发现需要翻译的内容（可能已是目标语言）…」。错误提示优先显示，每秒一次的轮询不会把它覆盖掉（`hasError`）。新增 `.status.info` 样式。

### 5.3 熔断后图标显示红色「!」（`background.js`）

- **由来**：熔断后徽标数字直接消失，用户分辨不出是「翻完了」还是「出错停了」。
- **实现**：新增 `errorTabs` 集合和 `setErrorBadge()`（红底「!」）；熔断状态下的 `QUEUE_STATUS` 不会覆盖这个徽标；重新开启或关闭标签页时清除。

### 5.4 设置页「译文缓存」管理（`options.*`、`cache.js`）

- **由来**：缓存 key 规则变化后，旧缓存会残留一段时间；用户也没有办法强制重译某个页面。
- **实现**：新增「译文缓存」区块，显示缓存条数和扩展存储占用（`getBytesInUse`），提供「清除全部译文缓存」按钮（需二次确认）。`cache.js` 导出 `PREFIX`，设置页使用同一前缀 `olc_`。

---

## 6. 接口与内部约定变化（供后续开发参考）

| 位置 | 变化 |
|---|---|
| 消息 `SET_ENABLED`（background → 内容脚本） | 新增 `keepTranslations: boolean` |
| 消息 `GET_PAGE_STATUS` 响应 | 新增 `translated: number`；`pending` 包含退避中的段落 |
| 消息 `TRANSLATE_REQUEST / GET_MODELS / PING_OLLAMA` | 新增可选 `overrides`，仅扩展页面发出时生效 |
| 翻译错误码 | 新增 `ABORTED`（主动取消）；`TIMEOUT` 文案改为 60s |
| 缓存 key | `olc_<url>_<text>_<model>` → `olc_<url>_<text>_<model+targetLang+systemPrompt>`（均为哈希） |
| `data-ol-skip` 取值 | `'1'` → `'region'` / `'sameLang'`；文本过短不再打标记 |
| `readability.collectBlocks` | `(root, targetLang)` → `(scope, targetLang, stats?, root?)` |
| `observer` 导出 | 新增 `setTargetLang` |
| `inject` 导出 | 新增 `clearFailed / removeMarkers / restyle` |
| `background.setTabEnabled` | 新增第三个参数 `{ keepTranslations }` |
| 新增常量 | `REQUEST_TIMEOUT_MS`、`MODEL_KEEP_ALIVE`（background）；`RETRY_BASE_DELAY`、`STATUS_THROTTLE`（queue）；`EVICT_EVERY`、`TOUCH_INTERVAL`（cache）；`MUTATION_DEBOUNCE`、`MAX_INCREMENTAL`、`FULL_RESCAN_INTERVAL`（observer） |

---

## 7. 文件改动清单

| 文件 | 涉及条目 |
|---|---|
| `background.js` | 3.1、3.5、4.5、4.6、5.3、6 |
| `content/main.js` | 1.3、3.1、3.7、3.8、5.1、5.2 |
| `content/observer.js` | 1.3、2.2、3.7、3.13、4.1、5.1 |
| `content/readability.js` | 1.3、2.2、3.12、4.1 |
| `content/queue.js` | 3.1、3.2、3.3、3.7、3.8、3.10、3.11、4.2、4.4、4.6 |
| `content/cache.js` | 3.3、3.9、4.3、5.4 |
| `content/inject.js` | 3.1、3.6、4.7、5.1 |
| `content/placeholder.js` | 3.10 |
| `popup/popup.js / .html / .css` | 3.6、5.2 |
| `options/options.js / .html` | 3.4、3.5、4.5、5.4 |
| `manifest.json` | 版本号 1.0.0 → 1.1.0 |
| `README.md` | 功能说明、常见问题（红色「!」、0 段提示、首次超时）、更新记录 |

---

## 8. 验证记录

所有 JS 文件均通过 `node --check` 语法检查，`manifest.json` 是合法的 JSON；popup 和设置页脚本引用的元素 id 在 HTML 中全部存在。

**内容脚本端到端模拟**（jsdom，按 manifest 顺序加载 7 个脚本，模拟 chrome API；8 个场景，25 项断言，全部通过）：

| 场景 | 验证点 |
|---|---|
| 英文文章页 | 3 段全部注入；行内链接经占位符还原；写入 3 条缓存；状态 translated=3、pending=0；无 warn/error |
| 设置实时生效 | 切换为竖线样式后，已有译文 class 即时更新 |
| 增量扫描 | 动态追加的段落被翻译；先空后填的段落被翻译 |
| 缓存 | 关闭后译文全部移除；同设置重开全部命中缓存（0 次模型调用）；改目标语言后不命中旧缓存 |
| 补注入接管 | 再次加载脚本后新实例响应 PING；旧观察器已停止；新实例开启后正常翻译 |
| 中文页面 | 只输出 info，统计为「已是目标语言 1」 |
| 连续失败熔断 | 发出 fatal；保留已有 4 段译文和失败标记；含 `<img onerror>` 的错误信息只作为纯文本 title；点重试会请求重新开启整页；状态上报 3 次；无 warn |
| 开关竞态 | 开启后立即关闭，不会自己重新开启 |

**Service Worker 模拟**（vm 沙箱 + 模拟 fetch/chrome；9 项断言，全部通过）：清洗 `<think>` 后输出译文；请求带 `keep_alive=30m`；内容脚本传来的 overrides 被忽略；设置页的 overrides 生效；关闭翻译时进行中的请求返回 `ABORTED`；熔断时发送 `keepTranslations` 关闭并显示「!」；熔断期间队列上报不覆盖「!」；重新开启后恢复数字徽标。

测试脚本位于临时目录 `/tmp/oltest/`（`e2e.js`、`bg.js`），系统重启后可能被清除。

---

## 9. 已知限制与后续建议

- **未在真实 Chrome 中实测**。jsdom 不做真实布局，可见性、视口、`getComputedStyle` 相关逻辑都是用桩函数模拟的。建议重点实测：设置页切换样式、信息流页面持续滚动、中途关闭 Ollama 触发熔断。
- iframe 和 Shadow DOM 内的内容仍不支持翻译。
- 设置变更不会重译已有译文（这是有意的设计，避免大量重复请求）。
- 升级后旧缓存不再命中，首次访问会重新翻译。

## 10. 回滚方法

用备份目录覆盖工程目录中的同名文件（备份不含 `.workbuddy/`），然后在 chrome://extensions 中重新加载扩展。注意，备份已包含第 1、2 轮的修复；要回到最初版本，还需按第 1、2 节的说明手动撤回这两轮的改动。

# Ollama 沉浸式翻译（Chrome 插件）

[English](README.md) | **简体中文**

> 英文名：**Ollama Web Translator**

**一个 Chrome 插件，调用你本机 Ollama 中的大模型来翻译网页。** 无需任何云端 API Key，换什么模型、用什么提示词，都由你决定。

基于本地 Ollama 大模型的渐进式网页翻译插件。滚动到哪里，翻译到哪里：译文以双语对照形式插入原文下方，不破坏页面排版，数据完全不出本机。

## 功能特性

- **本地模型翻译**：调用本机 Ollama（`/api/chat`），无需任何云端 API Key
- **渐进式翻译**：`IntersectionObserver` 只翻译视口内 + 下方半屏的内容，正在看的段落永远优先
- **正文优先**：类 Readability 启发式识别正文；跳过导航/侧栏/页脚/代码块/碎片文本
- **格式保留**：段落级注入，行内 `<a>/<strong>/<em>/<code>` 通过占位符保留；表格在单元格内换行显示，不破坏布局
- **上下文翻译**：携带前文原文+译文与页面标题，保持术语一致、指代明确
- **提示词可定制**：设置页可直接编辑 system prompt（术语表、地区用语、文体要求），支持 `{{targetLang}}` 变量与一键恢复默认
- **译文缓存**：`URL + 原文 + 模型/目标语言/提示词` 为 key，重访/回滚秒出；设置页可查看与清除
- **动态内容**：`MutationObserver` 只增量扫描新增节点，无限滚动的信息流页面也不卡
- **设置实时生效**：保存设置后已开启翻译的页面立即切换样式、改用新模型/目标语言，无需重开
- **稳健的失败处理**：单段失败指数退避重试；连续失败自动停止（保留已有译文，徽标显示红色 `!`），关闭翻译时立即中止进行中的请求
- **多语言界面**：插件名称、弹窗、设置页和提示文字跟随浏览器语言显示（English、简体中文、繁體中文、日本語、한국어、Español、Français、Deutsch），其他语言显示英文；首次使用时目标语言也默认跟随浏览器语言
- **快捷键**：`Alt+T` 一键开关（可在 `chrome://extensions/shortcuts` 修改）
- **点击译文**：折叠/展开该段译文；失败段落可点击重试

## 安装步骤

### 1. 配置 Ollama

插件从扩展进程发起请求，请求源是 `chrome-extension://<id>`，需要让 Ollama 放行：

**macOS（launchd 方式启动的 Ollama.app）：**
```bash
launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"
```
然后退出并重新打开 Ollama.app。

**macOS/Linux（命令行启动）：**
```bash
OLLAMA_ORIGINS="chrome-extension://*" ollama serve
```

**永久生效（zsh）：**
```bash
echo 'export OLLAMA_ORIGINS="chrome-extension://*"' >> ~/.zshrc
```

**Windows：** 在"系统环境变量"中新建 `OLLAMA_ORIGINS`，值为 `chrome-extension://*`，然后重启 Ollama。

> 不设置该变量时，Ollama 会以 403 拒绝来自扩展的请求。

### 2. 安装模型

**Mac 用户优先推荐 `gemma4:e4b-mlx`**（中英互译效果好，MLX 版本在 Apple 芯片上运行更快）：

```bash
ollama pull gemma4:e4b-mlx
```

其他推荐对中英互译友好的模型（按机器内存选择，模型名以 ollama.com 为准）：

```bash
ollama pull qwen3:30b-a3b-instruct-2507   # 24GB+：MoE，每次只激活约 3B 参数，速度快、质量高、无思考输出
ollama pull qwen3:8b                      # 8～16GB：保持「允许模型思考」关闭
ollama pull qwen3:4b-instruct-2507        # 低配机器
```

其他可选：`gemma3:12b`（多语言质量好）、`qwen2.5:7b`（旧版推荐，仍可用）。
翻译专用模型（如 Hunyuan-MT-7B）质量高，但有自己的提示格式，使用前先在设置页「测试翻译」确认链接/加粗等占位符能保留。

> **关于推理模型**：qwen3、deepseek-r1 等模型默认会先输出一大段 `<think>` 推理再给答案，
> 用于翻译会让每段耗时翻数倍。插件**默认关闭思考模式**（请求带 `think: false`），
> 并会过滤掉模型仍可能残留的 `<think>` 内容。如需开启，见设置页的「允许模型思考」。

### 3. 加载插件

1. 打开 `chrome://extensions`
2. 右上角开启「开发者模式」
3. 点击「加载已解压的扩展程序」，选择本目录（`ChromeTranslaeLLM/`）

### 4. 首次配置

1. 点击工具栏插件图标 → 「设置」
2. 确认服务地址（默认 `http://localhost:11434`），点「测试连接」
3. 从下拉框选择模型，选择目标语言，保存

## 使用

- 打开任意外文网页 → 点击插件图标 → 打开「翻译本页」开关（或按 `Alt+T`）
- 页面从正文开始逐段出现译文；向下滚动会继续翻译
- 点击某段译文可隐藏/显示它
- 翻译失败的段落会出现「译失败·重试」按钮

## 常见问题

| 现象 | 排查 |
|------|------|
| popup 提示无法连接 Ollama | `ollama serve` 是否在运行？`curl http://localhost:11434/api/tags` 是否有响应？ |
| 连接成功但翻译一直失败 | 大概率是 `OLLAMA_ORIGINS` 未生效，按上文重新设置并**重启 Ollama** |
| 图标出现红色 `!`、翻译自动停止 | 连续失败触发了保护。点开 popup 看原因；修复后点页面上的「译失败·重试」或重新打开开关 |
| 开启后什么都没翻 | popup 会显示「已翻译 0 段」及原因提示；页面 F12 控制台有 `[Ollama翻译]` 跳过统计（如“已是目标语言”） |
| 首次翻译超时 | 冷启动需把模型载入内存，单段超时为 60s；插件会请求 Ollama 将模型保留 30 分钟，之后就快了 |
| 翻译很慢 | 换小模型或 MoE 模型（如 `qwen3:30b-a3b-instruct-2507`）；确认设置页「允许模型思考」为关闭；插件并发限制为 2，可设置 `OLLAMA_NUM_PARALLEL=2` 让 Ollama 真正并行处理 |
| 升级后温度仍是 0.3 | 1.2.0 起默认温度为 0.1，但已保存过的设置不会被覆盖；可在设置页手动调到 0.1 |
| 译文里混进了推理过程 | 插件已自动过滤 `<think>` 内容；若仍出现，请升级 Ollama 到 0.9+ 以支持 `think` 参数 |
| 某网站不想翻译 | 设置页把域名加入黑名单；或启用白名单模式 |
| 想固定术语译法 / 换文体 | 设置页「翻译提示词」里直接改 system prompt，改坏了点「恢复默认提示词」 |
| 译文样式和页面打架 | 设置页切换译文样式（浅色/竖线/下划线三种） |

## 目录结构

```
├── manifest.json          # MV3 清单，权限最小化
├── background.js          # Service Worker：Ollama API 调用、tab 状态、徽标
├── content/
│   ├── main.js            # 入口：装配模块、开关、黑白名单
│   ├── readability.js     # 正文识别 + 翻译单元收集/优先级
│   ├── observer.js        # IntersectionObserver + MutationObserver
│   ├── queue.js           # 翻译队列：排序、并发限流、上下文组装
│   ├── placeholder.js     # 行内标签 <-> {n}...{/n} 占位符互转
│   ├── cache.js           # 译文缓存（storage.local + LRU 清理）
│   ├── inject.js          # 译文注入、loading、失败重试标记
│   └── styles.css         # .ollama-trans-* 高特异性样式
├── popup/                 # 工具栏弹窗：开关、模型、队列数、健康检查
├── options/               # 设置页：地址/模型/语言/温度/样式/黑白名单
├── _locales/              # 8 种语言的界面文字（默认 en，另有 zh_CN、zh_TW、ja、ko、es、fr、de）
├── shared/i18n.js         # 本地化工具：data-i18n 属性、默认目标语言
└── icons/
```

## 更新记录

### 1.2.0

> 详见 [CHANGELOG.md](CHANGELOG.md)。

- 提速：入队时批量预查缓存，命中的段落立即显示，不再排在模型请求后面
- 提速：上下文由「标题 + 前 2 段、最多 1500 字」缩减为「标题 + 前 1 段、最多 600 字」
- 稳定：固定 `num_ctx=4096` 防止长段落被静默截断；按原文长度设置 `num_predict` 上限，防止失控输出
- 质量：提示词用 `<context>`/`<source>` 标签区分背景与正文；简体中文附带占位符 few-shot 示例；新增中文标点与语序规则；默认温度 0.3 → 0.1
- 缓存 key 加入提示词版本号与原文长度

### 1.1.0

> 每项改动的由来、修复方式和验证记录见 [CHANGELOG.md](CHANGELOG.md)。

- 修复：页面无可翻译内容时的诊断信息被 Chrome 当作扩展「错误」；正文容器识别偏差时自动回退整页收集
- 修复：懒加载段落因首次为空被永久跳过；切换目标语言后命中旧语言缓存
- 修复：Ollama 未启动时打开设置页保存，已选模型被清空；「测试连接/测试翻译」会悄悄改写已保存配置
- 修复：熔断自动停止时会清空页面上已有的全部译文；错误信息未转义直接拼进 HTML
- 修复：扩展重载后旧内容脚本与新脚本同时运行、旧脚本抛出 `Extension context invalidated`
- 优化：增量扫描动态内容、队列状态上报节流、缓存清理不再每次写入都全量读取存储
- 新增：设置实时生效、popup 显示已翻译段数、设置页缓存管理、关闭翻译时中止进行中的请求、模型 keep_alive

## 隐私

所有网页文本仅发送到你本机配置的 Ollama 地址，插件不含任何遥测或云端请求。

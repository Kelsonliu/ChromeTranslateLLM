# Ollama Web Translator (Chrome Extension)

**English** | [简体中文](README.zh-CN.md)

> Chinese name: **Ollama 沉浸式翻译**

**A Chrome extension that translates web pages with the LLMs running in your local Ollama.** No cloud API key needed, and you choose the model and the prompt.

A progressive web page translator powered by a local Ollama LLM. It translates what you scroll to: translations are inserted below the original text as a bilingual view, the page layout stays intact, and your data never leaves your machine.

## Features

- **Local model translation**: calls your local Ollama (`/api/chat`); no cloud API key needed
- **Progressive translation**: `IntersectionObserver` only translates the viewport plus half a screen below it, so the paragraph you are reading always comes first
- **Main content first**: Readability-style heuristics find the article body; navigation, sidebars, footers, code blocks and text fragments are skipped
- **Formatting preserved**: translations are injected per paragraph, inline `<a>/<strong>/<em>/<code>` are kept through placeholders, and tables get the translation on a new line inside each cell without breaking the layout
- **Context-aware translation**: the previous paragraph's source and translation plus the page title are sent along, keeping terms consistent and references clear
- **Customizable prompt**: edit the system prompt on the options page (glossary, regional wording, style), with a `{{targetLang}}` variable and one-click reset to default
- **Translation cache**: keyed by `URL + source text + model/target language/prompt`, so revisits and scrolling back are instant; view and clear the cache on the options page
- **Dynamic content**: `MutationObserver` only scans newly added nodes incrementally, so infinite-scroll feeds stay smooth
- **Settings apply instantly**: after you save, pages with translation turned on switch style, model and target language right away, without reopening
- **Robust failure handling**: failed paragraphs retry with exponential backoff; repeated failures stop translation automatically (existing translations are kept and the badge shows a red `!`); turning translation off aborts in-flight requests immediately
- **Multilingual interface**: the extension name, popup, settings page and messages follow your browser language (English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch) and fall back to English; on first use the target language also defaults to your browser language
- **Keyboard shortcut**: `Alt+T` toggles translation (change it at `chrome://extensions/shortcuts`)
- **Click a translation**: collapse or expand that paragraph's translation; click a failed paragraph to retry

## Installation

### 1. Configure Ollama

The extension sends requests from its own process, so the request origin is `chrome-extension://<id>`. Ollama has to allow it:

**macOS (Ollama.app started by launchd):**
```bash
launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"
```
Then quit and reopen Ollama.app.

**macOS/Linux (started from the command line):**
```bash
OLLAMA_ORIGINS="chrome-extension://*" ollama serve
```

**Make it permanent (zsh):**
```bash
echo 'export OLLAMA_ORIGINS="chrome-extension://*"' >> ~/.zshrc
```

**Windows:** create a system environment variable `OLLAMA_ORIGINS` with the value `chrome-extension://*`, then restart Ollama.

> Without this variable, Ollama rejects requests from the extension with 403.

### 2. Install a model

**On Mac, `gemma4:e4b-mlx` is the first recommendation** for Chinese/English translation (the MLX build runs faster on Apple silicon):

```bash
ollama pull gemma4:e4b-mlx
```

Other models that handle Chinese/English translation well, based on your machine's memory (check model names on ollama.com):

```bash
ollama pull qwen3:30b-a3b-instruct-2507   # 24GB+: MoE, only ~3B parameters active per token; fast, high quality, no thinking output
ollama pull qwen3:8b                      # 8–16GB: keep "Allow model thinking" turned off
ollama pull qwen3:4b-instruct-2507        # low-end machines
```

Other options: `gemma3:12b` (good multilingual quality), `qwen2.5:7b` (previous recommendation, still works).
Dedicated translation models (such as Hunyuan-MT-7B) give high quality but use their own prompt format. Before using one, run "Test translation" on the options page to confirm placeholders for links, bold text and so on are preserved.

> **About reasoning models**: qwen3, deepseek-r1 and similar models output a long `<think>` block before the answer by default,
> which makes each paragraph take several times longer. The extension **turns thinking off by default** (requests carry `think: false`)
> and filters out any `<think>` content the model still emits. To turn it on, see "Allow model thinking" on the options page.

### 3. Load the extension

1. Open `chrome://extensions`
2. Turn on "Developer mode" in the top right
3. Click "Load unpacked" and select this folder (`ChromeTranslaeLLM/`)

### 4. First-time setup

1. Click the extension icon in the toolbar → "Settings"
2. Check the server address (default `http://localhost:11434`) and click "Test connection"
3. Choose a model from the dropdown, choose the target language, and save

## Usage

- Open any foreign-language page → click the extension icon → turn on "Translate this page" (or press `Alt+T`)
- Translations appear paragraph by paragraph, starting from the main content; scrolling down continues translating
- Click a translation to hide or show it
- Paragraphs that fail show a "Failed · Retry" button

## FAQ

| Symptom | What to check |
|---------|---------------|
| Popup says it can't connect to Ollama | Is `ollama serve` running? Does `curl http://localhost:11434/api/tags` respond? |
| Connection works but translation keeps failing | Most likely `OLLAMA_ORIGINS` is not in effect. Set it again as above and **restart Ollama** |
| Icon shows a red `!` and translation stopped | Repeated failures tripped the safeguard. Open the popup to see why; after fixing it, click "Failed · Retry" on the page or toggle translation again |
| Nothing gets translated | The popup shows "0 paragraphs translated" with a hint; the page's F12 console has `[Ollama翻译]` skip statistics (for example "already in target language") |
| First translation times out | On a cold start the model must load into memory, and each paragraph times out at 60s. The extension asks Ollama to keep the model loaded for 30 minutes, so it is fast after that |
| Translation is slow | Use a smaller model or an MoE model (such as `qwen3:30b-a3b-instruct-2507`); make sure "Allow model thinking" is off; the extension limits concurrency to 2, so set `OLLAMA_NUM_PARALLEL=2` to let Ollama actually run them in parallel |
| Temperature is still 0.3 after upgrading | Since 1.2.0 the default temperature is 0.1, but saved settings are not overwritten; change it to 0.1 on the options page |
| Reasoning text shows up in translations | The extension filters `<think>` content automatically; if it still appears, upgrade Ollama to 0.9+ for `think` parameter support |
| I don't want a site translated | Add its domain to the blocklist on the options page, or use allowlist mode |
| I want fixed terminology / a different style | Edit the system prompt under "Translation prompt" on the options page; if you break it, click "Restore default prompt" |
| Translation styling clashes with the page | Switch the translation style on the options page (light background / side bar / underline) |

## Project structure

```
├── manifest.json          # MV3 manifest, minimal permissions
├── background.js          # Service worker: Ollama API calls, tab state, badge
├── content/
│   ├── main.js            # Entry: wires up modules, toggle, block/allow lists
│   ├── readability.js     # Main content detection + translation unit collection/priority
│   ├── observer.js        # IntersectionObserver + MutationObserver
│   ├── queue.js           # Translation queue: ordering, concurrency limit, context building
│   ├── placeholder.js     # Inline tags <-> {n}...{/n} placeholder conversion
│   ├── cache.js           # Translation cache (storage.local + LRU cleanup)
│   ├── inject.js          # Translation injection, loading, failure/retry markers
│   └── styles.css         # High-specificity .ollama-trans-* styles
├── popup/                 # Toolbar popup: toggle, model, queue count, health check
├── options/               # Options page: address/model/language/temperature/style/block and allow lists
├── _locales/              # UI text in 8 languages (en default, zh_CN, zh_TW, ja, ko, es, fr, de)
├── shared/i18n.js         # i18n helper: data-i18n attributes, default target language
└── icons/
```

## Changelog

### 1.2.0

> See [CHANGELOG.md](CHANGELOG.md) for details (in Chinese).

- Speed: cache is checked in bulk when paragraphs are queued; hits show immediately instead of waiting behind model requests
- Speed: context reduced from "title + previous 2 paragraphs, up to 1500 characters" to "title + previous paragraph, up to 600 characters"
- Stability: fixed `num_ctx=4096` so long paragraphs are not silently truncated; `num_predict` is capped based on source length to prevent runaway output
- Quality: the prompt separates background from source text with `<context>`/`<source>` tags; Simplified Chinese gets a placeholder few-shot example; new rules for Chinese punctuation and word order; default temperature 0.3 → 0.1
- Cache key now includes the prompt version and source length

### 1.1.0

> The origin, fix and verification of each change are in [CHANGELOG.md](CHANGELOG.md) (in Chinese).

- Fix: diagnostics for pages with nothing to translate were reported by Chrome as extension "errors"; falls back to whole-page collection when main content detection misses
- Fix: lazy-loaded paragraphs were permanently skipped because they were empty at first; switching target language hit the old language's cache
- Fix: opening and saving the options page while Ollama was down cleared the selected model; "Test connection/Test translation" silently changed saved settings
- Fix: the automatic circuit-breaker stop cleared all existing translations on the page; error messages were put into HTML without escaping
- Fix: after reloading the extension, old and new content scripts ran at the same time and the old one threw `Extension context invalidated`
- Improvement: incremental scanning of dynamic content, throttled queue status reporting, cache cleanup no longer reads all storage on every write
- New: settings apply instantly, popup shows translated paragraph count, cache management on the options page, in-flight requests aborted when translation is turned off, model keep_alive

## Privacy

All page text is sent only to the Ollama address you configure on your own machine. The extension has no telemetry and makes no cloud requests.

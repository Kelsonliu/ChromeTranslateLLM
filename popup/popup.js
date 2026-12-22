/**
 * popup.js — 工具栏弹窗
 *
 * 打开时：读取当前 tab 开关状态、模型名、队列长度，并探活 Ollama。
 * Ollama 不可达时展示排查建议。
 */

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let currentTabId = null;
  let hasError = false; // 已显示错误提示时，轮询不覆盖它

  /** 错误信息可能含 Ollama 原始响应体，拼进 innerHTML 前必须转义 */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** 从内容脚本拿页面状态；未注入（chrome:// 页等）时返回 null */
  async function getPageStatus(tabId) {
    try {
      return await chrome.tabs.sendMessage(tabId, { type: 'GET_PAGE_STATUS' });
    } catch {
      return null;
    }
  }

  /** 更新计数；开启后若一段都没找到，给出解释，免得用户以为插件坏了 */
  function renderCounts(page, enabled) {
    const pending = page ? page.pending || 0 : 0;
    const translated = page ? page.translated || 0 : 0;
    $('pending').textContent = pending + ' 段';
    $('translated').textContent = translated + ' 段';
    if (hasError) return;
    if (enabled && page && !pending && !translated) {
      showStatus('info', '本页暂未发现需要翻译的内容（可能已是目标语言）。滚动或页面加载新内容后会自动继续。');
    } else {
      hideStatus();
    }
  }

  async function getCurrentTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }

  function showStatus(kind, html) {
    hasError = kind === 'error';
    const el = $('status');
    el.className = 'status ' + kind;
    el.innerHTML = html;
  }

  function hideStatus() {
    hasError = false;
    $('status').className = 'status hidden';
  }

  async function refresh() {
    const tab = await getCurrentTab();
    if (!tab) return;
    currentTabId = tab.id;

    // 开关状态
    const state = await chrome.runtime.sendMessage({ type: 'GET_TAB_STATE', tabId: tab.id });
    $('toggle').checked = !!(state && state.enabled);

    // 设置里的模型名
    const settings = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
    $('model').textContent = settings.model || '未选择';
    $('model').title = settings.model || '';

    // 队列长度（直接问 content script，失败则问 background 的缓存值）
    let page = await getPageStatus(tab.id);
    if (!page) {
      const q = await chrome.runtime.sendMessage({ type: 'GET_QUEUE_STATUS', tabId: tab.id });
      page = { pending: q ? q.pending : 0, translated: 0 };
    }

    // 探活
    const ping = await chrome.runtime.sendMessage({ type: 'PING_OLLAMA' });
    if (ping.status === 403) {
      showStatus(
        'error',
        '<b>Ollama 拒绝了请求</b>（HTTP 403）<br>' +
          '服务已在运行，但不接受本扩展的来源。请检查：<br>' +
          '1. 在 <code>chrome://extensions</code> 重新加载本扩展<br>' +
          '2. 若服务前有反向代理，检查其访问控制'
      );
    } else if (!ping.ok) {
      showStatus(
        'error',
        '<b>无法连接 Ollama</b>（' + esc(ping.error || '未知错误') + '）<br>' +
          '请检查：<br>' +
          '1. Ollama 服务是否已启动（<code>ollama serve</code>）<br>' +
          '2. 设置页中的服务地址是否正确'
      );
    } else if (!settings.model) {
      showStatus('error', '尚未选择模型，请先到<b>设置</b>页选择一个已安装的模型。');
    } else {
      // 检查是否发生过熔断（连续失败自动停止）
      const qe = await chrome.runtime.sendMessage({ type: 'GET_QUEUE_ERROR', tabId: tab.id });
      if (qe && qe.message) {
        showStatus(
          'error',
          '<b>翻译已自动停止</b><br>' + esc(qe.message) +
            '<br>详细日志见页面控制台（F12）与扩展 Service Worker 控制台。重新打开开关可重试。'
        );
      } else {
        hideStatus();
        renderCounts(page, $('toggle').checked);
      }
    }
    if (hasError) renderCounts(page, $('toggle').checked); // 仅刷新数字
  }

  $('toggle').addEventListener('change', async (e) => {
    if (currentTabId == null) return;
    const res = await chrome.runtime.sendMessage({
      type: 'SET_TAB_STATE',
      tabId: currentTabId,
      enabled: e.target.checked,
    });
    if (e.target.checked && res && !res.ok) {
      // 开启失败（无法注入内容脚本等）：回弹开关并说明原因
      e.target.checked = false;
      showStatus('error', '<b>无法开启翻译</b><br>' + esc(res.error || '未知错误'));
      return;
    }
    // 稍等 content script 生效后刷新队列数
    setTimeout(refresh, 300);
  });

  // 显示实际绑定的快捷键（用户可能改过，或因冲突未能绑定）
  chrome.commands.getAll().then((cmds) => {
    const cmd = cmds.find((c) => c.name === 'toggle-translation');
    $('shortcut').textContent = (cmd && cmd.shortcut) || '未设置';
  });

  $('openOptions').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  refresh();
  // popup 存活期间每秒刷新队列数
  setInterval(async () => {
    if (currentTabId == null) return;
    const page = await getPageStatus(currentTabId);
    if (page) renderCounts(page, $('toggle').checked); // 未注入（chrome:// 页等）时忽略
  }, 1000);
})();
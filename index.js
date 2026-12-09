/**
 * 柏宝绘 · 工具隧道 (ST-BaiBai-ToolTunnel) v0.2.0
 * --------------------------------------------------------------------
 * Pure browser-side SillyTavern UI extension. Does NOT modify a single
 * line of ST-BaiBai-Image.
 *
 * Intercepts only ST-BaiBai-Image auto-tag / comic-plan requests sent to
 * /api/backends/chat-completions/generate, rewrites them into a dedicated
 * visual-metadata Function Calling tunnel (tools + tool_choice:"required"),
 * optionally applies middle-dot output-filter splitting + concise Chinese
 * internal reasoning + transparent fresh-entropy retries on content_filter /
 * empty output, and unwraps both non-stream JSON and SSE responses cleanly.
 */

import {
  TOOL_UNSUPPORTED_RE,
  buildTunnelRequest,
  clampRetries,
  inspectAndUnwrapResponse,
  isBaibaiImageRequest,
  isGenerateUrl,
  isPlainObject,
  mergeSettings,
  shouldRetryResult,
  shouldSkipModel,
} from './core.js';

const MODULE = 'baibai_tool_tunnel';
const VERSION = '0.2.0';
const LOG_TAG = '[柏宝绘·工具隧道]';
const FETCH_MARKER = '__stBaiBaiToolTunnelFetch_v2__';
const ROOT_ID = 'bbtt_root';
const RETRY_DELAY_MS = 350;

const stats = {
  seen: 0,
  tunneled: 0,
  succeeded: 0,
  retried: 0,
  salvaged: 0,
  fallback: 0,
  skipped: 0,
  failed: 0,
};

const logBuffer = [];
const MAX_LOGS = 150;

let runtimeActive = true;
let installedWrapper = null;
let wrappedTargetFetch = null;
let domReadyListener = null;
let appReadyListener = null;

function getCtx() {
  try {
    return globalThis.SillyTavern?.getContext?.() ?? null;
  } catch {
    return null;
  }
}

function getSettings() {
  const ctx = getCtx();
  const bag = ctx?.extensionSettings;
  if (!isPlainObject(bag)) {
    return mergeSettings(null);
  }
  const merged = mergeSettings(bag[MODULE]);
  bag[MODULE] = merged;
  return merged;
}

function saveSettings() {
  try {
    const ctx = getCtx();
    if (typeof ctx?.saveSettingsDebounced === 'function') {
      ctx.saveSettingsDebounced();
    }
  } catch (err) {
    console.warn(LOG_TAG, '保存设置失败', err);
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pushLog(level, message) {
  const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  logBuffer.push({ t, level, message });
  if (logBuffer.length > MAX_LOGS) logBuffer.shift();
  const fn = level === 'bad' ? console.warn : console.log;
  fn(LOG_TAG, message);
  renderLog();
  renderStats();
}

function renderStats() {
  if (typeof document === 'undefined') return;
  const el = document.querySelector('#bbtt_stats');
  if (!el) return;
  el.textContent =
    `命中 ${stats.seen} · 成功 ${stats.succeeded} · 重试抢救 ${stats.salvaged}/${stats.retried} · 回退 ${stats.fallback} · 跳过 ${stats.skipped} · 失败 ${stats.failed}`;
}

function renderLog() {
  if (typeof document === 'undefined') return;
  const cfg = getSettings();
  const box = document.querySelector('#bbtt_log');
  if (!box) return;
  if (!cfg.debug) {
    box.innerHTML = '<div class="bbtt-hint">调试日志已关闭</div>';
    return;
  }
  box.innerHTML = logBuffer
    .slice(-60)
    .map((entry) => {
      const cls =
        entry.level === 'ok'
          ? 'bbtt-ok'
          : entry.level === 'warn'
            ? 'bbtt-warn'
            : entry.level === 'bad'
              ? 'bbtt-bad'
              : '';
      return `<div><span class="bbtt-t">${escapeHtml(entry.t)}</span> <span class="${cls}">${escapeHtml(entry.message)}</span></div>`;
    })
    .join('');
  box.scrollTop = box.scrollHeight;
}

function sleepAbortable(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/* ---------------- Fetch Tunnel Interceptor ---------------- */

function readBodyText(input, init) {
  if (typeof init?.body === 'string') return init.body;
  return null;
}

async function handleFetch(originalFetch, input, init) {
  if (!runtimeActive) {
    return originalFetch.call(globalThis, input, init);
  }

  const cfg = getSettings();
  if (!cfg.enabled || !isGenerateUrl(input)) {
    return originalFetch.call(globalThis, input, init);
  }

  const rawBody = readBodyText(input, init);
  if (!rawBody) {
    return originalFetch.call(globalThis, input, init);
  }

  let parsedBody;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return originalFetch.call(globalThis, input, init);
  }

  if (!isBaibaiImageRequest(parsedBody)) {
    return originalFetch.call(globalThis, input, init);
  }

  stats.seen += 1;
  const modelName = String(parsedBody.model || '');

  if (shouldSkipModel(modelName, cfg.excludeModels)) {
    stats.skipped += 1;
    pushLog('warn', `命中跳过规则，直通模型: ${modelName || '(未知)'}`);
    return originalFetch.call(globalThis, input, init);
  }

  const maxAttempts = 1 + clampRetries(cfg.maxRetries, 2);
  let lastResponse = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (init?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    if (attempt > 1) {
      stats.retried += 1;
      await sleepAbortable(RETRY_DELAY_MS, init?.signal);
    }

    const tunneled = buildTunnelRequest(parsedBody, cfg);
    const tunneledInit = {
      ...(init || {}),
      body: tunneled.bodyStr,
    };

    stats.tunneled += 1;
    pushLog(
      'info',
      `[${attempt}/${maxAttempts}] 封装隧道 (${tunneled.schemaMode}/${tunneled.planKind}, 拆词=${cfg.middleDotBypass ? '开' : '关'}, 中文思考=${cfg.conciseChineseReasoning ? '开' : '关'}) -> tool=${tunneled.toolName} model=${modelName || '(主API)'} stream=${Boolean(parsedBody.stream)}`,
    );

    let response;
    try {
      response = await originalFetch.call(globalThis, input, tunneledInit);
    } catch (err) {
      stats.failed += 1;
      pushLog('bad', `隧道请求网络失败: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }

    // Fallback when upstream explicitly rejects tools / function calling
    if (!response.ok) {
      let errText = '';
      try {
        errText = await response.clone().text();
      } catch {
        errText = '';
      }
      if (cfg.fallbackOnUnsupported && TOOL_UNSUPPORTED_RE.test(errText)) {
        stats.fallback += 1;
        pushLog('warn', `模型 ${modelName || '(未知)'} 不支持工具(HTTP ${response.status})，自动回退原始请求`);
        return originalFetch.call(globalThis, input, init);
      }
      stats.failed += 1;
      pushLog('bad', `上游返回 HTTP ${response.status}: ${errText.slice(0, 140)}`);
      return response;
    }

    // Check HTTP 200 JSON { error: "tools not supported" } proxy quirk
    const contentType = response.headers?.get?.('content-type') || '';
    if (!contentType.toLowerCase().includes('text/event-stream')) {
      try {
        const preview = await response.clone().text();
        if (
          cfg.fallbackOnUnsupported &&
          preview.trimStart().startsWith('{') &&
          preview.includes('"error"') &&
          TOOL_UNSUPPORTED_RE.test(preview)
        ) {
          stats.fallback += 1;
          pushLog('warn', `模型 ${modelName || '(未知)'} 返回工具不支持错误，自动回退原始请求`);
          return originalFetch.call(globalThis, input, init);
        }
      } catch {
        // Continue to normal inspection
      }
    }

    const outcome = await inspectAndUnwrapResponse(
      response,
      tunneled.toolName,
      tunneled.schemaMode,
      cfg.middleDotBypass,
    );
    lastResponse = outcome.response;

    if (outcome.extracted && outcome.extracted.trim() && !shouldRetryResult(outcome)) {
      stats.succeeded += 1;
      if (attempt > 1) stats.salvaged += 1;
      const hasThink = /<think(?:ing)?\b/i.test(outcome.extracted);
      pushLog(
        'ok',
        `[${attempt}/${maxAttempts}] 解包成功 (${outcome.extracted.length} 字符, 思维链=${hasThink ? '有' : '无'}, JSON=${outcome.hasValidPlan ? '有效' : '待校'}, tool=${tunneled.toolName})`,
      );
      return outcome.response;
    }

    const reasonText = outcome.finishReasons.length ? outcome.finishReasons.join(',') : 'empty';
    if (attempt < maxAttempts && shouldRetryResult(outcome)) {
      pushLog(
        'warn',
        `[${attempt}/${maxAttempts}] 命中截断/空回 (finish=${reasonText}, 有效JSON=${outcome.hasValidPlan ? '是' : '否'})，准备换熵重试...`,
      );
      continue;
    }

    stats.failed += 1;
    pushLog(
      'bad',
      `[${attempt}/${maxAttempts}] 隧道未拿到完整生图结果 (finish=${reasonText}, 字符=${outcome.extracted.length})，返回原始诊断给柏宝绘`,
    );
    return outcome.response;
  }

  return lastResponse;
}

function installFetchWrapper() {
  if (typeof globalThis.fetch !== 'function') return;
  if (globalThis.fetch[FETCH_MARKER]) {
    runtimeActive = true;
    return;
  }
  const baseFetch = globalThis.fetch;
  const wrapped = function stBaiBaiToolTunnelFetch(input, init) {
    return handleFetch(baseFetch, input, init);
  };
  wrapped[FETCH_MARKER] = true;
  installedWrapper = wrapped;
  wrappedTargetFetch = baseFetch;
  runtimeActive = true;
  globalThis.fetch = wrapped;
}

function uninstallFetchWrapper() {
  runtimeActive = false;
  if (installedWrapper && globalThis.fetch === installedWrapper && wrappedTargetFetch) {
    globalThis.fetch = wrappedTargetFetch;
  }
  installedWrapper = null;
  wrappedTargetFetch = null;
}

/* ---------------- Settings Drawer UI ---------------- */

function buildSettingsMarkup(cfg) {
  return `
<div id="${ROOT_ID}" class="inline-drawer">
  <div class="inline-drawer-toggle inline-drawer-header">
    <b>柏宝绘 · 工具隧道 <small>v${VERSION}</small></b>
    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
  </div>
  <div class="inline-drawer-content">
    <div class="bbtt-card">
      <div class="bbtt-row">
        <label class="bbtt-check">
          <input id="bbtt_enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''} />
          <span>启用柏宝绘工具隧道（不改柏宝绘源码）</span>
        </label>
      </div>

      <div class="bbtt-field">
        <span class="bbtt-field-label">工具参数结构</span>
        <select id="bbtt_schema_mode" class="text_pole bbtt-select">
          <option value="dual" ${cfg.schemaMode === 'dual' ? 'selected' : ''}>双字段 thinking + payload（推荐，稳出思维链）</option>
          <option value="single" ${cfg.schemaMode === 'single' ? 'selected' : ''}>单字段 content（镜像纯字符串结构）</option>
        </select>
      </div>

      <div class="bbtt-row">
        <label class="bbtt-check">
          <input id="bbtt_middle_dot" type="checkbox" ${cfg.middleDotBypass ? 'checked' : ''} />
          <span>输出侧中点拆词脱敏与本地无损还原（防 content_filter 截断）</span>
        </label>
      </div>

      <div class="bbtt-row">
        <label class="bbtt-check">
          <input id="bbtt_cn_reasoning" type="checkbox" ${cfg.conciseChineseReasoning ? 'checked' : ''} />
          <span>简洁中文内部思考导流（压低英文露骨词思考密度）</span>
        </label>
      </div>

      <div class="bbtt-row">
        <label class="bbtt-check">
          <input id="bbtt_entropy" type="checkbox" ${cfg.entropy ? 'checked' : ''} />
          <span>启用动态会话头与 256 组随机熵（每轮刷新）</span>
        </label>
      </div>

      <div class="bbtt-field">
        <span class="bbtt-field-label">命中 content_filter / 空回时隧道内自动换熵重试次数</span>
        <select id="bbtt_max_retries" class="text_pole bbtt-select">
          <option value="0" ${cfg.maxRetries === 0 ? 'selected' : ''}>0 次（不重试，直接交回柏宝绘）</option>
          <option value="1" ${cfg.maxRetries === 1 ? 'selected' : ''}>1 次（最多共发 2 次）</option>
          <option value="2" ${cfg.maxRetries === 2 ? 'selected' : ''}>2 次（推荐，最多共发 3 次）</option>
          <option value="3" ${cfg.maxRetries === 3 ? 'selected' : ''}>3 次（最多共发 4 次）</option>
        </select>
      </div>

      <div class="bbtt-row">
        <label class="bbtt-check">
          <input id="bbtt_fallback" type="checkbox" ${cfg.fallbackOnUnsupported ? 'checked' : ''} />
          <span>上游不支持工具时自动回退原请求</span>
        </label>
      </div>

      <div class="bbtt-field">
        <span class="bbtt-field-label">自动跳过模型关键词（逗号分隔）</span>
        <input id="bbtt_exclude_models" type="text" class="text_pole bbtt-input" value="${escapeHtml(cfg.excludeModels)}" />
      </div>

      <div class="bbtt-hint">
        仅拦截柏宝绘生图/漫画计划请求，不影响主聊天、柏宝书与渠道连通性测试。中点拆词仅无损移除夹在两个英文字母之间的 <code>·</code>，绝不改动中文、JSON 或 Danbooru 语法。
      </div>

      <div id="bbtt_stats" class="bbtt-stats"></div>

      <div class="bbtt-log-head">
        <label class="bbtt-check">
          <input id="bbtt_debug" type="checkbox" ${cfg.debug ? 'checked' : ''} />
          <span>显示调试日志</span>
        </label>
        <button id="bbtt_clear_log" type="button" class="menu_button menu_button_icon">清空日志</button>
      </div>
      <div id="bbtt_log" class="bbtt-log"></div>
    </div>
  </div>
</div>`;
}

function syncUiFromSettings() {
  if (typeof document === 'undefined') return;
  const root = document.getElementById(ROOT_ID);
  if (!root) return;
  const cfg = getSettings();
  const byId = (id) => root.querySelector(`#${id}`);
  const enabledEl = byId('bbtt_enabled');
  if (enabledEl) enabledEl.checked = Boolean(cfg.enabled);
  const schemaEl = byId('bbtt_schema_mode');
  if (schemaEl) schemaEl.value = cfg.schemaMode;
  const dotEl = byId('bbtt_middle_dot');
  if (dotEl) dotEl.checked = Boolean(cfg.middleDotBypass);
  const cnEl = byId('bbtt_cn_reasoning');
  if (cnEl) cnEl.checked = Boolean(cfg.conciseChineseReasoning);
  const entropyEl = byId('bbtt_entropy');
  if (entropyEl) entropyEl.checked = Boolean(cfg.entropy);
  const retryEl = byId('bbtt_max_retries');
  if (retryEl) retryEl.value = String(cfg.maxRetries);
  const fallbackEl = byId('bbtt_fallback');
  if (fallbackEl) fallbackEl.checked = Boolean(cfg.fallbackOnUnsupported);
  const excludeEl = byId('bbtt_exclude_models');
  if (excludeEl) excludeEl.value = cfg.excludeModels;
  const debugEl = byId('bbtt_debug');
  if (debugEl) debugEl.checked = Boolean(cfg.debug);
  renderStats();
  renderLog();
}

function mountSettingsUi() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(ROOT_ID)) {
    syncUiFromSettings();
    return;
  }
  const host =
    document.getElementById('extensions_settings2') ||
    document.getElementById('extensions_settings');
  if (!host) return;

  const cfg = getSettings();
  const wrapper = document.createElement('div');
  wrapper.innerHTML = buildSettingsMarkup(cfg).trim();
  const root = wrapper.firstElementChild;
  if (!root) return;
  host.appendChild(root);

  const byId = (id) => root.querySelector(`#${id}`);
  byId('bbtt_enabled')?.addEventListener('change', (ev) => {
    const s = getSettings();
    s.enabled = Boolean(ev.target.checked);
    saveSettings();
    pushLog('info', s.enabled ? '工具隧道已开启' : '工具隧道已暂停（直通柏宝绘原请求）');
  });
  byId('bbtt_schema_mode')?.addEventListener('change', (ev) => {
    const s = getSettings();
    s.schemaMode = ev.target.value === 'single' ? 'single' : 'dual';
    saveSettings();
    pushLog('info', `参数结构已切换为: ${s.schemaMode}`);
  });
  byId('bbtt_middle_dot')?.addEventListener('change', (ev) => {
    const s = getSettings();
    s.middleDotBypass = Boolean(ev.target.checked);
    saveSettings();
    pushLog('info', `输出侧中点拆词脱敏: ${s.middleDotBypass ? '已开启' : '已关闭'}`);
  });
  byId('bbtt_cn_reasoning')?.addEventListener('change', (ev) => {
    const s = getSettings();
    s.conciseChineseReasoning = Boolean(ev.target.checked);
    saveSettings();
    pushLog('info', `简洁中文思考导流: ${s.conciseChineseReasoning ? '已开启' : '已关闭'}`);
  });
  byId('bbtt_entropy')?.addEventListener('change', (ev) => {
    const s = getSettings();
    s.entropy = Boolean(ev.target.checked);
    saveSettings();
  });
  byId('bbtt_max_retries')?.addEventListener('change', (ev) => {
    const s = getSettings();
    s.maxRetries = clampRetries(ev.target.value, 2);
    saveSettings();
    pushLog('info', `截断/空回自动重试次数设为: ${s.maxRetries}`);
  });
  byId('bbtt_fallback')?.addEventListener('change', (ev) => {
    const s = getSettings();
    s.fallbackOnUnsupported = Boolean(ev.target.checked);
    saveSettings();
  });
  byId('bbtt_exclude_models')?.addEventListener('input', (ev) => {
    const s = getSettings();
    s.excludeModels = String(ev.target.value || '');
    saveSettings();
  });
  byId('bbtt_debug')?.addEventListener('change', (ev) => {
    const s = getSettings();
    s.debug = Boolean(ev.target.checked);
    saveSettings();
    renderLog();
  });
  byId('bbtt_clear_log')?.addEventListener('click', () => {
    logBuffer.length = 0;
    renderLog();
  });

  renderStats();
  renderLog();
}

function unmountSettingsUi() {
  if (typeof document === 'undefined') return;
  document.getElementById(ROOT_ID)?.remove();
}

/* ---------------- Lifecycle Hooks & Init ---------------- */

export function onEnable() {
  installFetchWrapper();
  mountSettingsUi();
  pushLog('ok', `已启用 v${VERSION}`);
}

export function onDisable() {
  uninstallFetchWrapper();
  unmountSettingsUi();
  console.log(LOG_TAG, `已停用 v${VERSION}`);
}

export function onClean() {
  uninstallFetchWrapper();
  unmountSettingsUi();
  if (domReadyListener && typeof document !== 'undefined') {
    document.removeEventListener('DOMContentLoaded', domReadyListener);
    domReadyListener = null;
  }
  const ctx = getCtx();
  if (appReadyListener && ctx?.eventSource && ctx?.eventTypes?.APP_READY) {
    ctx.eventSource.removeListener?.(ctx.eventTypes.APP_READY, appReadyListener);
    appReadyListener = null;
  }
  if (typeof globalThis !== 'undefined' && globalThis.__ST_BAIBAI_TOOL_TUNNEL__) {
    delete globalThis.__ST_BAIBAI_TOOL_TUNNEL__;
  }
}

function bootstrap() {
  installFetchWrapper();

  if (typeof globalThis !== 'undefined') {
    globalThis.__ST_BAIBAI_TOOL_TUNNEL__ = {
      version: VERSION,
      stats,
      dump: () => logBuffer.map((e) => `[${e.t}] (${e.level}) ${e.message}`),
      enable: onEnable,
      disable: onDisable,
      clean: onClean,
    };
  }

  const ctx = getCtx();
  if (ctx?.eventSource && ctx?.eventTypes?.APP_READY) {
    appReadyListener = () => {
      getSettings();
      mountSettingsUi();
      pushLog('ok', `已就绪 v${VERSION}`);
    };
    ctx.eventSource.on(ctx.eventTypes.APP_READY, appReadyListener);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      domReadyListener = () => {
        mountSettingsUi();
      };
      document.addEventListener('DOMContentLoaded', domReadyListener, { once: true });
    } else {
      mountSettingsUi();
      pushLog('ok', `已就绪 v${VERSION}`);
    }
  }
}

bootstrap();

'use strict';

const islandEl = document.getElementById('island');
const compactBarEl = document.getElementById('compact-bar');
const cardsEl = document.getElementById('cards');
const footerUpdatedEl = document.getElementById('footer-updated');
const alertPillEl = document.getElementById('alert-pill');

const btnModePct = document.getElementById('btn-mode-pct');
const btnRefresh = document.getElementById('btn-refresh');
const btnAutohide = document.getElementById('btn-autohide');
const btnPin = document.getElementById('btn-pin');
const btnSettings = document.getElementById('btn-settings');

const settingsDrawer = document.getElementById('settings-drawer');
const segInterval = document.getElementById('seg-interval');
const swAutohide = document.getElementById('sw-autohide');
const swGameDnd = document.getElementById('sw-gamednd');
const swAutostart = document.getElementById('sw-autostart');
const pluginListEl = document.getElementById('plugin-list');
const pluginErrorsEl = document.getElementById('plugin-errors');
const btnOpenPlugins = document.getElementById('btn-open-plugins');
const btnReloadPlugins = document.getElementById('btn-reload-plugins');
const btnCopyStatusLine = document.getElementById('btn-copy-statusline');

let state = {
  mode: 'hidden',
  providers: [],
  pluginErrors: [],
  config: {
    autoHide: true,
    pinned: false,
    gameAutoDnd: true,
    manualDnd: false,
    refreshIntervalSec: 180,
    autoStart: false,
    displayPercentMode: 'used',
  },
  updatedAt: null,
};

let settingsOpen = false;
let alertTimer = null;

function toneForUsed(usedPercent) {
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) return 'muted';
  if (usedPercent >= 85) return 'danger';
  if (usedPercent >= 60) return 'warn';
  return 'ok';
}

function maxUsedOfProvider(p) {
  const wins = p?.snapshot?.ok ? p.snapshot.windows : null;
  if (!Array.isArray(wins) || wins.length === 0) return null;
  let max = -1;
  for (const w of wins) {
    if (typeof w.usedPercent === 'number' && w.usedPercent > max) max = w.usedPercent;
  }
  return max >= 0 ? max : null;
}

function overallTone() {
  let max = -1;
  for (const p of state.providers) {
    if (!p.enabled) continue;
    const m = maxUsedOfProvider(p);
    if (m !== null && m > max) max = m;
  }
  if (max < 0) return 'idle';
  return toneForUsed(max);
}

function formatCountdown(isoString) {
  if (!isoString) return '';
  const target = new Date(isoString).getTime();
  if (!Number.isFinite(target)) return '';
  const diffSec = Math.floor((target - Date.now()) / 1000);
  if (diffSec <= 0) return '即将重置';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return `${days}天${hours}时后重置`;
  if (hours > 0) return `${hours}时${mins}分后重置`;
  return `${Math.max(1, mins)}分后重置`;
}

function formatRelative(isoString) {
  if (!isoString) return '等待同步…';
  const ts = new Date(isoString).getTime();
  if (!Number.isFinite(ts)) return '等待同步…';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 15) return '刚刚更新';
  if (diffSec < 60) return `${diffSec} 秒前更新`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前更新`;
  const hours = Math.floor(mins / 60);
  return `${hours} 小时前更新`;
}

function formatPercent(usedPercent) {
  const mode = state.config.displayPercentMode || 'used';
  const val = mode === 'remaining' ? Math.max(0, 100 - usedPercent) : usedPercent;
  const rounded = Math.round(val);
  return mode === 'remaining' ? `剩 ${rounded}%` : `已用 ${rounded}%`;
}

function formatCompactPercent(usedPercent) {
  const mode = state.config.displayPercentMode || 'used';
  const val = mode === 'remaining' ? Math.max(0, 100 - usedPercent) : usedPercent;
  return `${Math.round(val)}%`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function reportIslandRect() {
  const r = islandEl.getBoundingClientRect();
  window.islandAPI.reportRect({
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.round(r.width),
    height: Math.round(r.height),
  });
}

function renderCompact() {
  const enabled = state.providers.filter((p) => p.enabled);
  if (enabled.length === 0) {
    compactBarEl.innerHTML = `<span class="compact-chip"><span class="compact-name">未启用插件</span></span>`;
    return;
  }

  const parts = [];
  enabled.forEach((p, idx) => {
    if (idx > 0) parts.push('<span class="compact-sep"></span>');
    const maxUsed = maxUsedOfProvider(p);
    const tone = maxUsed === null ? 'muted' : toneForUsed(maxUsed);
    const dotColor = p.accent || '#38bdf8';
    const text = maxUsed === null
      ? (p.loading ? '…' : '--')
      : formatCompactPercent(maxUsed);
    parts.push(`
      <span class="compact-chip">
        <span class="dot" style="background:${escapeHtml(dotColor)}"></span>
        <span class="compact-name">${escapeHtml(p.shortName || p.name)}</span>
        <span class="compact-val tone-${tone}">${escapeHtml(text)}</span>
      </span>
    `);
  });
  compactBarEl.innerHTML = parts.join('');
}

function renderCard(p) {
  const snap = p.snapshot;
  const tags = [];
  if (snap?.plan) tags.push(`<span class="tag">${escapeHtml(snap.plan)}</span>`);
  if (typeof snap?.credits === 'number') {
    tags.push(`<span class="tag credits">$${snap.credits.toFixed(2)}</span>`);
  }
  if (snap?.stale) tags.push(`<span class="tag stale">缓存</span>`);

  let bodyHtml = '';
  if (!snap && p.loading) {
    bodyHtml = `<div class="callout-hint">正在拉取用量数据…</div>`;
  } else if (snap && snap.ok && Array.isArray(snap.windows) && snap.windows.length > 0) {
    const rows = snap.windows.map((w) => {
      const tone = toneForUsed(w.usedPercent);
      const resetText = formatCountdown(w.resetsAt) || w.resetDescription || '';
      const barWidth = Math.max(2, Math.min(100, w.usedPercent));
      return `
        <div class="win-row">
          <div class="win-meta">
            <span class="win-label">${escapeHtml(w.title)}</span>
            <span class="win-right">
              ${resetText ? `<span class="win-reset">${escapeHtml(resetText)}</span>` : ''}
              <span class="win-pct tone-${tone}">${escapeHtml(formatPercent(w.usedPercent))}</span>
            </span>
          </div>
          <div class="bar-track">
            <div class="bar-fill tone-${tone}" style="width:${barWidth}%"></div>
          </div>
        </div>
      `;
    });
    const staleNote = snap.stale && snap.staleReason
      ? `<div class="stale-note">上次刷新失败（${escapeHtml(snap.staleReason)}），显示缓存数据</div>`
      : '';
    bodyHtml = `<div class="windows">${rows.join('')}</div>${staleNote}`;
  } else {
    const errTitle = snap?.error || '暂无可用额度数据';
    const errHint = snap?.hint || '点击重试以重新拉取';
    const btns = [];
    if (snap?.action?.type === 'setup-gemini') {
      btns.push(`<button class="pill-btn primary" data-action="setup-gemini">${escapeHtml(snap.action.label || '配置 Gemini')}</button>`);
    }
    if (snap?.copyCommand) {
      btns.push(`<button class="pill-btn primary" data-action="copy" data-text="${escapeHtml(snap.copyCommand)}">复制命令</button>`);
    }
    if (snap?.docsUrl) {
      btns.push(`<button class="pill-btn" data-action="open" data-url="${escapeHtml(snap.docsUrl)}">${snap.id === 'gemini' ? '浏览器查看' : '官方文档'}</button>`);
    }
    btns.push(`<button class="pill-btn" data-action="retry" data-id="${escapeHtml(p.id)}">重试</button>`);
    bodyHtml = `
      <div class="callout">
        <div class="callout-title">${escapeHtml(errTitle)}</div>
        <div class="callout-hint">${escapeHtml(errHint)}</div>
        <div class="callout-actions">${btns.join('')}</div>
      </div>
    `;
  }

  return `
    <article class="card" data-provider="${escapeHtml(p.id)}">
      <div class="card-head">
        <div class="card-title-group">
          <span class="provider-badge" style="background:${escapeHtml(p.accent || '#6366f1')}">${escapeHtml(p.shortName || p.name.slice(0, 3))}</span>
          <span class="provider-name">${escapeHtml(p.name)}</span>
          ${tags.join('')}
        </div>
        <button class="mini-refresh ${p.loading ? 'spinning' : ''}" data-action="retry" data-id="${escapeHtml(p.id)}" title="刷新 ${escapeHtml(p.name)}">
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7" />
            <path d="M13.5 2.8v2.6h-2.6" />
          </svg>
        </button>
      </div>
      ${bodyHtml}
    </article>
  `;
}

function renderSettings() {
  settingsDrawer.classList.toggle('hidden', !settingsOpen);
  btnSettings.classList.toggle('active', settingsOpen);

  const sec = Number(state.config.refreshIntervalSec) || 180;
  segInterval.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.sec) === sec);
  });

  const autoHide = Boolean(state.config.autoHide);
  swAutohide.classList.toggle('on', autoHide);
  swAutohide.textContent = autoHide ? '开启' : '常驻';

  const gameAutoDnd = state.config.gameAutoDnd !== false;
  swGameDnd.classList.toggle('on', gameAutoDnd);
  swGameDnd.textContent = gameAutoDnd ? '开启' : '关闭';

  const autoStart = Boolean(state.config.autoStart);
  swAutostart.classList.toggle('on', autoStart);
  swAutostart.textContent = autoStart ? '开启' : '关闭';

  pluginListEl.innerHTML = state.providers
    .map((p) => `
      <button class="plugin-toggle ${p.enabled ? 'on' : ''}" data-action="toggle-plugin" data-id="${escapeHtml(p.id)}">
        <span class="dot" style="background:${escapeHtml(p.accent || '#6366f1')}"></span>
        <span>${escapeHtml(p.name)}</span>
      </button>
    `)
    .join('');

  if (Array.isArray(state.pluginErrors) && state.pluginErrors.length > 0) {
    pluginErrorsEl.classList.remove('hidden');
    pluginErrorsEl.textContent = `插件加载失败：${state.pluginErrors.map((e) => `${e.file} (${e.message})`).join('；')}`;
  } else {
    pluginErrorsEl.classList.add('hidden');
  }
}

function renderAll() {
  const anyLoading = state.providers.some((p) => p.enabled && p.loading);
  const tone = overallTone();

  islandEl.className = `state-${state.mode} tone-${tone}${anyLoading ? ' is-loading' : ''}`;
  btnRefresh.classList.toggle('spinning', anyLoading);
  btnAutohide.classList.toggle('active', Boolean(state.config.autoHide));
  btnPin.classList.toggle('active', Boolean(state.config.pinned));
  btnModePct.textContent = state.config.displayPercentMode === 'remaining' ? '剩' : '用';
  btnModePct.title = state.config.displayPercentMode === 'remaining' ? '当前显示剩余比例，点击切换已用' : '当前显示已用比例，点击切换剩余';

  renderCompact();

  const enabled = state.providers.filter((p) => p.enabled);
  if (enabled.length === 0) {
    cardsEl.innerHTML = `<div class="card"><div class="callout-hint">暂无启用的客户端插件，请点击右上角设置开启。</div></div>`;
  } else {
    cardsEl.innerHTML = enabled.map(renderCard).join('');
  }

  renderSettings();

  const latest = enabled
    .map((p) => p.snapshot?.updatedAt)
    .filter(Boolean)
    .sort()
    .pop();
  footerUpdatedEl.textContent = formatRelative(latest || state.updatedAt);

  requestAnimationFrame(reportIslandRect);
}

// Button handlers
compactBarEl.addEventListener('click', () => window.islandAPI.requestState('expanded'));
btnRefresh.addEventListener('click', () => window.islandAPI.refreshAll());

btnModePct.addEventListener('click', () => {
  const next = state.config.displayPercentMode === 'remaining' ? 'used' : 'remaining';
  window.islandAPI.updateConfig({ displayPercentMode: next });
});

btnAutohide.addEventListener('click', () => {
  window.islandAPI.updateConfig({ autoHide: !state.config.autoHide });
});

btnPin.addEventListener('click', () => {
  window.islandAPI.updateConfig({ pinned: !state.config.pinned });
});

btnSettings.addEventListener('click', () => {
  settingsOpen = !settingsOpen;
  renderSettings();
  requestAnimationFrame(reportIslandRect);
});

segInterval.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn) return;
  window.islandAPI.updateConfig({ refreshIntervalSec: Number(btn.dataset.sec) });
});

swAutohide.addEventListener('click', () => {
  window.islandAPI.updateConfig({ autoHide: !state.config.autoHide });
});

swGameDnd.addEventListener('click', () => {
  window.islandAPI.updateConfig({ gameAutoDnd: !(state.config.gameAutoDnd !== false) });
});

swAutostart.addEventListener('click', () => {
  window.islandAPI.updateConfig({ autoStart: !state.config.autoStart });
});

btnOpenPlugins.addEventListener('click', () => window.islandAPI.openPluginsDir());

btnReloadPlugins.addEventListener('click', async () => {
  btnReloadPlugins.textContent = '重载中…';
  await window.islandAPI.reloadPlugins();
  btnReloadPlugins.textContent = '已重载 ✓';
  setTimeout(() => { btnReloadPlugins.textContent = '重载'; }, 1400);
});

btnCopyStatusLine.addEventListener('click', async () => {
  await window.islandAPI.copyStatusLineSnippet();
  btnCopyStatusLine.textContent = '已复制 ✓';
  setTimeout(() => { btnCopyStatusLine.textContent = 'statusLine 配置'; }, 1600);
});

pluginListEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="toggle-plugin"]');
  if (!btn) return;
  const id = btn.dataset.id;
  const target = state.providers.find((p) => p.id === id);
  if (!target) return;
  const nextMap = { ...(state.config.enabledProviders || {}), [id]: !target.enabled };
  window.islandAPI.updateConfig({ enabledProviders: nextMap });
});

cardsEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'retry') {
    window.islandAPI.refreshProvider(btn.dataset.id);
  } else if (action === 'setup-gemini') {
    window.islandAPI.openGeminiSetup();
  } else if (action === 'copy') {
    await window.islandAPI.copyText(btn.dataset.text || '');
    const orig = btn.textContent;
    btn.textContent = '已复制 ✓';
    setTimeout(() => { btn.textContent = orig; }, 1600);
  } else if (action === 'open') {
    window.islandAPI.openExternal(btn.dataset.url || '');
  }
});

// Observe size changes so main process hit-box stays pixel-accurate
const ro = new ResizeObserver(() => reportIslandRect());
ro.observe(islandEl);
islandEl.addEventListener('transitionend', reportIslandRect);

// Live countdown / relative-time refresh every 15s while expanded
setInterval(() => {
  if (state.mode === 'expanded') renderAll();
}, 15_000);

// IPC subscriptions
window.islandAPI.onUsageUpdate((payload) => {
  state.providers = payload.providers || [];
  state.pluginErrors = payload.pluginErrors || [];
  state.config = { ...state.config, ...(payload.config || {}) };
  state.updatedAt = payload.updatedAt || state.updatedAt;
  renderAll();
});

window.islandAPI.onModeChange(({ mode }) => {
  state.mode = mode;
  if (mode !== 'expanded') settingsOpen = false;
  renderAll();
});

window.islandAPI.onAlert((alert) => {
  alertPillEl.textContent = `${alert.providerName} ${Math.round(alert.usedPercent)}%`;
  alertPillEl.classList.remove('hidden');
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => alertPillEl.classList.add('hidden'), 12_000);
});

// Bootstrap
window.islandAPI.getInitialState().then((initial) => {
  state = { ...state, ...initial };
  renderAll();
});

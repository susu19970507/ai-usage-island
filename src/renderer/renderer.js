'use strict';

const islandEl = document.getElementById('island');
const compactBarEl = document.getElementById('compact-bar');
const cardsEl = document.getElementById('cards');
const footerUpdatedEl = document.getElementById('footer-updated');
const alertPillEl = document.getElementById('alert-pill');

const btnAddAccount = document.getElementById('btn-add-account');
const btnLayoutStudio = document.getElementById('btn-layout-studio');
const btnModePct = document.getElementById('btn-mode-pct');
const btnRefresh = document.getElementById('btn-refresh');
const btnAutohide = document.getElementById('btn-autohide');
const btnPin = document.getElementById('btn-pin');
const btnSettings = document.getElementById('btn-settings');

const settingsDrawer = document.getElementById('settings-drawer');
const segCols = document.getElementById('seg-cols');
const segDensity = document.getElementById('seg-density');
const segInterval = document.getElementById('seg-interval');
const swAutohide = document.getElementById('sw-autohide');
const swGameDnd = document.getElementById('sw-gamednd');
const swAutostart = document.getElementById('sw-autostart');
const pluginListEl = document.getElementById('plugin-list');
const pluginErrorsEl = document.getElementById('plugin-errors');
const btnManageAccounts = document.getElementById('btn-manage-accounts');
const btnOpenPlugins = document.getElementById('btn-open-plugins');
const btnReloadPlugins = document.getElementById('btn-reload-plugins');
const btnCopyStatusLine = document.getElementById('btn-copy-statusline');

const CATEGORY_TITLES = {
  international: '国外 AI Agent / 订阅',
  domestic: '国内 Coding Plan / 积分余额',
  gateway: '通用中转网关',
  custom: '本地自定义插件',
};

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
    layout: {
      theme: 'obsidian',
      columns: 1,
      density: 'normal',
      position: 'center',
      opacity: 96,
      groupByCategory: false,
      compactMaxItems: 3,
      showBalanceInCompact: true,
      showCountdownInCompact: true,
    },
  },
  updatedAt: null,
};

let settingsOpen = false;
let alertTimer = null;
let dragCardId = null;
const autoRefreshedResets = new Set();

const { formatLiveCountdown, formatRelativeTime } = window.IslandCountdown;
const { hexToRgb, renderIconHtml, renderMiniRing } = window.IslandIcons;

function ringColorForTone(tone, accent) {
  if (tone === 'danger') return '#f43f5e';
  if (tone === 'warn') return '#f59e0b';
  if (tone === 'ok') return '#34d399';
  return accent || '#64748b';
}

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
  if (max < 0) {
    const anyOk = state.providers.some((p) => p.enabled && p.snapshot?.ok);
    return anyOk ? 'ok' : 'idle';
  }
  return toneForUsed(max);
}

function findNearestReset(providers) {
  let best = null;
  const now = Date.now();
  for (const p of providers) {
    if (!p.enabled || !p.snapshot?.ok || !Array.isArray(p.snapshot.windows)) continue;
    for (const w of p.snapshot.windows) {
      if (!w.resetsAt) continue;
      // Prefer active or exhausted windows (>0% used), or fallback to any upcoming reset
      const ts = new Date(w.resetsAt).getTime();
      if (!Number.isFinite(ts) || ts <= now - 15_000) continue;
      const priority = w.usedPercent >= 85 ? 0 : w.usedPercent > 0 ? 1 : 2;
      if (!best || priority < best.priority || (priority === best.priority && ts < best.ts)) {
        best = { ts, iso: w.resetsAt, accountId: p.id, priority };
      }
    }
  }
  return best;
}

function tickLiveCountdowns() {
  if (state.mode === 'hidden') return;
  const now = Date.now();

  document.querySelectorAll('[data-resets-at]').forEach((el) => {
    const iso = el.dataset.resetsAt;
    if (!iso) return;
    const info = formatLiveCountdown(iso, now);
    if (!info) return;

    const isCompact = el.dataset.countdownStyle === 'compact';
    const textEl = el.querySelector('.cd-text') || el;
    const nextText = isCompact ? info.shortText : info.text;
    if (textEl.textContent !== nextText) textEl.textContent = nextText;

    el.classList.toggle('soon', info.soon && !info.expired);
    el.classList.toggle('expired', info.expired);

    // Automatically refresh that account once the countdown hits zero
    if (info.expired && el.dataset.accountId) {
      const key = `${el.dataset.accountId}:${iso}`;
      if (!autoRefreshedResets.has(key)) {
        autoRefreshedResets.add(key);
        window.islandAPI.refreshProvider(el.dataset.accountId);
      }
    }
  });

  if (state.mode === 'expanded' && footerUpdatedEl.dataset.updatedAt) {
    const rel = formatRelativeTime(footerUpdatedEl.dataset.updatedAt, now);
    if (footerUpdatedEl.textContent !== rel) footerUpdatedEl.textContent = rel;
  }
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
  const lay = state.config.layout || {};
  const maxItems = lay.compactMaxItems || 3;
  const showBal = lay.showBalanceInCompact !== false;
  let enabled = state.providers.filter((p) => p.enabled);

  if (!showBal) {
    const quotaOnly = enabled.filter((p) => p.metricType !== 'balance');
    if (quotaOnly.length > 0) enabled = quotaOnly;
  }

  if (enabled.length === 0) {
    compactBarEl.innerHTML = `<span class="compact-chip"><span class="compact-name">点击添加账号</span></span>`;
    return;
  }

  // Prioritize pinned accounts first, preserving user drag order
  const ordered = [
    ...enabled.filter((p) => p.pinned),
    ...enabled.filter((p) => !p.pinned),
  ].slice(0, maxItems);

  const parts = [];
  ordered.forEach((p, idx) => {
    if (idx > 0) parts.push('<span class="compact-sep"></span>');
    const maxUsed = maxUsedOfProvider(p);
    const balShort = p.snapshot?.ok && p.snapshot?.balance?.short ? p.snapshot.balance.short : null;
    let tone = 'muted';
    let text = p.loading ? '…' : '--';

    let indicator;
    if (maxUsed !== null) {
      tone = toneForUsed(maxUsed);
      text = formatCompactPercent(maxUsed);
      indicator = renderMiniRing(maxUsed, ringColorForTone(tone, p.accent));
    } else if (balShort) {
      tone = 'balance';
      text = balShort;
      indicator = `<span class="dot" style="background:${escapeHtml(p.accent || '#34d399')};box-shadow:0 0 6px ${escapeHtml(p.accent || '#34d399')}"></span>`;
    } else {
      indicator = `<span class="dot" style="background:${escapeHtml(p.accent || '#64748b')}"></span>`;
    }

    parts.push(`
      <span class="compact-chip">
        ${indicator}
        <span class="compact-name">${escapeHtml(p.shortName || p.name)}</span>
        <span class="compact-val tone-${tone}">${escapeHtml(text)}</span>
      </span>
    `);
  });

  if (lay.showCountdownInCompact !== false) {
    const nearest = findNearestReset(state.providers);
    if (nearest) {
      const cd = formatLiveCountdown(nearest.iso);
      if (cd) {
        parts.push(`
          <span class="compact-sep"></span>
          <span class="compact-countdown ${cd.soon ? 'soon' : ''}" data-resets-at="${escapeHtml(nearest.iso)}" data-account-id="${escapeHtml(nearest.accountId)}" data-countdown-style="compact" title="最近一次额度重置倒计时">
            <span>⏱</span>
            <span class="cd-text">${escapeHtml(cd.shortText)}</span>
          </span>
        `);
      }
    }
  }

  if (enabled.length > ordered.length) {
    parts.push(`<span class="compact-sep"></span><span class="compact-chip"><span class="compact-name">+${enabled.length - ordered.length}</span></span>`);
  }

  compactBarEl.innerHTML = parts.join('');
}

function renderCard(p) {
  const snap = p.snapshot;
  const density = state.config.layout?.density || 'normal';
  const tags = [];
  if (snap?.plan) tags.push(`<span class="tag">${escapeHtml(snap.plan)}</span>`);
  if (typeof snap?.credits === 'number' && !snap?.balance) {
    tags.push(`<span class="tag credits">$${snap.credits.toFixed(2)}</span>`);
  }
  if (snap?.stale) tags.push(`<span class="tag stale">缓存</span>`);

  let bodyHtml = '';
  if (!snap && p.loading) {
    bodyHtml = `<div class="callout-hint">正在拉取用量数据…</div>`;
  } else if (snap && snap.ok) {
    const blocks = [];

    if (snap.balance?.display) {
      const chips = (snap.balance.details || [])
        .map((d) => `<span class="bal-chip">${escapeHtml(d.label)} ${escapeHtml(d.value)}</span>`)
        .join('');
      blocks.push(`
        <div class="balance-hero">
          <span class="balance-amount">${escapeHtml(snap.balance.display)}</span>
          ${chips ? `<span class="balance-details">${chips}</span>` : ''}
        </div>
      `);
    }

    const wins = Array.isArray(snap.windows) ? snap.windows : [];
    const shownWins = density === 'minimal' ? wins.slice(0, 1) : wins;
    if (shownWins.length > 0) {
      const rows = shownWins.map((w) => {
        const tone = toneForUsed(w.usedPercent);
        const cd = w.resetsAt ? formatLiveCountdown(w.resetsAt) : null;
        const staticSub = !cd ? (w.subtitle || w.resetDescription || '') : '';
        const barWidth = Math.max(2, Math.min(100, w.usedPercent));
        const resetHtml = cd
          ? `<span class="win-reset live ${cd.soon && !cd.expired ? 'soon' : ''} ${cd.expired ? 'expired' : ''}" data-resets-at="${escapeHtml(w.resetsAt)}" data-account-id="${escapeHtml(p.id)}"><span class="tick-dot"></span><span class="cd-text">${escapeHtml(cd.text)}</span></span>`
          : (staticSub ? `<span class="win-reset">${escapeHtml(staticSub)}</span>` : '');
        const exhausted = w.usedPercent >= 99.5;
        return `
          <div class="win-row ${exhausted ? 'is-exhausted' : ''}">
            <div class="win-meta">
              <span class="win-label">${escapeHtml(w.title)}</span>
              <span class="win-right">
                ${resetHtml}
                <span class="win-pct tone-${tone}">${escapeHtml(formatPercent(w.usedPercent))}</span>
              </span>
            </div>
            <div class="bar-track">
              <div class="bar-fill tone-${tone}" style="width:${barWidth}%"></div>
            </div>
          </div>
        `;
      });
      blocks.push(`<div class="windows">${rows.join('')}</div>`);
    }

    if (snap.stale && snap.staleReason) {
      blocks.push(`<div class="stale-note">上次刷新失败（${escapeHtml(snap.staleReason)}），显示缓存</div>`);
    }
    bodyHtml = blocks.join('') || `<div class="callout-hint">已连接，暂无额度窗口</div>`;
  } else {
    const errTitle = snap?.error || '暂无可用额度数据';
    const errHint = snap?.hint || '点击配置凭证或重试';
    const btns = [];
    if (snap?.action?.type === 'edit-account' || snap?.action?.type === 'setup-gemini') {
      btns.push(`<button class="pill-btn primary" data-action="edit-account" data-id="${escapeHtml(p.id)}">${escapeHtml(snap.action.label || '配置凭证')}</button>`);
    }
    if (snap?.copyCommand) {
      btns.push(`<button class="pill-btn primary" data-action="copy" data-text="${escapeHtml(snap.copyCommand)}">复制命令</button>`);
    }
    if (snap?.docsUrl) {
      btns.push(`<button class="pill-btn" data-action="open" data-url="${escapeHtml(snap.docsUrl)}">打开网页</button>`);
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

  const pRgb = hexToRgb(p.accent);
  const iconHtml = renderIconHtml(p.providerId, p.shortName || p.name.slice(0, 3), p.accent, 'provider-badge');

  return `
    <article class="card" draggable="true" data-account="${escapeHtml(p.id)}" style="--p-rgb:${pRgb}">
      <div class="card-head">
        <div class="card-title-group">
          ${iconHtml}
          <span class="provider-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
          ${tags.join('')}
        </div>
        <div class="card-right-btns">
          <button class="mini-refresh" data-action="edit-account" data-id="${escapeHtml(p.id)}" title="编辑账号">
            <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11.4 2.6l2 2-7.8 7.8-2.6.6.6-2.6 7.8-7.8z" />
            </svg>
          </button>
          <button class="mini-refresh ${p.loading ? 'spinning' : ''}" data-action="retry" data-id="${escapeHtml(p.id)}" title="刷新">
            <svg viewBox="0 0 16 16" width="11.5" height="11.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7" />
              <path d="M13.5 2.8v2.6h-2.6" />
            </svg>
          </button>
        </div>
      </div>
      ${bodyHtml}
    </article>
  `;
}

function renderCardsArea() {
  const enabled = state.providers.filter((p) => p.enabled);
  if (enabled.length === 0) {
    cardsEl.innerHTML = `
      <div class="card" style="grid-column:1/-1;cursor:default;">
        <div class="callout-hint">暂无启用的 AI 账号，点击右上角 <strong>+</strong> 添加国内外主流 Agent 套餐或余额账号。</div>
      </div>
    `;
    return;
  }

  if (state.config.layout?.groupByCategory) {
    const order = ['international', 'domestic', 'gateway', 'custom'];
    const html = [];
    for (const cat of order) {
      const items = enabled.filter((p) => (p.category || 'international') === cat);
      if (items.length === 0) continue;
      html.push(`<div class="group-label">${escapeHtml(CATEGORY_TITLES[cat] || cat)}</div>`);
      html.push(...items.map(renderCard));
    }
    cardsEl.innerHTML = html.join('');
    return;
  }

  cardsEl.innerHTML = enabled.map(renderCard).join('');
}

function renderSettings() {
  settingsDrawer.classList.toggle('hidden', !settingsOpen);
  btnSettings.classList.toggle('active', settingsOpen);

  const lay = state.config.layout || {};
  segCols.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.cols) === (lay.columns || 1)));
  segDensity.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.density === (lay.density || 'normal')));

  const sec = Number(state.config.refreshIntervalSec) || 180;
  segInterval.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.sec) === sec);
  });

  swAutohide.classList.toggle('on', Boolean(state.config.autoHide));
  swGameDnd.classList.toggle('on', state.config.gameAutoDnd !== false);
  swAutostart.classList.toggle('on', Boolean(state.config.autoStart));

  pluginListEl.innerHTML = state.providers
    .map((p) => `
      <button class="plugin-toggle ${p.enabled ? 'on' : ''}" data-action="toggle-account" data-id="${escapeHtml(p.id)}">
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
  const lay = state.config.layout || {};
  const theme = ['obsidian', 'aurora', 'graphite', 'porcelain'].includes(lay.theme) ? lay.theme : 'obsidian';
  const cols = lay.columns === 2 ? 2 : 1;
  const density = ['normal', 'compact', 'minimal'].includes(lay.density) ? lay.density : 'normal';
  const alpha = Math.max(0.85, Math.min(1, (lay.opacity ?? 96) / 100));

  document.documentElement.style.setProperty('--bg-alpha', String(alpha));
  islandEl.className = `state-${state.mode} tone-${tone} theme-${theme} cols-${cols} density-${density}${anyLoading ? ' is-loading' : ''}`;

  btnRefresh.classList.toggle('spinning', anyLoading);
  btnAutohide.classList.toggle('active', Boolean(state.config.autoHide));
  btnPin.classList.toggle('active', Boolean(state.config.pinned));
  btnModePct.textContent = state.config.displayPercentMode === 'remaining' ? '剩' : '用';
  btnModePct.title = state.config.displayPercentMode === 'remaining' ? '当前显示剩余比例，点击切换已用' : '当前显示已用比例，点击切换剩余';

  renderCompact();
  renderCardsArea();
  renderSettings();

  const latest = state.providers
    .filter((p) => p.enabled)
    .map((p) => p.snapshot?.updatedAt)
    .filter(Boolean)
    .sort()
    .pop();
  const latestTs = latest || state.updatedAt || '';
  footerUpdatedEl.dataset.updatedAt = latestTs;
  footerUpdatedEl.textContent = formatRelativeTime(latestTs);

  requestAnimationFrame(reportIslandRect);
}

// --- Header & Drawer Events ---
compactBarEl.addEventListener('click', () => window.islandAPI.requestState('expanded'));
btnAddAccount.addEventListener('click', () => window.islandAPI.openAccountCenter({ tab: 'add' }));
btnLayoutStudio.addEventListener('click', () => window.islandAPI.openAccountCenter({ tab: 'layout' }));
btnManageAccounts.addEventListener('click', () => window.islandAPI.openAccountCenter({ tab: 'accounts' }));
btnRefresh.addEventListener('click', () => window.islandAPI.refreshAll());

btnModePct.addEventListener('click', () => {
  const next = state.config.displayPercentMode === 'remaining' ? 'used' : 'remaining';
  window.islandAPI.updateConfig({ displayPercentMode: next });
});
btnAutohide.addEventListener('click', () => window.islandAPI.updateConfig({ autoHide: !state.config.autoHide }));
btnPin.addEventListener('click', () => window.islandAPI.updateConfig({ pinned: !state.config.pinned }));
btnSettings.addEventListener('click', () => {
  settingsOpen = !settingsOpen;
  renderSettings();
  requestAnimationFrame(reportIslandRect);
});

segCols.addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn');
  if (!b) return;
  window.islandAPI.updateConfig({ layout: { ...(state.config.layout || {}), columns: Number(b.dataset.cols) } });
});
segDensity.addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn');
  if (!b) return;
  window.islandAPI.updateConfig({ layout: { ...(state.config.layout || {}), density: b.dataset.density } });
});
segInterval.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (btn) window.islandAPI.updateConfig({ refreshIntervalSec: Number(btn.dataset.sec) });
});

swAutohide.addEventListener('click', () => window.islandAPI.updateConfig({ autoHide: !state.config.autoHide }));
swGameDnd.addEventListener('click', () => window.islandAPI.updateConfig({ gameAutoDnd: !(state.config.gameAutoDnd !== false) }));
swAutostart.addEventListener('click', () => window.islandAPI.updateConfig({ autoStart: !state.config.autoStart }));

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
  setTimeout(() => { btnCopyStatusLine.textContent = 'statusLine'; }, 1600);
});

pluginListEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="toggle-account"]');
  if (!btn) return;
  const target = state.providers.find((p) => p.id === btn.dataset.id);
  if (target) window.islandAPI.updateAccountMeta(target.id, { enabled: !target.enabled });
});

// Card actions
cardsEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'retry') {
    window.islandAPI.refreshProvider(btn.dataset.id);
  } else if (action === 'edit-account') {
    window.islandAPI.openAccountCenter({ tab: 'add', editAccountId: btn.dataset.id });
  } else if (action === 'copy') {
    await window.islandAPI.copyText(btn.dataset.text || '');
    const orig = btn.textContent;
    btn.textContent = '已复制 ✓';
    setTimeout(() => { btn.textContent = orig; }, 1600);
  } else if (action === 'open') {
    window.islandAPI.openExternal(btn.dataset.url || '');
  }
});

// Direct Drag-and-Drop Card Reordering inside the Dynamic Island!
cardsEl.addEventListener('dragstart', (e) => {
  const card = e.target.closest('.card[data-account]');
  if (!card) return;
  dragCardId = card.dataset.account;
  card.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
});

cardsEl.addEventListener('dragover', (e) => {
  e.preventDefault();
  const card = e.target.closest('.card[data-account]');
  cardsEl.querySelectorAll('.card.drag-over').forEach((c) => c.classList.remove('drag-over'));
  if (card && card.dataset.account !== dragCardId) card.classList.add('drag-over');
});

cardsEl.addEventListener('drop', async (e) => {
  e.preventDefault();
  const target = e.target.closest('.card[data-account]');
  cardsEl.querySelectorAll('.card').forEach((c) => c.classList.remove('drag-over', 'dragging'));
  if (!target || !dragCardId || target.dataset.account === dragCardId) return;
  const ids = state.providers.map((p) => p.id);
  const from = ids.indexOf(dragCardId);
  const to = ids.indexOf(target.dataset.account);
  if (from < 0 || to < 0) return;
  ids.splice(from, 1);
  ids.splice(to, 0, dragCardId);
  dragCardId = null;
  await window.islandAPI.reorderAccounts(ids);
});

cardsEl.addEventListener('dragend', () => {
  dragCardId = null;
  cardsEl.querySelectorAll('.card').forEach((c) => c.classList.remove('drag-over', 'dragging'));
});

// Resize observer for pixel-accurate click-through hit box
const ro = new ResizeObserver(() => reportIslandRect());
ro.observe(islandEl);
islandEl.addEventListener('transitionend', reportIslandRect);

// Smooth 1-second in-place countdown tick (no DOM rebuilds, zero CPU when hidden)
setInterval(tickLiveCountdowns, 1000);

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

window.islandAPI.getInitialState().then((initial) => {
  state = { ...state, ...initial };
  renderAll();
});

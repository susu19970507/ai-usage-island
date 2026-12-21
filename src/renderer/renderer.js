'use strict';

const islandEl = document.getElementById('island');
const compactBarEl = document.getElementById('compact-bar');
const expandedView = islandEl.querySelector('.view-expanded');
const cardsEl = document.getElementById('cards');
const radarViewEl = document.getElementById('radar-view');
const radarFooterEl = document.getElementById('radar-footer');
const overviewFooterEl = document.getElementById('overview-footer');
const btnOverview = document.getElementById('btn-overview');
const btnRadar = document.getElementById('btn-radar');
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
const segThreshold = document.getElementById('seg-threshold');
const swAutohide = document.getElementById('sw-autohide');
const swGameDnd = document.getElementById('sw-gamednd');
const swAutostart = document.getElementById('sw-autostart');
const swResetNotify = document.getElementById('sw-reset-notify');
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
let radarOpen = false;
let alertTimer = null;
let dragCardId = null;
let magpieLive = null;
let etaMap = {};
let compactHadLive = false;
let enterAnimTimer = null;
const autoRefreshedResets = new Set();
let cardKey = '';
let radarKey = '';

const { formatLiveCountdown, formatRelativeTime, findNearestReset } = window.IslandCountdown;
const { hexToRgb, renderIconHtml, renderMiniRing, glyph } = window.IslandIcons;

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

function tickLiveCountdowns() {
  const now = Date.now();
  // Use account data even when a window is omitted by the minimal layout.
  for (const p of state.providers) {
    if (!p.enabled || p.metricType === 'forecast' || !p.snapshot?.ok || !Array.isArray(p.snapshot.windows)) continue;
    let due = false;
    for (const w of p.snapshot.windows) {
      if (!w.resetsAt || !(Date.parse(w.resetsAt) <= now)) continue;
      const key = `${p.id}:${w.resetsAt}`;
      if (autoRefreshedResets.has(key)) continue;
      autoRefreshedResets.add(key);
      due = true;
    }
    if (due) window.islandAPI.refreshProvider(p.id);
  }

  let advanceClock = false;
  document.querySelectorAll('[data-resets-at]').forEach((el) => {
    const iso = el.dataset.resetsAt;
    if (!iso) return;
    const info = formatLiveCountdown(iso, now);
    if (!info) return;

    const style = el.dataset.countdownStyle || '';
    const isCompact = style === 'compact';
    if (isCompact && info.expired && (!el.closest || Boolean(el.closest('#compact-bar')))) advanceClock = true;
    const textEl = el.querySelector('.cd-text') || el;
    const nextText = isCompact
      ? info.shortText
      : (style === 'forecast' ? (info.expired ? '已到预测窗' : `约 ${info.shortText}`) : info.text);
    if (textEl.textContent !== nextText) textEl.textContent = nextText;

    el.classList.toggle('soon', info.soon && !info.expired);
    el.classList.toggle('expired', info.expired);
  });

  if (advanceClock) renderCompact();

  tokenView.tickLive(now);
  const liveActiveNow = isCompactLiveActive(now);
  if (liveActiveNow !== compactHadLive) {
    renderCompact();
    reportIslandRect();
  }

  if (state.mode === 'expanded' && footerUpdatedEl.dataset.updatedAt) {
    const rel = formatRelativeTime(footerUpdatedEl.dataset.updatedAt, now);
    if (footerUpdatedEl.textContent !== rel) footerUpdatedEl.textContent = rel;
  }
}

function displayPercent(usedPercent) {
  return state.config.displayPercentMode === 'remaining' ? Math.max(0, 100 - usedPercent) : usedPercent;
}

function formatPercent(usedPercent) {
  const mode = state.config.displayPercentMode || 'used';
  const val = displayPercent(usedPercent);
  const rounded = Math.round(val);
  return mode === 'remaining' ? `剩 ${rounded}%` : `已用 ${rounded}%`;
}

function formatCompactPercent(usedPercent) {
  const val = displayPercent(usedPercent);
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
  let width;
  let height;
  let y = 6;
  if (state.mode === 'hidden') {
    width = 132;
    height = 6;
    y = 0;
  } else if (state.mode === 'compact') {
    width = Math.min(compactBarEl.offsetWidth || 180, window.innerWidth - 30);
    height = 36;
  } else {
    const targetW = state.config.layout?.columns === 2 ? 664 : 404;
    width = Math.min(expandedView.offsetWidth || targetW, window.innerWidth - 30);
    height = Math.min(expandedView.offsetHeight || 120, window.innerHeight - 23);
  }
  const x = Math.max(0, Math.round((window.innerWidth - width) / 2));
  window.islandAPI.reportRect({
    x,
    y,
    width: Math.round(width),
    height: Math.round(height),
  });
}

function isCompactLiveActive(now = Date.now()) {
  return Boolean(magpieLive?.ok && magpieLive.latest && now - magpieLive.latest.at <= 45_000);
}

function renderCompact() {
  const lay = state.config.layout || {};
  const maxItems = lay.compactMaxItems || 3;
  const showBal = lay.showBalanceInCompact !== false;
  let enabled = state.providers.filter((p) => p.enabled && (p.metricType !== 'forecast' || p.pinned));

  if (!showBal) {
    enabled = enabled.filter((p) => p.metricType !== 'balance');
  }

  const now = Date.now();
  const showLive = isCompactLiveActive(now);
  compactHadLive = showLive;

  if (enabled.length === 0 && !showLive) {
    compactBarEl.innerHTML = `<span class="compact-chip"><span class="compact-name">${state.providers.some(p => p.enabled) ? '展开查看余额' : '展开添加账号'}</span></span>`;
    return;
  }

  // Prioritize pinned accounts first, preserving user drag order
  const ordered = [
    ...enabled.filter((p) => p.pinned),
    ...enabled.filter((p) => !p.pinned),
  ].slice(0, maxItems);

  const parts = [];
  if (showLive) {
    const latest = magpieLive.latest;
    const spd = latest.tokPerSec ?? magpieLive.rolling?.tokPerSec;
    const shortName = window.IslandTokens?.shortModelName
      ? window.IslandTokens.shortModelName(latest.model)
      : latest.model.slice(0, 14);
    const spdText = spd != null ? `${Math.round(spd)} t/s` : '活跃';
    parts.push(`
      <span class="compact-live" title="活跃模型 ${escapeHtml(latest.model)}${spd != null ? ' · ' + spd + ' tok/s' : ''}">
        <span class="live-pulse" aria-hidden="true"></span>
        <span class="compact-live-model">${escapeHtml(shortName)}</span>
        <span class="compact-live-spd">${escapeHtml(spdText)}</span>
      </span>
    `);
  }
  ordered.forEach((p) => {
    const maxUsed = maxUsedOfProvider(p);
    const balShort = p.snapshot?.ok && p.snapshot?.balance?.short ? p.snapshot.balance.short : null;
    let tone = 'muted';
    let text = p.loading ? '…' : '--';

    let indicator;
    if (maxUsed !== null) {
      tone = toneForUsed(maxUsed);
      text = formatCompactPercent(maxUsed);
      indicator = renderMiniRing(displayPercent(maxUsed), 'currentColor');
    } else if (p.snapshot?.ok && Number.isFinite(p.snapshot.windows?.[0]?.remainingAmount)) {
      tone = 'balance';
      text = '余 ' + p.snapshot.windows[0].remainingAmount;
      indicator = glyph('wallet');
    } else if (p.snapshot?.ok && p.snapshot.windows?.[0]?.valueLabel) {
      tone = ['ok', 'warn', 'danger', 'balance', 'muted'].includes(p.snapshot.windows[0].tone)
        ? p.snapshot.windows[0].tone : 'balance';
      text = p.snapshot.windows[0].valueLabel;
      indicator = glyph('clock');
    } else if (balShort) {
      tone = 'balance';
      text = balShort;
      indicator = glyph('wallet');
    } else {
      indicator = '<span class="dot"></span>';
    }

    parts.push(`
      <span class="compact-chip tone-${tone}" title="${escapeHtml(p.name)} · ${escapeHtml(text)}">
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
          <span class="compact-countdown ${cd.soon ? 'soon' : ''}" data-resets-at="${escapeHtml(nearest.iso)}" data-account-id="${escapeHtml(nearest.accountId)}" data-countdown-style="compact" title="最近一次额度重置倒计时">
            ${glyph('clock')}
            <span class="cd-text">${escapeHtml(cd.shortText)}</span>
          </span>
        `);
      }
    }
  }

  parts.push('<span class="compact-more" hidden></span>');
  compactBarEl.innerHTML = parts.join('');
  const chips = [...compactBarEl.querySelectorAll('.compact-chip')];
  const more = compactBarEl.querySelector('.compact-more');
  let count = enabled.length - chips.length;
  // Reserve the clock and overflow count before fitting the last account.
  while (true) {
    more.hidden = count === 0;
    more.textContent = '+' + count;
    if (compactBarEl.offsetWidth <= window.innerWidth - 36 || chips.length <= 1) break;
    chips.pop().remove();
    count++;
  }
}

function renderCard(p) {
  const snap = p.snapshot;
  const density = state.config.layout?.density || 'normal';
  const tags = [];
  if (snap?.plan) tags.push(`<span class="tag" title="${escapeHtml(snap.plan)}">${escapeHtml(snap.plan)}</span>`);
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
          <div class="balance-main"><span class="balance-label">${glyph('wallet')} 可用余额</span><span class="balance-amount">${escapeHtml(snap.balance.display)}</span></div>
          ${chips ? `<span class="balance-details">${chips}</span>` : ''}
        </div>
      `);
    }

    const wins = Array.isArray(snap.windows) ? snap.windows : [];
    const shownWins = density === 'minimal' ? wins.slice(0, 1) : wins;
    if (shownWins.length > 0) {
      const rows = shownWins.map((w) => {
        const amountOnly = !Number.isFinite(w.usedPercent) && Number.isFinite(w.remainingAmount);
        const forecastOnly = !Number.isFinite(w.usedPercent) && !amountOnly && Boolean(w.valueLabel);
        const tone = forecastOnly
          ? (['ok', 'warn', 'danger', 'balance', 'muted'].includes(w.tone) ? w.tone : 'balance')
          : toneForUsed(w.usedPercent);
        const cd = w.resetsAt ? formatLiveCountdown(w.resetsAt) : null;
        const staticSub = !cd ? (w.resetDescription || (forecastOnly ? '' : w.subtitle) || '') : '';
        const barWidth = amountOnly || forecastOnly ? 0 : Math.max(0, Math.min(100, displayPercent(w.usedPercent)));
        const resetHtml = cd
          ? (forecastOnly
            ? `<span class="win-reset live ${cd.soon && !cd.expired ? 'soon' : ''} ${cd.expired ? 'expired' : ''}" data-resets-at="${escapeHtml(w.resetsAt)}" data-account-id="${escapeHtml(p.id)}" data-countdown-style="forecast" title="${escapeHtml(w.resetDescription || '预测时间')}">${glyph('clock')}<span class="cd-text">${escapeHtml(cd.expired ? '已到预测窗' : '约 ' + cd.shortText)}</span></span>`
            : `<span class="win-reset live ${cd.soon && !cd.expired ? 'soon' : ''} ${cd.expired ? 'expired' : ''}" data-resets-at="${escapeHtml(w.resetsAt)}" data-account-id="${escapeHtml(p.id)}">${glyph('clock')}<span class="cd-text">${escapeHtml(cd.text)}</span></span>`)
          : (staticSub ? `<span class="win-reset" title="${escapeHtml(staticSub)}">${escapeHtml(staticSub)}</span>` : '');
        const label = amountOnly ? '剩余 ' + w.remainingAmount : (forecastOnly ? w.valueLabel : formatPercent(w.usedPercent));
        const exhausted = !forecastOnly && w.usedPercent >= 99.5;
        const winEta = !amountOnly && !forecastOnly && !exhausted ? etaMap[p.id]?.[w.id] : null;
        const etaHtml = winEta && winEta.willExhaustBeforeReset
          ? `<div class="win-eta" title="按当前消耗速度（${winEta.ratePerHour}%/时）预计早于重置时间耗尽">预计 ${formatEtaDuration(winEta.etaMs)}后用完 · ${winEta.ratePerHour}%/时</div>`
          : '';
        const forecastSubHtml = forecastOnly && density !== 'minimal' && w.subtitle
          ? `<div class="win-forecast-sub" title="${escapeHtml(w.subtitle)}">${escapeHtml(w.subtitle)}</div>`
          : '';
        return `
          <div class="win-row ${exhausted ? 'is-exhausted' : ''}">
            <div class="win-meta">
              <span class="win-label" title="${escapeHtml(w.title)}">${escapeHtml(w.title)}</span>
              <span class="win-right">
                ${resetHtml}
                <span class="win-pct tone-${tone}">${escapeHtml(label)}</span>
              </span>
            </div>
            ${amountOnly || forecastOnly ? '' : `<div class="bar-track">
              <div class="bar-fill tone-${tone}" data-bar-key="${escapeHtml(p.id + ':' + (w.id || w.title))}" data-bar-w="${barWidth}" style="width:${barWidth}%"></div>
            </div>`}
            ${etaHtml}
            ${forecastSubHtml}
          </div>
        `;
      });
      blocks.push(`<div class="windows">${rows.join('')}</div>`);
    }

    if (density !== 'minimal' && Array.isArray(snap.modelGroups) && snap.modelGroups.length > 0) {
      const mRows = snap.modelGroups.map((g) => {
        const joined = g.models.join(' · ');
        return `<div class="model-group-row" title="${escapeHtml(g.title + '：' + joined)}">
          <span class="mg-title">${escapeHtml(g.title)}</span>
          <span class="mg-list">${escapeHtml(joined)}</span>
        </div>`;
      });
      blocks.push(`<div class="model-groups">${mRows.join('')}</div>`);
    }

    if (snap.stale) {
      const when = snap.source === 'statusline' && snap.capturedAt
        ? ' · 采集于 ' + new Date(snap.capturedAt).toLocaleString() : '';
      blocks.push(`<div class="stale-note">${escapeHtml((snap.staleReason || '正在显示缓存') + when)}</div>`);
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
            ${glyph('edit')}
          </button>
          <button class="mini-refresh ${p.loading ? 'spinning' : ''}" data-action="retry" data-id="${escapeHtml(p.id)}" title="刷新">
            ${glyph('refresh')}
          </button>
        </div>
      </div>
      ${bodyHtml}
    </article>
  `;
}

function radarPlatformColor(id, title) {
  const s = `${id || ''} ${title || ''}`.toLowerCase();
  if (s.includes('openai') || s.includes('chatgpt') || s.includes('codex')) return '#10a37f';
  if (s.includes('claude') || s.includes('anthropic')) return '#d97757';
  if (s.includes('gemini') || s.includes('antigravity') || s.includes('google')) return '#60a5fa';
  return '#f59e0b';
}

function renderRadarCard(p) {
  const snap = p.snapshot;
  const pRgb = hexToRgb(p.accent);
  const iconHtml = renderIconHtml(p.providerId, p.shortName || p.name.slice(0, 3), p.accent, 'provider-badge');
  const tags = [];
  if (snap?.plan) tags.push(`<span class="tag">${escapeHtml(snap.plan)}</span>`);
  if (snap?.stale) tags.push(`<span class="tag stale">缓存</span>`);

  let bodyHtml = '';
  if (!snap && p.loading) {
    bodyHtml = `<div class="callout-hint">正在抓取公开新闻与状态页…</div>`;
  } else if (snap && snap.ok) {
    const wins = Array.isArray(snap.windows) ? snap.windows : [];
    const itemsHtml = wins.map((w) => {
      const tone = ['ok', 'warn', 'danger', 'balance', 'muted'].includes(w.tone) ? w.tone : 'balance';
      const cd = w.resetsAt ? formatLiveCountdown(w.resetsAt) : null;
      const pctMatch = String(w.valueLabel || '').match(/(\d{1,3})%/);
      const pct = pctMatch ? Math.max(8, Math.min(100, Number(pctMatch[1]))) : 40;
      const dotColor = radarPlatformColor(w.id, w.title);
      const timeTag = w.resetDescription || '';
      // Avoid repeating the time prefix inside the reason text when shown as its own badge.
      let reason = String(w.subtitle || '');
      if (timeTag && reason.startsWith(timeTag)) {
        reason = reason.slice(timeTag.length).replace(/^\s*·\s*/, '');
      }
      const cdHtml = cd
        ? `<span class="win-reset live ${cd.soon && !cd.expired ? 'soon' : ''} ${cd.expired ? 'expired' : ''}" data-resets-at="${escapeHtml(w.resetsAt)}" data-account-id="${escapeHtml(p.id)}" data-countdown-style="forecast" title="${escapeHtml(timeTag || '预测重置时间')}">${glyph('clock')}<span class="cd-text">${escapeHtml(cd.expired ? '已到预测窗' : '约 ' + cd.shortText)}</span></span>`
        : '';
      return `
        <div class="radar-item">
          <div class="radar-item-top">
            <span class="radar-plat">
              <span class="radar-dot" style="background:${dotColor};color:${dotColor}"></span>
              <span title="${escapeHtml(w.title)}">${escapeHtml(w.title)}</span>
            </span>
            <span class="radar-right">
              ${cdHtml}
              <span class="radar-badge tone-${tone}">${escapeHtml(w.valueLabel || '')}</span>
            </span>
          </div>
          <div class="radar-meter" aria-hidden="true">
            <div class="radar-meter-fill tone-${tone}" style="width:${pct}%"></div>
          </div>
          <div class="radar-item-meta">
            ${timeTag ? `<span class="radar-time-tag">${escapeHtml(timeTag)}</span>` : ''}
            <span class="radar-reason" title="${escapeHtml(reason || timeTag)}">${escapeHtml(reason || '维持常规重置周期观测')}</span>
          </div>
        </div>
      `;
    }).join('');

    const signals = [];
    if (Array.isArray(snap.modelGroups)) {
      for (const g of snap.modelGroups) {
        for (const m of g.models || []) signals.push(String(m));
      }
    }
    const sigHtml = signals.length
      ? `<div class="radar-signals">
          <div class="radar-sig-head">最新公开信号</div>
          ${signals.map((line) => {
            const m = line.match(/^(\d{1,2}\/\d{1,2})\s+(.+)$/);
            return m
              ? `<div class="radar-sig-item" title="${escapeHtml(line)}"><span class="radar-sig-date">${escapeHtml(m[1])}</span><span class="radar-sig-text">${escapeHtml(m[2])}</span></div>`
              : `<div class="radar-sig-item" title="${escapeHtml(line)}"><span class="radar-sig-text">${escapeHtml(line)}</span></div>`;
          }).join('')}
        </div>`
      : '';

    bodyHtml = `<div class="radar-list">${itemsHtml}</div>${sigHtml}`;
  } else {
    bodyHtml = `<div class="callout-hint">${escapeHtml(snap?.error || '暂无法拉取新闻信号，稍后将自动重试')}</div>`;
  }

  return `
    <article class="card" data-account="${escapeHtml(p.id)}" style="--p-rgb:${pRgb}">
      <div class="card-head">
        <div class="card-title-group">
          ${iconHtml}
          <span class="provider-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
          ${tags.join('')}
        </div>
        <div class="card-right-btns">
          <button class="mini-refresh ${p.loading ? 'spinning' : ''}" data-action="retry" data-id="${escapeHtml(p.id)}" title="刷新雷达">
            ${glyph('refresh')}
          </button>
        </div>
      </div>
      ${bodyHtml}
    </article>
  `;
}

function renderRadarArea() {
  if (!radarViewEl || !btnRadar) return;
  const forecasts = state.providers.filter((p) => p.enabled && p.metricType === 'forecast');
  btnRadar.hidden = forecasts.length === 0;
  if (forecasts.length === 0 && radarOpen) setRadarOpen(false);
  const density = state.config.layout?.density || 'normal';
  const key = JSON.stringify([forecasts, density]);
  if (key === radarKey) return;
  radarKey = key;
  radarViewEl.innerHTML = forecasts.length
    ? forecasts.map(renderRadarCard).join('')
    : '<div class="card empty-card"><span>暂无启用的预测雷达插件</span></div>';
}

function setRadarOpen(show) {
  if (!radarViewEl || !btnRadar) return;
  if (show) {
    settingsOpen = false;
    renderSettings();
    if (tokenView.active()) tokenView.close();
    radarOpen = true;
    cardsEl.hidden = true;
    if (overviewFooterEl) overviewFooterEl.hidden = true;
    radarViewEl.hidden = false;
    if (radarFooterEl) radarFooterEl.hidden = false;
    expandedView.classList.remove('token-mode');
    expandedView.classList.add('radar-mode');
    if (btnOverview) btnOverview.setAttribute('aria-pressed', 'false');
    btnRadar.setAttribute('aria-pressed', 'true');
    btnRefresh.title = '刷新 AI 重置雷达';
    btnRefresh.classList.toggle('spinning', state.providers.some((p) => p.enabled && p.metricType === 'forecast' && p.loading));
    reportIslandRect();
    return;
  }
  if (!radarOpen) return;
  radarOpen = false;
  radarViewEl.hidden = true;
  if (radarFooterEl) radarFooterEl.hidden = true;
  expandedView.classList.remove('radar-mode');
  btnRadar.setAttribute('aria-pressed', 'false');
  if (!tokenView.active()) {
    cardsEl.hidden = false;
    if (overviewFooterEl) overviewFooterEl.hidden = false;
    if (btnOverview) btnOverview.setAttribute('aria-pressed', 'true');
    btnRefresh.title = '刷新全部';
    btnRefresh.classList.toggle('spinning', state.providers.some((p) => p.enabled && p.metricType !== 'forecast' && p.loading));
  }
  reportIslandRect();
}

function renderCardsArea() {
  renderRadarArea();
  if (dragCardId) return;
  const enabled = state.providers.filter((p) => p.enabled && p.metricType !== 'forecast');
  const { groupByCategory, density } = state.config.layout || {};
  const key = JSON.stringify([enabled, groupByCategory, density, state.config.displayPercentMode]);
  if (key === cardKey) return;
  cardKey = key;
  if (enabled.length === 0) {
    cardsEl.innerHTML = `
      <div class="card empty-card">
        <span>暂无启用的账号</span>
        <button class="pill-btn primary" data-action="manage">管理账号</button>
        <button class="pill-btn" data-action="add">添加账号</button>
      </div>
    `;
    return;
  }

  if (state.config.layout?.groupByCategory) {
    const order = new Set([...Object.keys(CATEGORY_TITLES), ...enabled.map(p => p.category || 'international')]);
    const html = [];
    for (const cat of order) {
      const items = enabled.filter((p) => (p.category || 'international') === cat);
      if (items.length === 0) continue;
      html.push(`<div class="group-label">${escapeHtml(CATEGORY_TITLES[cat] || cat)}</div>`);
      html.push(...items.map(renderCard));
    }
    replaceCards(html.join(''));
    return;
  }

  replaceCards(enabled.map(renderCard).join(''));
}

function replaceCards(html) {
  const old = [...cardsEl.querySelectorAll('[data-account]')];
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animate = old.length && state.mode === 'expanded' && !reduceMotion;
  const positions = new Map();
  const prevBarWidths = new Map();
  if (animate) {
    for (const card of old) positions.set(card.dataset.account, [card.offsetLeft, card.offsetTop]);
    for (const bar of cardsEl.querySelectorAll('.bar-fill[data-bar-key]')) {
      const w = Number(bar.dataset.barW);
      if (Number.isFinite(w)) prevBarWidths.set(bar.dataset.barKey, w);
    }
  }
  cardsEl.innerHTML = html;
  if (!animate) return;

  // Smoothly tween any quota bars whose percentage changed (e.g. mode toggle or fresh refresh)
  if (prevBarWidths.size && typeof requestAnimationFrame === 'function') {
    const tweenBars = [];
    for (const bar of cardsEl.querySelectorAll('.bar-fill[data-bar-key]')) {
      const prevW = prevBarWidths.get(bar.dataset.barKey);
      const nextW = Number(bar.dataset.barW);
      if (prevW !== undefined && Number.isFinite(nextW) && Math.abs(prevW - nextW) >= 0.4) {
        bar.style.transition = 'none';
        bar.style.width = `${prevW}%`;
        tweenBars.push([bar, nextW]);
      }
    }
    if (tweenBars.length) {
      requestAnimationFrame(() => {
        for (const [bar] of tweenBars) void bar.offsetWidth;
        for (const [bar, nextW] of tweenBars) {
          bar.style.transition = '';
          bar.style.width = `${nextW}%`;
        }
      });
    }
  }

  const cards = [...cardsEl.querySelectorAll('[data-account]')];
  if (cards.length !== old.length || cards.every((c, i) => c.dataset.account === old[i].dataset.account)) return;
  for (const card of cards) {
    const before = positions.get(card.dataset.account);
    if (!before) continue;
    const dx = before[0] - card.offsetLeft;
    const dy = before[1] - card.offsetTop;
    if (dx || dy) card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
      duration: 240, easing: 'cubic-bezier(.2,.85,.24,1)',
    });
  }
}

function renderSettings() {
  settingsDrawer.classList.toggle('hidden', !settingsOpen);
  btnSettings.classList.toggle('active', settingsOpen);
  btnSettings.setAttribute('aria-expanded', String(settingsOpen));

  const lay = state.config.layout || {};
  segCols.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.cols) === (lay.columns || 1)));
  segDensity.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.density === (lay.density || 'normal')));

  const sec = Number(state.config.refreshIntervalSec) || 180;
  segInterval.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.sec) === sec);
  });

  const thr = Number(state.config.alertThresholdPercent) || 85;
  if (segThreshold) {
    segThreshold.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.thr) === thr);
    });
  }

  swAutohide.classList.toggle('on', Boolean(state.config.autoHide));
  swGameDnd.classList.toggle('on', state.config.gameAutoDnd !== false);
  swAutostart.classList.toggle('on', Boolean(state.config.autoStart));
  if (swResetNotify) swResetNotify.classList.toggle('on', state.config.notifyOnReset !== false);

  pluginListEl.innerHTML = state.providers
    .map((p) => `
      <button class="plugin-toggle ${p.enabled ? 'on' : ''}" data-action="toggle-account" data-id="${escapeHtml(p.id)}">
        <span class="dot" style="background:rgb(${hexToRgb(p.accent)})"></span>
        <span>${escapeHtml(p.name)}</span>
      </button>
    `)
    .join('');

  if (state.storageWarning || state.pluginErrors?.length) {
    pluginErrorsEl.classList.remove('hidden');
    const plugins = state.pluginErrors?.map(e => `${e.file} (${e.message})`).join('；');
    pluginErrorsEl.textContent = [state.storageWarning, plugins && '插件加载失败 · ' + plugins].filter(Boolean).join(' ');
  } else {
    pluginErrorsEl.classList.add('hidden');
  }
}

function renderAll() {
  // Drop obsolete timestamps while retaining the guard for stale snapshots.
  if (autoRefreshedResets.size) {
    const active = new Set();
    for (const p of state.providers) {
      if (!Array.isArray(p.snapshot?.windows)) continue;
      for (const w of p.snapshot.windows) active.add(`${p.id}:${w.resetsAt}`);
    }
    for (const key of autoRefreshedResets) if (!active.has(key)) autoRefreshedResets.delete(key);
  }
  const anyLoading = state.providers.some((p) => p.enabled && p.metricType !== 'forecast' && p.loading);
  const radarLoading = state.providers.some((p) => p.enabled && p.metricType === 'forecast' && p.loading);
  const tone = overallTone();
  const lay = state.config.layout || {};
  const theme = ['obsidian', 'aurora', 'graphite', 'porcelain'].includes(lay.theme) ? lay.theme : 'obsidian';
  const cols = lay.columns === 2 ? 2 : 1;
  const density = ['normal', 'compact', 'minimal'].includes(lay.density) ? lay.density : 'normal';
  const alpha = Math.max(0.85, Math.min(1, (lay.opacity ?? 96) / 100));

  document.documentElement.style.setProperty('--bg-alpha', String(alpha));
  islandEl.className = `state-${state.mode} tone-${tone} theme-${theme} cols-${cols} density-${density}${anyLoading ? ' is-loading' : ''}`;

  document.getElementById('enabled-count').textContent = state.providers.filter(p => p.enabled && p.metricType !== 'forecast').length;
  btnSettings.title = state.storageWarning || '快捷设置';
  btnSettings.classList.toggle('stale', Boolean(state.storageWarning));
  btnRefresh.classList.toggle('spinning', tokenView.active() ? tokenView.busy() : (radarOpen ? radarLoading : anyLoading));
  btnAutohide.classList.toggle('active', Boolean(state.config.autoHide));
  btnPin.classList.toggle('active', Boolean(state.config.pinned));
  btnPin.setAttribute('aria-pressed', String(Boolean(state.config.pinned)));
  btnPin.title = state.config.pinned ? '取消固定' : '固定展开';
  btnAutohide.setAttribute('aria-pressed', String(Boolean(state.config.autoHide)));
  btnAutohide.title = state.config.autoHide ? '切换为常驻胶囊' : '切换为自动隐藏';
  btnModePct.textContent = state.config.displayPercentMode === 'remaining' ? '剩余' : '已用';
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
  const latestTs = latest || '';
  footerUpdatedEl.dataset.updatedAt = latestTs;
  footerUpdatedEl.textContent = formatRelativeTime(latestTs);

  reportIslandRect();
}

// --- Header & Drawer Events ---
compactBarEl.addEventListener('click', () => window.islandAPI.requestState('expanded'));
btnAddAccount.addEventListener('click', () => window.islandAPI.openAccountCenter({ tab: 'add' }));
btnLayoutStudio.addEventListener('click', () => window.islandAPI.openAccountCenter({ tab: 'layout' }));
btnManageAccounts.addEventListener('click', () => window.islandAPI.openAccountCenter({ tab: 'accounts' }));
const tokenView = window.IslandTokens.create({
  escapeHtml, glyph, formatLiveCountdown, reportIslandRect,
  getProviders: () => state.providers,
  closeSettings() { settingsOpen = false; renderSettings(); },
  onEnterTokens() { radarOpen = false; },
  onExitToOverview() { if (radarOpen) setRadarOpen(false); },
});
if (btnRadar) {
  btnRadar.addEventListener('click', () => setRadarOpen(!radarOpen));
}
btnRefresh.addEventListener('click', () => {
  if (tokenView.active()) tokenView.refresh();
  else if (radarOpen) {
    state.providers
      .filter((p) => p.enabled && p.metricType === 'forecast')
      .forEach((p) => window.islandAPI.refreshProvider(p.id));
  } else window.islandAPI.refreshAll();
});

btnModePct.addEventListener('click', () => {
  const next = state.config.displayPercentMode === 'remaining' ? 'used' : 'remaining';
  window.islandAPI.updateConfig({ displayPercentMode: next });
});
btnAutohide.addEventListener('click', () => window.islandAPI.updateConfig({ autoHide: !state.config.autoHide }));
btnPin.addEventListener('click', () => window.islandAPI.updateConfig({ pinned: !state.config.pinned }));
btnSettings.addEventListener('click', () => {
  settingsOpen = !settingsOpen;
  renderSettings();
  reportIslandRect();
});

segCols.addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn');
  if (!b) return;
  window.islandAPI.updateConfig({ layout: { columns: Number(b.dataset.cols) } });
});
segDensity.addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn');
  if (!b) return;
  window.islandAPI.updateConfig({ layout: { density: b.dataset.density } });
});
segInterval.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (btn) window.islandAPI.updateConfig({ refreshIntervalSec: Number(btn.dataset.sec) });
});
if (segThreshold) {
  segThreshold.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (btn) window.islandAPI.updateConfig({ alertThresholdPercent: Number(btn.dataset.thr) });
  });
}

swAutohide.addEventListener('click', () => window.islandAPI.updateConfig({ autoHide: !state.config.autoHide }));
swGameDnd.addEventListener('click', () => window.islandAPI.updateConfig({ gameAutoDnd: !(state.config.gameAutoDnd !== false) }));
swAutostart.addEventListener('click', () => window.islandAPI.updateConfig({ autoStart: !state.config.autoStart }));
if (swResetNotify) {
  swResetNotify.addEventListener('click', () => window.islandAPI.updateConfig({ notifyOnReset: !(state.config.notifyOnReset !== false) }));
}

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

// Card actions (shared between Overview cards and Radar tab)
async function handleCardAction(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'manage') btnManageAccounts.click();
  else if (action === 'add') btnAddAccount.click();
  else if (action === 'retry') {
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
}
cardsEl.addEventListener('click', handleCardAction);
if (radarViewEl) radarViewEl.addEventListener('click', handleCardAction);

// Direct Drag-and-Drop Card Reordering inside the Dynamic Island!
cardsEl.addEventListener('dragstart', (e) => {
  const card = e.target.closest('.card[data-account]');
  if (!card) return;
  dragCardId = card.dataset.account;
  e.dataTransfer.setData('text/plain', dragCardId);
  card.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
});

cardsEl.addEventListener('dragover', (e) => {
  if (!dragCardId) return;
  e.preventDefault();
  const card = e.target.closest('.card[data-account]');
  if (card?.classList.contains('drag-over')) return;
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
  if (state.config.layout?.groupByCategory) {
    window.islandAPI.updateConfig({ layout: { groupByCategory: false } });
  }
});

cardsEl.addEventListener('dragend', () => {
  dragCardId = null;
  cardsEl.querySelectorAll('.card').forEach((c) => c.classList.remove('drag-over', 'dragging'));
  renderCardsArea();
});

// The layers keep their natural size during the spring, so text never reflows
// at intermediate widths. Only the actual hit surface animates.
const contentObserver = new ResizeObserver(() => {
  islandEl.style.setProperty('--panel-height', expandedView.offsetHeight + 'px');
  islandEl.style.setProperty('--pill-width', compactBarEl.offsetWidth + 'px');
  reportIslandRect();
});
contentObserver.observe(expandedView);
contentObserver.observe(compactBarEl);
window.addEventListener('resize', () => {
  renderCompact();
  reportIslandRect();
});

// Resize observer for pixel-accurate click-through hit box
const ro = new ResizeObserver(() => reportIslandRect());
ro.observe(islandEl);
islandEl.addEventListener('transitionend', (event) => {
  if (event.target === islandEl) reportIslandRect();
});

// Smooth 1-second in-place countdown tick (no DOM rebuilds)
setInterval(tickLiveCountdowns, 1000);

function formatEtaDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return min + '分';
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return h + '时' + (m ? m + '分' : '');
  const d = Math.floor(h / 24);
  return d + '天' + (h % 24 ? (h % 24) + '时' : '');
}

let etaFetchInFlight = false;
function refreshEtaMap() {
  if (!window.islandAPI.getEtaMap || etaFetchInFlight) return;
  etaFetchInFlight = true;
  window.islandAPI.getEtaMap().then((next) => {
    if (next && typeof next === 'object') {
      // Compare a coarse signature (rate + 5-minute ETA bucket) so we only re-render on meaningful change.
      const sig = (m) => JSON.stringify(Object.entries(m || {}).map(([id, wins]) => [id, Object.entries(wins).map(([w, e]) => [w, e.ratePerHour, Math.round(e.etaMs / 300_000), e.willExhaustBeforeReset])]));
      const changed = sig(next) !== sig(etaMap);
      etaMap = next;
      if (changed && state.mode === 'expanded' && !tokenView.active()) {
        cardKey = '';
        renderCardsArea();
      }
    }
  }).catch(() => {}).finally(() => { etaFetchInFlight = false; });
}

window.islandAPI.onUsageUpdate((payload) => {
  state.providers = payload.providers || [];
  state.pluginErrors = payload.pluginErrors || [];
  state.storageWarning = payload.storageWarning;
  state.config = { ...state.config, ...(payload.config || {}) };
  state.updatedAt = payload.updatedAt || state.updatedAt;
  renderAll();
  refreshEtaMap();
  tokenView.onProvidersUpdate?.();
});

window.islandAPI.onModeChange(({ mode }) => {
  const prevMode = state.mode;
  state.mode = mode;
  tokenView.setVisible(mode === 'expanded');
  if (mode !== 'expanded') settingsOpen = false;
  islandEl.classList.remove('state-hidden', 'state-compact', 'state-expanded');
  islandEl.classList.add('state-' + mode);
  if (mode === 'expanded') {
    footerUpdatedEl.textContent = formatRelativeTime(footerUpdatedEl.dataset.updatedAt);
    if (prevMode !== 'expanded' && !tokenView.active() && !radarOpen) {
      clearTimeout(enterAnimTimer);
      cardsEl.classList.remove('is-entering');
      void cardsEl.offsetWidth;
      cardsEl.classList.add('is-entering');
      enterAnimTimer = setTimeout(() => cardsEl.classList.remove('is-entering'), 540);
    }
  } else {
    clearTimeout(enterAnimTimer);
    cardsEl.classList.remove('is-entering');
  }
  renderSettings();
  reportIslandRect();
});

window.islandAPI.onAlert((alert) => {
  const isReset = alert.kind === 'reset';
  alertPillEl.classList.toggle('is-ok', isReset);
  alertPillEl.textContent = isReset
    ? `${alert.providerName}${alert.windowTitle ? ' · ' + alert.windowTitle : ''} 已重置，可继续使用`
    : `${alert.providerName}${alert.windowTitle ? ' · ' + alert.windowTitle : ''} 已用 ${Math.round(alert.usedPercent)}%`;
  alertPillEl.classList.add('hidden');
  void alertPillEl.offsetWidth;
  alertPillEl.classList.remove('hidden');
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => alertPillEl.classList.add('hidden'), 12_000);
});

function handleMagpieLive(live) {
  magpieLive = live;
  tokenView.setLive(live);
  renderCompact();
  if (state.mode === 'compact') reportIslandRect();
}

window.islandAPI.onMagpieLive?.(handleMagpieLive);
window.islandAPI.getMagpieLive?.().then(handleMagpieLive).catch(() => {});

window.islandAPI.getInitialState().then((initial) => {
  state = { ...state, ...initial };
  tokenView.setVisible(state.mode === 'expanded');
  renderAll();
  refreshEtaMap();
});

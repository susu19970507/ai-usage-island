'use strict';

window.IslandTokens = (() => {
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  const exact = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
  const time = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const volume = v => v.input + v.output;
  const fmt = n => compact.format(n);

  const PROVIDER_META = {
    anthropic: { name: 'Anthropic', color: '#d97757' },
    claude: { name: 'Claude', color: '#d97757' },
    openai: { name: 'OpenAI', color: '#10a37f' },
    codex: { name: 'Codex', color: '#10a37f' },
    google: { name: 'Google', color: '#4285f4' },
    gemini: { name: 'Gemini', color: '#8b5cf6' },
    antigravity: { name: 'Antigravity', color: '#4285f4' },
    deepseek: { name: 'DeepSeek', color: '#3b82f6' },
    minimax: { name: 'MiniMax', color: '#f43f5e' },
    kimi: { name: 'Kimi', color: '#0ea5e9' },
    moonshot: { name: 'Moonshot', color: '#0ea5e9' },
    zai: { name: '智谱 GLM', color: '#2563eb' },
    zhipu: { name: '智谱 GLM', color: '#2563eb' },
    glm: { name: '智谱 GLM', color: '#2563eb' },
    openrouter: { name: 'OpenRouter', color: '#a855f7' },
    opencode: { name: 'OpenCode', color: '#06b6d4' },
    siliconflow: { name: '硅基流动', color: '#7c3aed' },
    cursor: { name: 'Cursor', color: '#06b6d4' },
    copilot: { name: 'Copilot', color: '#6366f1' },
    mimo: { name: '小米 MiMo', color: '#f97316' },
    traecn: { name: 'Trae CN', color: '#10b981' },
    workbuddy: { name: 'WorkBuddy', color: '#14b8a6' },
    'wps-lingxi': { name: 'WPS 灵犀', color: '#38bdf8' },
    raccoon: { name: 'Raccoon', color: '#f59e0b' },
    qwen: { name: '通义千问', color: '#6366f1' },
    volcengine: { name: '火山引擎', color: '#3b82f6' },
    doubao: { name: '豆包', color: '#3b82f6' },
  };

  function providerInfo(slug) {
    const key = String(slug || '').toLowerCase();
    if (PROVIDER_META[key]) return PROVIDER_META[key];
    for (const [k, meta] of Object.entries(PROVIDER_META)) {
      if (key.includes(k)) return { name: slug, color: meta.color };
    }
    return { name: slug || '其他网关', color: '' };
  }

  function cacheHitRate(v) {
    const denom = (v.input || 0) + (v.cacheRead || 0);
    return denom > 0 && (v.cacheRead || 0) > 0 ? (v.cacheRead * 100) / denom : null;
  }

  function formatLatency(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    return ms >= 1000 ? (ms / 1000).toFixed(ms >= 10000 ? 1 : 2) + 's' : Math.round(ms) + 'ms';
  }

  function formatAgo(atMs, now = Date.now()) {
    if (!Number.isFinite(atMs)) return '';
    const sec = Math.max(0, Math.floor((now - atMs) / 1000));
    if (sec < 3) return '刚刚';
    if (sec < 60) return sec + '秒前';
    const min = Math.floor(sec / 60);
    if (min < 60) return min + '分前';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + '时前';
    return Math.floor(hr / 24) + '天前';
  }

  function shortModelName(name) {
    const clean = String(name || '').trim();
    if (clean.length <= 14) return clean;
    return clean.replace(/^(claude|gemini|openai|deepseek|minimax|qwen)[-\s]+/i, '').slice(0, 14);
  }

  function windowName(w) {
    if (w.name === 'Daily pool') return '每日积分池';
    if (w.name === 'Credits') return '积分总计';
    if (/^Today( \(\d+\))?$/.test(w.name)) return '今日额度';
    return w.name;
  }

  function quotaText(w) {
    if (w.unlimited) return '不限量';
    if (w.percent != null) return '余 ' + exact.format(+w.percent.toFixed(1)) + '%';
    const unit = w.unit === 'credits' ? '积分' : w.unit;
    return '余 ' + exact.format(w.left) + (w.limit ? ' / ' + exact.format(w.limit) : '') + (unit ? ' ' + unit : '');
  }

  function windowLeftPercent(w) {
    if (!w || w.unlimited) return 100;
    if (w.percent != null) return w.percent;
    if (w.limit > 0 && w.left != null) return (100 * w.left) / w.limit;
    return null;
  }

  function toneForLeft(left, expired) {
    if (expired || left == null) return 'muted';
    if (left <= 15) return 'danger';
    if (left <= 40) return 'warn';
    return 'ok';
  }

  function quotaSummary(m, now) {
    const accounts = m.accounts.filter(a => a.quota);
    if (!accounts.length) return { text: '未报告额度', tone: 'muted', sortVal: -1 };

    const fresh = accounts.filter(a => a.quota.at && now - a.quota.at <= 3600000 && a.quota.at <= now + 60000);
    if (m.accounts.length > 1 && accounts.length > 1) {
      let minLeft = Infinity;
      for (const a of fresh) {
        const w = a.quota.windows.find(x => x.scope) || a.quota.windows[0];
        if (!w || (w.resetsAt && w.resetsAt <= now)) continue;
        const lp = windowLeftPercent(w);
        if (lp != null && lp < minLeft) minLeft = lp;
      }
      const hasMin = Number.isFinite(minLeft);
      const tone = !fresh.length ? 'warn' : hasMin ? toneForLeft(minLeft, false) : 'ok';
      const suffix = hasMin ? ' · 最低余 ' + exact.format(+minLeft.toFixed(1)) + '%' : '';
      return { text: accounts.length + ' 账号' + suffix, tone, sortVal: hasMin ? minLeft : 101 };
    }

    const first = accounts[0].quota;
    const win = first.windows.find(w => w.scope) || first.windows[0];
    if (!first.at || now - first.at > 3600000 || first.at > now + 60000) {
      return { text: '历史额度', tone: 'warn', sortVal: -0.5 };
    }
    if (!win) {
      return first.balance
        ? { text: '余额 ' + first.balance, tone: 'balance', sortVal: 101 }
        : { text: '未报告额度', tone: 'muted', sortVal: -1 };
    }
    if (win.resetsAt && win.resetsAt <= now) return { text: '额度待更新', tone: 'ok', sortVal: 100 };

    const left = windowLeftPercent(win);
    const tone = win.unlimited ? 'ok' : toneForLeft(left, false);
    const scope = win.scope ? '模型' : '共享';
    const label = scope + (first.windows.length > 1 ? ' ' + windowName(win) : '') + ' · ' + quotaText(win);
    return { text: label, tone, sortVal: left ?? 101 };
  }

  const SOURCES = [
    { id: 'all', label: '全部汇总', tabLabel: '汇总', color: '#ffc56c', isAll: true, footer: '全部来源 · 跨渠道总账（点击来源卡可勾选/排除）', missing: '尚未读取到任何本机 Token 来源，请检查网关或客户端日志。' },
    { id: 'magpie', label: 'Magpie 网关', tabLabel: 'Magpie', color: '#87e8ff', footer: 'Magpie · 本机网关', missing: '未找到 Magpie 记录，请检查本机用量目录。' },
    { id: 'codex', label: 'Codex 本机', tabLabel: 'Codex', color: '#10a37f', footer: 'Codex · 本机日志（不含云端）', missing: '未找到本机 Codex 会话日志（~/.codex/sessions）。' },
    { id: 'antigravity', label: 'Antigravity', tabLabel: 'Antigravity', color: '#4285f4', footer: 'Antigravity · 本机历史（非公开格式）', missing: '未找到本机 Antigravity 对话历史数据库。' },
    { id: 'gemini-trend', label: 'Gemini 趋势', tabLabel: 'Gemini', color: '#8b5cf6', optional: true, isTrend: true, providerId: 'gemini', footer: 'Gemini Pro · 被动记录本机百分比趋势（0 额外请求）', missing: '等待 Gemini Pro 首次刷新后自动开始记录百分比趋势。' },
    { id: 'claude', label: 'Claude Code', tabLabel: 'Claude', color: '#d97757', optional: true, footer: 'Claude Code · 本机日志（~/.claude/projects）', missing: '未找到本机 Claude Code 会话日志。' },
    { id: 'gemini', label: 'Gemini CLI', tabLabel: 'Gemini CLI', color: '#8b5cf6', optional: true, footer: 'Gemini CLI · 本机日志（~/.gemini/tmp）', missing: '未找到本机 Gemini CLI 会话日志。' },
    { id: 'opencode', label: 'OpenCode', tabLabel: 'OpenCode', color: '#06b6d4', optional: true, footer: 'OpenCode · 本机日志（opencode.db）', missing: '未找到本机 OpenCode 会话数据库或日志。' },
  ];

  function buildProviderQuotaAccounts(sourceId, model, providers) {
    const targetMap = { codex: 'codex', antigravity: 'antigravity', claude: 'claude', gemini: 'gemini' };
    const targetPid = targetMap[sourceId];
    if (!targetPid) return [];
    const matching = (providers || []).filter((p) => p.enabled && p.providerId === targetPid && p.snapshot?.ok);
    if (!matching.length) return [];

    const lowerModel = String(model.model || '').toLowerCase();
    const isThirdParty = lowerModel.includes('claude') || lowerModel.includes('gpt');
    const isSonnet = lowerModel.includes('sonnet');
    const isOpus = lowerModel.includes('opus');

    return matching.map((p, idx) => {
      const snap = p.snapshot;
      const rawWins = Array.isArray(snap.windows) ? snap.windows : [];
      const wins = rawWins
        .filter((w) => {
          const title = String(w.title || '').toLowerCase();
          if (sourceId === 'antigravity') {
            if (isThirdParty) return title.includes('claude') || title.includes('gpt');
            return title.includes('gemini') || (!title.includes('claude') && !title.includes('gpt'));
          }
          if (sourceId === 'claude') {
            if (title.includes('sonnet') && !isSonnet) return false;
            if (title.includes('opus') && !isOpus) return false;
          }
          return true;
        })
        .map((w) => {
          const resetMs = w.resetsAt ? Date.parse(w.resetsAt) : null;
          const hasPct = typeof w.usedPercent === 'number' && Number.isFinite(w.usedPercent);
          const cleanName = sourceId === 'antigravity'
            ? String(w.title || '').replace(/^(?:Gemini|Claude\/GPT)\s*·\s*/i, '') || w.title
            : (w.title || '额度');
          return {
            name: cleanName,
            unit: '',
            scope: sourceId === 'antigravity' ? (isThirdParty ? 'Claude/GPT' : 'Gemini') : '',
            resetsAt: Number.isFinite(resetMs) ? resetMs : null,
            percent: hasPct ? Math.max(0, Math.min(100, 100 - w.usedPercent)) : null,
            left: !hasPct && Number.isFinite(w.remainingAmount) ? w.remainingAmount : null,
          };
        })
        .filter((w) => w.percent != null || w.left != null);

      const at = snap.updatedAt ? Date.parse(snap.updatedAt) : null;
      const balance = typeof snap.credits === 'number' ? '$' + snap.credits.toFixed(2) : (snap.balance?.display || null);
      if (!wins.length && !balance) return null;
      return {
        ...model,
        quota: {
          slot: idx + 1,
          label: matching.length > 1 ? p.name : '',
          at: Number.isFinite(at) ? at : Date.now(),
          balance,
          windows: wins,
        },
      };
    }).filter(Boolean);
  }

  function create({ escapeHtml: esc, glyph, formatLiveCountdown, reportIslandRect, getProviders, closeSettings, onEnterTokens, onExitToOverview }) {
    const byId = id => document.getElementById(id);
    const panel = byId('token-view');
    const range = byId('token-range');
    const status = byId('token-status');
    const sourceLabel = byId('token-source-label');
    const refreshButton = byId('btn-refresh');
    const tokens = byId('btn-tokens');
    const overview = byId('btn-overview');
    const active = () => !panel.hidden;

    let source = 'all';         // 'all' | 'magpie' | 'codex' | 'antigravity' | 'gemini-trend' | 'claude' | 'gemini' | 'opencode'
    let detectedSources = {};
    const allExcluded = new Set();
    let days = 1;
    let chartMetric = 'tokens'; // 'tokens' | 'cache' | 'calls'
    let trendWindowId = '';     // selected window id inside trend view
    let trendSlot = 0;          // selected account slot inside trend view
    let ratePanelOpen = false;  // collapsible exchange rate & custom model pricing editor
    let providerFilter = 'all'; // 'all' | '__quota__' | <provider slug>
    let sortBy = 'tokens';      // 'tokens' | 'cost' | 'calls' | 'cache' | 'quota'
    let currency = 'USD';       // 'USD' | 'CNY'
    let cnyPerUsd = 7.2;
    let customPrices = {};
    try {
      const saved = window.localStorage?.getItem('ai-usage-island.currency');
      if (saved === 'USD' || saved === 'CNY') currency = saved;
      const savedPricing = JSON.parse(window.localStorage?.getItem('ai-usage-island.pricing') || 'null');
      if (savedPricing && typeof savedPricing === 'object') {
        const rate = Number(savedPricing.cnyPerUsd);
        if (Number.isFinite(rate) && rate > 0 && rate < 100) cnyPerUsd = rate;
        if (savedPricing.customPrices && typeof savedPricing.customPrices === 'object') {
          customPrices = savedPricing.customPrices;
        }
      }
    } catch { /* ignore storage errors */ }
    function savePricingPrefs() {
      try {
        window.localStorage?.setItem('ai-usage-island.pricing', JSON.stringify({ cnyPerUsd, customPrices }));
      } catch { /* ignore */ }
    }
    let searchQuery = '';
    const cacheBySource = Object.create(null);
    let data;
    let live;
    let lastLiveAt = 0;
    let liveRefreshTimer = null;
    let visible = false;
    let loading = false;
    let reqSeq = 0;
    let interval;

    const pricing = window.IslandPricing || null;
    const modelKey = (m) => (pricing?.modelKey ? pricing.modelKey(m) : JSON.stringify([m?._source || '', m?.provider, m?.model]));
    const pricingOpts = (srcId = source) => ({
      separateReasoning: pricing?.isSeparateReasoningSource
        ? pricing.isSeparateReasoningSource(srcId)
        : (srcId === 'antigravity' || srcId === 'gemini' || srcId === 'opencode'),
      customPrices,
    });
    const fmtCost = (usd) => (pricing ? pricing.formatCost(usd, currency, cnyPerUsd) : '');

    function costBreakdownTip(est, { rates = null, partial = false, pricedCount = 0, totalCount = 0, separateReasoning = pricingOpts().separateReasoning } = {}) {
      if (!est || !pricing) return '';
      const lines = ['按官方 API 标准单价预估（仅供参考，非订阅实际扣费）'];
      if (rates) lines.push(pricing.formatRateCard(rates));
      const parts = [];
      if (est.inputUsd > 0) parts.push('输入 ' + fmtCost(est.inputUsd));
      if (est.outputUsd > 0) parts.push((separateReasoning ? '输出含推理 ' : '输出 ') + fmtCost(est.outputUsd));
      if (est.cacheReadUsd > 0) parts.push('缓存读 ' + fmtCost(est.cacheReadUsd));
      if (est.cacheWriteUsd > 0) parts.push('缓存写 ' + fmtCost(est.cacheWriteUsd));
      if (parts.length) lines.push(parts.join(' · '));
      if (est.cacheSavedUsd >= 0.01) lines.push('缓存命中预计节省 ' + fmtCost(est.cacheSavedUsd));
      if (partial) lines.push(`已匹配 ${pricedCount} / ${totalCount} 个模型（未公开定价模型未计入）`);
      return lines.join('\n');
    }

    function sourceMeta(id = source) {
      return SOURCES.find((s) => s.id === id) || SOURCES[0];
    }

    function hasEnabledProvider(pid) {
      return Boolean(getProviders && (getProviders() || []).some((p) => p.enabled && p.providerId === pid));
    }

    function visibleSources() {
      return SOURCES.filter((s) => {
        if (!s.optional) return true;
        if (s.isTrend) return hasEnabledProvider(s.providerId) || source === s.id;
        return detectedSources[s.id] || source === s.id;
      });
    }

    function sourceTabsHtml() {
      const list = visibleSources();
      const compact = list.length > 3;
      const multiClass = compact ? ' is-multi' : '';
      return `<div class="tk-sources${multiClass}" role="tablist" aria-label="Token 数据来源">${list.map((s) =>
        `<button class="tk-src-btn" role="tab" data-source="${s.id}" aria-selected="${source === s.id}" title="${esc(s.label)}"><span class="tk-pdot" style="background:${s.color}"></span>${esc(compact ? (s.tabLabel || s.label) : s.label)}</button>`
      ).join('')}</div>`;
    }

    async function refreshDetectedSources() {
      if (!window.islandAPI.getLocalSources) return;
      try {
        const next = await window.islandAPI.getLocalSources();
        if (!next || typeof next !== 'object') return;
        const prevKey = JSON.stringify(visibleSources().map((s) => s.id));
        detectedSources = next;
        const nextKey = JSON.stringify(visibleSources().map((s) => s.id));
        if (active() && prevKey !== nextKey) render(false);
      } catch { /* ignore */ }
    }

    function tokenSourcesList() {
      return visibleSources().filter((s) => !s.isAll && !s.isTrend);
    }

    function activeLiveRecord() {
      if (source === 'magpie') return live?.ok && live.latest ? live : null;
      if (source === 'all') {
        const now = Date.now();
        if (live?.ok && live.latest && !allExcluded.has('magpie') && now - live.latest.at <= 60_000) {
          return { ...live, _source: 'magpie' };
        }
        let best = null;
        if (live?.ok && live.latest && !allExcluded.has('magpie')) {
          best = { ...live, _source: 'magpie' };
        }
        for (const s of tokenSourcesList()) {
          if (allExcluded.has(s.id) || s.id === 'magpie') continue;
          const cached = cacheBySource[s.id];
          if (cached?.ok && cached.latest && (!best || cached.latest.at > best.latest.at)) {
            best = { ok: true, latest: cached.latest, rolling: null, _source: s.id };
          }
        }
        return best;
      }
      if (data?.ok && data.latest) return { ok: true, latest: data.latest, rolling: null, _source: source };
      return null;
    }

    function liveStripHtml(now = Date.now()) {
      const rec = activeLiveRecord();
      if (!rec || !rec.latest) return '';
      const latest = rec.latest;
      const rolling = rec.rolling;
      const liveSrc = rec._source || source;
      const isLive = now - latest.at <= 60_000;
      const pInfo = providerInfo(latest.provider);
      const spd = latest.tokPerSec ?? rolling?.tokPerSec ?? null;
      const rollSpd = rolling?.calls > 1 && rolling?.tokPerSec ? rolling.tokPerSec : null;
      const latestEst = pricing ? pricing.estimateModelCost(latest, pricingOpts(liveSrc)) : null;
      const subParts = [];
      if (latest.output > 0) subParts.push('本轮输出 +' + fmt(latest.output));
      if (latestEst && latestEst.totalUsd > 0) subParts.push('约 ' + fmtCost(latestEst.totalUsd));
      if (latest.ttftMs) subParts.push('首字 ' + formatLatency(latest.ttftMs));
      if (rollSpd != null) subParts.push(`近1分 ${rolling.calls}次 · 均 ${rollSpd} t/s`);
      else if (rolling?.calls > 1) subParts.push(`近1分 ${rolling.calls} 次`);
      else if (latest.cacheRead > 0 && source !== 'magpie') subParts.push('缓存读 ' + fmt(latest.cacheRead));
      const tip = [
        pInfo.name,
        latest.model,
        spd != null ? `本轮速率 ${spd} tok/s` : '',
        rollSpd != null ? `近1分均速 ${rollSpd} tok/s` : '',
        latest.ttftMs ? `首字延迟 ${formatLatency(latest.ttftMs)}` : '',
        latestEst?.rates ? pricing.formatRateCard(latestEst.rates) : '',
      ].filter(Boolean).join(' · ');
      const dotStyle = pInfo.color ? ` style="background:${pInfo.color}"` : '';
      return `<div class="tk-live-strip ${isLive ? 'is-active' : ''}" id="tk-live-strip" data-live-at="${latest.at}" title="${esc(tip)}">
        <div class="tk-live-top">
          <div class="tk-live-left">
            <span class="tk-live-dot ${isLive ? 'is-live' : ''}" aria-hidden="true"></span>
            <span class="tk-live-tag">${isLive ? '活跃' : '最近'}</span>
            <span class="tk-pdot"${dotStyle} aria-hidden="true"></span>
            <b class="tk-live-model">${esc(latest.model)}</b>
          </div>
          <div class="tk-live-right">
            ${spd != null ? `<span class="tk-live-spd">${spd} t/s</span>` : ''}
            <span class="tk-live-ago" id="tk-live-ago">${esc(formatAgo(latest.at, now))}</span>
          </div>
        </div>
        ${subParts.length ? `<div class="tk-live-sub">${esc(subParts.join(' · '))}</div>` : ''}
      </div>`;
    }

    function patchLiveStrip(now = Date.now()) {
      if (!active()) return;
      const html = liveStripHtml(now);
      const existing = byId('tk-live-strip');
      if (!html) {
        if (existing) { existing.remove(); reportIslandRect(); }
        return;
      }
      if (existing) {
        const tmp = document.createElement('div');
        tmp.innerHTML = html;
        existing.replaceWith(tmp.firstElementChild);
      } else {
        const tabs = panel.querySelector('.tk-sources');
        if (tabs) tabs.insertAdjacentHTML('afterend', html);
        else if (panel.firstElementChild) panel.insertAdjacentHTML('afterbegin', html);
        reportIslandRect();
      }
    }

    function tickLive(now = Date.now()) {
      const rec = activeLiveRecord();
      if (!active() || !rec?.latest) return;
      const strip = byId('tk-live-strip');
      if (!strip) return;
      const isLive = now - rec.latest.at <= 60_000;
      const wasLive = strip.classList.contains('is-active');
      if (isLive !== wasLive) {
        patchLiveStrip(now);
        return;
      }
      const agoEl = byId('tk-live-ago');
      if (agoEl) {
        const next = formatAgo(rec.latest.at, now);
        if (agoEl.textContent !== next) agoEl.textContent = next;
      }
    }

    function setLive(nextLive) {
      const prevAt = lastLiveAt;
      live = nextLive;
      const nextAt = nextLive?.ok && nextLive.latest ? nextLive.latest.at : 0;
      if (nextAt > lastLiveAt) lastLiveAt = nextAt;
      if (active() && (source === 'magpie' || (source === 'all' && !allExcluded.has('magpie')))) {
        patchLiveStrip(Date.now());
        if (visible && nextAt > prevAt && prevAt > 0) {
          clearTimeout(liveRefreshTimer);
          const snapSrc = source;
          liveRefreshTimer = setTimeout(() => {
            if (visible && active() && source === snapSrc) refresh(snapSrc);
          }, 2200);
        }
      }
    }

    function bucketValue(v) {
      if (chartMetric === 'cache') return v.cacheRead || 0;
      if (chartMetric === 'calls') return v.calls || 0;
      return volume(v);
    }

    function formatShortDate(ms) {
      if (!Number.isFinite(ms)) return '';
      const d = new Date(ms);
      return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    }

    function monthBucketLabel(i, refMs) {
      const ref = new Date(refMs || Date.now());
      const d = new Date(ref.getFullYear(), ref.getMonth() - (11 - i), 1);
      return d.getFullYear() === ref.getFullYear()
        ? (d.getMonth() + 1) + '月'
        : String(d.getFullYear()).slice(2) + '/' + (d.getMonth() + 1);
    }

    function bucketLabel(i) {
      if (days === 1) return String(i).padStart(2, '0') + ':00';
      const refMs = data?.readAt || Date.now();
      if (days === 0) return monthBucketLabel(i, refMs);
      const d = new Date(refMs);
      d.setDate(d.getDate() - days + 1 + i);
      return (d.getMonth() + 1) + '/' + d.getDate();
    }

    function defaultReadout(p) {
      const peak = Math.max(0, ...p.series.map(bucketValue));
      const unit = chartMetric === 'calls' ? ' 次' : '';
      const parts = [];
      if (days === 0 && p.firstAt) parts.push('累计自 ' + formatShortDate(p.firstAt));
      if (peak > 0) parts.push((days === 0 ? '月峰 ' : '峰值 ') + (chartMetric === 'calls' ? exact.format(peak) : fmt(peak)) + unit);
      else parts.push(days === 1 ? '按小时统计' : (days === 0 ? '近 12 个月趋势' : `近 ${days} 天统计`));
      if (p.avgTtftMs) parts.push('首字 ' + formatLatency(p.avgTtftMs));
      if (p.tokPerSec) parts.push(p.tokPerSec + ' t/s');
      return parts.join(' · ');
    }

    function barReadout(v, i) {
      const lbl = bucketLabel(i);
      const parts = [lbl];
      if (chartMetric === 'cache') {
        parts.push('缓存 ' + fmt(v.cacheRead || 0));
        if (volume(v) > 0) parts.push('用量 ' + fmt(volume(v)));
      } else if (chartMetric === 'calls') {
        parts.push(exact.format(v.calls || 0) + ' 次调用');
        if (volume(v) > 0) parts.push('用量 ' + fmt(volume(v)));
      } else {
        parts.push('输入 ' + fmt(v.input));
        parts.push('输出 ' + fmt(v.output));
        if (v.cacheRead > 0) parts.push('缓存 ' + fmt(v.cacheRead));
      }
      if (chartMetric !== 'calls' && v.calls > 0) parts.push(exact.format(v.calls) + ' 次');
      return parts.join(' · ');
    }

    function chart(period) {
      const peak = Math.max(1, ...period.series.map(bucketValue));
      const axis = [];
      const marks = days === 1 ? [0, 6, 12, 18, 23] : days === 0 ? [0, 3, 6, 9, 11] : days === 7 ? [0, 2, 4, 6] : [0, 7, 14, 21, 29];
      const nowIdx = days === 1 ? new Date(data?.readAt || Date.now()).getHours() : period.series.length - 1;
      const bars = period.series.map((v, i) => {
        const lbl = bucketLabel(i);
        const isNow = i === nowIdx;
        if (marks.includes(i)) axis.push(`<span class="${isNow ? 'is-now' : ''}">${lbl}</span>`);
        const val = bucketValue(v);
        const tip = lbl + ' · 输入 ' + exact.format(v.input) + ' · 输出 ' + exact.format(v.output) +
          (v.cacheRead ? ' · 缓存 ' + exact.format(v.cacheRead) : '') +
          (v.calls ? ' · ' + exact.format(v.calls) + ' 次' : '');
        let inner = '';
        if (chartMetric === 'tokens') {
          const outH = v.output > 0 ? Math.max(2, (100 * v.output) / peak) : 0;
          const inH = v.input > 0 ? Math.max(2, (100 * v.input) / peak) : 0;
          const scale = outH + inH > 100 ? 100 / (outH + inH) : 1;
          inner = `<i style="height:${(outH * scale).toFixed(2)}%"></i><b style="height:${(inH * scale).toFixed(2)}%"></b>`;
        } else {
          const h = val > 0 ? Math.max(4, (100 * val) / peak) : 0;
          inner = `<b class="is-${chartMetric}" style="height:${Math.min(100, h).toFixed(2)}%"></b>`;
        }
        const bi = Math.min(14, Math.round((i / Math.max(1, period.series.length - 1)) * 14));
        return `<span class="tk-bar ${isNow ? 'is-now' : ''} ${val > 0 ? 'has-val' : ''}" data-bar-idx="${i}" style="--bi:${bi}" title="${esc(tip)}">${inner}</span>`;
      });
      return `
        <div class="tk-chart-head">
          <span class="tk-readout" id="tk-readout">${esc(defaultReadout(period))}</span>
          <div class="tk-metric-seg" role="group" aria-label="趋势指标">
            <button data-metric="tokens" aria-pressed="${chartMetric === 'tokens'}">用量</button>
            <button data-metric="cache" aria-pressed="${chartMetric === 'cache'}">缓存</button>
            <button data-metric="calls" aria-pressed="${chartMetric === 'calls'}">次数</button>
          </div>
        </div>
        <div class="tk-chart metric-${chartMetric}" role="img" aria-label="${days === 1 ? '按小时' : (days === 0 ? '按月' : '按天')}趋势图">${bars.join('')}</div>
        <div class="tk-axis" aria-hidden="true">${axis.join('')}</div>`;
    }

    function summary(p, costEst) {
      const total = volume(p);
      const hit = cacheHitRate(p);
      const avgPerCall = p.calls > 0 ? total / p.calls : 0;
      const legendItems = [
        `<span class="lg-in" title="输入 ${exact.format(p.input)}">输入 <b>${fmt(p.input)}</b></span>`,
        `<span class="lg-out" title="输出 ${exact.format(p.output)}">输出 <b>${fmt(p.output)}</b></span>`,
      ];
      if (p.reasoning > 0) {
        legendItems.push(`<span class="lg-reason" title="推理/思考 Token ${exact.format(p.reasoning)}（单列统计）">推理 <b>${fmt(p.reasoning)}</b></span>`);
      }
      legendItems.push(
        `<span class="lg-cache" title="缓存读取 ${exact.format(p.cacheRead)}${p.cacheWrite ? ' · 缓存写入 ' + exact.format(p.cacheWrite) : ''}，不计入总量">缓存读 <b>${fmt(p.cacheRead)}</b></span>`
      );
      if (p.cacheWrite > 0) {
        legendItems.push(`<span class="lg-cache" title="缓存写入 ${exact.format(p.cacheWrite)}">缓存写 <b>${fmt(p.cacheWrite)}</b></span>`);
      }

      let costRowHtml = '';
      let ratePanelHtml = '';
      const hasModels = Array.isArray(p.models) && p.models.length > 0;
      if (costEst && costEst.pricedCount > 0 && costEst.totalUsd != null) {
        const costTip = costBreakdownTip(costEst, {
          partial: costEst.partial,
          pricedCount: costEst.pricedCount,
          totalCount: costEst.totalCount,
        }) + '\n点击切换 USD / CNY 显示';
        const noteParts = [];
        if (costEst.cacheSavedUsd >= 0.01) noteParts.push('缓存省 ' + fmtCost(costEst.cacheSavedUsd));
        if (costEst.partial) noteParts.push(`已估 ${costEst.pricedCount}/${costEst.totalCount}`);
        costRowHtml = `<div class="tk-cost-row">
          <button type="button" class="tk-cost-pill" id="tk-cost-toggle" title="${esc(costTip)}">
            <span class="tk-cost-label">API 预估</span>
            <b>≈ ${esc(fmtCost(costEst.totalUsd))}${costEst.partial ? '+' : ''}</b>
            <span class="tk-cost-cur">${currency === 'USD' ? 'USD⇄¥' : 'CNY⇄$'}</span>
          </button>
          <div class="tk-cost-actions">
            ${noteParts.length ? `<span class="tk-cost-note" title="${esc(costTip)}">${esc(noteParts.join(' · '))}</span>` : ''}
            <button type="button" class="tk-mini-btn ${ratePanelOpen ? 'is-on' : ''}" id="tk-rate-btn" title="汇率与自定义模型单价">费率</button>
            ${hasModels ? `<button type="button" class="tk-mini-btn" id="tk-export-md" title="复制 Markdown 日报">日报</button><button type="button" class="tk-mini-btn" id="tk-export-csv" title="导出 CSV 账单">CSV</button>` : ''}
          </div>
        </div>`;
      } else if (hasModels) {
        costRowHtml = `<div class="tk-cost-row">
          <span class="tk-cost-note">暂无匹配单价</span>
          <div class="tk-cost-actions">
            <button type="button" class="tk-mini-btn ${ratePanelOpen ? 'is-on' : ''}" id="tk-rate-btn" title="汇率与自定义模型单价">费率</button>
            <button type="button" class="tk-mini-btn" id="tk-export-md" title="复制 Markdown 日报">日报</button>
            <button type="button" class="tk-mini-btn" id="tk-export-csv" title="导出 CSV 账单">CSV</button>
          </div>
        </div>`;
      }

      if (ratePanelOpen && pricing) {
        const unpriced = [];
        const seenUnp = new Set();
        for (const m of p.models || []) {
          if (costEst?.byModel?.get(modelKey(m))) continue;
          const norm = pricing.normalizeModelId(m.model);
          if (norm && !seenUnp.has(norm)) {
            seenUnp.add(norm);
            unpriced.push({ raw: m.model, norm });
          }
          if (unpriced.length >= 6) break;
        }
        const customEntries = Object.entries(customPrices);
        ratePanelHtml = `<div class="tk-rate-panel" id="tk-rate-panel">
          <div class="tk-rate-row">
            <span>汇率 1 USD =</span>
            <input type="number" id="tk-fx-input" step="0.01" min="0.1" max="99" value="${esc(cnyPerUsd)}" />
            <span>CNY</span>
            <button type="button" class="tk-mini-btn is-on" id="tk-fx-save">保存</button>
          </div>
          <div class="tk-rate-add">
            <input type="text" id="tk-cp-model" placeholder="模型名 (如 gemini-helium)" />
            <input type="number" id="tk-cp-in" step="0.01" min="0" placeholder="输入$" />
            <input type="number" id="tk-cp-out" step="0.01" min="0" placeholder="输出$" />
            <input type="number" id="tk-cp-cr" step="0.01" min="0" placeholder="缓存$" />
            <button type="button" class="tk-mini-btn is-on" id="tk-cp-add">添加</button>
          </div>
          ${unpriced.length ? `<div class="tk-unp-chips">${unpriced.map((u) => `<button type="button" class="tk-unp-chip" data-fill-model="${esc(u.norm)}" title="点击填入 ${esc(u.raw)}">${esc(u.raw)}</button>`).join('')}</div>` : ''}
          ${customEntries.length ? `<div class="tk-cp-list">${customEntries.map(([k, v]) => `<div class="tk-cp-item"><span>${esc(k)}</span><b>$${v.input}/$${v.output}${v.cacheRead != null ? ' · $' + v.cacheRead : ''}</b><button type="button" class="tk-cp-del" data-del-price="${esc(k)}" title="删除">×</button></div>`).join('')}</div>` : ''}
        </div>`;
      }

      return `<div class="tk-hero">
        <div class="tk-top">
          <div class="tk-total-group">
            <strong title="${exact.format(total)} Tokens">${fmt(total)}</strong>
            <span class="tk-unit">Tokens</span>
            ${avgPerCall > 0 ? `<span class="tk-avg" title="平均每次调用消耗">均 ${fmt(avgPerCall)}/次</span>` : ''}
          </div>
          <div class="tk-badges">
            ${hit != null ? `<span class="tk-hit-pill" title="缓存读取 / (输入 + 缓存读取)">命中 ${hit.toFixed(1)}%</span>` : ''}
            <span class="tk-calls-pill">${exact.format(p.calls)} 次</span>
          </div>
        </div>
        ${chart(p)}
        <div class="tk-legend">${legendItems.join('')}</div>
        ${costRowHtml}
        ${ratePanelHtml}
      </div>`;
    }

    function windowRow(w, now) {
      const name = windowName(w);
      const label = w.scope ? '模型 · ' + w.scope : '共享';
      const left = windowLeftPercent(w);
      const expired = Boolean(w.resetsAt && w.resetsAt <= now);
      const iso = w.resetsAt ? new Date(w.resetsAt).toISOString() : '';
      const cd = iso && formatLiveCountdown ? formatLiveCountdown(iso, now) : null;
      const resetTip = w.resetsAt ? '重置时间 ' + time.format(w.resetsAt) : '';
      const tone = w.unlimited ? 'ok' : toneForLeft(left, expired);
      const bar = left == null || w.unlimited ? '' : `<div class="tk-track tone-${tone}"><i style="width:${Math.min(100, left)}%"></i></div>`;
      const cdHtml = cd
        ? `<span class="win-reset live ${cd.soon && !cd.expired ? 'soon' : ''} ${cd.expired ? 'expired' : ''}" data-resets-at="${esc(iso)}" data-countdown-style="compact" title="${esc(resetTip)}">${glyph('clock')}<span class="cd-text">${esc(cd.shortText)}</span></span>`
        : '';
      return `<div class="tk-quota" title="${esc(resetTip)}">
        <div class="tk-quota-head">
          <span class="tk-quota-name">${esc(label)} · ${esc(name)}</span>
          <span class="tk-quota-right">
            ${cdHtml}
            <b class="tone-${tone}">${expired ? '已到重置时间' : esc(quotaText(w))}</b>
          </span>
        </div>
        ${expired ? '' : bar}
      </div>`;
    }

    function accountRow(a, multiple, now) {
      const q = a.quota;
      if (!q) return `<div class="tk-missing">${multiple ? fmt(volume(a)) + ' Tokens · ' : ''}暂无匹配的额度快照</div>`;
      const stamp = q.at ? time.format(q.at) : '时间未知';
      const stale = !q.at || now - q.at > 3600000 || q.at > now + 60000;
      const title = q.label || ('账号 ' + q.slot);
      return `<div class="tk-account">
        <div><b>${esc(title)}${multiple ? ' · ' + fmt(volume(a)) + ' Tokens' : ''}</b>
        <span class="${stale ? 'tk-stale' : ''}">${stale ? '旧快照' : '快照'} ${stamp}</span></div>
        ${q.balance ? '<div class="tk-balance">账号余额 ' + esc(q.balance) + '</div>' : ''}
        ${q.windows.map(w => windowRow(w, now)).join('')}
      </div>`;
    }

    function modelRow(m, total, open, now, modelEst = null) {
      const vol = volume(m);
      const share = total ? (vol * 100) / total : 0;
      const inRatio = vol > 0 ? (m.input * 100) / vol : 100;
      const outRatio = Math.max(0, 100 - inRatio);
      const qInfo = quotaSummary(m, now);
      const pInfo = providerInfo(m.provider);
      const hit = cacheHitRate(m);
      const avgCall = m.calls > 0 ? vol / m.calls : 0;
      const key = esc(modelKey(m));
      const sepReason = typeof m._separateReasoning === 'boolean' ? m._separateReasoning : pricingOpts().separateReasoning;
      const costTip = modelEst ? costBreakdownTip(modelEst, { rates: modelEst.rates, separateReasoning: sepReason }) : '';

      const stats = [
        `<div class="tk-stat"><span>输入</span><b title="${exact.format(m.input)}">${fmt(m.input)}</b></div>`,
        `<div class="tk-stat"><span>输出</span><b title="${exact.format(m.output)}">${fmt(m.output)}</b></div>`,
        `<div class="tk-stat"><span>缓存读${hit != null ? ' · ' + Math.round(hit) + '%' : ''}</span><b title="读取 ${exact.format(m.cacheRead)}${m.cacheWrite ? ' / 写入 ' + exact.format(m.cacheWrite) : ''}">${fmt(m.cacheRead)}</b></div>`,
      ];
      if (modelEst) {
        stats.push(`<div class="tk-stat is-cost" title="${esc(costTip)}"><span>API 预估</span><b>≈ ${esc(fmtCost(modelEst.totalUsd))}</b></div>`);
      }
      if (m.reasoning > 0) {
        stats.push(`<div class="tk-stat"><span>推理</span><b title="${exact.format(m.reasoning)}">${fmt(m.reasoning)}</b></div>`);
      }
      if (m.cacheWrite > 0) {
        stats.push(`<div class="tk-stat"><span>缓存写</span><b title="${exact.format(m.cacheWrite)}">${fmt(m.cacheWrite)}</b></div>`);
      }
      if (avgCall > 0) {
        stats.push(`<div class="tk-stat"><span>均耗/次</span><b title="${exact.format(Math.round(avgCall))} Tokens/次">${fmt(avgCall)}</b></div>`);
      }
      if (m.tokPerSec || m.avgTtftMs) {
        const labelText = m.tokPerSec ? '输出速率' : '首字延迟';
        const valText = m.tokPerSec ? m.tokPerSec + ' t/s' : formatLatency(m.avgTtftMs);
        const perfTip = [m.tokPerSec ? '均速 ' + m.tokPerSec + ' tok/s' : '', m.avgTtftMs ? '平均首字延迟 ' + formatLatency(m.avgTtftMs) : ''].filter(Boolean).join(' · ');
        stats.push(`<div class="tk-stat"><span>${labelText}</span><b title="${esc(perfTip)}">${esc(valText)}</b></div>`);
      }

      const rateNote = modelEst?.rates
        ? `<div class="tk-rate-note" title="${esc(costTip)}">${esc(pricing.formatRateCard(modelEst.rates))}${modelEst.cacheSavedUsd >= 0.01 ? ' · 缓存省 ' + esc(fmtCost(modelEst.cacheSavedUsd)) : ''}${sepReason && m.reasoning > 0 ? ' · 含推理输出' : ''}</div>`
        : '';

      const srcShort = m._sourceLabel ? m._sourceLabel.replace(/\s*(?:网关|本机)$/, '') : '';
      const metaOrigin = srcShort && !pInfo.name.toLowerCase().includes(srcShort.toLowerCase()) && !srcShort.toLowerCase().includes(pInfo.name.toLowerCase())
        ? `${srcShort} · ${pInfo.name}`
        : (m._sourceLabel || pInfo.name);
      const dotStyle = pInfo.color ? ` style="background:${pInfo.color}"` : '';
      return `<details class="tk-model" data-model="${key}" ${open ? 'open' : ''}>
        <summary>
          <div class="tk-title">
            <span class="tk-pdot"${dotStyle} aria-hidden="true"></span>
            <b title="${esc(m.model)}">${esc(m.model)}</b>
            <strong title="${exact.format(vol)} Tokens">${fmt(vol)}</strong>
            <span>${share < 0.1 && share > 0 ? '&lt;0.1' : +share.toFixed(1)}%</span>${glyph('down')}
          </div>
          <div class="tk-share" aria-hidden="true">
            <span class="tk-share-fill" style="width:${Math.min(100, share).toFixed(2)}%">
              <i class="is-in" style="width:${inRatio.toFixed(1)}%"></i>
              <i class="is-out" style="width:${outRatio.toFixed(1)}%"></i>
            </span>
          </div>
          <div class="tk-meta" title="${esc(metaOrigin)} · ${esc(qInfo.text)}">
            <span class="tk-meta-left">${esc(metaOrigin)} · ${exact.format(m.calls)} 次${hit != null ? ' · 命中 ' + Math.round(hit) + '%' : ''}</span>
            <span class="tk-meta-right">
              ${modelEst ? `<span class="tk-cost-tag" title="${esc(costTip)}">≈${esc(fmtCost(modelEst.totalUsd))}</span>` : ''}
              <span class="tk-qpill tone-${qInfo.tone}">${esc(qInfo.text)}</span>
            </span>
          </div>
        </summary>
        <div class="tk-info">
          <div class="tk-stats">${stats.join('')}</div>
          ${rateNote}
          ${m.accounts.map(a => accountRow(a, m.accounts.length > 1, now)).join('')}
        </div>
      </details>`;
    }

    function filterAndSort(models, now, costEst = null) {
      const q = searchQuery.trim().toLowerCase();
      const filtered = models.filter(m => {
        if (providerFilter === '__quota__' && !m.accounts.some(a => a.quota)) return false;
        if (providerFilter !== 'all' && providerFilter !== '__quota__' && m.provider !== providerFilter) return false;
        if (q) {
          const pName = providerInfo(m.provider).name.toLowerCase();
          const sName = String(m._sourceLabel || '').toLowerCase();
          if (!m.model.toLowerCase().includes(q) && !m.provider.toLowerCase().includes(q) && !pName.includes(q) && !sName.includes(q)) return false;
        }
        return true;
      });
      const list = [...filtered];
      if (sortBy === 'cost' && costEst?.byModel) {
        list.sort((a, b) => {
          const ca = costEst.byModel.get(modelKey(a))?.totalUsd ?? -1;
          const cb = costEst.byModel.get(modelKey(b))?.totalUsd ?? -1;
          return cb - ca || volume(b) - volume(a);
        });
      } else if (sortBy === 'calls') list.sort((a, b) => b.calls - a.calls || volume(b) - volume(a));
      else if (sortBy === 'cache') list.sort((a, b) => b.cacheRead - a.cacheRead || volume(b) - volume(a));
      else if (sortBy === 'quota') {
        list.sort((a, b) => {
          const qa = quotaSummary(a, now).sortVal;
          const qb = quotaSummary(b, now).sortVal;
          const aHas = qa >= 0;
          const bHas = qb >= 0;
          if (aHas !== bHas) return aHas ? -1 : 1;
          return qa - qb || volume(b) - volume(a);
        });
      }
      return list;
    }

    function buildControlsHtml(p, costEst = null) {
      const provMap = new Map();
      let withQuota = 0;
      for (const m of p.models) {
        if (m.accounts.some(a => a.quota)) withQuota++;
        const cur = provMap.get(m.provider) || { provider: m.provider, count: 0, vol: 0 };
        cur.count++;
        cur.vol += volume(m);
        provMap.set(m.provider, cur);
      }
      const providers = [...provMap.values()].sort((a, b) => b.vol - a.vol);
      if (providerFilter !== 'all' && providerFilter !== '__quota__' && !provMap.has(providerFilter)) {
        providerFilter = 'all';
      }
      if (providerFilter === '__quota__' && withQuota === 0) providerFilter = 'all';
      const hasCost = Boolean(costEst && costEst.pricedCount > 0);
      if (sortBy === 'cost' && !hasCost) sortBy = 'tokens';

      let filtersHtml = '';
      if (providers.length > 1 || (withQuota > 0 && withQuota < p.models.length)) {
        const pills = [
          `<button class="tk-chip" data-filter="all" aria-pressed="${providerFilter === 'all'}">全部 <em>${p.models.length}</em></button>`,
        ];
        if (withQuota > 0 && withQuota < p.models.length) {
          pills.push(`<button class="tk-chip" data-filter="__quota__" aria-pressed="${providerFilter === '__quota__'}">有额度 <em>${withQuota}</em></button>`);
        }
        if (providers.length > 1) {
          for (const pr of providers) {
            const info = providerInfo(pr.provider);
            const dot = info.color ? `<span class="tk-pdot" style="background:${info.color}"></span>` : '';
            pills.push(`<button class="tk-chip" data-filter="${esc(pr.provider)}" aria-pressed="${providerFilter === pr.provider}">${dot}${esc(info.name)} <em>${pr.count}</em></button>`);
          }
        }
        filtersHtml = `<div class="tk-filters" role="group" aria-label="按服务商筛选">${pills.join('')}</div>`;
      }

      const searchHtml = p.models.length >= 6
        ? `<div class="tk-search-wrap">
            ${glyph('search')}
            <input type="search" id="tk-search-input" class="tk-search" placeholder="筛选模型或服务商…" value="${esc(searchQuery)}" autocomplete="off" spellcheck="false" />
            <button class="tk-search-clear ${searchQuery ? '' : 'hidden'}" id="tk-search-clear" title="清空筛选">×</button>
          </div>`
        : '';

      const sortHtml = p.models.length > 1
        ? `<div class="tk-sort-group" role="group" aria-label="排序方式">
            <button data-sort="tokens" aria-pressed="${sortBy === 'tokens'}">用量</button>
            ${hasCost ? `<button data-sort="cost" aria-pressed="${sortBy === 'cost'}">费用</button>` : ''}
            <button data-sort="calls" aria-pressed="${sortBy === 'calls'}">次数</button>
            <button data-sort="cache" aria-pressed="${sortBy === 'cache'}">缓存</button>
            ${withQuota > 0 ? `<button data-sort="quota" aria-pressed="${sortBy === 'quota'}">额度</button>` : ''}
          </div>`
        : '';

      return `${filtersHtml}
        <div class="tk-label">
          <span id="tk-count-label"></span>
          <div class="tk-label-right">
            ${sortHtml}
            ${p.models.length > 1 ? '<button class="tk-toggle-all" id="tk-toggle-all">展开全部</button>' : ''}
          </div>
        </div>
        ${searchHtml}`;
    }

    function updateModelListOnly(p, reset = false) {
      const listEl = byId('tk-list');
      const countEl = byId('tk-count-label');
      const toggleEl = byId('tk-toggle-all');
      if (!listEl) return;
      const now = Date.now();
      const costEst = pricing ? pricing.estimatePeriodCost(p, pricingOpts()) : null;
      const opened = reset ? new Set() : new Set([...listEl.querySelectorAll('details[open]')].map(el => el.dataset.model));
      const shown = filterAndSort(p.models, now, costEst);
      const total = volume(p);

      if (countEl) {
        countEl.textContent = shown.length === p.models.length
          ? `Token 占比 · ${p.models.length} 个模型`
          : `已筛选 · ${shown.length} / ${p.models.length} 个模型`;
      }
      if (shown.length === 0) {
        listEl.innerHTML = '<div class="tk-empty tk-empty-inline">没有匹配的模型，试试切换筛选条件</div>';
      } else {
        listEl.innerHTML = shown.map(m => {
          const mk = modelKey(m);
          return modelRow(
            m,
            total,
            reset ? shown.length === 1 : opened.has(mk),
            now,
            costEst?.byModel?.get(mk) || null
          );
        }).join('');
      }
      if (toggleEl) {
        const allOpen = shown.length > 0 && listEl.querySelectorAll('details[open]').length === shown.length;
        toggleEl.textContent = allOpen ? '收起全部' : '展开全部';
      }
      reportIslandRect();
    }

    function bindSourcePeriodQuotas(srcId, raw) {
      if (!raw || srcId === 'magpie' || !getProviders) return raw;
      const provs = getProviders();
      return {
        ...raw,
        models: raw.models.map((m) => ({
          ...m,
          accounts: m.accounts?.length ? m.accounts : buildProviderQuotaAccounts(srcId, m, provs),
        })),
      };
    }

    function currentAllMerged() {
      if (!pricing?.mergeSourcePeriods) return null;
      const entries = [];
      let latestReadAt = 0;
      let anyPartial = false;
      let skipped = 0;
      for (const s of tokenSourcesList()) {
        const res = cacheBySource[s.id];
        if (!res?.ok) continue;
        if (res.readAt > latestReadAt) latestReadAt = res.readAt;
        if (res.partial) anyPartial = true;
        if (res.skipped) skipped += res.skipped;
        const raw = res.periods?.find((period) => period.days === days) || null;
        if (!raw) continue;
        entries.push({
          id: s.id,
          label: s.label,
          color: s.color,
          period: bindSourcePeriodQuotas(s.id, raw),
        });
      }
      if (!entries.length) return null;
      const merged = pricing.mergeSourcePeriods(entries, days, { excluded: allExcluded, customPrices });
      return { ...merged, readAt: latestReadAt || Date.now(), partial: anyPartial, skipped };
    }

    function allSourcesBreakdownHtml(merged) {
      if (!merged?.sources?.length) return '';
      const cards = merged.sources.map((s) => {
        const costText = s.totalUsd != null ? `≈${fmtCost(s.totalUsd)}${s.partial ? '+' : ''}` : '未定价';
        const tip = `${s.label} · ${exact.format(s.volume)} Tokens · ${exact.format(s.calls)} 次${s.totalUsd != null ? ' · 约 ' + fmtCost(s.totalUsd) : ''}（点击${s.included ? '排除' : '重新纳入'}汇总）`;
        return `<button type="button" class="tk-src-card ${s.included ? 'is-on' : 'is-off'}" data-toggle-src="${esc(s.id)}" aria-pressed="${s.included}" title="${esc(tip)}">
          <div class="tk-src-card-top">
            <span class="tk-pdot" style="background:${s.color}"></span>
            <span class="tk-src-card-name">${esc(s.label)}</span>
            <span class="tk-src-card-state">${s.included ? '✓' : '已排'}</span>
          </div>
          <div class="tk-src-card-val">
            <b>${fmt(s.volume)}</b>
            <span class="tk-src-card-cost">${esc(costText)}</span>
          </div>
        </button>`;
      }).join('');
      const includedCount = merged.sources.filter((s) => s.included).length;
      const hint = includedCount > 1
        ? '<div class="tk-all-hint">点击渠道卡可勾选/排除 · 若客户端经由 Magpie 代理可排除以防重复计数</div>'
        : '';
      return `<div class="tk-all-ledger"><div class="tk-all-grid">${cards}</div>${hint}</div>`;
    }

    function currentPeriod() {
      if (source === 'all') {
        const merged = currentAllMerged();
        return merged ? merged.period : null;
      }
      const raw = data?.periods?.find(period => period.days === days) || null;
      return bindSourcePeriodQuotas(source, raw);
    }

    function currentTrendWindow() {
      if (!data?.ok || !Array.isArray(data.periods)) return null;
      const period = data.periods.find((p) => p.days === days);
      if (!period || !period.windows?.length) return null;
      const win = period.windows.find((w) => w.id === trendWindowId) || period.windows[0];
      trendWindowId = win.id;
      return { period, win };
    }

    function trendBucketLabel(i) {
      if (days === 1) return String(i).padStart(2, '0') + ':00';
      const refMs = data?.readAt || Date.now();
      if (days === 0) return monthBucketLabel(i, refMs);
      const d = new Date(refMs);
      d.setDate(d.getDate() - days + 1 + i);
      return (d.getMonth() + 1) + '/' + d.getDate();
    }

    function trendDefaultReadout(win) {
      const parts = [];
      if (win.totalBurned > 0) {
        const prefix = days === 1 ? '今日累耗' : (days === 0 ? '累计消耗' : `近 ${days} 天累耗`);
        parts.push(`${prefix} ${exact.format(win.totalBurned)}%`);
      } else {
        parts.push('已开始被动记录 · 有变化时绘制增量');
      }
      if (win.peakUsed != null) parts.push('峰值已用 ' + exact.format(win.peakUsed) + '%');
      if (win.resets > 0) parts.push(`重置 ${win.resets} 次`);
      return parts.join(' · ');
    }

    function trendBarReadout(b, i) {
      const lbl = trendBucketLabel(i);
      const parts = [lbl];
      if (b.burned > 0) parts.push('消耗 +' + exact.format(b.burned) + '%');
      if (b.peakUsed != null) parts.push('峰值已用 ' + exact.format(b.peakUsed) + '%');
      if (b.samples > 0) parts.push(b.samples + ' 次采样');
      else parts.push('暂无采样');
      return parts.join(' · ');
    }

    function renderTrendView(meta) {
      const now = Date.now();
      const matchedProviders = (getProviders ? getProviders() : [])
        .filter((p) => p.enabled && p.providerId === meta.providerId);
      const liveCardsHtml = matchedProviders.map((p) => {
        const snap = p.snapshot;
        if (!snap?.ok || !Array.isArray(snap.windows) || !snap.windows.length) return '';
        const rows = snap.windows.map((w) => {
          const resetMs = w.resetsAt ? Date.parse(w.resetsAt) : null;
          const pct = typeof w.usedPercent === 'number' && Number.isFinite(w.usedPercent)
            ? Math.max(0, Math.min(100, 100 - w.usedPercent)) : null;
          return windowRow({
            name: w.title || '额度',
            unit: '',
            scope: '',
            resetsAt: Number.isFinite(resetMs) ? resetMs : null,
            percent: pct,
            left: null,
          }, now);
        }).join('');
        return `<div class="tk-trend-card">
          <div class="tk-trend-card-head">
            <b>${esc(p.name)}${snap.plan ? ' · ' + esc(snap.plan) : ''}</b>
            <span>实时额度窗口</span>
          </div>
          ${rows}
        </div>`;
      }).filter(Boolean).join('');

      const info = currentTrendWindow();
      if (!info) {
        panel.innerHTML = sourceTabsHtml()
          + (liveCardsHtml || '')
          + `<div class="tk-empty">${esc(meta.missing)}</div>`;
        status.textContent = data ? '等待首次采样' : '读取中…';
        return;
      }

      const { period, win } = info;
      const useBurn = win.series.some((b) => b.burned > 0);
      const peakVal = Math.max(1, ...win.series.map((b) => (useBurn ? b.burned : (b.peakUsed || 0))));
      const marks = days === 1 ? [0, 6, 12, 18, 23] : days === 0 ? [0, 3, 6, 9, 11] : days === 7 ? [0, 2, 4, 6] : [0, 7, 14, 21, 29];
      const nowIdx = days === 1 ? new Date(data.readAt || now).getHours() : win.series.length - 1;
      const axis = [];
      const bars = win.series.map((b, i) => {
        const lbl = trendBucketLabel(i);
        const isNow = i === nowIdx;
        if (marks.includes(i)) axis.push(`<span class="${isNow ? 'is-now' : ''}">${lbl}</span>`);
        const val = useBurn ? b.burned : (b.peakUsed || 0);
        const h = val > 0 ? Math.max(5, (100 * val) / peakVal) : 0;
        const tip = trendBarReadout(b, i);
        const bi = Math.min(14, Math.round((i / Math.max(1, series.length - 1)) * 14));
        return `<span class="tk-bar ${isNow ? 'is-now' : ''} ${val > 0 ? 'has-val' : ''}" data-trend-idx="${i}" style="--bi:${bi}" title="${esc(tip)}"><b class="is-trend" style="height:${Math.min(100, h).toFixed(2)}%"></b></span>`;
      });

      const winButtons = period.windows.map((w) =>
        `<button data-trend-win="${esc(w.id)}" aria-pressed="${w.id === win.id}">${esc(w.title)}</button>`
      ).join('');
      const accButtons = Array.isArray(data.accounts) && data.accounts.length > 1
        ? `<div class="tk-filters tk-trend-accs" role="group" aria-label="切换账号">${data.accounts.map((a) =>
            `<button type="button" class="tk-chip" data-trend-slot="${a.slot}" aria-pressed="${(data.selectedSlot || 0) === a.slot}">${esc(a.name)} <em>${a.sampleCount}</em></button>`
          ).join('')}</div>`
        : '';

      const eta = win.eta;
      let etaNoteHtml = '';
      if (eta) {
        const min = Math.max(1, Math.round(eta.etaMs / 60_000));
        const dur = min < 60 ? `${min} 分钟` : (min < 1440 ? `${Math.floor(min / 60)} 时 ${min % 60} 分` : `${Math.floor(min / 1440)} 天`);
        etaNoteHtml = eta.willExhaustBeforeReset
          ? `<div class="tk-eta-pill is-warn">按当前速度（${eta.ratePerHour}%/时）预计 <b>${dur}</b> 后耗尽（早于重置）</div>`
          : `<div class="tk-eta-pill is-ok">当前速度 ${eta.ratePerHour}%/时 · 预计重置前充足</div>`;
      }

      const heroNum = useBurn ? exact.format(win.totalBurned) + '%' : (win.latestUsed != null ? exact.format(win.latestUsed) + '%' : '0%');
      const heroUnit = useBurn ? `${win.title} 累计消耗` : `${win.title} 当前已用`;
      const leftPct = win.latestUsed != null ? Math.max(0, Math.round((100 - win.latestUsed) * 10) / 10) : null;

      const heroHtml = `<div class="tk-hero">
        <div class="tk-top">
          <div class="tk-total-group">
            <strong>${esc(heroNum)}</strong>
            <span class="tk-unit">${esc(heroUnit)}</span>
          </div>
          <div class="tk-badges">
            ${leftPct != null ? `<span class="tk-hit-pill">余 ${exact.format(leftPct)}%</span>` : ''}
            <span class="tk-calls-pill">${exact.format(win.samples)} 采样</span>
          </div>
        </div>
        <div class="tk-chart-head">
          <span class="tk-readout" id="tk-readout">${esc(trendDefaultReadout(win))}</span>
          <div class="tk-metric-seg" role="group" aria-label="额度窗口">${winButtons}</div>
        </div>
        <div class="tk-chart metric-trend" role="img" aria-label="百分比消耗趋势图">${bars.join('')}</div>
        <div class="tk-axis" aria-hidden="true">${axis.join('')}</div>
        ${etaNoteHtml}
        <div class="tk-trend-note">被动记录概览页轮询百分比 · 不增加 Google 请求 · 官方未提供网页端 Token 明细</div>
      </div>`;

      const changesHtml = win.changes.length
        ? `<div class="tk-trend-card">
            <div class="tk-trend-card-head">
              <b>${esc(win.title)} · 近期变化记录</b>
              <span>共 ${win.changes.length} 次变动</span>
            </div>
            <div class="tk-trend-list">${win.changes.slice(0, 8).map((c) => `
              <div class="tk-trend-row">
                <span class="tk-trend-time">${esc(time.format(c.ts))}</span>
                <span class="tk-trend-delta ${c.reset ? 'is-reset' : ''}">${c.reset ? '窗口重置' : '+' + exact.format(c.delta) + '%'}</span>
                <b class="tk-trend-val">已用 ${exact.format(c.used)}%</b>
              </div>
            `).join('')}</div>
          </div>`
        : `<div class="tk-trend-card tk-trend-hint">已记录 ${data.sampleCount} 条基准快照（始于 ${data.firstAt ? esc(time.format(data.firstAt)) : '刚刚'}），后续每次概览刷新检测到百分比变化时会自动绘制消耗曲线。</div>`;

      panel.innerHTML = sourceTabsHtml() + accButtons + heroHtml + liveCardsHtml + changesHtml;
      status.textContent = '记录于 ' + time.format(data.lastAt || data.readAt || now);
    }

    function render(reset = false) {
      if (!active()) return;
      const meta = sourceMeta();
      if (sourceLabel) sourceLabel.textContent = meta.footer;
      const lastScroll = reset ? 0 : panel.scrollTop;
      if (meta.isTrend) {
        renderTrendView(meta);
        panel.scrollTop = lastScroll;
        reportIslandRect();
        return;
      }
      const opened = new Set([...panel.querySelectorAll('details[open]')].map(el => el.dataset.model));
      const allMerged = source === 'all' ? currentAllMerged() : null;
      const p = allMerged ? allMerged.period : currentPeriod();
      const ledgerHtml = allMerged ? allSourcesBreakdownHtml(allMerged) : '';
      const viewReadAt = allMerged ? allMerged.readAt : data?.readAt;
      if (!p) {
        const message = !data ? `正在汇总${meta.label}用量…` : data.reason === 'missing'
          ? meta.missing : '读取用量失败，请检查目录和权限后刷新。';
        panel.innerHTML = sourceTabsHtml() + liveStripHtml() + '<div class="tk-empty">' + message + '</div>';
        status.textContent = data ? '未连接' : '读取中…';
      } else if (p.models.length === 0) {
        const emptyMsg = source === 'all' && allMerged?.sources?.length
          ? '已排除全部来源，点击上方渠道卡片重新勾选'
          : '所选时段暂无调用记录';
        panel.innerHTML = sourceTabsHtml() + liveStripHtml() + summary(p, null) + ledgerHtml + `<div class="tk-empty">${emptyMsg}</div>`;
        status.textContent = data?.quotaError ? '额度快照读取失败' : (allMerged?.partial || data?.partial)
          ? '部分历史文件读取受限' : (allMerged?.skipped || data?.skipped)
            ? '已跳过 ' + (allMerged?.skipped || data?.skipped) + ' 条异常记录' : (viewReadAt ? '读取于 ' + time.format(viewReadAt) : '');
      } else {
        // Keep active search input focused if user is typing during background refresh.
        const searchFocused = document.activeElement?.id === 'tk-search-input';
        const selStart = searchFocused ? document.activeElement.selectionStart : null;
        const selEnd = searchFocused ? document.activeElement.selectionEnd : null;
        const costEst = allMerged ? allMerged.cost : (pricing ? pricing.estimatePeriodCost(p, pricingOpts()) : null);

        panel.innerHTML = sourceTabsHtml() + liveStripHtml() + summary(p, costEst) + ledgerHtml + buildControlsHtml(p, costEst) + '<div class="tk-list" id="tk-list"></div>';
        // Preserve opened models across full re-renders when not resetting.
        const listEl = byId('tk-list');
        const now = Date.now();
        const shown = filterAndSort(p.models, now, costEst);
        const total = volume(p);
        const countEl = byId('tk-count-label');
        const toggleEl = byId('tk-toggle-all');
        if (countEl) {
          countEl.textContent = shown.length === p.models.length
            ? `Token 占比 · ${p.models.length} 个模型`
            : `已筛选 · ${shown.length} / ${p.models.length} 个模型`;
        }
        listEl.innerHTML = shown.length
          ? shown.map(m => {
              const mk = modelKey(m);
              return modelRow(
                m,
                total,
                reset ? shown.length === 1 : opened.has(mk),
                now,
                costEst?.byModel?.get(mk) || null
              );
            }).join('')
          : '<div class="tk-empty tk-empty-inline">没有匹配的模型，试试切换筛选条件</div>';
        if (toggleEl) {
          const allOpen = shown.length > 0 && listEl.querySelectorAll('details[open]').length === shown.length;
          toggleEl.textContent = allOpen ? '收起全部' : '展开全部';
        }
        if (searchFocused) {
          const inp = byId('tk-search-input');
          if (inp) {
            inp.focus();
            if (selStart != null && selEnd != null) inp.setSelectionRange(selStart, selEnd);
          }
        }
        status.textContent = data?.quotaError ? '额度快照读取失败' : (allMerged?.partial || data?.partial)
          ? '部分历史文件已跳过' : (allMerged?.skipped || data?.skipped)
            ? '已跳过 ' + (allMerged?.skipped || data?.skipped) + ' 条异常记录' : (viewReadAt ? '读取于 ' + time.format(viewReadAt) : '');
      }
      panel.scrollTop = lastScroll;
      reportIslandRect();
    }

    async function fetchSingleSource(srcId) {
      const meta = sourceMeta(srcId);
      if (meta.isTrend && window.islandAPI.getQuotaTrend) {
        return window.islandAPI.getQuotaTrend(meta.providerId, trendSlot);
      }
      if (srcId === 'magpie' || !window.islandAPI.getLocalTokens) {
        return window.islandAPI.getMagpieUsage();
      }
      return window.islandAPI.getLocalTokens(srcId);
    }

    async function refresh(targetSource = source) {
      if (!active()) return;
      const seq = ++reqSeq;
      loading = true;
      refreshButton.classList.add('spinning');
      try {
        if (targetSource === 'all') {
          await refreshDetectedSources();
          const targets = tokenSourcesList();
          const hadAny = targets.some((s) => cacheBySource[s.id]?.ok);
          const results = await Promise.allSettled(targets.map((s) => fetchSingleSource(s.id)));
          let okCount = 0;
          results.forEach((r, idx) => {
            if (r.status === 'fulfilled' && r.value) {
              cacheBySource[targets[idx].id] = r.value;
              if (r.value.ok) okCount++;
            }
          });
          const summaryObj = { ok: okCount > 0, reason: okCount > 0 ? undefined : 'missing', readAt: Date.now() };
          cacheBySource.all = summaryObj;
          if (seq === reqSeq && source === 'all') {
            data = summaryObj;
            render(!hadAny);
          }
        } else {
          refreshDetectedSources();
          const result = await fetchSingleSource(targetSource);
          const initial = !cacheBySource[targetSource]?.ok;
          cacheBySource[targetSource] = result;
          if (seq === reqSeq && targetSource === source) {
            data = result;
            render(initial);
          }
        }
      } catch {
        if (seq === reqSeq && targetSource === source) {
          data = { ok: false };
          render();
        }
      } finally {
        if (seq === reqSeq) {
          loading = false;
          if (active()) refreshButton.classList.remove('spinning');
        }
      }
    }

    function schedule() {
      clearInterval(interval);
      clearTimeout(liveRefreshTimer);
      if (visible && active()) {
        refresh();
        interval = setInterval(refresh, 60000);
      }
    }

    function select(show) {
      if (active() === show) {
        if (!show) onExitToOverview?.();
        return;
      }
      closeSettings();
      if (show) onEnterTokens?.();
      panel.hidden = range.hidden = byId('token-footer').hidden = !show;
      byId('cards').hidden = byId('overview-footer').hidden = show;
      const radarView = byId('radar-view');
      const radarFooter = byId('radar-footer');
      const radarBtn = byId('btn-radar');
      if (radarView) radarView.hidden = true;
      if (radarFooter) radarFooter.hidden = true;
      if (radarBtn) radarBtn.setAttribute('aria-pressed', 'false');
      panel.closest('.view-expanded').classList.remove('radar-mode');
      panel.closest('.view-expanded').classList.toggle('token-mode', show);
      tokens.setAttribute('aria-pressed', String(show));
      overview.setAttribute('aria-pressed', String(!show));
      refreshButton.title = show ? '刷新本机 Token 用量' : '刷新全部';
      refreshButton.classList.toggle('spinning', show ? loading : byId('island').classList.contains('is-loading'));
      if (show) render(true);
      schedule();
      reportIslandRect();
    }

    // Delegated interactive handlers inside #token-view
    panel.addEventListener('click', e => {
      const srcBtn = e.target.closest('[data-source]');
      if (srcBtn) {
        const next = srcBtn.dataset.source;
        if (next && next !== source) {
          source = next;
          providerFilter = 'all';
          searchQuery = '';
          data = cacheBySource[source] || null;
          render(true);
          refresh(source);
        }
        return;
      }

      const toggleSrcBtn = e.target.closest('[data-toggle-src]');
      if (toggleSrcBtn) {
        const id = toggleSrcBtn.dataset.toggleSrc;
        if (id) {
          if (allExcluded.has(id)) allExcluded.delete(id);
          else allExcluded.add(id);
          providerFilter = 'all';
          render(false);
        }
        return;
      }

      if (e.target.closest('#tk-cost-toggle')) {
        currency = currency === 'USD' ? 'CNY' : 'USD';
        try { window.localStorage?.setItem('ai-usage-island.currency', currency); } catch { /* ignore */ }
        render(false);
        return;
      }

      if (e.target.closest('#tk-rate-btn')) {
        ratePanelOpen = !ratePanelOpen;
        render(false);
        return;
      }

      if (e.target.closest('#tk-fx-save')) {
        const val = Number(byId('tk-fx-input')?.value);
        if (Number.isFinite(val) && val > 0 && val < 100) {
          cnyPerUsd = Math.round(val * 100) / 100;
          savePricingPrefs();
          render(false);
        }
        return;
      }

      const fillBtn = e.target.closest('[data-fill-model]');
      if (fillBtn) {
        const inp = byId('tk-cp-model');
        if (inp) { inp.value = fillBtn.dataset.fillModel || ''; inp.focus(); }
        return;
      }

      if (e.target.closest('#tk-cp-add')) {
        const raw = (byId('tk-cp-model')?.value || '').trim();
        const norm = pricing ? pricing.normalizeModelId(raw) : raw.toLowerCase();
        const input = Number(byId('tk-cp-in')?.value);
        const output = Number(byId('tk-cp-out')?.value);
        const crRaw = byId('tk-cp-cr')?.value;
        if (norm && Number.isFinite(input) && input >= 0 && Number.isFinite(output) && output >= 0) {
          const cacheRead = crRaw !== '' && Number.isFinite(Number(crRaw)) && Number(crRaw) >= 0 ? Number(crRaw) : input;
          customPrices = { ...customPrices, [norm]: { input, output, cacheRead } };
          savePricingPrefs();
          render(false);
        }
        return;
      }

      const delBtn = e.target.closest('[data-del-price]');
      if (delBtn) {
        const k = delBtn.dataset.delPrice;
        if (k && Object.prototype.hasOwnProperty.call(customPrices, k)) {
          const next = { ...customPrices };
          delete next[k];
          customPrices = next;
          savePricingPrefs();
          render(false);
        }
        return;
      }

      if (e.target.closest('#tk-export-md')) {
        const allMerged = source === 'all' ? currentAllMerged() : null;
        const p = allMerged ? allMerged.period : currentPeriod();
        if (p && pricing?.buildMarkdownReport) {
          const costEst = allMerged ? allMerged.cost : pricing.estimatePeriodCost(p, pricingOpts());
          const dLabel = days === 1 ? '今天' : (days === 0 ? '全部累计' : `近 ${days} 天`);
          const md = pricing.buildMarkdownReport(p, costEst, { sourceLabel: sourceMeta().label, daysLabel: dLabel, currency, cnyPerUsd });
          window.islandAPI.copyText?.(md);
          const btn = byId('tk-export-md');
          if (btn) { btn.textContent = '已复制✓'; setTimeout(() => { if (byId('tk-export-md')) byId('tk-export-md').textContent = '日报'; }, 1400); }
        }
        return;
      }

      if (e.target.closest('#tk-export-csv')) {
        const allMerged = source === 'all' ? currentAllMerged() : null;
        const p = allMerged ? allMerged.period : currentPeriod();
        if (p && pricing?.buildCsvReport) {
          const costEst = allMerged ? allMerged.cost : pricing.estimatePeriodCost(p, pricingOpts());
          const csv = pricing.buildCsvReport(p, costEst, { sourceLabel: sourceMeta().label, currency, cnyPerUsd });
          const dTag = days === 0 ? 'all-time' : `${days}d`;
          const fname = `ai-usage-${source}-${dTag}.csv`;
          if (window.islandAPI.saveExport) {
            window.islandAPI.saveExport({ defaultName: fname, content: csv, ext: 'csv' }).then((res) => {
              const btn = byId('tk-export-csv');
              if (res?.ok && btn) { btn.textContent = '已导出✓'; setTimeout(() => { if (byId('tk-export-csv')) byId('tk-export-csv').textContent = 'CSV'; }, 1400); }
            });
          } else {
            window.islandAPI.copyText?.(csv);
          }
        }
        return;
      }

      const trendSlotBtn = e.target.closest('[data-trend-slot]');
      if (trendSlotBtn) {
        const nextSlot = Number(trendSlotBtn.dataset.trendSlot);
        if (Number.isInteger(nextSlot) && nextSlot !== trendSlot) {
          trendSlot = nextSlot;
          refresh(source);
        }
        return;
      }

      const metricBtn = e.target.closest('[data-metric]');
      if (metricBtn) {
        const next = metricBtn.dataset.metric;
        if (next && next !== chartMetric) {
          chartMetric = next;
          render(false);
        }
        return;
      }

      const trendWinBtn = e.target.closest('[data-trend-win]');
      if (trendWinBtn) {
        const next = trendWinBtn.dataset.trendWin;
        if (next && next !== trendWindowId) {
          trendWindowId = next;
          render(false);
        }
        return;
      }

      const filterBtn = e.target.closest('[data-filter]');
      if (filterBtn) {
        const next = filterBtn.dataset.filter;
        if (next && next !== providerFilter) {
          providerFilter = next;
          panel.querySelectorAll('.tk-chip[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b === filterBtn)));
          const p = currentPeriod();
          if (p) updateModelListOnly(p, true);
        }
        return;
      }

      const sortBtn = e.target.closest('[data-sort]');
      if (sortBtn) {
        const next = sortBtn.dataset.sort;
        if (next && next !== sortBy) {
          sortBy = next;
          panel.querySelectorAll('[data-sort]').forEach(b => b.setAttribute('aria-pressed', String(b === sortBtn)));
          const p = currentPeriod();
          if (p) updateModelListOnly(p, false);
        }
        return;
      }

      if (e.target.closest('#tk-search-clear')) {
        searchQuery = '';
        const inp = byId('tk-search-input');
        const clr = byId('tk-search-clear');
        if (inp) { inp.value = ''; inp.focus(); }
        if (clr) clr.classList.add('hidden');
        const p = currentPeriod();
        if (p) updateModelListOnly(p, false);
        return;
      }

      const toggleAll = e.target.closest('#tk-toggle-all');
      if (toggleAll) {
        const items = [...panel.querySelectorAll('#tk-list details.tk-model')];
        if (!items.length) return;
        const shouldOpen = items.some(d => !d.open);
        items.forEach(d => { d.open = shouldOpen; });
        toggleAll.textContent = shouldOpen ? '收起全部' : '展开全部';
        reportIslandRect();
      }
    });

    panel.addEventListener('wheel', e => {
      const scroller = e.target.closest('.tk-sources.is-multi, .tk-filters');
      if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        scroller.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });

    panel.addEventListener('input', e => {
      if (e.target?.id !== 'tk-search-input') return;
      searchQuery = e.target.value || '';
      const clr = byId('tk-search-clear');
      if (clr) clr.classList.toggle('hidden', !searchQuery);
      const p = currentPeriod();
      if (p) updateModelListOnly(p, false);
    });

    panel.addEventListener('mouseover', e => {
      const trendBar = e.target.closest('.tk-bar[data-trend-idx]');
      if (trendBar) {
        const info = currentTrendWindow();
        const idx = Number(trendBar.dataset.trendIdx);
        const readout = byId('tk-readout');
        if (!info || !readout || !info.win.series[idx]) return;
        readout.textContent = trendBarReadout(info.win.series[idx], idx);
        readout.classList.add('is-hover');
        return;
      }
      const bar = e.target.closest('.tk-bar[data-bar-idx]');
      if (!bar) return;
      const p = currentPeriod();
      const idx = Number(bar.dataset.barIdx);
      const readout = byId('tk-readout');
      if (!p || !readout || !p.series[idx]) return;
      readout.textContent = barReadout(p.series[idx], idx);
      readout.classList.add('is-hover');
    });

    panel.addEventListener('mouseout', e => {
      const chartEl = e.target.closest('.tk-chart');
      if (!chartEl || chartEl.contains(e.relatedTarget)) return;
      const readout = byId('tk-readout');
      if (!readout) return;
      if (sourceMeta().isTrend) {
        const info = currentTrendWindow();
        if (info) readout.textContent = trendDefaultReadout(info.win);
        readout.classList.remove('is-hover');
        return;
      }
      const p = currentPeriod();
      if (!p) return;
      readout.textContent = defaultReadout(p);
      readout.classList.remove('is-hover');
    });

    overview.addEventListener('click', () => select(false));
    tokens.addEventListener('click', () => select(true));
    range.addEventListener('click', e => {
      const button = e.target.closest('[data-days]');
      if (!button || days === Number(button.dataset.days)) return;
      days = Number(button.dataset.days);
      providerFilter = 'all';
      searchQuery = '';
      range.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
      render(true);
    });
    panel.addEventListener('toggle', () => {
      const toggleEl = byId('tk-toggle-all');
      if (toggleEl) {
        const items = [...panel.querySelectorAll('#tk-list details.tk-model')];
        if (items.length) toggleEl.textContent = items.every(d => d.open) ? '收起全部' : '展开全部';
      }
      reportIslandRect();
    }, true);
    let lastVisibleSourcesKey = '';

    function onProvidersUpdate() {
      if (!active()) return;
      const nextKey = JSON.stringify(visibleSources().map((s) => s.id));
      const tabsChanged = lastVisibleSourcesKey !== '' && nextKey !== lastVisibleSourcesKey;
      lastVisibleSourcesKey = nextKey;
      if (sourceMeta().isTrend) refresh();
      else if ((source !== 'magpie' || tabsChanged) && !panel.querySelector('#tk-readout.is-hover')) render(false);
    }

    return { active, close: () => select(false), refresh, setLive, tickLive, onProvidersUpdate, busy: () => loading, setVisible(show) { visible = show; schedule(); } };
  }

  return { create, shortModelName };
})();

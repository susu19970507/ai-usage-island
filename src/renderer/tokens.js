'use strict';

window.IslandTokens = (() => {
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  const exact = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
  const time = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const volume = v => v.input + v.output;
  const fmt = n => compact.format(n);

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
    return '余 ' + exact.format(w.left) + (w.limit ? ' / ' + exact.format(w.limit) : '') + ' ' + unit;
  }

  function create({ escapeHtml: esc, glyph, reportIslandRect, closeSettings }) {
    const byId = id => document.getElementById(id);
    const panel = byId('token-view');
    const range = byId('token-range');
    const status = byId('token-status');
    const refreshButton = byId('btn-refresh');
    const tokens = byId('btn-tokens');
    const overview = byId('btn-overview');
    const active = () => !panel.hidden;
    let days = 1;
    let data;
    let visible = false;
    let loading = false;
    let interval;

    function chart(period) {
      const peak = Math.max(1, ...period.series.map(volume));
      const axis = [];
      const marks = days === 1 ? [0, 6, 12, 18, 23] : days === 7 ? [0, 2, 4, 6] : [0, 7, 14, 21, 29];
      const bars = period.series.map((v, i) => {
        const d = new Date(data.readAt);
        d.setDate(d.getDate() - days + 1 + i);
        const label = days === 1 ? i + ':00' : (d.getMonth() + 1) + '/' + d.getDate();
        if (marks.includes(i)) axis.push('<span>' + label + '</span>');
        const tip = label + ' · 输入 ' + exact.format(v.input) + ' · 输出 ' + exact.format(v.output);
        return `<span title="${tip}"><i style="height:${100 * v.output / peak}%"></i><b style="height:${100 * v.input / peak}%"></b></span>`;
      });
      return `<div class="tk-chart" role="img" aria-label="${days === 1 ? '按小时' : '按天'}统计输入与输出">${bars.join('')}</div>
        <div class="tk-axis" aria-hidden="true">${axis.join('')}</div>`;
    }

    function summary(p) {
      return `<div class="tk-hero">
        <div class="tk-top">
          <div><strong title="${exact.format(volume(p))}">${fmt(volume(p))}</strong> Tokens</div>
          <span>${exact.format(p.calls)} 次调用</span>
        </div>
        ${chart(p)}
        <div class="tk-legend">
          <span title="输入 ${exact.format(p.input)}">输入 <b>${fmt(p.input)}</b></span>
          <span title="输出 ${exact.format(p.output)}">输出 <b>${fmt(p.output)}</b></span>
          <span title="缓存读取 ${exact.format(p.cacheRead)} · 写入 ${exact.format(p.cacheWrite)}，均不计入总量">缓存读取 <b>${fmt(p.cacheRead)}</b></span>
        </div>
      </div>`;
    }

    function windowRow(w) {
      const name = windowName(w);
      const label = w.scope ? '模型 · ' + w.scope : '共享';
      const left = w.percent ?? (w.limit ? 100 * w.left / w.limit : null);
      const expired = w.resetsAt && w.resetsAt <= Date.now();
      const reset = w.resetsAt ? '重置时间 ' + time.format(w.resetsAt) : '';
      const tone = expired || left == null ? 'muted' : left <= 15 ? 'danger' : left <= 40 ? 'warn' : 'ok';
      const bar = left == null ? '' : `<div class="tk-track tone-${tone}"><i style="width:${Math.min(100, left)}%"></i></div>`;
      return `<div class="tk-quota" title="${reset}">
        <div><span>${esc(label)} · ${esc(name)}</span><b>${expired ? '已到重置时间' : esc(quotaText(w))}</b></div>
        ${expired ? '' : bar}
      </div>`;
    }

    function accountRow(a, multiple) {
      const q = a.quota;
      if (!q) return `<div class="tk-missing">${multiple ? fmt(volume(a)) + ' Tokens · ' : ''}暂无匹配的额度快照</div>`;
      const stamp = q.at ? time.format(q.at) : '时间未知';
      const stale = !q.at || Date.now() - q.at > 3600000 || q.at > Date.now();
      return `<div class="tk-account">
        <div><b>账号 ${q.slot}${multiple ? ' · ' + fmt(volume(a)) + ' Tokens' : ''}</b>
        <span class="${stale ? 'tk-stale' : ''}">${stale ? '旧快照' : '快照'} ${stamp}</span></div>
        ${q.balance ? '<div class="tk-balance">账号余额 ' + esc(q.balance) + '</div>' : ''}
        ${q.windows.map(windowRow).join('')}
      </div>`;
    }

    function modelRow(m, total, open) {
      const share = total ? volume(m) * 100 / total : 0;
      const accounts = m.accounts.filter(a => a.quota);
      const first = accounts[0]?.quota;
      const win = first?.windows.find(w => w.scope) || first?.windows[0];
      let hint = '未报告额度';
      if (accounts.length && m.accounts.length > 1) hint = accounts.length + ' 个账号 · 查看额度';
      else if (first) {
        if (!first.at || Date.now() - first.at > 3600000 || first.at > Date.now()) hint = '历史额度';
        else if (!win) hint = '余额 ' + first.balance;
        else if (win.resetsAt && win.resetsAt <= Date.now()) hint = '额度待更新';
        else {
          const scope = win.scope ? '模型' : '共享';
          hint = scope + (first.windows.length > 1 ? ' ' + windowName(win) : '') + ' · ' + quotaText(win);
        }
      }
      const provider = m.provider === 'wps-lingxi' ? 'WPS 灵犀' : m.provider === 'raccoon' ? 'Raccoon' : m.provider;
      const key = esc(JSON.stringify([m.provider, m.model]));
      return `<details class="tk-model" data-model="${key}" ${open ? 'open' : ''}>
        <summary>
          <div class="tk-title"><b title="${esc(m.model)}">${esc(m.model)}</b>
            <strong title="${exact.format(volume(m))} Tokens">${fmt(volume(m))}</strong>
            <span>${share < 0.1 && share > 0 ? '&lt;0.1' : +share.toFixed(1)}%</span>${glyph('down')}
          </div>
          <div class="tk-share"><i style="width:${Math.min(100,share)}%"></i></div>
          <div class="tk-meta" title="${esc(provider)} · ${esc(hint)}"><span>${esc(provider)} · ${exact.format(m.calls)} 次</span><span>${esc(hint)}</span></div>
        </summary>
        <div class="tk-info">
          <div class="tk-split">输入 ${exact.format(m.input)}　输出 ${exact.format(m.output)}　缓存读取 ${exact.format(m.cacheRead)}</div>
          ${m.accounts.map(a => accountRow(a, m.accounts.length > 1)).join('')}
        </div>
      </details>`;
    }

    function render(reset = false) {
      if (!active()) return;
      const lastScroll = reset ? 0 : panel.scrollTop;
      const opened = new Set([...panel.querySelectorAll('details[open]')].map(el => el.dataset.model));
      const p = data?.periods?.find(period => period.days === days);
      if (!p) {
        const message = !data ? '正在汇总本机用量…' : data.reason === 'missing'
          ? '未找到 Magpie 记录，请检查本机用量目录。' : '读取用量失败，请检查目录和权限后刷新。';
        panel.innerHTML = '<div class="tk-empty">' + message + '</div>';
        status.textContent = data ? '未连接' : '读取中…';
      } else {
        const total = volume(p);
        const list = p.models.map(m => modelRow(m, total, reset ? p.models.length === 1 :
          opened.has(JSON.stringify([m.provider, m.model])))).join('');
        panel.innerHTML = summary(p) + (list
          ? `<div class="tk-label"><span>Token 占比 · ${p.models.length} 个模型</span><span>点击查看额度</span></div><div class="tk-list">${list}</div>`
          : '<div class="tk-empty">所选时段暂无调用记录</div>');
        status.textContent = data.quotaError ? '额度快照读取失败' : data.skipped
          ? '已跳过 ' + data.skipped + ' 条异常记录' : '读取于 ' + time.format(data.readAt);
      }
      panel.scrollTop = lastScroll;
      reportIslandRect();
    }

    async function refresh() {
      if (!active() || loading) return;
      loading = true;
      refreshButton.classList.add('spinning');
      try {
        const result = await window.islandAPI.getMagpieUsage();
        const initial = !data?.ok;
        data = result;
        render(initial);
      } catch {
        data = { ok: false };
        render();
      } finally {
        loading = false;
        if (active()) refreshButton.classList.remove('spinning');
      }
    }

    function schedule() {
      clearInterval(interval);
      if (visible && active()) {
        refresh();
        interval = setInterval(refresh, 60000);
      }
    }

    function select(show) {
      if (active() === show) return;
      closeSettings();
      panel.hidden = range.hidden = byId('token-footer').hidden = !show;
      byId('cards').hidden = byId('overview-footer').hidden = show;
      panel.closest('.view-expanded').classList.toggle('token-mode', show);
      tokens.setAttribute('aria-pressed', String(show));
      overview.setAttribute('aria-pressed', String(!show));
      refreshButton.title = show ? '刷新本机 Token 用量' : '刷新全部';
      refreshButton.classList.toggle('spinning', show ? loading : byId('island').classList.contains('is-loading'));
      if (show) render(true);
      schedule();
      reportIslandRect();
    }

    overview.addEventListener('click', () => select(false));
    tokens.addEventListener('click', () => select(true));
    range.addEventListener('click', e => {
      const button = e.target.closest('[data-days]');
      if (!button || days === Number(button.dataset.days)) return;
      days = Number(button.dataset.days);
      range.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
      render(true);
    });
    panel.addEventListener('toggle', reportIslandRect, true);
    return { active, refresh, busy: () => loading, setVisible(show) { visible = show; schedule(); } };
  }

  return { create };
})();

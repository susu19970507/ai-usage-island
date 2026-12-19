'use strict';
// Shared live countdown formatter (works in Chromium renderer and Node unit tests).

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.IslandCountdown = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function pad2(n) {
    return String(Math.max(0, Math.floor(n))).padStart(2, '0');
  }

  /**
   * Formats a target ISO timestamp into a live ticking countdown string.
   * @returns {{ text: string, shortText: string, remainingSec: number, soon: boolean, expired: boolean } | null}
   */
  function formatLiveCountdown(isoString, nowMs = Date.now()) {
    if (!isoString) return null;
    const target = new Date(isoString).getTime();
    if (!Number.isFinite(target)) return null;

    const diffSec = Math.ceil((target - nowMs) / 1000);
    if (diffSec <= 0) {
      return {
        text: '已重置 · 同步中',
        shortText: '已重置',
        remainingSec: 0,
        soon: true,
        expired: true,
      };
    }

    const days = Math.floor(diffSec / 86400);
    const hours = Math.floor((diffSec % 86400) / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    const secs = diffSec % 60;

    let clock;
    let shortText;
    if (days > 0) {
      clock = `${days}天 ${pad2(hours)}:${pad2(mins)}:${pad2(secs)}`;
      shortText = `${days}天${pad2(hours)}:${pad2(mins)}`;
    } else if (hours > 0) {
      clock = `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}`;
      shortText = clock;
    } else {
      clock = `${pad2(mins)}:${pad2(secs)}`;
      shortText = clock;
    }

    return {
      text: `${clock} 后重置`,
      shortText,
      remainingSec: diffSec,
      soon: diffSec <= 15 * 60,
      expired: false,
    };
  }

  function formatRelativeTime(isoString, nowMs = Date.now()) {
    if (!isoString) return '等待同步…';
    const ts = new Date(isoString).getTime();
    if (!Number.isFinite(ts)) return '等待同步…';
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 10) return '刚刚更新';
    if (diffSec < 60) return `${diffSec} 秒前更新`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins} 分钟前更新`;
    const hours = Math.floor(mins / 60);
    return `${hours} 小时前更新`;
  }

  function findNearestReset(providers, nowMs = Date.now()) {
    let best = null;
    for (const p of providers) {
      if (!p.enabled || p.metricType === 'forecast' || !p.snapshot?.ok || !Array.isArray(p.snapshot.windows)) continue;
      for (const w of p.snapshot.windows) {
        const ts = Date.parse(w.resetsAt);
        if (!Number.isFinite(ts) || ts <= nowMs || (best && best.ts <= ts)) continue;
        best = { ts, iso: w.resetsAt, accountId: p.id };
      }
    }
    return best;
  }

  return { formatLiveCountdown, formatRelativeTime, findNearestReset };
});

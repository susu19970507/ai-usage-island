'use strict';
// Passive content script on https://gemini.google.com/*.
// Runs in the exact first-party page context when you visit Gemini,
// parses ONLY usage percentages + reset timestamps, and hands them to background.js.

(() => {
  const QUERY_SIGNATURE = '2/5lDNmBrHIZkSoin7wYb4bP/STTnKMgWgTsrorauoKeg=';
  const QUERY_VARIABLES = JSON.stringify({
    g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
    workspaceRequest: { recommendationsForSurfaceRequests: [] },
    includeUsageLimits: true,
  });

  function asObj(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val) ? val : {};
  }

  function locateUsage(viewer) {
    const fields = asObj(viewer);
    const limits = fields.if_can_see_usage_limits;
    if (limits !== null && typeof limits === 'object' && !Array.isArray(limits)) {
      const val = asObj(asObj(limits).rpcs).getUsageInfo;
      if (val !== undefined) return val;
    }
    return asObj(fields.rpcs).getUsageInfo;
  }

  function parseUsage(bodyText) {
    const trimmed = String(bodyText || '').trim();
    if (!trimmed || trimmed.startsWith('<')) return null;
    let results;
    try {
      results = JSON.parse(trimmed.replace(/^\)\]\}'\s*/, ''));
    } catch {
      return null;
    }
    if (!Array.isArray(results)) return null;
    for (const entry of results) {
      const usage = locateUsage(asObj(asObj(entry).data).viewer);
      if (!usage || !Array.isArray(usage.pools)) continue;
      const pools = usage.pools.map(asObj);
      const mapWin = (type, id, title, mins) => {
        const pool = pools.find((p) => p.poolType === type);
        if (!pool || typeof pool.percentageUsed !== 'number' || !Number.isFinite(pool.percentageUsed)) return null;
        const rawReset = asObj(pool.gxu).windowRefreshesAt;
        const resetsAt = typeof rawReset === 'string' && !Number.isNaN(Date.parse(rawReset))
          ? new Date(rawReset).toISOString() : null;
        return {
          id,
          title,
          usedPercent: Math.round(Math.min(100, Math.max(0, pool.percentageUsed * 100)) * 10) / 10,
          resetsAt,
          windowMinutes: mins,
        };
      };
      const windows = [
        mapWin('GXU_FIVE_HOURLY', 'gemini-5h', '5 小时', 300),
        mapWin('GXU_WEEKLY', 'gemini-weekly', '每周', 10080),
      ].filter(Boolean);
      if (!windows.length) return null;
      const tier = usage.subscriptionTier;
      const plan = tier === 'TIER1' ? 'Pro' : (tier === 'TIER2' || tier === 'ULTRA') ? 'Ultra' : null;
      return { plan, windows, capturedAt: new Date().toISOString() };
    }
    return null;
  }

  async function syncFromPage() {
    try {
      const slotMatch = location.pathname.match(/^\/u\/(\d+)(?:\/|$)/);
      const prefix = slotMatch ? `/u/${slotMatch[1]}` : '';
      const url =
        `${location.origin}${prefix}/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery` +
        `?query_signature=${encodeURIComponent(QUERY_SIGNATURE)}&variables=${encodeURIComponent(QUERY_VARIABLES)}`;
      const res = await fetch(url, { method: 'GET', credentials: 'include' });
      if (!res.ok) return;
      const snapshot = parseUsage(await res.text());
      if (snapshot) {
        chrome.runtime.sendMessage({ type: 'GEMINI_PAGE_SNAPSHOT', snapshot }).catch(() => {});
      }
    } catch {
      // Ignore transient page navigation errors.
    }
  }

  setTimeout(syncFromPage, 1500);
})();

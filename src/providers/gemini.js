'use strict';
// Google Gemini app usage provider (https://gemini.google.com/usage).
// Legacy file migration is handled once by store.js, never during a fetch.
const {
  sanitizeCookie,
  extractCookieHeader,
  diagnoseExtractionFailure,
} = require('./http-utils');

const BRIDGE_FRESH_MS = 60 * 60 * 1000;
const BRIDGE_STALE_MAX_MS = 6 * 60 * 60 * 1000;

const DOMAIN = 'gemini.google.com';
const USAGE_PAGE_URL = `https://${DOMAIN}/usage`;
const QUERY_SIGNATURE = '2/5lDNmBrHIZkSoin7wYb4bP/STTnKMgWgTsrorauoKeg=';
const QUERY_VARIABLES = JSON.stringify({
  g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
  workspaceRequest: { recommendationsForSurfaceRequests: [] },
  includeUsageLimits: true,
});
const PERMISSION_CODES = new Set([7, 16]);
function asObj(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val) ? val : {};
}

function locateUsage(viewer) {
  const fields = asObj(viewer);
  const limits = fields.if_can_see_usage_limits;
  if (limits !== null && typeof limits === 'object' && !Array.isArray(limits)) {
    const val = asObj(asObj(limits).rpcs).getUsageInfo;
    if (val !== undefined) return { location: 'nested', value: val };
  }
  const val = asObj(fields.rpcs).getUsageInfo;
  return val === undefined ? null : { location: 'legacy', value: val };
}

function isPermissionError(error) {
  const code = asObj(asObj(error).extensions).status?.code;
  return typeof code === 'number' && PERMISSION_CODES.has(code);
}

function isDeniedNullContainer(entry) {
  const viewer = asObj(asObj(entry.data).viewer);
  if (!Object.prototype.hasOwnProperty.call(viewer, 'if_can_see_usage_limits')) return false;
  if (viewer.if_can_see_usage_limits !== null) return false;
  const errors = Array.isArray(entry.errors) ? entry.errors.map(asObj) : [];
  const denied = errors.filter(
    (e) => Array.isArray(e.path) && e.path[0] === 'viewer' && e.path[1] === 'if_can_see_usage_limits'
  );
  return denied.length > 0 && denied.every(isPermissionError);
}

function parseIsoReset(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(raw)) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function mapTier(tier) {
  if (tier === 'TIER1') return 'Pro';
  if (tier === 'TIER2' || tier === 'ULTRA') return 'Ultra';
  return null;
}

function mapPoolWindow(pools, poolType, id, title, minutes) {
  const pool = pools.find((p) => p.poolType === poolType);
  if (!pool) return null;
  const frac = pool.percentageUsed;
  if (typeof frac !== 'number' || !Number.isFinite(frac) || frac < 0) return null;
  return {
    id,
    title,
    usedPercent: Math.round(Math.min(100, frac * 100) * 10) / 10,
    resetsAt: parseIsoReset(asObj(pool.gxu).windowRefreshesAt),
    windowMinutes: minutes,
  };
}

function parseGeminiUsageBody(bodyText) {
  const trimmed = String(bodyText || '').trim();
  if (!trimmed || trimmed.startsWith('<')) return { outcome: 'rejected' };

  const jsonText = trimmed.replace(/^\)\]\}'\s*/, '');
  let results;
  try {
    results = JSON.parse(jsonText);
  } catch {
    return { outcome: 'invalid' };
  }
  if (!Array.isArray(results)) return { outcome: 'invalid' };

  const viewerEntries = results
    .map(asObj)
    .filter((entry) => Object.prototype.hasOwnProperty.call(asObj(entry.data), 'viewer'));
  if (viewerEntries.length === 0) return { outcome: 'invalid' };

  const entry =
    viewerEntries.find((e) => locateUsage(asObj(e.data).viewer) !== null) ||
    viewerEntries.find((e) => isDeniedNullContainer(e)) ||
    viewerEntries[0];

  const viewer = asObj(entry.data).viewer;
  if (viewer === null) return { outcome: 'rejected' };

  const located = locateUsage(viewer);
  if (!located) {
    return isDeniedNullContainer(entry) ? { outcome: 'rejected' } : { outcome: 'invalid' };
  }

  if (located.value === null) {
    const errors = Array.isArray(entry.errors) ? entry.errors.map(asObj) : [];
    const expectedPath =
      located.location === 'nested'
        ? '["viewer","if_can_see_usage_limits","rpcs","getUsageInfo"]'
        : '["viewer","rpcs","getUsageInfo"]';
    const usageErrors = errors.filter((e) => JSON.stringify(e.path) === expectedPath);
    if (usageErrors.length > 0 && usageErrors.every(isPermissionError)) {
      return { outcome: 'rejected' };
    }
    return { outcome: 'invalid' };
  }

  const usage = asObj(located.value);
  if (!Array.isArray(usage.pools)) return { outcome: 'invalid' };
  const pools = usage.pools.map(asObj);

  const windows = [
    mapPoolWindow(pools, 'GXU_FIVE_HOURLY', 'gemini-5h', '5 小时', 300),
    mapPoolWindow(pools, 'GXU_WEEKLY', 'gemini-weekly', '每周', 10080),
  ].filter(Boolean);

  if (windows.length === 0) return { outcome: 'no_windows' };

  return {
    outcome: 'usage',
    plan: mapTier(usage.subscriptionTier),
    windows,
  };
}

function hasGoogleAuthCookie(cookieHeader) {
  return /(?:^|;\s*)(?:SID|__Secure-1PSID|__Secure-3PSID)=[^;\s]+/.test(String(cookieHeader || ''));
}

function buildQueryUrl(prefix) {
  return (
    `https://${DOMAIN}${prefix}/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery` +
    `?query_signature=${encodeURIComponent(QUERY_SIGNATURE)}&variables=${encodeURIComponent(QUERY_VARIABLES)}`
  );
}

async function fetchGemini(ctx = {}) {
  const base = {
    id: 'gemini',
    name: 'Gemini',
    shortName: 'GEM',
    accent: '#8b5cf6',
    source: 'gemini-web',
  };

  // When not testing a manual Cookie override, prefer a fresh snapshot pushed by the
  // local Chrome/Edge companion extension (injected via scheduler extraCtx).
  let bridgeSnap = null;
  if (ctx.cookieOverride === undefined) {
    if (ctx.bridgeSnapshot !== undefined) {
      bridgeSnap = ctx.bridgeSnapshot;
    } else if (typeof ctx.readBridgeSnapshot === 'function') {
      bridgeSnap = ctx.readBridgeSnapshot();
    }
    const capturedMs = bridgeSnap ? Date.parse(bridgeSnap.capturedAt) : NaN;
    if (bridgeSnap && bridgeSnap.ok && Number.isFinite(capturedMs)) {
      const ageMs = Date.now() - capturedMs;
      if (ageMs >= -60_000 && ageMs <= BRIDGE_FRESH_MS) {
        return {
          ...base,
          ok: true,
          source: 'browser-bridge',
          plan: bridgeSnap.plan,
          windows: bridgeSnap.windows,
          capturedAt: bridgeSnap.capturedAt,
        };
      }
    }
  }

  let rawCookie = null;
  if (ctx.cookieOverride !== undefined) {
    rawCookie = ctx.cookieOverride;
  } else if (ctx.secret?.secret) {
    rawCookie = ctx.secret.secret;
  }

  const staleBridgeFallback = () => {
    const capturedMs = bridgeSnap ? Date.parse(bridgeSnap.capturedAt) : NaN;
    if (bridgeSnap && bridgeSnap.ok && Number.isFinite(capturedMs)) {
      const ageMs = Date.now() - capturedMs;
      if (ageMs >= -60_000 && ageMs <= BRIDGE_STALE_MAX_MS) {
        return {
          ...base,
          ok: true,
          source: 'browser-bridge',
          plan: bridgeSnap.plan,
          windows: bridgeSnap.windows,
          capturedAt: bridgeSnap.capturedAt,
          stale: true,
          staleReason: '等待 Chrome/Edge 伴侣扩展同步',
        };
      }
    }
    return null;
  };

  const cookie = sanitizeCookie(rawCookie);
  if (!cookie) {
    const fallback = staleBridgeFallback();
    if (fallback) return fallback;
    return {
      ...base,
      ok: false,
      kind: 'setup',
      error: '尚未配置 Gemini 会话凭证',
      hint: '推荐在 Chrome/Edge 加载伴侣扩展自动同步（免过期）；或点击「配置凭证」复制 cURL',
      action: { type: 'edit-account', label: '配置凭证' },
      docsUrl: USAGE_PAGE_URL,
    };
  }

  const fetchFn = ctx.fetch;
  const idx = String(ctx.config?.geminiAccountIndex ?? '').trim();
  const prefixes = /^\d$/.test(idx) ? [`/u/${idx}`] : ['', '/u/1', '/u/2', '/u/3'];

  for (const prefix of prefixes) {
    const res = await fetchFn(buildQueryUrl(prefix), {
      method: 'GET',
      headers: {
        Cookie: cookie,
        Referer: USAGE_PAGE_URL,
        Accept: '*/*',
      },
      redirect: 'manual',
      signal: ctx.signal,
    });

    const location = [301, 302, 303, 307, 308].includes(res.status)
      ? res.headers.get('location') || ''
      : '';

    if (/^https:\/\/(?:www\.)?google\.com\/sorry(?:\/|[?#]|$)/i.test(location)) {
      return {
        ...base,
        ok: false,
        kind: 'auth',
        error: 'Google 需要浏览器验证',
        hint: '请先在默认浏览器打开 gemini.google.com/usage 完成验证，再点「重试」',
        action: { type: 'edit-account', label: '更新凭证' },
        docsUrl: USAGE_PAGE_URL,
      };
    }

    if (
      /^https:\/\/accounts\.google\.com(?:\/|$)/i.test(location) ||
      res.status === 401 ||
      res.status === 403
    ) {
      break;
    }

    if (res.status === 429) throw new Error('Gemini 用量查询触发频率限制');
    if (res.status >= 500) throw new Error(`Gemini 服务暂时不可用 (HTTP ${res.status})`);
    if (res.status !== 200) throw new Error(`Gemini HTTP ${res.status}`);

    const bodyText = await res.text();
    const parsed = parseGeminiUsageBody(bodyText);

    if (parsed.outcome === 'usage') {
      return {
        ...base,
        ok: true,
        plan: parsed.plan,
        windows: parsed.windows,
      };
    }
    if (parsed.outcome === 'no_windows') {
      return {
        ...base,
        ok: false,
        kind: 'setup',
        error: '当前 Google 账号未返回 Gemini 用量窗口',
        hint: '可在浏览器打开 gemini.google.com/usage 确认当前账号是否有额度展示，或更换账号重新复制',
        action: { type: 'edit-account', label: '重新配置' },
        docsUrl: USAGE_PAGE_URL,
      };
    }
    if (parsed.outcome === 'invalid') {
      throw new Error('Gemini 用量接口返回格式已变更');
    }
  }

  const fallback = staleBridgeFallback();
  if (fallback) return fallback;

  return {
    ...base,
    ok: false,
    kind: 'auth',
    error: 'Gemini 会话凭证已过期',
    hint: '推荐在 Chrome/Edge 加载伴侣扩展（托盘可打开扩展目录）自动保活，或点击「更新凭证」重新复制 cURL',
    action: { type: 'edit-account', label: '更新凭证' },
    docsUrl: USAGE_PAGE_URL,
  };
}

module.exports = {
  id: 'gemini',
  name: 'Gemini',
  shortName: 'GEM',
  accent: '#8b5cf6',
  category: 'international',
  metricType: 'quota',
  description: 'Google Gemini 桌面/网页版 5 小时与每周额度',
  authModes: [
    {
      id: 'cookie',
      label: '浏览器 cURL / Cookie',
      dashboardUrl: USAGE_PAGE_URL,
      filterHint: '在 Network 点 Doc 选 usage 或搜 executeQuery → Copy as cURL',
      validateCookie: hasGoogleAuthCookie,
      missingCookieMsg: '提取到的 Cookie 缺少 Google 登录态（SID / __Secure-1PSID），请选择 gemini.google.com 下的 usage 或 executeQuery 请求。',
    },
  ],
  docsUrl: USAGE_PAGE_URL,
  enabledByDefault: true,
  fetch: fetchGemini,
  fetchGemini,
  parseGeminiUsageBody,
  extractCookieHeader,
  hasGoogleAuthCookie,
  diagnoseExtractionFailure,
  USAGE_PAGE_URL,
};

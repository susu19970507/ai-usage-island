'use strict';
// Google Gemini app usage provider (https://gemini.google.com/usage).
// Supports per-account encrypted cookies (via ctx.secret) with fallback to legacy
// ~/.ai-usage-island/gemini-cookie.txt for seamless v0.1 -> v0.2 migration.

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  sanitizeCookie,
  extractCookieHeader,
  diagnoseExtractionFailure,
} = require('./http-utils');

const DOMAIN = 'gemini.google.com';
const USAGE_PAGE_URL = `https://${DOMAIN}/usage`;
const QUERY_SIGNATURE = '2/5lDNmBrHIZkSoin7wYb4bP/STTnKMgWgTsrorauoKeg=';
const QUERY_VARIABLES = JSON.stringify({
  g1Request: { entrypoints: ['GEMINI_USAGE_SETTINGS_UPGRADE_BANNER'] },
  workspaceRequest: { recommendationsForSurfaceRequests: [] },
  includeUsageLimits: true,
});
const PERMISSION_CODES = new Set([7, 16]);
const MANUAL_COOKIE_FILE = path.join(os.homedir(), '.ai-usage-island', 'gemini-cookie.txt');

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

function readManualCookie(filePath = MANUAL_COOKIE_FILE) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return sanitizeCookie(fs.readFileSync(filePath, 'utf8').trim());
  } catch {
    return null;
  }
}

function saveManualCookie(rawInput, filePath = MANUAL_COOKIE_FILE) {
  const cookie = extractCookieHeader(rawInput);
  if (!cookie) return null;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, cookie, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  return cookie;
}

function clearManualCookie(filePath = MANUAL_COOKIE_FILE) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore.
  }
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

  let rawCookie = null;
  if (ctx.cookieOverride !== undefined) {
    rawCookie = ctx.cookieOverride;
  } else if (ctx.secret?.secret) {
    rawCookie = ctx.secret.secret;
  } else if (!ctx.account || ctx.account.id === 'gemini-default') {
    rawCookie = readManualCookie();
  }

  const cookie = sanitizeCookie(rawCookie);
  if (!cookie) {
    return {
      ...base,
      ok: false,
      kind: 'setup',
      error: '尚未配置 Gemini 会话凭证',
      hint: '点击「配置凭证」在浏览器打开 gemini.google.com/usage 后复制 usage 或 executeQuery 的 cURL',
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

  return {
    ...base,
    ok: false,
    kind: 'auth',
    error: 'Gemini 会话凭证已过期',
    hint: '请点击「更新凭证」，从默认浏览器重新复制一次 usage / executeQuery 的 cURL',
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
  readManualCookie,
  saveManualCookie,
  clearManualCookie,
  USAGE_PAGE_URL,
  MANUAL_COOKIE_FILE,
};

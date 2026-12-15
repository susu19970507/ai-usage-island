'use strict';
// Google Gemini app usage provider (https://gemini.google.com/usage).
// Tracks the 5-hour (GXU_FIVE_HOURLY) and weekly (GXU_WEEKLY) limits shown in
// the Gemini desktop/web app, separate from Antigravity CLI quotas.
// Uses an explicitly user-provided Cookie header (copied from their own real
// Chrome/Edge browser on gemini.google.com/usage) stored locally at
// ~/.ai-usage-island/gemini-cookie.txt. Never reads other apps' cookie DBs.

const fs = require('fs');
const os = require('os');
const path = require('path');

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

function unescapeCmdCarets(str) {
  return str
    .replace(/\^\r?\n/g, '')
    .replace(/\^(.)/g, '$1')
    .replace(/%%/g, '%');
}

function unescapeAnsiC(str) {
  return str.replace(/\\(['"\\nrt]|x[0-9a-fA-F]{2})/g, (_m, seq) => {
    if (seq === "'") return "'";
    if (seq === '"') return '"';
    if (seq === '\\') return '\\';
    if (seq === 'n') return '\n';
    if (seq === 'r') return '\r';
    if (seq === 't') return '\t';
    if (seq.startsWith('x')) return String.fromCharCode(parseInt(seq.slice(1), 16));
    return seq;
  });
}

function sanitizeCookie(str) {
  let cleaned = String(str || '')
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || !cleaned.includes('=')) return null;
  return cleaned;
}

function hasGoogleAuthCookie(cookieHeader) {
  return /(?:^|;\s*)(?:SID|__Secure-1PSID|__Secure-3PSID)=[^;\s]+/.test(String(cookieHeader || ''));
}

/**
 * Extracts a clean Cookie header from any common DevTools copy format:
 *   - Copy as cURL (bash): `-b '...'`, `-b $'...'`, `-H 'cookie: ...'`, `-H $'cookie: ...'`
 *   - Copy as cURL (cmd): `-b ^"...^"`, `-H ^"cookie: ...^"` (including ^ line continuations & %%)
 *   - Copy as PowerShell: `New-Object System.Net.Cookie("NAME", "VALUE", ...)`
 *   - Copy request headers / Headers panel: `cookie: ...` or `cookie\n...`
 *   - Raw cookie value: `SID=...; __Secure-1PSID=...`
 */
function extractCookieHeader(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) return null;

  // 1. Copy as PowerShell: System.Net.Cookie("name", "value", ...) or single-quoted
  if (/System\.Net\.Cookie\s*\(/i.test(text)) {
    const pairs = [];
    const re = /System\.Net\.Cookie\s*\(\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
      pairs.push(`${m[1]}=${m[2]}`);
    }
    if (pairs.length > 0) return sanitizeCookie(pairs.join('; '));
  }

  // Collapse shell line continuations before matching cURL flags
  const cmdJoined = text.replace(/\^\r?\n\s*/g, ' ');
  const bashJoined = text.replace(/\\\r?\n\s*/g, ' ');

  // 2. Copy as cURL (cmd): -b ^"...^" or -H ^"cookie: ...^"
  const cmdFlag = cmdJoined.match(/(?:-b|--cookie)\s+\^"([\s\S]*?)\^"(?=\s|$)/i);
  if (cmdFlag) return sanitizeCookie(unescapeCmdCarets(cmdFlag[1]));
  const cmdHdr = cmdJoined.match(/(?:-H|--header)\s+\^"cookie\s*:\s*([\s\S]*?)\^"(?=\s|$)/i);
  if (cmdHdr) return sanitizeCookie(unescapeCmdCarets(cmdHdr[1]));

  // 3. Copy as cURL (bash ANSI-C $'...' or standard '...' / "...")
  const ansiB = bashJoined.match(/(?:-b|--cookie)\s+\$'((?:[^'\\]|\\.)*)'/i);
  if (ansiB) return sanitizeCookie(unescapeAnsiC(ansiB[1]));
  const ansiH = bashJoined.match(/(?:-H|--header)\s+\$'cookie\s*:\s*((?:[^'\\]|\\.)*)'/i);
  if (ansiH) return sanitizeCookie(unescapeAnsiC(ansiH[1]));

  const bashB =
    bashJoined.match(/(?:-b|--cookie)\s+'([^']+)'/i) ||
    bashJoined.match(/(?:-b|--cookie)\s+"((?:[^"\\]|\\.)+)"/i);
  if (bashB) return sanitizeCookie(bashB[1].replace(/\\"/g, '"'));

  const bashH =
    bashJoined.match(/(?:-H|--header)\s+'cookie\s*:\s*([^']+)'/i) ||
    bashJoined.match(/(?:-H|--header)\s+"cookie\s*:\s*((?:[^"\\]|\\.)+)"/i);
  if (bashH) return sanitizeCookie(bashH[1].replace(/\\"/g, '"'));

  // 4. Copy as fetch / JSON header object with explicit cookie field
  const fetchCookie = text.match(/["']cookie["']\s*:\s*["']([^"']+)["']/i);
  if (fetchCookie) return sanitizeCookie(fetchCookie[1]);

  // 5. Multiline request headers (`cookie: val` OR DevTools table copy `cookie\nval` / `cookie:\nval`)
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const sameLine = line.match(/^cookie\s*:\s*(.+)$/i);
    if (sameLine) return sanitizeCookie(sameLine[1]);
    if (/^cookie\s*:?$/i.test(line) && i + 1 < lines.length) {
      const nextVal = sanitizeCookie(lines[i + 1]);
      if (nextVal) return nextVal;
    }
  }

  // 6. Bare cookie string (reject full curl/fetch/PS commands that lacked cookie)
  if (/^\s*(curl|fetch|Invoke-WebRequest|\$session)\b/i.test(text)) return null;
  if (lines.length === 1) return sanitizeCookie(text);

  return null;
}

function diagnoseExtractionFailure(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) return '内容为空，请先复制请求或 Cookie。';
  if (/^\s*fetch\s*\(/i.test(text)) {
    return '检测到「复制为 fetch」格式：浏览器不会在 fetch 代码里包含 Cookie。请改选「复制为 cURL (bash / cmd)」或「复制请求标头」。';
  }
  if (/^\s*curl\b/i.test(text)) {
    return '已识别到 cURL 命令，但该请求中不包含 Cookie（可能右键了静态资源或未登录请求）。请在 Network 面板筛选 usage 或 executeQuery 后再右键复制。';
  }
  return '未在粘贴内容中识别到 Cookie，请确认复制了「复制为 cURL (bash / cmd)」、「复制为 PowerShell」、「复制请求标头」或直接复制 cookie 的值。';
}

function readManualCookie(filePath = MANUAL_COOKIE_FILE) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    return sanitizeCookie(raw);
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
    // Ignore cleanup errors.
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

  const cookie = ctx.cookieOverride !== undefined ? sanitizeCookie(ctx.cookieOverride) : readManualCookie();
  if (!cookie) {
    return {
      ...base,
      ok: false,
      kind: 'setup',
      error: '尚未配置 Gemini 会话凭证',
      hint: 'Google 禁止第三方内嵌窗口登录，请点击「配置 Gemini」从默认浏览器的 gemini.google.com/usage 复制一次 cURL 即可自动同步',
      action: { type: 'setup-gemini', label: '配置 Gemini' },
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
        action: { type: 'setup-gemini', label: '更新凭证' },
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

    if (res.status === 429) {
      throw new Error('Gemini 用量查询触发频率限制');
    }
    if (res.status >= 500) {
      throw new Error(`Gemini 服务暂时不可用 (HTTP ${res.status})`);
    }
    if (res.status !== 200) {
      throw new Error(`Gemini HTTP ${res.status}`);
    }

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
        action: { type: 'setup-gemini', label: '重新配置' },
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
    hint: '请点击「更新凭证」，从默认浏览器重新复制一次 cURL 或 Cookie',
    action: { type: 'setup-gemini', label: '更新凭证' },
    docsUrl: USAGE_PAGE_URL,
  };
}

module.exports = {
  id: 'gemini',
  name: 'Gemini',
  shortName: 'GEM',
  accent: '#8b5cf6',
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

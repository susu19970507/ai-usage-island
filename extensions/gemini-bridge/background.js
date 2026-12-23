'use strict';
// AI Usage Island · Gemini Companion Extension (MV3 Service Worker)
// Fetches Gemini usage percentages inside the user's real browser session and
// pushes ONLY sanitized percentages + reset timestamps to 127.0.0.1:41937.
// Cookies, prompts, and personal account fields never leave Chrome/Edge.

try {
  importScripts('bridge.local.js');
} catch {
  // Optional auto-generated local config; user can also paste token in popup.
}

const ALARM_NAME = 'island-gemini-sync';
const DEFAULT_PORT = 41937;
const DEFAULT_INTERVAL_MIN = 10;
const MIN_INTERVAL_MIN = 5;
const DOMAIN = 'gemini.google.com';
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

function buildQueryUrl(prefix) {
  return (
    `https://${DOMAIN}${prefix}/_/BardChatUi/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery` +
    `?query_signature=${encodeURIComponent(QUERY_SIGNATURE)}&variables=${encodeURIComponent(QUERY_VARIABLES)}`
  );
}

async function loadSettings() {
  const autoCfg = globalThis.ISLAND_BRIDGE_CONFIG || {};
  const stored = await chrome.storage.local.get(['token', 'port', 'intervalMin', 'accountIndex', 'enabled']);
  return {
    token: (stored.token || autoCfg.token || '').trim(),
    hasAutoToken: Boolean(autoCfg.token),
    port: Number(stored.port || autoCfg.port || DEFAULT_PORT),
    intervalMin: Math.max(MIN_INTERVAL_MIN, Number(stored.intervalMin || DEFAULT_INTERVAL_MIN)),
    accountIndex: stored.accountIndex ?? 'auto',
    enabled: stored.enabled !== false,
  };
}

async function saveStatus(status) {
  await chrome.storage.local.set({ lastStatus: { ...status, updatedAt: new Date().toISOString() } });
}

async function pushToIsland(snapshot, settings) {
  if (!settings.token) {
    const err = { ok: false, stage: 'bridge', message: '缺少配对令牌（请从灵动岛托盘复制或从原扩展目录加载）' };
    await saveStatus(err);
    return err;
  }
  const url = `http://127.0.0.1:${settings.port}/api/gemini-usage`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Island-Token': settings.token,
      },
      body: JSON.stringify({
        plan: snapshot.plan || null,
        windows: snapshot.windows,
        capturedAt: snapshot.capturedAt || new Date().toISOString(),
      }),
    });
    if (res.status === 401 || res.status === 403) {
      const err = { ok: false, stage: 'bridge', message: '配对令牌不匹配，请从灵动岛托盘重新复制令牌' };
      await saveStatus(err);
      return err;
    }
    if (!res.ok) {
      const err = { ok: false, stage: 'bridge', message: `灵动岛本地接口返回 HTTP ${res.status}` };
      await saveStatus(err);
      return err;
    }
    const okState = {
      ok: true,
      stage: 'synced',
      message: '已同步到 AI 用量灵动岛',
      plan: snapshot.plan || null,
      windows: snapshot.windows,
    };
    await saveStatus(okState);
    return okState;
  } catch {
    const err = { ok: false, stage: 'bridge', message: '未连接到本地灵动岛（请确认 AI 用量灵动岛正在运行）' };
    await saveStatus(err);
    return err;
  }
}

async function fetchFromBrowserSession(accountIndex) {
  const prefixes = /^\d$/.test(String(accountIndex))
    ? [`/u/${accountIndex}`]
    : ['', '/u/1', '/u/2', '/u/3'];

  for (const prefix of prefixes) {
    let res;
    try {
      res = await fetch(buildQueryUrl(prefix), {
        method: 'GET',
        credentials: 'include',
        redirect: 'manual',
        headers: { Accept: '*/*' },
      });
    } catch {
      return { ok: false, message: '无法访问 gemini.google.com（请检查网络/代理）' };
    }

    if (res.type === 'opaqueredirect' || [301, 302, 303, 307, 308].includes(res.status)) {
      continue;
    }
    if (res.status === 401 || res.status === 403) continue;
    if (res.status === 429) {
      return { ok: false, message: '触发频率限制，将在下个周期再试' };
    }
    if (res.status !== 200) {
      return { ok: false, message: `Gemini 返回 HTTP ${res.status}` };
    }

    const bodyText = await res.text();
    const parsed = parseGeminiUsageBody(bodyText);
    if (parsed.outcome === 'usage') {
      return {
        ok: true,
        snapshot: {
          plan: parsed.plan,
          windows: parsed.windows,
          capturedAt: new Date().toISOString(),
        },
      };
    }
    if (parsed.outcome === 'no_windows') {
      return { ok: false, message: '当前登录的 Google 账号未返回 Gemini 额度窗口' };
    }
    if (parsed.outcome === 'invalid') {
      return { ok: false, message: 'Gemini 用量接口返回格式已变更' };
    }
  }

  return { ok: false, message: '浏览器尚未登录 Gemini，请先打开 gemini.google.com/usage' };
}

let syncInFlight = null;
async function runSync({ force = false } = {}) {
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    const settings = await loadSettings();
    if (!force && !settings.enabled) return { ok: false, skipped: true };
    const fetched = await fetchFromBrowserSession(settings.accountIndex);
    if (!fetched.ok) {
      const err = { ok: false, stage: 'gemini', message: fetched.message };
      await saveStatus(err);
      return err;
    }
    return pushToIsland(fetched.snapshot, settings);
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

async function scheduleAlarm() {
  const settings = await loadSettings();
  await chrome.alarms.clear(ALARM_NAME);
  if (settings.enabled) {
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: settings.intervalMin });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  scheduleAlarm();
  runSync({ force: true });
});

chrome.runtime.onStartup.addListener(() => {
  scheduleAlarm();
  runSync({ force: false });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) runSync({ force: false });
});

let lastPagePushMs = 0;
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'GEMINI_PAGE_SNAPSHOT' && msg.snapshot) {
    const now = Date.now();
    if (now - lastPagePushMs < 60_000) {
      sendResponse({ ok: true, throttled: true });
      return false;
    }
    lastPagePushMs = now;
    loadSettings()
      .then((settings) => (settings.enabled ? pushToIsland(msg.snapshot, settings) : { ok: false, skipped: true }))
      .then(sendResponse);
    return true;
  }

  if (msg.type === 'SYNC_NOW') {
    runSync({ force: true }).then(sendResponse);
    return true;
  }

  if (msg.type === 'UPDATE_SETTINGS') {
    chrome.storage.local
      .set(msg.patch || {})
      .then(() => scheduleAlarm())
      .then(() => loadSettings())
      .then((s) => sendResponse({ ok: true, settings: s }));
    return true;
  }

  if (msg.type === 'GET_STATE') {
    Promise.all([loadSettings(), chrome.storage.local.get(['lastStatus'])])
      .then(([settings, st]) => sendResponse({ ok: true, settings, lastStatus: st.lastStatus || null }));
    return true;
  }

  return false;
});

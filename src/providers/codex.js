'use strict';
// OpenAI Codex usage provider plugin.
// Reads ~/.codex/auth.json (or custom account.localPath / $CODEX_HOME) read-only.

const fs = require('fs');
const os = require('os');
const path = require('path');

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

function resolveAuthPath(localPath) {
  const custom = String(localPath || '').trim();
  if (custom) {
    return custom.toLowerCase().endsWith('.json') ? custom : path.join(custom, 'auth.json');
  }
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(home, 'auth.json');
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* fallback */ }
  }
}

function readCredentials(filePath = resolveAuthPath()) {
  if (!fs.existsSync(filePath)) return null;
  for (let i = 0; i < 3; i++) {
    try {
      const root = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const t = root.tokens || root;
      return {
        accessToken: typeof t.access_token === 'string' && t.access_token.trim() ? t.access_token.trim() : null,
        accountId: t.account_id || t.accountId || root.account_id || root.accountId || null,
      };
    } catch {
      if (i < 2) sleepSync(50);
    }
  }
  return null;
}

function titleForWindow(seconds) {
  if (seconds === 18000) return '5 小时';
  if (seconds === 604800) return '每周';
  if (!seconds) return '用量';
  const hours = Math.round(seconds / 3600);
  return hours >= 24 ? `${Math.round(hours / 24)} 天` : `${hours} 小时`;
}

function mapWindow(id, w) {
  if (!w || typeof w.used_percent !== 'number' || !Number.isFinite(w.used_percent)) return null;
  const reset = w.reset_at ?? w.resets_at;
  return {
    id,
    title: titleForWindow(w.limit_window_seconds),
    usedPercent: Math.round(Math.max(0, Math.min(100, w.used_percent)) * 10) / 10,
    resetsAt: typeof reset === 'number' && Number.isFinite(reset) ? new Date(reset * 1000).toISOString() : null,
    windowMinutes: typeof w.limit_window_seconds === 'number' ? Math.round(w.limit_window_seconds / 60) : null,
  };
}

function parseCodexResponse(data) {
  const rl = data?.rate_limit || {};
  const windows = [
    mapWindow('primary', rl.primary_window || data?.primary_window),
    mapWindow('secondary', rl.secondary_window || data?.secondary_window),
  ].filter(Boolean);

  let credits = null;
  if (data?.credits && data.credits.has_credits) {
    const b = Number(data.credits.balance);
    if (Number.isFinite(b)) credits = b;
  }

  return {
    plan: (data?.account && data.account.plan_type) || data?.plan_type || null,
    email: (data?.account && data.account.email) || null,
    credits,
    windows,
  };
}

async function fetchCodex(ctxOrFetch) {
  const fetchFn = typeof ctxOrFetch === 'function' ? ctxOrFetch : ctxOrFetch.fetch;
  const signal = typeof ctxOrFetch === 'object' ? ctxOrFetch.signal : undefined;
  const localPath = typeof ctxOrFetch === 'object' ? ctxOrFetch.account?.localPath : '';
  const base = { id: 'codex', name: 'Codex', shortName: 'CDX', accent: '#10a37f', source: 'oauth' };

  const cred = readCredentials(resolveAuthPath(localPath));
  if (!cred || !cred.accessToken) {
    return {
      ...base,
      ok: false,
      kind: 'setup',
      error: '未找到 Codex 登录凭据',
      hint: '请打开 Codex 客户端或运行 codex login 登录后自动同步（也可在账号中心指定自定义 CODEX_HOME）',
      copyCommand: 'codex login',
    };
  }

  const headers = {
    Authorization: `Bearer ${cred.accessToken}`,
    Accept: 'application/json',
    'User-Agent': 'ai-usage-island',
  };
  if (cred.accountId) headers['ChatGPT-Account-Id'] = cred.accountId;

  const res = await fetchFn(USAGE_URL, { headers, signal });
  if (res.status === 401 || res.status === 403) {
    return {
      ...base,
      ok: false,
      kind: 'auth',
      error: 'Codex 登录已过期',
      hint: '打开 Codex 客户端或运行 codex login 重新登录后自动恢复',
      copyCommand: 'codex login',
    };
  }
  if (!res.ok) {
    throw new Error(`Codex HTTP ${res.status}`);
  }

  const data = await res.json();
  const parsed = parseCodexResponse(data);
  return {
    ...base,
    ok: true,
    ...parsed,
  };
}

module.exports = {
  id: 'codex',
  name: 'Codex',
  shortName: 'CDX',
  accent: '#10a37f',
  category: 'international',
  metricType: 'quota',
  description: 'OpenAI Codex / ChatGPT 5 小时与每周额度及余额',
  authModes: [
    { id: 'local', label: '本地自动读取', placeholder: '留空自动读取 ~/.codex/auth.json，可填自定义目录以区分多账号' },
  ],
  docsUrl: 'https://chatgpt.com/codex',
  enabledByDefault: true,
  fetch: fetchCodex,
  fetchCodex,
  parseCodexResponse,
  readCredentials,
};

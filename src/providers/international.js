'use strict';
// International AI Agent & credit providers:
// Claude / Claude Code, Cursor, GitHub Copilot, OpenRouter, Manus.

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  sanitizeCookie,
  clampPct,
  toNum,
  toIsoDate,
  formatMoney,
} = require('./http-utils');

// ─── 1. Claude / Claude Code ─────────────────────────────────────────────────
function resolveClaudeCredPath(localPath) {
  const custom = String(localPath || '').trim();
  if (custom) {
    return custom.toLowerCase().endsWith('.json') ? custom : path.join(custom, '.credentials.json');
  }
  const base = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(base, '.credentials.json');
}

function readClaudeOAuth(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const root = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const oauth = root.claudeAiOauth || root.oauth || root;
    const token = oauth.accessToken || oauth.access_token;
    if (typeof token !== 'string' || !token.trim()) return null;
    return {
      accessToken: token.trim(),
      plan: oauth.subscriptionType || oauth.rateLimitTier || null,
    };
  } catch {
    return null;
  }
}

function parseClaudeUsageWindows(data) {
  const windows = [];
  const add = (id, title, obj, mins) => {
    if (!obj || typeof obj !== 'object') return;
    const util = toNum(obj.utilization);
    if (util === null) return;
    windows.push({
      id,
      title,
      usedPercent: clampPct(util),
      resetsAt: toIsoDate(obj.resets_at || obj.resetsAt),
      windowMinutes: mins,
    });
  };
  add('five_hour', '5 小时', data?.five_hour, 300);
  add('seven_day', '每周', data?.seven_day, 10080);
  add('seven_day_opus', 'Opus 每周', data?.seven_day_opus, 10080);
  add('seven_day_sonnet', 'Sonnet 每周', data?.seven_day_sonnet, 10080);
  return windows;
}

const claudeProvider = {
  id: 'claude',
  name: 'Claude',
  shortName: 'CLD',
  accent: '#d97757',
  category: 'international',
  metricType: 'quota',
  description: 'Claude / Claude Code 5 小时与每周额度（本地 OAuth 或浏览器 cURL）',
  authModes: [
    { id: 'local', label: '本地 Claude Code 凭据', placeholder: '留空自动读取 ~/.claude/.credentials.json' },
    {
      id: 'cookie',
      label: '浏览器 cURL / Cookie',
      dashboardUrl: 'https://claude.ai/settings/usage',
      filterHint: '在 claude.ai/settings/usage 打开 Network 选 usage 或 organizations → Copy as cURL',
    },
  ],
  docsUrl: 'https://claude.ai/settings/usage',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'claude', name: 'Claude', shortName: 'CLD', accent: '#d97757' };
    const mode = ctx.account?.authMode || 'local';

    if (mode === 'cookie' || (mode === 'auto' && ctx.secret?.secret)) {
      const cookie = sanitizeCookie(ctx.secret?.secret);
      if (!cookie) {
        return {
          ...base,
          ok: false,
          kind: 'setup',
          error: '未配置 Claude 会话 Cookie',
          hint: '在账号中心从 claude.ai/settings/usage 复制 cURL 即可',
          action: { type: 'edit-account', label: '配置凭证' },
        };
      }
      const headers = {
        Cookie: cookie,
        Accept: 'application/json',
        Referer: 'https://claude.ai/settings/usage',
        Origin: 'https://claude.ai',
      };
      if (ctx.secret?.userAgent) headers['User-Agent'] = ctx.secret.userAgent;

      const orgRes = await ctx.fetch('https://claude.ai/api/organizations', { headers, signal: ctx.signal });
      if (orgRes.status === 401 || orgRes.status === 403) {
        return {
          ...base,
          ok: false,
          kind: 'auth',
          error: 'Claude 会话已过期或触发防护',
          hint: '请在浏览器打开 claude.ai/settings/usage 刷新后重新复制 cURL',
          action: { type: 'edit-account', label: '更新凭证' },
        };
      }
      if (!orgRes.ok) throw new Error(`Claude HTTP ${orgRes.status}`);
      const orgs = await orgRes.json();
      const org = Array.isArray(orgs)
        ? orgs.find((o) => Array.isArray(o.capabilities) && o.capabilities.includes('chat')) || orgs[0]
        : null;
      if (!org?.uuid) throw new Error('Claude 未找到可用组织');

      const usageRes = await ctx.fetch(`https://claude.ai/api/organizations/${encodeURIComponent(org.uuid)}/usage`, {
        headers,
        signal: ctx.signal,
      });
      if (!usageRes.ok) throw new Error(`Claude usage HTTP ${usageRes.status}`);
      const usage = await usageRes.json();
      const windows = parseClaudeUsageWindows(usage);
      return {
        ...base,
        ok: true,
        source: 'cookie',
        plan: org.rate_limit_tier || org.billing_type || 'Pro',
        windows,
      };
    }

    // Local Claude Code OAuth
    const cred = readClaudeOAuth(resolveClaudeCredPath(ctx.account?.localPath));
    if (!cred) {
      return {
        ...base,
        ok: false,
        kind: 'setup',
        error: '未找到本地 Claude Code 凭据',
        hint: '请先登录 Claude Code，或在账号中心改用「浏览器 cURL / Cookie」接入 claude.ai',
        action: { type: 'edit-account', label: '配置凭证' },
      };
    }
    const res = await ctx.fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: {
        Authorization: `Bearer ${cred.accessToken}`,
        Accept: 'application/json',
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'ai-usage-island',
      },
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ...base,
        ok: false,
        kind: 'auth',
        error: 'Claude OAuth 令牌已过期',
        hint: '请打开 Claude Code 重新登录，或切换为浏览器 cURL 接入',
        action: { type: 'edit-account', label: '配置凭证' },
      };
    }
    if (!res.ok) throw new Error(`Claude OAuth HTTP ${res.status}`);
    const data = await res.json();
    return {
      ...base,
      ok: true,
      source: 'oauth',
      plan: cred.plan ? String(cred.plan).replace(/^default_claude_/i, '').slice(0, 14) : 'Claude',
      windows: parseClaudeUsageWindows(data),
    };
  },
};

// ─── 2. Cursor ───────────────────────────────────────────────────────────────
function parseCursorSummary(data) {
  const windows = [];
  const planObj = data?.individualUsage?.plan || data?.planUsage || null;
  if (planObj && typeof planObj === 'object') {
    const used = toNum(planObj.used);
    const limit = toNum(planObj.limit) ?? (used !== null && toNum(planObj.remaining) !== null ? used + toNum(planObj.remaining) : null);
    const pct = toNum(planObj.totalPercentUsed) ?? (used !== null && limit > 0 ? (used / limit) * 100 : null);
    if (pct !== null) {
      windows.push({
        id: 'cursor-plan',
        title: '套餐额度',
        usedPercent: clampPct(pct),
        resetsAt: toIsoDate(data?.billingCycleEnd),
        subtitle: used !== null && limit ? `$${(used / 100).toFixed(2)} / $${(limit / 100).toFixed(2)}` : null,
      });
    }
  }
  const onDemand = data?.individualUsage?.onDemand || null;
  if (onDemand && onDemand.enabled && toNum(onDemand.limit) > 0) {
    const used = toNum(onDemand.used) || 0;
    const limit = toNum(onDemand.limit);
    windows.push({
      id: 'cursor-ondemand',
      title: '按量扩展',
      usedPercent: clampPct((used / limit) * 100),
      resetsAt: toIsoDate(data?.billingCycleEnd),
      subtitle: `$${(used / 100).toFixed(2)} / $${(limit / 100).toFixed(2)}`,
    });
  }
  return {
    plan: data?.membershipType || 'Cursor',
    windows,
  };
}

const cursorProvider = {
  id: 'cursor',
  name: 'Cursor',
  shortName: 'CUR',
  accent: '#06b6d4',
  category: 'international',
  metricType: 'quota',
  description: 'Cursor 套餐用量与按量扩展消费（cursor.com 浏览器 cURL）',
  authModes: [
    {
      id: 'cookie',
      label: '浏览器 cURL / Cookie',
      dashboardUrl: 'https://cursor.com/dashboard?tab=usage',
      filterHint: '在 cursor.com/dashboard 打开 Network 选 usage-summary → Copy as cURL',
    },
  ],
  docsUrl: 'https://cursor.com/dashboard?tab=usage',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'cursor', name: 'Cursor', shortName: 'CUR', accent: '#06b6d4', source: 'cookie' };
    const cookie = sanitizeCookie(ctx.secret?.secret);
    if (!cookie) {
      return {
        ...base,
        ok: false,
        kind: 'setup',
        error: '尚未配置 Cursor Cookie',
        hint: '在浏览器打开 cursor.com/dashboard 复制 usage-summary 请求的 cURL',
        action: { type: 'edit-account', label: '配置凭证' },
      };
    }
    const headers = {
      Cookie: cookie,
      Accept: 'application/json',
      Referer: 'https://cursor.com/dashboard',
    };
    const res = await ctx.fetch('https://cursor.com/api/usage-summary', { headers, signal: ctx.signal });
    if (res.status === 401 || res.status === 403) {
      return {
        ...base,
        ok: false,
        kind: 'auth',
        error: 'Cursor 登录已过期',
        hint: '请重新打开 cursor.com/dashboard 复制 cURL 更新凭证',
        action: { type: 'edit-account', label: '更新凭证' },
      };
    }
    if (!res.ok) throw new Error(`Cursor HTTP ${res.status}`);
    const data = await res.json();
    const parsed = parseCursorSummary(data);
    if (parsed.windows.length === 0) {
      return { ...base, ok: false, kind: 'setup', error: 'Cursor 未返回可用额度窗口', hint: '请确认当前账号拥有有效订阅' };
    }
    return { ...base, ok: true, ...parsed };
  },
};

// ─── 3. GitHub Copilot ───────────────────────────────────────────────────────
function parseCopilotUsage(data) {
  const windows = [];
  const snaps = data?.quota_snapshots || {};
  const reset = toIsoDate(data?.quota_reset_date_utc || data?.quota_reset_date);

  const addSnap = (key, title) => {
    const s = snaps[key];
    if (!s || s.unlimited) return;
    let pctRem = toNum(s.percent_remaining);
    if (pctRem === null && toNum(s.remaining) !== null && toNum(s.entitlement) > 0) {
      pctRem = (toNum(s.remaining) / toNum(s.entitlement)) * 100;
    }
    if (pctRem === null) return;
    windows.push({
      id: `copilot-${key}`,
      title,
      usedPercent: clampPct(100 - pctRem),
      resetsAt: reset,
      subtitle: toNum(s.remaining) !== null && toNum(s.entitlement) > 0
        ? `剩 ${Math.round(toNum(s.remaining))} / ${Math.round(toNum(s.entitlement))}`
        : null,
    });
  };

  addSnap('premium_interactions', 'Premium 请求');
  addSnap('chat', 'Chat 额度');
  addSnap('completions', '代码补全');

  return {
    plan: data?.copilot_plan || 'Copilot',
    windows,
  };
}

const copilotProvider = {
  id: 'copilot',
  name: 'GitHub Copilot',
  shortName: 'CPL',
  accent: '#6366f1',
  category: 'international',
  metricType: 'quota',
  description: 'GitHub Copilot Premium 请求与补全额度（GitHub Token）',
  authModes: [
    {
      id: 'api-key',
      label: 'GitHub Token (PAT / OAuth)',
      dashboardUrl: 'https://github.com/settings/tokens',
      placeholder: '粘贴 GitHub Token（gho_ / ghp_ ...）',
    },
  ],
  docsUrl: 'https://github.com/settings/copilot',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'copilot', name: 'GitHub Copilot', shortName: 'CPL', accent: '#6366f1', source: 'api' };
    const token = String(ctx.secret?.secret || '').trim();
    if (!token) {
      return {
        ...base,
        ok: false,
        kind: 'setup',
        error: '尚未填写 GitHub Token',
        hint: '在账号中心填入 GitHub Token（或使用 gh auth token 获取）',
        action: { type: 'edit-account', label: '填写 Token' },
      };
    }
    const res = await ctx.fetch('https://api.github.com/copilot_internal/user', {
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/json',
        'User-Agent': 'GitHubCopilotChat/0.26.7',
      },
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ...base,
        ok: false,
        kind: 'auth',
        error: 'GitHub Token 无效或缺少 Copilot 权限',
        hint: '请确认 Token 有效且账号已开通 GitHub Copilot',
        action: { type: 'edit-account', label: '更新 Token' },
      };
    }
    if (!res.ok) throw new Error(`Copilot HTTP ${res.status}`);
    const data = await res.json();
    const parsed = parseCopilotUsage(data);
    if (parsed.windows.length === 0) {
      return {
        ...base,
        ok: true,
        plan: parsed.plan,
        balance: { display: '无限制', short: '无限', amount: null, currency: 'PTS', details: [] },
        windows: [],
      };
    }
    return { ...base, ok: true, ...parsed };
  },
};

// ─── 4. OpenRouter ───────────────────────────────────────────────────────────
function parseOpenRouter(creditsJson, keyJson) {
  const cData = creditsJson?.data || creditsJson || {};
  const totalCredits = toNum(cData.total_credits);
  const totalUsage = toNum(cData.total_usage) || 0;
  const kData = keyJson?.data || {};
  const limit = toNum(kData.limit);
  const limitRemaining = toNum(kData.limit_remaining);
  const keyUsage = toNum(kData.usage);

  const windows = [];
  if (limit && limit > 0) {
    const used = keyUsage ?? (limitRemaining !== null ? Math.max(0, limit - limitRemaining) : 0);
    windows.push({
      id: 'or-key-limit',
      title: 'Key 限额',
      usedPercent: clampPct((used / limit) * 100),
      subtitle: `${formatMoney(used, 'USD')} / ${formatMoney(limit, 'USD')}`,
    });
  }

  let balance = null;
  if (totalCredits !== null) {
    const rem = Math.max(0, totalCredits - totalUsage);
    balance = {
      display: formatMoney(rem, 'USD'),
      short: `$${rem >= 100 ? Math.round(rem) : rem.toFixed(1)}`,
      amount: rem,
      currency: 'USD',
      details: [
        { label: '总额度', value: formatMoney(totalCredits, 'USD') },
        { label: '已用', value: formatMoney(totalUsage, 'USD') },
      ],
    };
  } else if (limitRemaining !== null) {
    balance = {
      display: formatMoney(limitRemaining, 'USD'),
      short: `$${limitRemaining.toFixed(1)}`,
      amount: limitRemaining,
      currency: 'USD',
      details: keyUsage !== null ? [{ label: '已用', value: formatMoney(keyUsage, 'USD') }] : [],
    };
  }

  return {
    plan: kData.is_free_tier ? 'Free' : 'Credits',
    balance,
    credits: balance?.amount ?? null,
    windows,
  };
}

const openRouterProvider = {
  id: 'openrouter',
  name: 'OpenRouter',
  shortName: 'OR',
  accent: '#a855f7',
  category: 'international',
  metricType: 'balance',
  description: 'OpenRouter 剩余美元余额、总消费与 Key 限额',
  authModes: [
    {
      id: 'api-key',
      label: 'API Key',
      dashboardUrl: 'https://openrouter.ai/settings/keys',
      placeholder: 'sk-or-v1-...',
    },
  ],
  docsUrl: 'https://openrouter.ai/settings/credits',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'openrouter', name: 'OpenRouter', shortName: 'OR', accent: '#a855f7', source: 'api' };
    const key = String(ctx.secret?.secret || '').trim();
    if (!key) {
      return {
        ...base,
        ok: false,
        kind: 'setup',
        error: '尚未填写 OpenRouter API Key',
        hint: '在账号中心填入 sk-or-v1-... 密钥即可查询余额',
        action: { type: 'edit-account', label: '填写 Key' },
      };
    }
    const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
    const [credRes, keyRes] = await Promise.all([
      ctx.fetch('https://openrouter.ai/api/v1/credits', { headers, signal: ctx.signal }),
      ctx.fetch('https://openrouter.ai/api/v1/key', { headers, signal: ctx.signal }),
    ]);
    if (credRes.status === 401 || keyRes.status === 401) {
      return {
        ...base,
        ok: false,
        kind: 'auth',
        error: 'OpenRouter API Key 无效',
        hint: '请检查 Key 是否正确或已被撤销',
        action: { type: 'edit-account', label: '更新 Key' },
      };
    }
    const creditsJson = credRes.ok ? await credRes.json() : null;
    const keyJson = keyRes.ok ? await keyRes.json() : null;
    if (!creditsJson && !keyJson) throw new Error(`OpenRouter HTTP ${credRes.status}`);
    return { ...base, ok: true, ...parseOpenRouter(creditsJson, keyJson) };
  },
};

// ─── 5. Manus ────────────────────────────────────────────────────────────────
const manusProvider = {
  id: 'manus',
  name: 'Manus',
  shortName: 'MNS',
  accent: '#ec4899',
  category: 'international',
  metricType: 'balance',
  description: 'Manus 可用积分与周期刷新积分（manus.im 浏览器 cURL）',
  authModes: [
    {
      id: 'cookie',
      label: '浏览器 cURL / Cookie',
      dashboardUrl: 'https://manus.im/app',
      filterHint: '在 manus.im 打开 Network 选 GetAvailableCredits 或主请求 → Copy as cURL',
    },
  ],
  docsUrl: 'https://manus.im/app',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'manus', name: 'Manus', shortName: 'MNS', accent: '#ec4899', source: 'cookie' };
    const cookie = sanitizeCookie(ctx.secret?.secret);
    if (!cookie) {
      return {
        ...base,
        ok: false,
        kind: 'setup',
        error: '尚未配置 Manus Cookie',
        hint: '在浏览器登录 manus.im 后复制 cURL 即可查积分',
        action: { type: 'edit-account', label: '配置凭证' },
      };
    }
    const res = await ctx.fetch('https://api.manus.im/user.v1.UserService/GetAvailableCredits', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://manus.im',
        Referer: 'https://manus.im/',
      },
      body: '{}',
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ...base,
        ok: false,
        kind: 'auth',
        error: 'Manus 会话已过期',
        hint: '请重新从 manus.im 复制 cURL',
        action: { type: 'edit-account', label: '更新凭证' },
      };
    }
    if (!res.ok) throw new Error(`Manus HTTP ${res.status}`);
    const data = await res.json();
    const total = toNum(data.totalCredits ?? data.total_credits) ?? 0;
    const details = [];
    if (toNum(data.refreshCredits) !== null) details.push({ label: '每日刷新', value: `${Math.round(toNum(data.refreshCredits))}` });
    if (toNum(data.freeCredits) !== null) details.push({ label: '免费', value: `${Math.round(toNum(data.freeCredits))}` });
    if (toNum(data.addonCredits) !== null) details.push({ label: '加购', value: `${Math.round(toNum(data.addonCredits))}` });
    return {
      ...base,
      ok: true,
      plan: 'Credits',
      balance: {
        display: `${Math.round(total).toLocaleString()} 积分`,
        short: `${Math.round(total)}分`,
        amount: total,
        currency: 'PTS',
        details,
      },
      windows: [],
    };
  },
};

module.exports = {
  INTERNATIONAL_PROVIDERS: [
    claudeProvider,
    cursorProvider,
    copilotProvider,
    openRouterProvider,
    manusProvider,
  ],
  parseClaudeUsageWindows,
  parseCursorSummary,
  parseCopilotUsage,
  parseOpenRouter,
};

'use strict';
// Domestic (China) AI Agent Coding Plans, Token Plans, Credit Balances,
// and universal One-API / New-API compatible gateway provider.

const {
  sanitizeCookie,
  clampPct,
  toNum,
  toIsoDate,
  formatMoney,
  normalizeBaseUrl,
} = require('./http-utils');

// ─── 1. DeepSeek ─────────────────────────────────────────────────────────────
function parseDeepSeekBalance(data) {
  const infos = Array.isArray(data?.balance_infos) ? data.balance_infos : [];
  const primary = infos.find((i) => i.currency === 'CNY') || infos[0];
  if (!primary) return null;
  const currency = primary.currency || 'CNY';
  const total = toNum(primary.total_balance) ?? 0;
  const granted = toNum(primary.granted_balance);
  const topped = toNum(primary.topped_up_balance);
  const details = [];
  if (topped !== null) details.push({ label: '充值', value: formatMoney(topped, currency) });
  if (granted !== null) details.push({ label: '赠送', value: formatMoney(granted, currency) });
  return {
    plan: data?.is_available === false ? '余额不足' : 'API',
    balance: {
      display: formatMoney(total, currency),
      short: formatMoney(total, currency).replace(/\.00$/, ''),
      amount: total,
      currency,
      details,
    },
    windows: [],
  };
}

const deepseekProvider = {
  id: 'deepseek',
  name: 'DeepSeek',
  shortName: 'DS',
  accent: '#3b82f6',
  category: 'domestic',
  metricType: 'balance',
  description: '深度求索 DeepSeek API 总余额、充值余额与赠送余额',
  authModes: [
    {
      id: 'api-key',
      label: 'API Key',
      dashboardUrl: 'https://platform.deepseek.com/api_keys',
      placeholder: 'sk-...',
    },
  ],
  docsUrl: 'https://platform.deepseek.com/usage',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'deepseek', name: 'DeepSeek', shortName: 'DS', accent: '#3b82f6', source: 'api' };
    const key = String(ctx.secret?.secret || '').trim();
    if (!key) {
      return { ...base, ok: false, kind: 'setup', error: '尚未填写 DeepSeek API Key', hint: '在账号中心填入 sk-... 密钥', action: { type: 'edit-account', label: '填写 Key' } };
    }
    const res = await ctx.fetch('https://api.deepseek.com/user/balance', {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: 'DeepSeek API Key 无效', hint: '请检查密钥是否正确', action: { type: 'edit-account', label: '更新 Key' } };
    }
    if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}`);
    const parsed = parseDeepSeekBalance(await res.json());
    if (!parsed) throw new Error('DeepSeek 余额响应为空');
    return { ...base, ok: true, ...parsed };
  },
};

// ─── 2. 硅基流动 SiliconFlow ─────────────────────────────────────────────────
function parseSiliconFlow(json, region) {
  const data = json?.data || json || {};
  const currency = region === 'global' ? 'USD' : 'CNY';
  const total = toNum(data.totalBalance ?? data.total_balance ?? data.balance);
  if (total === null) return null;
  const charge = toNum(data.chargeBalance ?? data.charge_balance);
  const gift = toNum(data.balance);
  const details = [];
  if (charge !== null) details.push({ label: '充值', value: formatMoney(charge, currency) });
  if (gift !== null && charge !== null) details.push({ label: '赠送', value: formatMoney(gift, currency) });
  return {
    plan: region === 'global' ? 'Global' : '国内站',
    balance: {
      display: formatMoney(total, currency),
      short: formatMoney(total, currency).replace(/\.00$/, ''),
      amount: total,
      currency,
      details,
    },
    windows: [],
  };
}

const siliconflowProvider = {
  id: 'siliconflow',
  name: '硅基流动',
  shortName: 'SF',
  accent: '#7c3aed',
  category: 'domestic',
  metricType: 'balance',
  description: 'SiliconFlow 账户总余额、充值与赠送余额（支持国内 CNY / 国际 USD）',
  regions: [
    { id: 'cn', label: '国内站 (.cn · CNY)' },
    { id: 'global', label: '国际站 (.com · USD)' },
  ],
  authModes: [
    {
      id: 'api-key',
      label: 'API Key',
      dashboardUrl: 'https://cloud.siliconflow.cn/account/ak',
      placeholder: 'sk-...',
    },
  ],
  docsUrl: 'https://cloud.siliconflow.cn/account/ak',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'siliconflow', name: '硅基流动', shortName: 'SF', accent: '#7c3aed', source: 'api' };
    const key = String(ctx.secret?.secret || '').trim();
    if (!key) {
      return { ...base, ok: false, kind: 'setup', error: '尚未填写硅基流动 API Key', hint: '在账号中心填入 API Key', action: { type: 'edit-account', label: '填写 Key' } };
    }
    const region = ctx.account?.region || 'cn';
    const origin = region === 'global' ? 'https://api.siliconflow.com' : 'https://api.siliconflow.cn';
    const res = await ctx.fetch(`${origin}/v1/user/info`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: '硅基流动 API Key 无效', hint: '请检查密钥与站点（国内/国际）是否匹配', action: { type: 'edit-account', label: '更新 Key' } };
    }
    if (!res.ok) throw new Error(`SiliconFlow HTTP ${res.status}`);
    const parsed = parseSiliconFlow(await res.json(), region);
    if (!parsed) throw new Error('硅基流动余额解析失败');
    return { ...base, ok: true, ...parsed };
  },
};

// ─── 3. Kimi Code / Moonshot ─────────────────────────────────────────────────
function parseKimiCodeUsage(data) {
  const windows = [];
  const addPool = (id, title, pool, mins) => {
    if (!pool || typeof pool !== 'object') return;
    const total = toNum(pool.limit ?? pool.total);
    const used = toNum(pool.used);
    const remaining = toNum(pool.remaining);
    let pct = toNum(pool.used_percent ?? pool.usedPercent);
    if (pct === null && total > 0) {
      const actualUsed = used !== null ? used : (remaining !== null ? Math.max(0, total - remaining) : null);
      if (actualUsed !== null) pct = (actualUsed / total) * 100;
    }
    if (pct === null) return;
    windows.push({
      id,
      title,
      usedPercent: clampPct(pct),
      resetsAt: toIsoDate(pool.resetTime ?? pool.reset_time ?? pool.resetAt ?? pool.reset_at),
      windowMinutes: mins,
    });
  };

  if (data?.usage) addPool('kimi-usage', '周期额度', data.usage, null);
  if (data?.limit_5h) addPool('kimi-5h', '5 小时', data.limit_5h, 300);
  if (data?.limit_7d) addPool('kimi-7d', '每周', data.limit_7d, 10080);

  if (Array.isArray(data?.limits)) {
    for (const item of data.limits) {
      const detail = item?.detail || item;
      const win = item?.window || {};
      const dur = toNum(win.duration);
      const unit = String(win.timeUnit || '').toUpperCase();
      let title = '周期额度';
      let mins = null;
      if (unit.includes('HOUR') && dur) {
        title = `${dur} 小时`;
        mins = dur * 60;
      } else if (unit.includes('MINUTE') && dur) {
        title = dur >= 60 ? `${Math.round(dur / 60)} 小时` : `${dur} 分钟`;
        mins = dur;
      } else if (unit.includes('DAY') && dur) {
        title = dur === 7 ? '每周' : `${dur} 天`;
        mins = dur * 1440;
      }
      addPool(`kimi-${title}`, title, detail, mins);
    }
  }

  return { plan: 'Kimi Code', windows };
}

const kimiProvider = {
  id: 'kimi',
  name: 'Kimi / Moonshot',
  shortName: 'KMI',
  accent: '#0ea5e9',
  category: 'domestic',
  metricType: 'hybrid',
  description: 'Kimi Code Coding Plan 5 小时/每周配额，或 Moonshot 开放平台余额',
  regions: [
    { id: 'coding', label: 'Kimi Code 编程套餐 (api.kimi.com)' },
    { id: 'cn', label: 'Moonshot 国内余额 (api.moonshot.cn · CNY)' },
    { id: 'global', label: 'Moonshot 国际余额 (api.moonshot.ai · USD)' },
  ],
  authModes: [
    {
      id: 'api-key',
      label: 'API Key',
      dashboardUrl: 'https://platform.moonshot.cn/console/api-keys',
      placeholder: 'sk-kimi-... 或 sk-...',
    },
  ],
  docsUrl: 'https://www.kimi.com/code',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'kimi', name: 'Kimi / Moonshot', shortName: 'KMI', accent: '#0ea5e9', source: 'api' };
    const key = String(ctx.secret?.secret || '').trim();
    if (!key) {
      return { ...base, ok: false, kind: 'setup', error: '尚未填写 Kimi / Moonshot API Key', hint: '在账号中心填入 API Key', action: { type: 'edit-account', label: '填写 Key' } };
    }
    const region = ctx.account?.region || 'coding';
    const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json', 'User-Agent': 'ai-usage-island' };

    if (region === 'coding') {
      const res = await ctx.fetch('https://api.kimi.com/coding/v1/usages', { headers, signal: ctx.signal });
      if (res.status === 401 || res.status === 403) {
        return { ...base, ok: false, kind: 'auth', error: 'Kimi Code API Key 无效', hint: '请确认使用的是 Kimi Code 专属 Key，或切换为 Moonshot 余额模式', action: { type: 'edit-account', label: '更新配置' } };
      }
      if (!res.ok) throw new Error(`Kimi Code HTTP ${res.status}`);
      const parsed = parseKimiCodeUsage(await res.json());
      return { ...base, ok: true, ...parsed };
    }

    const origin = region === 'global' ? 'https://api.moonshot.ai' : 'https://api.moonshot.cn';
    const currency = region === 'global' ? 'USD' : 'CNY';
    const res = await ctx.fetch(`${origin}/v1/users/me/balance`, { headers, signal: ctx.signal });
    if (res.status === 401 || res.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: 'Moonshot API Key 无效', hint: '请检查 Key 与站点（国内/国际）是否匹配', action: { type: 'edit-account', label: '更新 Key' } };
    }
    if (!res.ok) throw new Error(`Moonshot HTTP ${res.status}`);
    const json = await res.json();
    const d = json?.data || json || {};
    const avail = toNum(d.available_balance) ?? 0;
    const cash = toNum(d.cash_balance);
    const voucher = toNum(d.voucher_balance);
    const details = [];
    if (cash !== null) details.push({ label: '现金', value: formatMoney(cash, currency) });
    if (voucher !== null) details.push({ label: '代金券', value: formatMoney(voucher, currency) });
    return {
      ...base,
      ok: true,
      plan: region === 'global' ? 'Global' : 'Moonshot',
      balance: {
        display: formatMoney(avail, currency),
        short: formatMoney(avail, currency).replace(/\.00$/, ''),
        amount: avail,
        currency,
        details,
      },
      windows: [],
    };
  },
};

// ─── 4. MiniMax Coding Plan ──────────────────────────────────────────────────
function parseMiniMaxRemains(data) {
  const list = Array.isArray(data?.model_remains)
    ? data.model_remains
    : Array.isArray(data?.data?.model_remains)
      ? data.data.model_remains
      : [];
  const windows = [];

  for (const item of list) {
    const total = toNum(item.current_interval_total_count ?? item.currentIntervalTotalCount);
    const remOrUsed = toNum(item.current_interval_usage_count ?? item.currentIntervalUsageCount);
    const remPct = toNum(item.current_interval_remaining_percent);
    const usedPctDirect = toNum(item.current_interval_used_percent);
    let usedPct = usedPctDirect;
    if (usedPct === null && remPct !== null) usedPct = 100 - remPct;
    if (usedPct === null && total > 0 && remOrUsed !== null) {
      // MiniMax `current_interval_usage_count` historically tracks remaining count in remains API
      const remaining = Math.min(total, Math.max(0, remOrUsed));
      usedPct = ((total - remaining) / total) * 100;
    }
    if (usedPct === null) continue;
    const endTime = toIsoDate(item.end_time ?? item.endTime);
    const modelName = item.model_name || item.modelName || '5 小时';
    const isWeekly = Boolean(item.is_weekly) || /week/i.test(modelName);
    windows.push({
      id: `mm-${windows.length}`,
      title: isWeekly ? '每周' : (windows.length === 0 ? '5 小时' : modelName),
      usedPercent: clampPct(usedPct),
      resetsAt: endTime,
    });
    if (windows.length >= 2) break;
  }

  return { plan: 'Coding Plan', windows };
}

const minimaxProvider = {
  id: 'minimax',
  name: 'MiniMax',
  shortName: 'MMX',
  accent: '#f43f5e',
  category: 'domestic',
  metricType: 'quota',
  description: 'MiniMax / 海螺 Coding Plan 5 小时与每周额度（支持国内 .cn / 国际 .io）',
  regions: [
    { id: 'cn', label: '国内站 (platform.minimax.cn)' },
    { id: 'global', label: '国际站 (platform.minimax.io)' },
  ],
  authModes: [
    {
      id: 'api-key',
      label: 'Coding Plan API Token',
      dashboardUrl: 'https://platform.minimax.cn/user-center/payment/coding-plan',
      placeholder: '粘贴 MiniMax Coding Plan API Key',
    },
    {
      id: 'cookie',
      label: '浏览器 cURL / Cookie',
      dashboardUrl: 'https://platform.minimax.cn/console/usage',
      filterHint: '在 MiniMax 控制台用量页打开 Network 选 remains → Copy as cURL',
    },
  ],
  docsUrl: 'https://platform.minimax.cn/user-center/payment/coding-plan',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'minimax', name: 'MiniMax', shortName: 'MMX', accent: '#f43f5e' };
    const secret = String(ctx.secret?.secret || '').trim();
    if (!secret) {
      return { ...base, ok: false, kind: 'setup', error: '尚未配置 MiniMax 凭证', hint: '在账号中心填入 Coding Plan API Key 或浏览器 cURL', action: { type: 'edit-account', label: '配置凭证' } };
    }
    const region = ctx.account?.region || 'cn';
    const mode = ctx.account?.authMode || 'api-key';
    const host = region === 'global' ? 'https://platform.minimax.io' : 'https://platform.minimax.cn';
    const url = `${host}/v1/api/openplatform/coding_plan/remains`;
    const headers = { Accept: 'application/json' };
    if (mode === 'cookie') {
      headers.Cookie = sanitizeCookie(secret);
      headers.Referer = `${host}/`;
    } else {
      headers.Authorization = `Bearer ${secret}`;
    }

    const res = await ctx.fetch(url, { headers, signal: ctx.signal });
    if (res.status === 401 || res.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: 'MiniMax 凭证无效或已过期', hint: '请检查密钥/站点是否匹配或重新复制 cURL', action: { type: 'edit-account', label: '更新凭证' } };
    }
    if (!res.ok) throw new Error(`MiniMax HTTP ${res.status}`);
    const data = await res.json();
    if (data?.base_resp?.status_code && data.base_resp.status_code !== 0) {
      return { ...base, ok: false, kind: 'auth', error: data.base_resp.status_msg || 'MiniMax 返回错误', hint: '请确认账号已开通 Coding Plan', action: { type: 'edit-account', label: '更新凭证' } };
    }
    const parsed = parseMiniMaxRemains(data);
    return { ...base, ok: true, source: mode, ...parsed };
  },
};

// ─── 5. 智谱 GLM / BigModel / Z.ai ───────────────────────────────────────────
function parseZaiQuota(json) {
  const limits = Array.isArray(json?.data?.limits)
    ? json.data.limits
    : Array.isArray(json?.limits)
      ? json.limits
      : [];
  const windows = [];

  for (const l of limits) {
    const type = String(l.type || l.limit_type || '').toUpperCase();
    if (type && !['TOKENS_LIMIT', 'TIME_LIMIT', 'TOKENS', 'MCP'].includes(type)) continue;
    const usage = toNum(l.usage ?? l.total);
    const remaining = toNum(l.remaining);
    const current = toNum(l.currentValue ?? l.current_value ?? l.used);
    let pct = toNum(l.percentage);
    if (usage > 0 && (remaining !== null || current !== null)) {
      const used = current !== null ? current : Math.max(0, usage - remaining);
      pct = (used / usage) * 100;
    }
    if (pct === null) continue;
    const unitNum = toNum(l.number);
    const title = type.includes('TIME') || type === 'MCP'
      ? 'MCP 次数'
      : unitNum === 5 ? '5 小时' : unitNum === 7 ? '每周' : 'Token 配额';
    windows.push({
      id: `zai-${type || windows.length}`,
      title,
      usedPercent: clampPct(pct),
      resetsAt: toIsoDate(l.nextResetTime ?? l.next_reset_time),
    });
  }
  return { plan: 'GLM Coding', windows };
}

const zaiProvider = {
  id: 'zai',
  name: '智谱 GLM / Z.ai',
  shortName: 'GLM',
  accent: '#2563eb',
  category: 'domestic',
  metricType: 'quota',
  description: '智谱 BigModel / Z.ai Coding Plan 配额窗口（支持国内 & 国际站）',
  regions: [
    { id: 'cn', label: '智谱国内站 (open.bigmodel.cn)' },
    { id: 'global', label: 'Z.ai 国际站 (api.z.ai)' },
  ],
  authModes: [
    {
      id: 'api-key',
      label: 'API Key',
      dashboardUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
      placeholder: '粘贴智谱 / Z.ai API Key',
    },
  ],
  docsUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'zai', name: '智谱 GLM', shortName: 'GLM', accent: '#2563eb', source: 'api' };
    const key = String(ctx.secret?.secret || '').trim();
    if (!key) {
      return { ...base, ok: false, kind: 'setup', error: '尚未填写智谱 / Z.ai API Key', hint: '在账号中心填入 API Key', action: { type: 'edit-account', label: '填写 Key' } };
    }
    const region = ctx.account?.region || 'cn';
    const url = region === 'global'
      ? 'https://api.z.ai/api/monitor/usage/quota/limit'
      : 'https://open.bigmodel.cn/api/monitor/usage/quota/limit';
    const res = await ctx.fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: '智谱 API Key 无效', hint: '请检查 Key 与站点是否匹配', action: { type: 'edit-account', label: '更新 Key' } };
    }
    if (!res.ok) throw new Error(`GLM HTTP ${res.status}`);
    const json = await res.json();
    const parsed = parseZaiQuota(json);
    if (parsed.windows.length === 0) {
      return { ...base, ok: false, kind: 'setup', error: json?.msg || '当前账号未开通 GLM Coding Plan', hint: '需已订阅智谱 GLM Coding Plan 才有配额窗口' };
    }
    return { ...base, ok: true, ...parsed };
  },
};

// ─── 6. 腾讯 WorkBuddy ───────────────────────────────────────────────────────
function parseWorkBuddySummary(json) {
  if (json?.code !== 0 || !json?.data || !Array.isArray(json.data.Packages)) return null;
  let total = 0;
  let remaining = 0;
  for (const pkg of json.data.Packages) {
    if (pkg?.CapacityUnit !== 'credits') continue;
    total += toNum(pkg.CycleTotalCapacity) || 0;
    remaining += toNum(pkg.CycleRemainCapacity) || 0;
  }
  const used = Math.max(0, total - remaining);
  const windows = total > 0
    ? [{
        id: 'wb-credits',
        title: '月度积分',
        usedPercent: clampPct((used / total) * 100),
        subtitle: `剩 ${Math.round(remaining)} / ${Math.round(total)}`,
      }]
    : [];
  return {
    plan: json.data.SubscriptionPackageName || 'WorkBuddy',
    balance: {
      display: `${Math.round(remaining)} 积分`,
      short: `${Math.round(remaining)}分`,
      amount: remaining,
      currency: 'PTS',
      details: total > 0 ? [{ label: '总额', value: `${Math.round(total)}` }] : [],
    },
    windows,
  };
}

const workbuddyProvider = {
  id: 'workbuddy',
  name: 'WorkBuddy',
  shortName: 'WB',
  accent: '#14b8a6',
  category: 'domestic',
  metricType: 'hybrid',
  description: '腾讯 WorkBuddy 月度积分额度与订阅套餐（自动提取 Chrome UA）',
  authModes: [
    {
      id: 'cookie',
      label: '浏览器 cURL / Cookie',
      dashboardUrl: 'https://www.workbuddy.cn/profile/plans-usage',
      filterHint: '在 Chrome 打开 workbuddy.cn/profile/plans-usage → Network 选 get-user-resource-summary → Copy as cURL',
    },
  ],
  docsUrl: 'https://www.workbuddy.cn/profile/plans-usage',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'workbuddy', name: 'WorkBuddy', shortName: 'WB', accent: '#14b8a6', source: 'cookie' };
    const cookie = sanitizeCookie(ctx.secret?.secret);
    if (!cookie) {
      return { ...base, ok: false, kind: 'setup', error: '尚未配置 WorkBuddy Cookie', hint: '请用 Chrome 打开 workbuddy.cn/profile/plans-usage 复制 cURL', action: { type: 'edit-account', label: '配置凭证' } };
    }
    const headers = {
      Cookie: cookie,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: 'https://www.workbuddy.cn',
      Referer: 'https://www.workbuddy.cn/profile/plans-usage',
    };
    if (ctx.secret?.userAgent) headers['User-Agent'] = ctx.secret.userAgent;

    const res = await ctx.fetch('https://www.workbuddy.cn/billing/meter/get-user-resource-summary', {
      method: 'POST',
      headers,
      body: '{}',
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: 'WorkBuddy 会话已过期', hint: '请用 Chrome 重新打开 plans-usage 复制 cURL（需含 User-Agent）', action: { type: 'edit-account', label: '更新凭证' } };
    }
    if (!res.ok) throw new Error(`WorkBuddy HTTP ${res.status}`);
    const parsed = parseWorkBuddySummary(await res.json());
    if (!parsed) throw new Error('WorkBuddy 响应格式异常');
    return { ...base, ok: true, ...parsed };
  },
};

// ─── 7. 字节 Trae CN ─────────────────────────────────────────────────────────
function parseTraeEntitlements(payload) {
  const summary = payload?.usage_summary;
  if (!summary || typeof summary !== 'object') return null;
  const total = toNum(summary.total_amount) ?? 0;
  const used = toNum(summary.consumed_amount) ?? 0;
  const remaining = Math.max(0, total - used);
  const packs = Array.isArray(payload.user_entitlement_pack_list) ? payload.user_entitlement_pack_list : [];
  const planPack = packs.find((p) => p?.display_desc);
  return {
    plan: planPack?.display_desc || 'Trae CN',
    balance: {
      display: `剩 ${Math.round(remaining)} 积分`,
      short: `${Math.round(remaining)}分`,
      amount: remaining,
      currency: 'PTS',
      details: total > 0 ? [{ label: '已用', value: `${Math.round(used)} / ${Math.round(total)}` }] : [],
    },
    windows: total > 0
      ? [{ id: 'trae-credits', title: '套餐积分', usedPercent: clampPct((used / total) * 100), subtitle: `已用 ${Math.round(used)} / ${Math.round(total)}` }]
      : [],
  };
}

const traeCnProvider = {
  id: 'traecn',
  name: 'Trae CN',
  shortName: 'TRE',
  accent: '#10b981',
  category: 'domestic',
  metricType: 'hybrid',
  description: '字节 Trae 国内版套餐积分用量（trae.cn 浏览器 cURL）',
  authModes: [
    {
      id: 'cookie',
      label: '浏览器 cURL / Cookie',
      dashboardUrl: 'https://www.trae.cn/dashboard#usage',
      filterHint: '在 trae.cn/dashboard#usage 打开 Network 选 GetUserToken 或任意 api.trae.cn 请求 → Copy as cURL',
    },
  ],
  docsUrl: 'https://www.trae.cn/dashboard#usage',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'traecn', name: 'Trae CN', shortName: 'TRE', accent: '#10b981', source: 'cookie' };
    const cookie = sanitizeCookie(ctx.secret?.secret);
    if (!cookie) {
      return { ...base, ok: false, kind: 'setup', error: '尚未配置 Trae CN Cookie', hint: '请打开 trae.cn/dashboard#usage 复制 cURL', action: { type: 'edit-account', label: '配置凭证' } };
    }
    const common = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: 'https://www.trae.cn',
      Referer: 'https://www.trae.cn/',
    };
    const tokRes = await ctx.fetch('https://api.trae.cn/cloudide/api/v3/common/GetUserToken', {
      method: 'POST',
      headers: { ...common, Cookie: cookie },
      body: '{}',
      signal: ctx.signal,
    });
    if (tokRes.status === 401 || tokRes.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: 'Trae CN 登录已过期', hint: '请重新从 trae.cn 复制 cURL', action: { type: 'edit-account', label: '更新凭证' } };
    }
    if (!tokRes.ok) throw new Error(`Trae Token HTTP ${tokRes.status}`);
    const tokJson = await tokRes.json();
    const jwt = tokJson?.Result?.Token || tokJson?.result?.token || tokJson?.token;
    if (!jwt) {
      return { ...base, ok: false, kind: 'auth', error: 'Trae CN Cookie 已失效', hint: '请刷新 trae.cn/dashboard 后重新复制 cURL', action: { type: 'edit-account', label: '更新凭证' } };
    }
    const entRes = await ctx.fetch('https://api.trae.cn/trae/api/v2/pay/user_current_entitlement_list', {
      method: 'POST',
      headers: { ...common, Authorization: `Cloud-IDE-JWT ${jwt}` },
      body: '{}',
      signal: ctx.signal,
    });
    if (!entRes.ok) throw new Error(`Trae Entitlements HTTP ${entRes.status}`);
    const parsed = parseTraeEntitlements(await entRes.json());
    if (!parsed) throw new Error('Trae CN 积分格式解析失败');
    return { ...base, ok: true, ...parsed };
  },
};

// ─── 8. 小米 MiMo Token Plan ─────────────────────────────────────────────────
const mimoProvider = {
  id: 'mimo',
  name: '小米 MiMo',
  shortName: 'MMO',
  accent: '#f97316',
  category: 'domestic',
  metricType: 'quota',
  description: '小米 MiMo Token Plan 积分套餐（支持国内 cn / 新加坡 sgp）',
  regions: [
    { id: 'cn', label: '国内区 (token-plan-cn)' },
    { id: 'sgp', label: '新加坡区 (token-plan-sgp)' },
  ],
  authModes: [
    {
      id: 'api-key',
      label: 'Token Plan API Key (tp-...)',
      dashboardUrl: 'https://platform.xiaomimimo.com/#/console/balance',
      placeholder: 'tp-...',
    },
  ],
  docsUrl: 'https://platform.xiaomimimo.com/#/console/balance',
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'mimo', name: '小米 MiMo', shortName: 'MMO', accent: '#f97316', source: 'api' };
    const key = String(ctx.secret?.secret || '').trim();
    if (!key) {
      return { ...base, ok: false, kind: 'setup', error: '尚未填写 MiMo Token Plan Key', hint: '在账号中心填入 tp-... 密钥', action: { type: 'edit-account', label: '填写 Key' } };
    }
    const region = ctx.account?.region === 'sgp' ? 'sgp' : 'cn';
    const res = await ctx.fetch(`https://token-plan-${region}.xiaomimimo.com/v1/platform/token_plan`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: ctx.signal,
    });
    if (res.status === 401 || res.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: 'MiMo Key 无效', hint: '请检查 Token Plan Key 与区域是否匹配', action: { type: 'edit-account', label: '更新 Key' } };
    }
    if (!res.ok) throw new Error(`MiMo HTTP ${res.status}`);
    const json = await res.json();
    const q = json?.data || json || {};
    const total = toNum(q.total_credits) ?? 0;
    const used = toNum(q.used_credits) ?? 0;
    const remaining = toNum(q.remaining_credits) ?? Math.max(0, total - used);
    return {
      ...base,
      ok: true,
      plan: 'Token Plan',
      balance: {
        display: `剩 ${Math.round(remaining)} 积分`,
        short: `${Math.round(remaining)}分`,
        amount: remaining,
        currency: 'PTS',
        details: total > 0 ? [{ label: '已用', value: `${Math.round(used)} / ${Math.round(total)}` }] : [],
      },
      windows: total > 0
        ? [{ id: 'mimo-plan', title: '套餐额度', usedPercent: clampPct((used / total) * 100), resetsAt: toIsoDate(q.reset_time || q.expires_at) }]
        : [],
    };
  },
};

// ─── 9. 通用 One-API / New-API 兼容中转站 ────────────────────────────────────
function parseOneApiBilling(subJson, usageJson) {
  const hardLimit = toNum(subJson?.hard_limit_usd ?? subJson?.system_hard_limit_usd);
  const totalUsageCents = toNum(usageJson?.total_usage);
  const usedUsd = totalUsageCents !== null ? totalUsageCents / 100 : null;
  if (hardLimit === null && usedUsd === null) return null;

  const remaining = hardLimit !== null && usedUsd !== null ? Math.max(0, hardLimit - usedUsd) : hardLimit;
  const windows = hardLimit > 0 && usedUsd !== null
    ? [{
        id: 'newapi-quota',
        title: '额度使用',
        usedPercent: clampPct((usedUsd / hardLimit) * 100),
        resetsAt: toIsoDate(subJson?.access_until),
        subtitle: `${formatMoney(usedUsd, 'USD')} / ${formatMoney(hardLimit, 'USD')}`,
      }]
    : [];

  return {
    plan: subJson?.plan?.title || 'Gateway',
    balance: remaining !== null
      ? {
          display: formatMoney(remaining, 'USD'),
          short: `$${remaining >= 100 ? Math.round(remaining) : remaining.toFixed(1)}`,
          amount: remaining,
          currency: 'USD',
          details: usedUsd !== null ? [{ label: '已用', value: formatMoney(usedUsd, 'USD') }] : [],
        }
      : null,
    windows,
  };
}

const newApiProvider = {
  id: 'newapi',
  name: 'One-API / 中转站',
  shortName: 'API',
  accent: '#eab308',
  category: 'gateway',
  metricType: 'hybrid',
  description: '通用 One-API / New-API / 兼容 OpenAI 计费接口的中转站与自建网关',
  requiresBaseUrl: true,
  baseUrlPlaceholder: 'https://your-relay.example.com',
  authModes: [
    {
      id: 'api-key',
      label: 'API Key',
      placeholder: 'sk-...',
    },
  ],
  enabledByDefault: false,
  async fetch(ctx) {
    const base = { id: 'newapi', name: '中转站', shortName: 'API', accent: '#eab308', source: 'api' };
    const key = String(ctx.secret?.secret || '').trim();
    const baseUrl = normalizeBaseUrl(ctx.account?.baseUrl);
    if (!baseUrl || !key) {
      return { ...base, ok: false, kind: 'setup', error: '需填写网关地址与 API Key', hint: '在账号中心填入 HTTPS 站点地址和 sk-... 密钥', action: { type: 'edit-account', label: '配置网关' } };
    }
    const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
    const root = baseUrl.replace(/\/v1$/i, '');
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
    const end = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);

    const [subRes, useRes] = await Promise.all([
      ctx.fetch(`${root}/v1/dashboard/billing/subscription`, { headers, signal: ctx.signal }),
      ctx.fetch(`${root}/v1/dashboard/billing/usage?start_date=${start}&end_date=${end}`, { headers, signal: ctx.signal }),
    ]);
    if (subRes.status === 401 || subRes.status === 403) {
      return { ...base, ok: false, kind: 'auth', error: '中转站 API Key 无效', hint: '请检查 Key 与站点地址', action: { type: 'edit-account', label: '更新配置' } };
    }
    const subJson = subRes.ok ? await subRes.json() : null;
    const useJson = useRes.ok ? await useRes.json() : null;
    const parsed = parseOneApiBilling(subJson, useJson);
    if (!parsed) throw new Error(`网关不支持标准账单接口 (HTTP ${subRes.status})`);
    return { ...base, ok: true, ...parsed };
  },
};

module.exports = {
  DOMESTIC_PROVIDERS: [
    kimiProvider,
    minimaxProvider,
    zaiProvider,
    deepseekProvider,
    siliconflowProvider,
    workbuddyProvider,
    traeCnProvider,
    mimoProvider,
    newApiProvider,
  ],
  parseDeepSeekBalance,
  parseSiliconFlow,
  parseKimiCodeUsage,
  parseMiniMaxRemains,
  parseZaiQuota,
  parseWorkBuddySummary,
  parseTraeEntitlements,
  parseOneApiBilling,
};

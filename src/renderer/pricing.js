'use strict';
// Official API list-price estimator (USD per 1M tokens, Global Standard rates).
// Works in both Electron renderer (window.IslandPricing) and Node unit tests.
// Note: These are API-equivalent cost estimates for reference only, not subscription charges.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.IslandPricing = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const CNY_PER_USD = 7.2;
  const FLASH_3X_STD_CUTOFF_MS = Date.UTC(2027, 0, 1, 0, 0, 0);

  // Each entry: { match: RegExp, label, input, output, cacheRead, cacheWrite? } in USD per 1M tokens.
  // Ordered most-specific first so flash/mini/pro/version variants never shadow each other.
  const PRICE_RULES = [
    // ─── OpenAI / Codex ───
    { match: /^codex-auto-review$/i, label: 'Codex Auto Review', input: 0, output: 0, cacheRead: 0 },
    { match: /^gpt-6\.[23]-astra/i, label: 'GPT-6.2/6.3 Astra', input: 8.0, output: 40.0, cacheRead: 0.4, cacheWrite: 10.0 },
    { match: /^gpt-6(?:\.0)?-astra/i, label: 'GPT-6 Astra', input: 10.0, output: 50.0, cacheRead: 1.0, cacheWrite: 12.5 },
    { match: /^gpt-6\.[12]-sol/i, label: 'GPT-6.1/6.2 Sol', input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5 },
    { match: /^gpt-6(?:\.0)?-sol/i, label: 'GPT-6 Sol', input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.5 },
    { match: /^gpt-6\.1-terra/i, label: 'GPT-6.1 Terra', input: 1.0, output: 5.0, cacheRead: 0.05, cacheWrite: 1.25 },
    { match: /^gpt-6(?:\.0)?-luna/i, label: 'GPT-6 Luna', input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    { match: /^gpt-5\.6-cyber/i, label: 'GPT-5.6 Cyber', input: 12.5, output: 75.0, cacheRead: 1.25, cacheWrite: 15.625 },
    { match: /^gpt-5\.5-cyber/i, label: 'GPT-5.5 Cyber', input: 12.5, output: 75.0, cacheRead: 1.25 },
    { match: /^gpt-5\.6-sol|^gpt-5\.6$/i, label: 'GPT-5.6 Sol', input: 4.0, output: 20.0, cacheRead: 0.4, cacheWrite: 5.0 },
    { match: /^gpt-5\.6-terra/i, label: 'GPT-5.6 Terra', input: 2.0, output: 12.0, cacheRead: 0.2, cacheWrite: 2.5 },
    { match: /^gpt-5\.6-luna|^gpt-reserve$/i, label: 'GPT-5.6 Luna', input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 },
    { match: /^gpt-5\.5-pro/i, label: 'GPT-5.5 Pro', input: 30.0, output: 180.0, cacheRead: 30.0 },
    { match: /^gpt-5\.5/i, label: 'GPT-5.5', input: 5.0, output: 30.0, cacheRead: 0.5 },
    { match: /^gpt-5\.4-pro/i, label: 'GPT-5.4 Pro', input: 30.0, output: 180.0, cacheRead: 30.0 },
    { match: /^gpt-5\.4-mini/i, label: 'GPT-5.4 Mini', input: 0.75, output: 4.5, cacheRead: 0.075 },
    { match: /^gpt-5\.4-nano/i, label: 'GPT-5.4 Nano', input: 0.2, output: 1.25, cacheRead: 0.02 },
    { match: /^gpt-5\.4/i, label: 'GPT-5.4', input: 2.5, output: 15.0, cacheRead: 0.25 },
    { match: /^gpt-5\.3-codex-spark/i, label: 'GPT-5.3 Codex Spark', input: 0, output: 0, cacheRead: 0 },
    { match: /^gpt-5\.[23]-pro/i, label: 'GPT-5.2 Pro', input: 21.0, output: 168.0, cacheRead: 21.0 },
    { match: /^gpt-5\.[23]/i, label: 'GPT-5.2/5.3', input: 1.75, output: 14.0, cacheRead: 0.175 },
    { match: /^gpt-5(?:\.1)?-(?:codex-)?mini/i, label: 'GPT-5 Mini', input: 0.25, output: 2.0, cacheRead: 0.025 },
    { match: /^gpt-5(?:\.1)?-nano/i, label: 'GPT-5 Nano', input: 0.05, output: 0.4, cacheRead: 0.005 },
    { match: /^gpt-5(?:\.1)?-pro/i, label: 'GPT-5 Pro', input: 15.0, output: 120.0, cacheRead: 15.0 },
    { match: /^gpt-5(?:\.1)?(?:-codex)?/i, label: 'GPT-5 / 5.1', input: 1.25, output: 10.0, cacheRead: 0.125 },

    // ─── Google Gemini ───
    { match: /^gemini-4-carbon/i, label: 'Gemini 4 Carbon', input: 4.0, output: 20.0, cacheRead: 0.2 },
    { match: /^gemini-4-argon/i, label: 'Gemini 4 Argon', input: 4.0, output: 20.0, cacheRead: 0.2 },
    { match: /^gemini-4-neon/i, label: 'Gemini 4 Neon', input: 3.0, output: 15.0, cacheRead: 0.15 },
    { match: /^gemini-4-hydrogen/i, label: 'Gemini 4 Hydrogen', input: 1.5, output: 7.5, cacheRead: 0.075 },
    {
      match: /^gemini-3\.[678]-flash/i,
      label: 'Gemini 3.6–3.8 Flash',
      resolve(now) {
        return now >= FLASH_3X_STD_CUTOFF_MS
          ? { input: 1.5, output: 7.5, cacheRead: 0.15 }
          : { input: 0.75, output: 3.75, cacheRead: 0.075 };
      },
    },
    { match: /^gemini-3\.1-pro/i, label: 'Gemini 3.1 Pro', input: 2.0, output: 12.0, cacheRead: 0.2 },
    { match: /^gemini-3(?:\.0)?-flash/i, label: 'Gemini 3 Flash', input: 0.5, output: 3.0, cacheRead: 0.05 },
    { match: /^gemini-2\.5-pro/i, label: 'Gemini 2.5 Pro', input: 1.25, output: 10.0, cacheRead: 0.125 },
    { match: /^gemini-2\.5-flash-lite/i, label: 'Gemini 2.5 Flash-Lite', input: 0.1, output: 0.4, cacheRead: 0.01 },
    { match: /^gemini-2\.5-flash/i, label: 'Gemini 2.5 Flash', input: 0.3, output: 2.5, cacheRead: 0.03 },

    // ─── Anthropic Claude ───
    { match: /^claude-opus-5[.-]5/i, label: 'Claude Opus 5.5', input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 5.0 },
    { match: /^claude-sonnet-5[.-]5/i, label: 'Claude Sonnet 5.5', input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.5 },
    { match: /^claude-opus-4[.-][5678]/i, label: 'Claude Opus 4.5–4.8', input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25 },
    { match: /^claude-opus-4(?:[.-]1)?(?:-|$)/i, label: 'Claude Opus 4', input: 15.0, output: 75.0, cacheRead: 1.5, cacheWrite: 18.75 },
    { match: /^claude-sonnet-4(?:[.-][56])?/i, label: 'Claude Sonnet 4.x', input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 },
    { match: /^claude-haiku-4[.-]5/i, label: 'Claude Haiku 4.5', input: 1.0, output: 5.0, cacheRead: 0.1, cacheWrite: 1.25 },

    // ─── Domestic & Partner Models (Global USD list prices) ───
    { match: /^deepseek-v4(?:\.\d|-\d)?-flash/i, label: 'DeepSeek-V4 Flash', input: 0.14, output: 0.28, cacheRead: 0.0028 },
    { match: /^deepseek-v4(?:\.\d|-\d)?-pro/i, label: 'DeepSeek-V4 Pro', input: 0.435, output: 0.87, cacheRead: 0.003625 },
    { match: /^deepseek-(?:r1|reasoner)/i, label: 'DeepSeek-R1', input: 0.55, output: 2.19, cacheRead: 0.14 },
    { match: /^deepseek-(?:v3|chat)/i, label: 'DeepSeek-V3', input: 0.27, output: 1.1, cacheRead: 0.07 },
    { match: /^glm-5[.-]3-flash/i, label: 'GLM-5.3 Flash', input: 0.15, output: 0.5, cacheRead: 0.03 },
    { match: /^glm-5[.-][34]/i, label: 'GLM-5.3/5.4', input: 1.4, output: 4.4, cacheRead: 0.26 },
    { match: /^glm-5(?:[.-][012])?/i, label: 'GLM-5.x', input: 1.0, output: 3.2, cacheRead: 0.2 },
    { match: /^kimi-k3(?:\.\d|-\d)?(?:-pro)?/i, label: 'Kimi K3', input: 2.0, output: 10.0, cacheRead: 0.2 },
    { match: /^kimi-k2(?:\.\d|-\d)?/i, label: 'Kimi K2.x', input: 0.95, output: 4.0, cacheRead: 0.16 },
    { match: /^minimax-m4/i, label: 'MiniMax M4', input: 0.8, output: 3.1, cacheRead: 0.05 },
    { match: /^minimax-m[23]/i, label: 'MiniMax M2/M3', input: 0.3, output: 1.2, cacheRead: 0.06 },
    { match: /^qwen4-max/i, label: 'Qwen4 Max', input: 1.5, output: 4.5, cacheRead: 0.075 },
    { match: /^qwen3[.-]8-max/i, label: 'Qwen3.8 Max', input: 2.0, output: 6.0, cacheRead: 0.2 },
    { match: /^qwen3[.-]8-flash/i, label: 'Qwen3.8 Flash', input: 0.15, output: 0.47, cacheRead: 0.015 },
    { match: /^doubao-seed-2[.-]1-pro/i, label: 'Doubao Seed 2.1 Pro', input: 0.86, output: 4.31, cacheRead: 0.17 },
    { match: /^mimo-v2[.-]6-pro/i, label: 'MiMo V2.6 Pro', input: 0.43, output: 0.87, cacheRead: 0.043 },
  ];

  function normalizeModelId(raw) {
    let s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    // Strip optional provider path prefix (e.g. openai/gpt-5.2, anthropic/claude-...)
    if (s.includes('/')) s = s.slice(s.lastIndexOf('/') + 1);
    // Strip parenthetical thinking/tier labels like "(High)", "(XHigh)", "(thinking)"
    s = s.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
    // Normalize spaces and underscores to hyphens
    s = s.replace(/[\s_]+/g, '-').replace(/-+/g, '-');
    // Strip common gateway alias prefixes (e.g. sn-deepseek-..., sn-minimax-m4)
    s = s.replace(/^sn-/, '');
    // Normalize dotted versions where hyphens were used (e.g. deepseek-v4-1-flash -> deepseek-v4.1-flash, glm-5-3 -> glm-5.3)
    s = s
      .replace(/^(deepseek-v\d+)-(\d+)(?=-|$)/, '$1.$2')
      .replace(/^(glm-\d+)-(\d+)(?=-|$)/, '$1.$2')
      .replace(/^(kimi-k\d+)-(\d+)(?=-|$)/, '$1.$2')
      .replace(/^(qwen\d+)-(\d+)(?=-|$)/, '$1.$2')
      .replace(/^(gpt-\d+)-(\d+)(?=-|$)/, '$1.$2')
      .replace(/^(gemini-\d+)-(\d+)(?=-|$)/, '$1.$2');
    // Strip trailing date/effort tags while preserving "-max" on non-Claude models (e.g. qwen4-max, gpt-5.1-codex-max)
    s = s
      .replace(/-(?:20\d{6}|\d{4}|\d{6})$/, '')
      .replace(/-(?:tiered-)?(?:low|medium|high|xhigh|thinking|preview)$/i, '');
    if (s.startsWith('claude-')) s = s.replace(/-max$/i, '');
    s = s.replace(/-(?:20\d{6}|\d{4}|\d{6})$/, '');
    return s;
  }

  function lookupCustomPrice(rawModel, customPrices) {
    if (!customPrices || typeof customPrices !== 'object') return null;
    const rawKey = String(rawModel || '').trim().toLowerCase();
    const normKey = normalizeModelId(rawModel);
    const hit = customPrices[rawKey] || (normKey ? customPrices[normKey] : null);
    if (!hit || typeof hit !== 'object') return null;
    const input = Number(hit.input);
    const output = Number(hit.output);
    if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) return null;
    const cacheRead = Number.isFinite(Number(hit.cacheRead)) && Number(hit.cacheRead) >= 0 ? Number(hit.cacheRead) : input;
    const cacheWrite = Number.isFinite(Number(hit.cacheWrite)) && Number(hit.cacheWrite) >= 0 ? Number(hit.cacheWrite) : input;
    return { label: hit.label || rawModel, input, output, cacheRead, cacheWrite, custom: true };
  }

  function resolveModelPrice(rawModel, now = Date.now(), customPrices = null) {
    const custom = lookupCustomPrice(rawModel, customPrices);
    if (custom) return custom;
    const norm = normalizeModelId(rawModel);
    if (!norm) return null;
    for (const rule of PRICE_RULES) {
      if (!rule.match.test(norm)) continue;
      const rates = typeof rule.resolve === 'function' ? rule.resolve(now) : rule;
      return {
        label: rule.label,
        input: rates.input,
        output: rates.output,
        cacheRead: rates.cacheRead ?? rates.input,
        cacheWrite: rates.cacheWrite ?? rates.input,
      };
    }
    return null;
  }

  function estimateModelCost(modelUsage, { separateReasoning = false, now = Date.now(), customPrices = null } = {}) {
    const rates = resolveModelPrice(modelUsage?.model, now, customPrices);
    if (!rates) return null;

    const inputTok = Math.max(0, Number(modelUsage.input) || 0);
    const baseOut = Math.max(0, Number(modelUsage.output) || 0);
    const reasonTok = separateReasoning ? Math.max(0, Number(modelUsage.reasoning) || 0) : 0;
    const outputTok = baseOut + reasonTok;
    const cacheReadTok = Math.max(0, Number(modelUsage.cacheRead) || 0);
    const cacheWriteTok = Math.max(0, Number(modelUsage.cacheWrite) || 0);

    const inputUsd = (inputTok * rates.input) / 1e6;
    const outputUsd = (outputTok * rates.output) / 1e6;
    const cacheReadUsd = (cacheReadTok * rates.cacheRead) / 1e6;
    const cacheWriteUsd = (cacheWriteTok * rates.cacheWrite) / 1e6;
    const totalUsd = inputUsd + outputUsd + cacheReadUsd + cacheWriteUsd;
    const cacheSavedUsd = cacheReadTok > 0 && rates.input > rates.cacheRead
      ? (cacheReadTok * (rates.input - rates.cacheRead)) / 1e6
      : 0;

    return {
      rates,
      inputUsd,
      outputUsd,
      cacheReadUsd,
      cacheWriteUsd,
      totalUsd,
      cacheSavedUsd,
    };
  }

  function isSeparateReasoningSource(sourceId) {
    return sourceId === 'antigravity' || sourceId === 'gemini' || sourceId === 'opencode';
  }

  function modelKey(m) {
    return m && m._source
      ? JSON.stringify([m._source, m.provider, m.model])
      : JSON.stringify([m?.provider, m?.model]);
  }

  function estimatePeriodCost(period, opts = {}) {
    const models = Array.isArray(period?.models) ? period.models : [];
    let totalUsd = 0;
    let inputUsd = 0;
    let outputUsd = 0;
    let cacheReadUsd = 0;
    let cacheWriteUsd = 0;
    let cacheSavedUsd = 0;
    let pricedCount = 0;
    const byModel = new Map();

    for (const m of models) {
      const key = modelKey(m);
      const modelOpts = typeof m._separateReasoning === 'boolean'
        ? { ...opts, separateReasoning: m._separateReasoning }
        : opts;
      const est = estimateModelCost(m, modelOpts);
      byModel.set(key, est);
      if (!est) continue;
      pricedCount++;
      totalUsd += est.totalUsd;
      inputUsd += est.inputUsd;
      outputUsd += est.outputUsd;
      cacheReadUsd += est.cacheReadUsd;
      cacheWriteUsd += est.cacheWriteUsd;
      cacheSavedUsd += est.cacheSavedUsd;
    }

    return {
      pricedCount,
      totalCount: models.length,
      partial: pricedCount > 0 && pricedCount < models.length,
      totalUsd: pricedCount > 0 ? totalUsd : null,
      inputUsd,
      outputUsd,
      cacheReadUsd,
      cacheWriteUsd,
      cacheSavedUsd,
      byModel,
    };
  }

  function mergeSourcePeriods(entries, days, { excluded = null, now = Date.now(), customPrices = null } = {}) {
    const excludedSet = excluded instanceof Set ? excluded : new Set(Array.isArray(excluded) ? excluded : []);
    const bucketCount = days === 1 ? 24 : (days === 0 ? 12 : days);
    const series = Array.from({ length: bucketCount }, () => ({ input: 0, output: 0, cacheRead: 0, calls: 0 }));
    const merged = {
      days,
      firstAt: null,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      calls: 0,
      avgTtftMs: null,
      tokPerSec: null,
      series,
      models: [],
    };
    const sources = [];
    let ttftWeighted = 0;
    let ttftCalls = 0;
    let flowOut = 0;
    let flowSec = 0;

    for (const entry of Array.isArray(entries) ? entries : []) {
      const p = entry?.period;
      if (!p) continue;
      const sepReason = isSeparateReasoningSource(entry.id);
      const srcCost = estimatePeriodCost(p, { separateReasoning: sepReason, now, customPrices });
      const included = !excludedSet.has(entry.id);
      const vol = (p.input || 0) + (p.output || 0);
      sources.push({
        id: entry.id,
        label: entry.label || entry.id,
        color: entry.color || '',
        included,
        input: p.input || 0,
        output: p.output || 0,
        volume: vol,
        cacheRead: p.cacheRead || 0,
        calls: p.calls || 0,
        totalUsd: srcCost.totalUsd,
        cacheSavedUsd: srcCost.cacheSavedUsd,
        partial: srcCost.partial,
        pricedCount: srcCost.pricedCount,
        totalCount: srcCost.totalCount,
      });

      if (!included) continue;
      if (Number.isFinite(p.firstAt) && (merged.firstAt === null || p.firstAt < merged.firstAt)) {
        merged.firstAt = p.firstAt;
      }
      merged.input += p.input || 0;
      merged.output += p.output || 0;
      merged.cacheRead += p.cacheRead || 0;
      merged.cacheWrite += p.cacheWrite || 0;
      merged.reasoning += p.reasoning || 0;
      merged.calls += p.calls || 0;

      if (p.avgTtftMs && p.calls > 0) {
        ttftWeighted += p.avgTtftMs * p.calls;
        ttftCalls += p.calls;
      }
      if (p.tokPerSec && p.output > 0) {
        flowOut += p.output;
        flowSec += p.output / p.tokPerSec;
      }

      if (Array.isArray(p.series)) {
        const len = Math.min(bucketCount, p.series.length);
        for (let i = 0; i < len; i++) {
          const b = p.series[i];
          if (!b) continue;
          series[i].input += b.input || 0;
          series[i].output += b.output || 0;
          series[i].cacheRead += b.cacheRead || 0;
          series[i].calls += b.calls || 0;
        }
      }

      for (const m of Array.isArray(p.models) ? p.models : []) {
        merged.models.push({
          ...m,
          _source: entry.id,
          _sourceLabel: entry.label || entry.id,
          _sourceColor: entry.color || '',
          _separateReasoning: sepReason,
        });
      }
    }

    if (ttftCalls > 0) merged.avgTtftMs = Math.round(ttftWeighted / ttftCalls);
    if (flowSec > 0) merged.tokPerSec = Math.round((flowOut / flowSec) * 10) / 10;
    merged.models.sort((a, b) => (b.input + b.output) - (a.input + a.output) || b.calls - a.calls);

    const cost = estimatePeriodCost(merged, { now, customPrices });
    return { period: merged, cost, sources };
  }

  function formatCost(usd, currency = 'USD', cnyPerUsd = CNY_PER_USD) {
    if (typeof usd !== 'number' || !Number.isFinite(usd)) return '';
    const isCny = currency === 'CNY';
    const rate = Number.isFinite(Number(cnyPerUsd)) && Number(cnyPerUsd) > 0 ? Number(cnyPerUsd) : CNY_PER_USD;
    const val = isCny ? usd * rate : usd;
    const sym = isCny ? '¥' : '$';
    if (val <= 0) return sym + '0.00';
    if (val < 0.005) return '<' + sym + '0.01';
    if (val < 10) return sym + val.toFixed(2);
    if (val < 100) return sym + val.toFixed(2);
    return sym + val.toFixed(1);
  }

  function formatRateCard(rates) {
    if (!rates) return '';
    const prefix = rates.custom ? '自定义价' : '官方价';
    return `${prefix} $${rates.input} / $${rates.output}（缓存 $${rates.cacheRead}）/ 1M`;
  }

  function csvCell(v) {
    const s = String(v ?? '');
    // Guard against spreadsheet formula injection on user-supplied or model labels.
    const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }

  function buildCsvReport(period, costEst, { sourceLabel = '', currency = 'USD', cnyPerUsd = CNY_PER_USD } = {}) {
    const rate = Number.isFinite(Number(cnyPerUsd)) && Number(cnyPerUsd) > 0 ? Number(cnyPerUsd) : CNY_PER_USD;
    const header = ['来源', '服务商', '模型', '输入Tokens', '输出Tokens', '推理Tokens', '缓存读取', '缓存写入', '调用次数', `预估费用(${currency})`, `缓存节省(${currency})`, '单价来源'];
    const rows = [header.map(csvCell).join(',')];
    for (const m of Array.isArray(period?.models) ? period.models : []) {
      const est = costEst?.byModel?.get(modelKey(m)) || null;
      const toCur = (usd) => (usd == null ? '' : (currency === 'CNY' ? usd * rate : usd).toFixed(4));
      rows.push([
        m._sourceLabel || sourceLabel,
        m.provider,
        m.model,
        m.input || 0,
        m.output || 0,
        m.reasoning || 0,
        m.cacheRead || 0,
        m.cacheWrite || 0,
        m.calls || 0,
        est ? toCur(est.totalUsd) : '',
        est ? toCur(est.cacheSavedUsd) : '',
        est ? (est.rates?.custom ? '自定义' : '官方标准价') : '未定价',
      ].map(csvCell).join(','));
    }
    return '\uFEFF' + rows.join('\r\n');
  }

  function buildMarkdownReport(period, costEst, { sourceLabel = '全部汇总', daysLabel = '今天', currency = 'USD', cnyPerUsd = CNY_PER_USD, limit = 15 } = {}) {
    const totalVol = (period?.input || 0) + (period?.output || 0);
    const fmtInt = (n) => Math.round(n || 0).toLocaleString('en-US');
    const lines = [
      `## AI Usage Island 用量报告（${sourceLabel} · ${daysLabel}）`,
      '',
      `- 总用量：**${fmtInt(totalVol)}** Tokens（输入 ${fmtInt(period?.input)} / 输出 ${fmtInt(period?.output)} / 缓存读 ${fmtInt(period?.cacheRead)} / 推理 ${fmtInt(period?.reasoning)}）`,
      `- 调用次数：**${fmtInt(period?.calls)}** 次`,
    ];
    if (costEst?.totalUsd != null) {
      lines.push(`- 官方 API 预估：**≈ ${formatCost(costEst.totalUsd, currency, cnyPerUsd)}${costEst.partial ? '+' : ''}**（缓存省约 ${formatCost(costEst.cacheSavedUsd, currency, cnyPerUsd)}，仅供参考非订阅扣费）`);
    }
    const models = Array.isArray(period?.models) ? period.models.slice(0, limit) : [];
    if (models.length) {
      lines.push('', '| 模型 | 来源/服务商 | Tokens | 次数 | 预估费用 |', '| --- | --- | ---: | ---: | ---: |');
      for (const m of models) {
        const est = costEst?.byModel?.get(modelKey(m)) || null;
        const src = m._sourceLabel || m.provider || '';
        const cText = est ? `≈ ${formatCost(est.totalUsd, currency, cnyPerUsd)}` : '未定价';
        lines.push(`| ${m.model} | ${src} | ${fmtInt((m.input || 0) + (m.output || 0))} | ${fmtInt(m.calls)} | ${cText} |`);
      }
      if ((period?.models?.length || 0) > limit) {
        lines.push('', `> 其余 ${period.models.length - limit} 个模型已省略，完整明细请使用「导出 CSV」。`);
      }
    }
    return lines.join('\n');
  }

  return {
    CNY_PER_USD,
    isSeparateReasoningSource,
    modelKey,
    normalizeModelId,
    resolveModelPrice,
    estimateModelCost,
    estimatePeriodCost,
    mergeSourcePeriods,
    formatCost,
    formatRateCard,
    buildCsvReport,
    buildMarkdownReport,
  };
});

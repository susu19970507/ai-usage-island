'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const pricing = require('../src/renderer/pricing');

describe('Official API pricing estimator', () => {
  it('resolves Gemini 4, Claude 5.5, GPT-6, and domestic gateway model aliases', () => {
    assert.deepEqual(
      { in: pricing.resolveModelPrice('Gemini 4 Neon (XHigh)').input, out: pricing.resolveModelPrice('Gemini 4 Neon (XHigh)').output },
      { in: 3, out: 15 }
    );
    assert.deepEqual(
      { in: pricing.resolveModelPrice('Gemini 4 Carbon (High)').input, out: pricing.resolveModelPrice('Gemini 4 Carbon (High)').output },
      { in: 4, out: 20 }
    );
    assert.deepEqual(
      { in: pricing.resolveModelPrice('Gemini 4 Hydrogen (High)').input, out: pricing.resolveModelPrice('Gemini 4 Hydrogen (High)').output },
      { in: 1.5, out: 7.5 }
    );
    assert.deepEqual(
      { in: pricing.resolveModelPrice('Claude Opus 5.5 (High)').input, cr: pricing.resolveModelPrice('Claude Opus 5.5 (High)').cacheRead },
      { in: 4, cr: 0.2 }
    );
    assert.deepEqual(
      { in: pricing.resolveModelPrice('gpt-6.3-astra').input, out: pricing.resolveModelPrice('gpt-6.3-astra').output },
      { in: 8, out: 40 }
    );
    assert.deepEqual(
      { in: pricing.resolveModelPrice('gpt-6.2-sol').input, out: pricing.resolveModelPrice('gpt-6.2-sol').output },
      { in: 2, out: 10 }
    );
    assert.equal(pricing.resolveModelPrice('sn-deepseek-v4-1-flash-1214').input, 0.14);
    assert.equal(pricing.resolveModelPrice('sn-minimax-m4').input, 0.8);
    assert.equal(pricing.resolveModelPrice('sn-glm-5-3-flash').input, 0.15);
    assert.equal(pricing.resolveModelPrice('sn-qwen4-max').output, 4.5);
    assert.equal(pricing.resolveModelPrice('qwen3.8_max').output, 6.0);
    assert.equal(pricing.resolveModelPrice('gpt-5.1-codex-max').output, 10.0);
    assert.equal(pricing.resolveModelPrice('sn-mimo-v2-6-pro').input, 0.43);
    assert.equal(pricing.resolveModelPrice('claude-opus-5-5-max').input, 4.0);
    assert.equal(pricing.resolveModelPrice('plan_max'), null);
    assert.equal(pricing.resolveModelPrice('未知模型'), null);
  });

  it('handles separate reasoning tokens for Antigravity vs included reasoning for Codex/Magpie', () => {
    const sample = { model: 'Gemini 4 Neon (High)', input: 1_000_000, output: 200_000, reasoning: 300_000, cacheRead: 2_000_000, cacheWrite: 0 };
    // Antigravity: output + reasoning = 500K @ $15 = $7.50, input 1M @ $3 = $3.00, cacheRead 2M @ $0.15 = $0.30 => $10.80
    const agyEst = pricing.estimateModelCost(sample, { separateReasoning: true });
    assert.equal(Number(agyEst.totalUsd.toFixed(4)), 10.8);
    assert.equal(Number(agyEst.cacheSavedUsd.toFixed(4)), 5.7);

    // Included reasoning: output 200K @ $15 = $3.00 => $6.30
    const includedEst = pricing.estimateModelCost(sample, { separateReasoning: false });
    assert.equal(Number(includedEst.totalUsd.toFixed(4)), 6.3);
  });

  it('aggregates period costs and marks partial coverage when unknown models exist', () => {
    const period = {
      models: [
        { provider: 'codex', model: 'gpt-6.2-sol', input: 500_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0, reasoning: 0 },
        { provider: 'custom', model: 'plan_max', input: 100_000, output: 20_000, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      ],
    };
    const est = pricing.estimatePeriodCost(period);
    assert.equal(est.pricedCount, 1);
    assert.equal(est.totalCount, 2);
    assert.equal(est.partial, true);
    // 0.5M * $2 + 0.1M * $10 + 1M * $0.10 = $1 + $1 + $0.10 = $2.10
    assert.equal(Number(est.totalUsd.toFixed(4)), 2.1);
    assert.equal(pricing.formatCost(2.1, 'USD'), '$2.10');
    assert.equal(pricing.formatCost(2.1, 'CNY'), '¥15.12');
    assert.equal(pricing.formatCost(0.001, 'USD'), '<$0.01');
  });

  it('merges multiple Token sources preserving per-source reasoning billing and source exclusions', () => {
    const mkSeries = (in0, out0, calls0) => Array.from({ length: 24 }, (_, i) => (
      i === 10 ? { input: in0, output: out0, cacheRead: 0, calls: calls0 } : { input: 0, output: 0, cacheRead: 0, calls: 0 }
    ));
    const entries = [
      {
        id: 'codex',
        label: 'Codex 本机',
        color: '#10a37f',
        period: {
          days: 1, input: 1_000_000, output: 200_000, reasoning: 100_000, cacheRead: 0, cacheWrite: 0, calls: 5,
          series: mkSeries(1_000_000, 200_000, 5),
          // Codex output ALREADY includes reasoning: 1M * $2 + 0.2M * $10 = $4.00
          models: [{ provider: 'codex', model: 'gpt-6.2-sol', input: 1_000_000, output: 200_000, reasoning: 100_000, cacheRead: 0, cacheWrite: 0, calls: 5, accounts: [] }],
        },
      },
      {
        id: 'antigravity',
        label: 'Antigravity',
        color: '#4285f4',
        period: {
          days: 1, input: 1_000_000, output: 100_000, reasoning: 100_000, cacheRead: 0, cacheWrite: 0, calls: 4,
          series: mkSeries(1_000_000, 100_000, 4),
          // Antigravity reasoning is separate: 1M * $3 + (0.1M + 0.1M) * $15 = $6.00
          models: [{ provider: 'antigravity', model: 'Gemini 4 Neon (High)', input: 1_000_000, output: 100_000, reasoning: 100_000, cacheRead: 0, cacheWrite: 0, calls: 4, accounts: [] }],
        },
      },
    ];

    const all = pricing.mergeSourcePeriods(entries, 1);
    assert.equal(all.period.calls, 9);
    assert.equal(all.period.input, 2_000_000);
    assert.equal(all.period.output, 300_000);
    assert.equal(all.period.series[10].calls, 9);
    assert.equal(Number(all.cost.totalUsd.toFixed(4)), 10.0);
    assert.equal(all.sources.length, 2);

    // Excluding codex leaves only Antigravity ($6.00)
    const onlyAgy = pricing.mergeSourcePeriods(entries, 1, { excluded: new Set(['codex']) });
    assert.equal(onlyAgy.period.calls, 4);
    assert.equal(Number(onlyAgy.cost.totalUsd.toFixed(4)), 6.0);
    assert.equal(onlyAgy.sources.find((s) => s.id === 'codex').included, false);
  });

  it('supports custom price overrides, dynamic CNY rate, and Markdown/CSV exports with formula safety', () => {
    const customPrices = {
      'gemini-helium': { input: 2.0, output: 10.0, cacheRead: 0.2 },
    };
    const r = pricing.resolveModelPrice('Gemini Helium (High)', Date.now(), customPrices);
    assert.ok(r);
    assert.equal(r.custom, true);
    assert.equal(r.input, 2.0);
    assert.equal(pricing.formatCost(1, 'CNY', 7.5), '¥7.50');

    const period = {
      input: 500_000, output: 100_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, calls: 3,
      models: [{ provider: 'antigravity', model: 'Gemini Helium (High)', input: 500_000, output: 100_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, calls: 3, _sourceLabel: 'Antigravity' }],
    };
    const cost = pricing.estimatePeriodCost(period, { customPrices });
    assert.equal(Number(cost.totalUsd.toFixed(4)), 2.0);

    const md = pricing.buildMarkdownReport(period, cost, { sourceLabel: '全部汇总', daysLabel: '今天', currency: 'CNY', cnyPerUsd: 7.5 });
    assert.match(md, /Gemini Helium \(High\)/);
    assert.match(md, /¥15\.0/);

    const csv = pricing.buildCsvReport({
      models: [{ provider: 'x', model: '=SUM(A1)', input: 1, output: 2, calls: 1 }],
    }, { byModel: new Map() });
    assert.match(csv, /'=SUM\(A1\)/);
  });
});

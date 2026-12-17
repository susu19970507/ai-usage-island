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
});

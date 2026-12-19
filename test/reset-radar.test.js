'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const radar = require('../plugins/reset-radar.plugin');
const { findNearestReset } = require('../src/renderer/countdown');
const { usagePreview } = require('../src/usage-data');

const {
  parseRssItems,
  parseStatusIncidents,
  parseExplicitTargetMs,
  isNoiseHeadline,
  predictResets,
} = radar._internal;

describe('AI Reset Radar plugin', () => {
  it('parses RSS items with CDATA, entities, and strips publisher suffixes', () => {
    const xml = `
      <rss><channel>
        <item>
          <title><![CDATA[Google prepares Reset button for Antigravity banked resets - TestingCatalog]]></title>
          <pubDate>Sat, 12 Dec 2026 09:34:34 GMT</pubDate>
          <description>&lt;a href="#"&gt;Antigravity &amp;amp; Gemini banked reset&lt;/a&gt;</description>
        </item>
        <item>
          <title>OpenAI&#39;s GPT-6.3 Astra &amp; Codex Persistent Mode - The Decoder</title>
          <pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate>
        </item>
      </channel></rss>
    `;
    const items = parseRssItems(xml, 'test');
    assert.equal(items.length, 2);
    assert.equal(items[0].title, 'Google prepares Reset button for Antigravity banked resets');
    assert.equal(items[1].title, "OpenAI's GPT-6.3 Astra & Codex Persistent Mode");
    assert(Number.isFinite(items[0].pubMs));
  });

  it('filters financial credit-line noise, satire, and generic evergreen guides', () => {
    assert.equal(isNoiseHeadline('OpenAI寻求扩大银行信贷额度 两年预计烧钱850亿美元'), true);
    assert.equal(isNoiseHeadline('Hydra 1 Flash 对比 Gemini 3.8 Flash：1 月 1 日起价格翻倍'), true);
    assert.equal(isNoiseHeadline('Claude Code实战：上下文每轮清零，记忆为何能跨会话'), true);
    assert.equal(isNoiseHeadline('Anthropic Stock Jumps After Claude-Generated Book Report Receives B- - The Onion'), true);
    assert.equal(isNoiseHeadline('When Do ChatGPT Limits Reset? 5-Hour, Weekly & Reset Types - Fello AI'), true);
    assert.equal(isNoiseHeadline('Google prepares Reset button for Antigravity banked resets'), false);
    assert.equal(isNoiseHeadline('额度已重置：OpenAI欢庆GPT-6.3 Astra发布'), false);
  });

  it('extracts explicit future teaser times and marks high confidence', () => {
    const nowMs = Date.parse('2026-12-19T14:00:00Z');
    const pubMs = Date.parse('2026-12-19T02:00:00Z');
    const target = parseExplicitTargetMs('Tibo: OK fine. Reset landing tomorrow by 4pm PST. Merry GPT-6.3 Astra.', pubMs, nowMs);
    assert(Number.isFinite(target));
    assert.equal(new Date(target).toISOString(), '2026-12-20T00:00:00.000Z');

    const res = predictResets({
      nowMs,
      feedsOk: 3,
      newsItems: [{
        source: 'google-en',
        title: 'Tibo says Reset landing tomorrow by 4pm PST for ChatGPT and Codex',
        rawTitle: 'Tibo says Reset landing tomorrow by 4pm PST for ChatGPT and Codex',
        pubMs,
      }],
    });
    const openai = res.windows.find((w) => w.id === 'openai-radar');
    assert.equal(openai.tone, 'ok');
    assert.match(openai.valueLabel, /^预告 \d+%$/);
    assert.equal(openai.resetsAt, '2026-12-20T00:00:00.000Z');
  });

  it('boosts outage compensation odds and applies cooldown after fresh resets', () => {
    const nowMs = Date.parse('2026-12-19T14:00:00Z');
    const incidents = parseStatusIncidents({
      incidents: [
        { name: 'Elevated errors for Claude Mythos 5.2 and Claude Fable 5.2', impact: 'major', created_at: '2026-12-18T15:27:46Z' },
      ],
    }, 'claude', nowMs);
    assert.equal(incidents.length, 1);

    const res = predictResets({
      nowMs,
      feedsOk: 5,
      incidents,
      newsItems: [
        {
          source: 'google-zh',
          title: '额度已重置：OpenAI欢庆GPT-6.3 Astra发布',
          rawTitle: '额度已重置：OpenAI欢庆GPT-6.3 Astra发布',
          pubMs: Date.parse('2026-12-19T04:00:00Z'), // 10h ago -> cooldown
        },
      ],
    });

    const claude = res.windows.find((w) => w.id === 'claude-radar');
    const openai = res.windows.find((w) => w.id === 'openai-radar');
    assert.match(claude.subtitle, /严重故障/);
    assert.match(openai.subtitle, /刚重置/);
    // Claude has major outage + Christmas window, should score clearly higher than freshly-reset OpenAI
    const claudePct = Number(claude.valueLabel.match(/(\d+)%/)[1]);
    const openaiPct = Number(openai.valueLabel.match(/(\d+)%/)[1]);
    assert(claudePct > openaiPct, `expected Claude (${claudePct}%) > OpenAI (${openaiPct}%)`);

    // Rivalry headline ("GPT-6.3 beats Claude, OpenAI resets again") must attribute only to OpenAI, not Claude
    const rivalry = predictResets({
      nowMs,
      feedsOk: 3,
      newsItems: [{
        source: 'google-zh',
        title: '3倍用量！GPT-6.3 Astra干爆Claude，奥尔特曼求原谅，赛博义父又重置了',
        rawTitle: '3倍用量！GPT-6.3 Astra干爆Claude，奥尔特曼求原谅，赛博义父又重置了',
        pubMs: Date.parse('2026-12-11T23:05:00Z'),
      }],
    });
    assert.match(rivalry.windows.find((w) => w.id === 'openai-radar').subtitle, /上次12\/12重置/);
    assert.doesNotMatch(rivalry.windows.find((w) => w.id === 'claude-radar').subtitle, /上次12\/12重置/);
  });

  it('degrades gracefully when offline and never hijacks compact countdown or leaks forecast fields', () => {
    const nowMs = Date.parse('2026-07-10T10:00:00Z');
    const res = predictResets({ nowMs, feedsOk: 0 });
    assert.equal(res.ok, true);
    assert.equal(res.plan, '离线日历');
    assert.equal(res.windows.length, 3);
    for (const w of res.windows) {
      assert(Date.parse(w.resetsAt) > nowMs, `expected future predicted timestamp for ${w.id}`);
      assert.match(w.resetDescription, /^预计 \d{1,2}\/\d{1,2} \d{2}:\d{2}$/);
      assert(w.subtitle.startsWith(w.resetDescription));
    }
    assert.equal(usagePreview(res).windows[0].valueLabel, res.windows[0].valueLabel);
    assert.equal(usagePreview(res).windows[0].tone, res.windows[0].tone);

    // Forecast cards must NOT override real quota countdowns in the compact capsule
    const nearest = findNearestReset([
      {
        id: 'reset-radar-default',
        enabled: true,
        metricType: 'forecast',
        snapshot: { ok: true, windows: [{ resetsAt: new Date(nowMs + 60_000).toISOString(), valueLabel: '预告 90%' }] },
      },
      {
        id: 'codex-default',
        enabled: true,
        metricType: 'quota',
        snapshot: { ok: true, windows: [{ usedPercent: 40, resetsAt: new Date(nowMs + 3600_000).toISOString() }] },
      },
    ], nowMs);
    assert.equal(nearest.accountId, 'codex-default');
  });
});

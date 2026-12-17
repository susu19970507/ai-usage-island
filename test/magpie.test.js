'use strict';
const { it, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createReader, readUsage, readLiveTail, createLiveWatcher } = require('../src/magpie');

const now = new Date(2026, 11, 17, 12).getTime();
const date = (offset, hour = 0) => new Date(2026, 11, 17 - offset, hour).toISOString();
const request = { t: date(0, 6), provider: 'vendor', providerAccount: 'Sample-Account', model: 'demo-pro', in: 10, out: 3 };
const snapshot = (windows, spans) => ({ at: date(0, 10), quota: { provider: 'vendor', windows }, spans });

function setup(t, rows = [], quotas) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-magpie-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, 'usage.jsonl');
  const quotaFile = path.join(dir, 'quotas.json');
  fs.writeFileSync(logFile, rows.map(row => JSON.stringify(row)).join('\r\n') + '\r\n');
  if (quotas) fs.writeFileSync(quotaFile, JSON.stringify(quotas));
  return { dir, logFile, quotaFile, read: () => readUsage(dir, now) };
}

describe('Local Magpie usage', () => {
  it('uses local calendar boundaries, including midnight, with cache and reasoning separate', async t => {
    const { read } = setup(t, [0, 1, 6, 7, 29, 30, -1].map(age => ({
      ...request, t: date(age), cache_read: 80, cache_write: 7, reasoning: 2,
    })));
    const { periods } = await read();
    assert.deepEqual(periods.map(p => p.days), [1, 7, 30, 0]);
    assert.deepEqual(periods.map(p => p.calls), [1, 3, 5, 6]);
    assert.deepEqual(periods.map(p => p.series.length), [24, 7, 30, 12]);
    assert.deepEqual(periods[0].series[0], { input: 10, output: 3, cacheRead: 80, calls: 1 });
    assert.equal(periods[1].series[0].input, 10);
    for (const p of periods) {
      assert.equal(p.input + p.output, 13 * p.calls);
      assert.equal(p.cacheRead, 80 * p.calls);
      assert.equal(p.cacheWrite, 7 * p.calls);
      assert.equal(p.reasoning, 2 * p.calls);
      assert.equal(p.series.reduce((s, v) => s + v.output, 0), p.output);
      assert.equal(p.series.reduce((s, v) => s + v.cacheRead, 0), p.cacheRead);
      assert.equal(p.series.reduce((s, v) => s + v.calls, 0), p.calls);
    }
  });

  it('keeps identical models on different providers distinct and orders by volume', async t => {
    const { read } = setup(t, [
      request, { ...request, model: 'tiny', in: 0, out: 0 }, { ...request, provider: 'second', in: 100 },
      { ...request, handed_on: true }, { ...request, rejected: true }, { ...request, provider: '', status: 400 },
    ]);
    const [p] = (await read()).periods;
    assert.equal(p.input, 120);
    assert.equal(p.calls, 3);
    assert.deepEqual(p.models.map(m => [m.provider, m.input]), [['second', 100], ['vendor', 20], ['vendor', 0]]);
  });

  it('matches provider/account case-insensitively, keeps pools separate and filters model windows', async t => {
    const { read } = setup(t, [
      request, { ...request, model: 'demo-lite' }, { ...request, providerAccount: 'second' },
      { ...request, providerAccount: '' }, { ...request, provider: 'other' },
    ], {
      'vendor/sample-account': snapshot([
        { name: 'weekly', used: 40 }, { name: 'pro', limit: 120, amount: 90, unit: 'credits' },
        { name: 'comment', text: true, used: 0 },
      ], [{}, { model: 'pro' }]),
      'vendor/second': snapshot([{ name: 'balance', balance: 0 }, { name: 'quota', unlimited: true }]),
    });
    const [p] = (await read()).periods;
    const [pro, lite, other] = p.models;
    assert.equal(pro.accounts.length, 3);
    const [first, second, unknown] = pro.accounts;
    assert.equal(first.quota.windows[0].percent, 60);
    assert.equal(first.quota.windows[1].left, 30);
    assert.equal(first.quota.windows[1].scope, 'pro');
    assert.equal(first.quota.windows.length, 2);
    assert.equal(second.quota.windows[0].left, 0);
    assert.equal(second.quota.windows[1].unlimited, true);
    assert.equal(unknown.quota, null);
    assert.equal(lite.accounts[0].quota.windows.length, 1);
    assert.equal(lite.accounts[0].quota.slot, first.quota.slot);
    assert.equal(other.accounts[0].quota, null);
  });

  it('never includes account IDs, request metadata, raw errors or unsafe model labels', async t => {
    const { read } = setup(t, [{ ...request, session: 'sensitive', host: 'sensitive', model: 'person@example.invalid',
      providerKeyId: 'sensitive', err: 'sensitive', req: 'sensitive', archive: 'sensitive' }], {
      'vendor/sample-account': { quota: { provider: 'vendor', user: 'sensitive', balance: 'sensitive',
        windows: [{ name: 'weekly', used: 0, display: 'sensitive' }] } },
    });
    const result = await read();
    assert.equal(result.periods[0].models[0].accounts[0].quota.windows[0].percent, 100);
    assert.doesNotMatch(JSON.stringify(result), /sensitive|sample-account|example.invalid|providerKeyId|session/i);
  });

  it('preserves token counts when the quota snapshot is corrupted or a ledger write is incomplete', async t => {
    const { read, quotaFile, logFile } = setup(t, [request, { ...request, t: 'invalid' }]);
    fs.appendFileSync(logFile, '{"unfinished":');
    fs.writeFileSync(quotaFile, '{bad json');
    const result = await read();
    assert.equal(result.quotaError, true);
    assert.equal(result.skipped, 2);
    assert.equal(result.periods[0].input, 10);
    assert.equal(fs.readFileSync(quotaFile, 'utf8'), '{bad json');
    assert(fs.readFileSync(logFile, 'utf8').endsWith('{"unfinished":'));
  });

  it('coalesces reads in a worker and invalidates on appends, quota changes, rotation and removal', async t => {
    const row = { ...request, t: new Date().toISOString() };
    const { dir, logFile, quotaFile } = setup(t, [row]);
    const get = createReader(() => dir);
    const first = get();
    assert.equal(first, get());
    const before = await first;
    assert.equal(before.periods[2].calls, 1);
    assert.equal(await get(), before);
    fs.appendFileSync(logFile, JSON.stringify(row) + '\n');
    assert.equal((await get()).periods[2].calls, 2);
    fs.writeFileSync(quotaFile, JSON.stringify({ 'vendor/sample-account': snapshot([{ name: 'monthly', used: 100 }]) }));
    assert.equal((await get()).periods[2].models[0].accounts[0].quota.windows[0].percent, 0);
    fs.writeFileSync(logFile, '');
    assert.equal((await get()).periods[2].models.length, 0);
    fs.unlinkSync(logFile);
    assert.deepEqual(await get(), { ok: false, reason: 'missing' });
    const unavailable = createReader(() => { throw new Error('private path'); });
    assert.deepEqual(await unavailable(), { ok: false, reason: 'read' });
  });

  it('aggregates reasoning tokens, average TTFT, and output throughput while ignoring handed-on attempts', async t => {
    const { read } = setup(t, [
      { ...request, out: 100, reasoning: 40, ttft_ms: 800, flow_ms: 2000 },
      { ...request, out: 200, reasoning: 60, ttft_ms: 1200, flow_ms: 3000 },
      { ...request, out: 0, ttft_ms: 9000, flow_ms: 5000, handed_on: true },
    ]);
    const [p] = (await read()).periods;
    assert.equal(p.calls, 2);
    assert.equal(p.reasoning, 100);
    assert.equal(p.avgTtftMs, 1000);
    assert.equal(p.tokPerSec, 60);
    assert.equal(p.models[0].avgTtftMs, 1000);
    assert.equal(p.models[0].tokPerSec, 60);
    assert.equal(p.models[0].reasoning, 100);
  });

  it('reads only the tail for live active model and rolling tok/s without leaking metadata', async t => {
    const t0 = now - 40_000;
    const t1 = now - 10_000;
    const tOld = now - 180_000;
    const { dir } = setup(t, [
      { ...request, t: new Date(tOld).toISOString(), model: 'old-model', out: 500, flow_ms: 1000 },
      { ...request, t: new Date(t0).toISOString(), model: 'live-pro', out: 120, flow_ms: 2000, ttft_ms: 700, session: 'secret-id' },
      { ...request, t: new Date(t1).toISOString(), model: 'live-pro', out: 240, flow_ms: 3000, ttft_ms: 900, providerAccount: 'user@private.test' },
      { ...request, t: new Date(now - 2_000).toISOString(), model: 'failed-handoff', out: 0, flow_ms: 100, handed_on: true },
    ]);
    const live = await readLiveTail(dir, now);
    assert.equal(live.ok, true);
    assert.equal(live.active, true);
    assert.equal(live.latest.model, 'live-pro');
    assert.equal(live.latest.tokPerSec, 80);
    assert.equal(live.latest.ttftMs, 900);
    assert.equal(live.rolling.calls, 2);
    assert.equal(live.rolling.output, 360);
    assert.equal(live.rolling.tokPerSec, 72);
    assert.equal(live.rolling.avgTtftMs, 800);
    assert.doesNotMatch(JSON.stringify(live), /secret-id|private\.test/);

    const stale = await readLiveTail(dir, now + 120_000);
    assert.equal(stale.active, false);
    assert.equal(stale.latest.model, 'live-pro');

    // Ignore sub-80ms single-chunk bursts so throughput doesn't spike artificially.
    const burst = setup(t, [
      { ...request, t: new Date(t0).toISOString(), model: 'live-pro', out: 150, flow_ms: 2000 },
      { ...request, t: new Date(t1).toISOString(), model: 'live-pro', out: 40, flow_ms: 10 },
    ]);
    const burstLive = await readLiveTail(burst.dir, now);
    assert.equal(burstLive.latest.tokPerSec, null);
    assert.equal(burstLive.rolling.tokPerSec, 75);
  });

  it('pushes updates promptly when usage.jsonl appends new rows and cleans up on stop', async t => {
    const { dir, logFile } = setup(t, []);
    const events = [];
    const watcher = createLiveWatcher(() => dir, snap => events.push(snap), 300);
    t.after(() => watcher.stop());
    watcher.start();
    await new Promise(r => setTimeout(r, 80));
    const freshRow = {
      t: new Date().toISOString(),
      provider: 'anthropic',
      model: 'claude-live',
      in: 500,
      out: 150,
      flow_ms: 2000,
      ttft_ms: 600,
    };
    fs.appendFileSync(logFile, JSON.stringify(freshRow) + '\n');
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !events.some(e => e.latest?.model === 'claude-live')) {
      await new Promise(r => setTimeout(r, 50));
    }
    const hit = events.find(e => e.latest?.model === 'claude-live');
    assert.ok(hit, 'watcher should emit update for appended row');
    assert.equal(hit.active, true);
    assert.equal(hit.latest.tokPerSec, 75);
    watcher.stop();
  });
});

'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createQuotaHistoryStore, summarizeAccountPoints } = require('../src/quota-history');

describe('Passive local quota history recorder', () => {
  it('computes cumulative percentage burn accurately across window resets', () => {
    const base = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const now = new Date(2026, 11, 17, 16, 0, 0).getTime();
    const r1 = new Date(2026, 11, 17, 13, 0, 0).toISOString();
    const r2 = new Date(2026, 11, 17, 18, 0, 0).toISOString();

    const points = [
      { ts: base, w: [{ id: 'gemini-5h', title: '5 小时', used: 10, resetsAt: r1 }] },
      // +20% burned
      { ts: base + 3600_000, w: [{ id: 'gemini-5h', title: '5 小时', used: 30, resetsAt: r1 }] },
      // Window reset (resetsAt changed, dropped to 5%) -> +5% burned in new window, 1 reset
      { ts: base + 4 * 3600_000, w: [{ id: 'gemini-5h', title: '5 小时', used: 5, resetsAt: r2 }] },
      // +15% burned
      { ts: base + 5 * 3600_000, w: [{ id: 'gemini-5h', title: '5 小时', used: 20, resetsAt: r2 }] },
    ];

    const summary = summarizeAccountPoints(points, now);
    const day1 = summary.periods[0];
    assert.equal(day1.days, 1);
    const w5h = day1.windows[0];
    assert.equal(w5h.totalBurned, 40);
    assert.equal(w5h.resets, 1);
    assert.equal(w5h.peakUsed, 30);
    assert.equal(w5h.latestUsed, 20);
    assert.equal(w5h.changes.length, 3);
    assert.equal(w5h.changes[0].delta, 15);
    assert.equal(w5h.changes[1].reset, true);
  });

  it('deduplicates unchanged samples within heartbeat and persists atomically to disk', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-qhist-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'quota-history.json');

    const store = createQuotaHistoryStore(file);
    t.after(() => store.stop());

    const t0 = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const r5h = new Date(t0 + 3 * 3600_000).toISOString();
    const rWk = new Date(t0 + 6 * 86400_000).toISOString();
    const makePayload = (ts, used5h, usedWk, stale = false) => ({
      providers: [{
        id: 'acc-gem',
        providerId: 'gemini',
        name: 'Gemini Pro',
        enabled: true,
        snapshot: {
          ok: true,
          stale,
          updatedAt: new Date(ts).toISOString(),
          windows: [
            { id: 'gemini-5h', title: '5 小时', usedPercent: used5h, resetsAt: r5h },
            { id: 'gemini-weekly', title: '每周', usedPercent: usedWk, resetsAt: rWk },
          ],
        },
      }],
    });

    assert.equal(store.recordPayload(makePayload(t0, 12, 1), t0), 1);
    // Identical 2 minutes later -> skipped
    assert.equal(store.recordPayload(makePayload(t0 + 120_000, 12, 1), t0 + 120_000), 0);
    // Stale snapshot -> skipped
    assert.equal(store.recordPayload(makePayload(t0 + 300_000, 18, 1, true), t0 + 300_000), 0);
    // Value changed 5 minutes later -> recorded
    assert.equal(store.recordPayload(makePayload(t0 + 300_000, 30, 1), t0 + 300_000), 1);
    store.flush();

    // Reload from disk in a fresh instance
    const reloaded = createQuotaHistoryStore(file);
    t.after(() => reloaded.stop());
    const trend = reloaded.getProviderTrend('gemini', t0 + 600_000);
    assert.equal(trend.ok, true);
    assert.equal(trend.sampleCount, 2);
    const w5h = trend.periods[0].windows.find((w) => w.id === 'gemini-5h');
    assert.equal(w5h.totalBurned, 18);
    assert.equal(w5h.latestUsed, 30);
  });

  it('prefers currently enabled accounts over deleted or disabled historical accounts', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-qhist-active-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'quota-history.json');
    const store = createQuotaHistoryStore(file);
    t.after(() => store.stop());

    const t0 = new Date(2026, 11, 17, 10, 0, 0).getTime();
    const r5h = new Date(t0 + 3 * 3600_000).toISOString();
    // Old account recorded 3 samples (more history)
    for (let i = 0; i < 3; i++) {
      store.recordPayload({
        providers: [{
          id: 'acc-old',
          providerId: 'gemini',
          name: 'Old Gemini',
          enabled: true,
          snapshot: { ok: true, updatedAt: new Date(t0 + i * 60_000).toISOString(), windows: [{ id: 'gemini-5h', title: '5 小时', usedPercent: 10 + i * 10, resetsAt: r5h }] },
        }],
      }, t0 + i * 60_000);
    }
    // New active account has 1 sample (usedPercent=42)
    store.recordPayload({
      providers: [{
        id: 'acc-new',
        providerId: 'gemini',
        name: 'New Gemini',
        enabled: true,
        snapshot: { ok: true, updatedAt: new Date(t0 + 240_000).toISOString(), windows: [{ id: 'gemini-5h', title: '5 小时', usedPercent: 42, resetsAt: r5h }] },
      }],
    }, t0 + 240_000);

    const trend = store.getProviderTrend('gemini', t0 + 300_000, ['acc-new']);
    assert.equal(trend.sampleCount, 1);
    assert.equal(trend.periods[0].windows[0].latestUsed, 42);
  });

  it('ignores rolling resetsAt drift when quota stays idle at 0% (no bloat or fake resets)', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-qhist-idle-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'quota-history.json');
    const store = createQuotaHistoryStore(file);
    t.after(() => store.stop());

    const t0 = new Date(2026, 11, 18, 10, 0, 0).getTime();
    let recorded = 0;
    for (let i = 0; i < 10; i++) {
      const ts = t0 + i * 60_000;
      recorded += store.recordPayload({
        providers: [{
          id: 'acc-codex',
          providerId: 'codex',
          name: 'Codex',
          enabled: true,
          snapshot: {
            ok: true,
            updatedAt: new Date(ts).toISOString(),
            windows: [{ id: 'primary', title: '5 小时', usedPercent: 0, resetsAt: new Date(ts + 5 * 3600_000).toISOString() }],
          },
        }],
      }, ts);
    }
    assert.equal(recorded, 1);
    const trend = store.getProviderTrend('codex', t0 + 600_000, ['acc-codex']);
    assert.equal(trend.sampleCount, 1);
    assert.equal(trend.periods[0].windows[0].resets, 0);
  });

  it('estimates depletion ETA accurately and compares against window reset time', () => {
    const base = new Date(2026, 11, 18, 12, 0, 0).getTime();
    const resetsAt = new Date(base + 3 * 3600_000).toISOString();
    const points = [
      { ts: base, w: [{ id: 'gemini-5h', title: '5 小时', used: 20, resetsAt }] },
      { ts: base + 1800_000, w: [{ id: 'gemini-5h', title: '5 小时', used: 40, resetsAt }] },
      { ts: base + 3600_000, w: [{ id: 'gemini-5h', title: '5 小时', used: 60, resetsAt }] },
    ];
    // Burn rate: 40% / hr, remaining 40% => 1h left (before 2h remaining until reset)
    const summary = summarizeAccountPoints(points, base + 3600_000);
    const eta = summary.periods[0].windows[0].eta;
    assert.ok(eta);
    assert.equal(eta.ratePerHour, 40);
    assert.equal(Math.round(eta.etaMs / 60_000), 60);
    assert.equal(eta.willExhaustBeforeReset, true);

    // Stale samples (>45 min old) must not produce a misleading forecast.
    const stale = summarizeAccountPoints(points, base + 3 * 3600_000).periods[0].windows[0].eta;
    assert.equal(stale, null);
  });

  it('supports switching between multiple enabled accounts in trend view', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-qhist-multi-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = createQuotaHistoryStore(path.join(dir, 'quota-history.json'));
    t.after(() => store.stop());
    const t0 = new Date(2026, 11, 18, 10, 0, 0).getTime();
    const r = new Date(t0 + 4 * 3600_000).toISOString();
    store.recordPayload({
      providers: [
        { id: 'g1', providerId: 'gemini', name: 'Gemini A', enabled: true, snapshot: { ok: true, updatedAt: new Date(t0).toISOString(), windows: [{ id: 'gemini-5h', title: '5 小时', usedPercent: 10, resetsAt: r }] } },
        { id: 'g1', providerId: 'gemini', name: 'Gemini A', enabled: true, snapshot: { ok: true, updatedAt: new Date(t0 + 60_000).toISOString(), windows: [{ id: 'gemini-5h', title: '5 小时', usedPercent: 25, resetsAt: r }] } },
        { id: 'g2', providerId: 'gemini', name: 'Gemini B', enabled: true, snapshot: { ok: true, updatedAt: new Date(t0).toISOString(), windows: [{ id: 'gemini-5h', title: '5 小时', usedPercent: 55, resetsAt: r }] } },
      ],
    }, t0 + 60_000);
    const slot0 = store.getProviderTrend('gemini', t0 + 120_000, ['g1', 'g2'], 0);
    const slot1 = store.getProviderTrend('gemini', t0 + 120_000, ['g1', 'g2'], 1);
    assert.equal(slot0.accounts.length, 2);
    assert.equal(slot0.selectedSlot, 0);
    assert.equal(slot0.periods[0].windows[0].latestUsed, 25);
    assert.equal(slot1.selectedSlot, 1);
    assert.equal(slot1.periods[0].windows[0].latestUsed, 55);
  });
});

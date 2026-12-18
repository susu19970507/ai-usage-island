'use strict';

const { it, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { UsageScheduler } = require('../src/scheduler');
const { normalizeEvent } = require('../src/capture-statusline');
const { parseStatusLineSnapshot, statusLineUsage } = require('../src/providers/antigravity');
const { findNearestReset, formatLiveCountdown } = require('../src/renderer/countdown');

function pending() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const account = { id: 'demo', providerId: 'mock', region: 'A', enabled: true, authMode: 'api-key' };
const quota = usedPercent => ({ ok: true, windows: [{ id: 'weekly', title: 'week', usedPercent }] });

function setup(t, fetch) {
  const providers = [{ id: 'mock', fetch }];
  const alerts = [];
  const writes = [];
  const scheduler = new UsageScheduler({
    accounts: [account], providers, config: { refreshIntervalSec: 180 },
    onSaveCache: data => writes.push(data),
  });
  scheduler.on('alert', event => alerts.push(event));
  t.after(() => scheduler.stop());
  return {
    scheduler, alerts, writes,
    change(accounts, changed) { scheduler.setProvidersAndAccounts(providers, accounts, {}, changed); },
    state() { return scheduler.getPayload().providers[0]; },
  };
}

describe('Refresh lifetime', () => {
  for (const action of ['disable', 'delete']) {
    it(action + ' discards late results, without a cache write or threshold alert', async t => {
      const old = pending();
      const { scheduler, change, state, alerts, writes } = setup(t, () => old.promise);
      scheduler.start();
      const first = scheduler.refreshAccount(account.id);
      await Promise.resolve();
      change(action === 'delete' ? [] : [{ ...account, enabled: false }]);
      const count = writes.length;
      old.resolve(quota(98));
      await first;
      assert.equal(writes.length, count);
      assert.equal(alerts.length, 0);
      assert.equal(scheduler.timers.size, 0);
      assert.equal(scheduler.inFlight.size, 0);
      if (action === 'delete') assert.equal(state(), undefined);
      else assert.equal(state().loading, false);
    });
  }

  for (const edit of ['region', 'secret']) {
    it('refreshes new ' + edit + ' automatically and ignores a late old success', async t => {
      const old = pending();
      const calls = [];
      const { scheduler, change, state, alerts, writes } = setup(t, ({ account }) => {
        calls.push(account.region);
        return calls.length === 1 ? old.promise : quota(23);
      });
      scheduler.start();
      const first = scheduler.refreshAccount(account.id);
      await Promise.resolve();
      if (edit === 'region') change([{ ...account, region: 'B' }]);
      else change([account], [account.id]);
      await scheduler.inFlight.get(account.id);
      assert.deepEqual(calls, ['A', edit === 'region' ? 'B' : 'A']);
      old.resolve(quota(98));
      await first;
      assert.equal(state().snapshot.windows[0].usedPercent, 23);
      assert.equal(writes.at(-1).demo.windows[0].usedPercent, 23);
      assert.equal(alerts.length, 0);
      assert.equal(scheduler.timers.size, 1);
    });
  }

  it('an old failure cannot clear a newer request or its loading state', async t => {
    const old = pending(), fresh = pending();
    const { scheduler, change, state } = setup(t, ({ account }) => account.region === 'A' ? old.promise : fresh.promise);
    const first = scheduler.refreshAccount(account.id);
    await Promise.resolve();
    change([{ ...account, region: 'B' }]);
    const second = scheduler.refreshAccount(account.id);
    old.reject(new Error('previous request'));
    await first;
    assert.equal(state().loading, true);
    assert.equal(state().failures, 0);
    assert.equal(scheduler.inFlight.size, 1);
    fresh.resolve(quota(25));
    await second;
    assert.equal(state().loading, false);
  });

  it('keeps metadata-only updates in flight and clears old cached usage on a connection change', async t => {
    let calls = 0;
    const { scheduler, change, state } = setup(t, () => { calls++; return quota(40); });
    const first = scheduler.refreshAccount(account.id);
    change([{ ...account, pinned: true, label: 'Renamed' }]);
    await first;
    assert.equal(calls, 1);
    assert.equal(state().name, 'Renamed');
    assert.equal(state().snapshot.windows[0].usedPercent, 40);
    change([{ ...account, baseUrl: 'https://example.invalid' }]);
    assert.equal(state().snapshot, null);
  });

  it('recovers from synchronous plugin errors, rejected promises and secret lookup failures', async t => {
    let calls = 0;
    const { scheduler, state } = setup(t, () => {
      calls++;
      if (calls === 1) throw new Error('sync');
      if (calls === 2) return Promise.reject(new Error('async'));
      return quota(17);
    });
    scheduler.getSecret = () => { throw new Error('unavailable'); };
    await scheduler.refreshAccount(account.id);
    assert.equal(state().failures, 1);
    scheduler.getSecret = () => null;
    for (const expected of [2, 3, 0]) {
      await scheduler.refreshAccount(account.id);
      assert.equal(state().failures, expected);
      assert.equal(scheduler.inFlight.size, 0);
      assert.equal(state().loading, false);
    }
    assert.equal(calls, 3);
    assert.equal(state().snapshot.ok, true);
  });

  it('supports custom alert threshold and emits reset recovery alert after window drops', async t => {
    let pct = 72;
    let resetAt = '2026-12-19T08:00:00Z';
    const { scheduler, alerts } = setup(t, () => ({
      ok: true,
      windows: [{ id: 'w5', title: '5 小时', usedPercent: pct, resetsAt: resetAt }],
    }));
    scheduler.updateConfig({ ...scheduler.config, alertThresholdPercent: 70, notifyOnReset: true });
    await scheduler.refreshAccount(account.id);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].kind, 'threshold');

    pct = 0;
    resetAt = '2026-12-19T13:00:00Z';
    await scheduler.refreshAccount(account.id);
    assert.equal(alerts.length, 2);
    assert.equal(alerts[1].kind, 'reset');
  });
});

describe('StatusLine and live countdowns', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const iso = seconds => new Date(now + seconds * 1000).toISOString();

  it('shows absolute amounts including zero without inventing a denominator', () => {
    const captured = normalizeEvent(JSON.stringify({ quota: {
      'gemini-5h': { remainingAmount: 0, resetInSeconds: 60 },
      'claude-weekly': { remaining_amount: 25 },
      'other': { fraction: 0.75, amount: 42 },
    } }), new Date(now));
    const parsed = parseStatusLineSnapshot(captured);
    assert.equal(parsed.windows.length, 3);
    assert.equal(parsed.windows[0].remainingAmount, 0);
    assert.equal(parsed.windows[0].resetsAt, iso(60));
    assert.equal(parsed.windows[0].usedPercent, undefined);
    assert.equal(parsed.windows[1].remainingAmount, 25);
    assert.equal(parsed.windows[2].usedPercent, 25);
  });

  it('treats missing timestamps, expired quotas and an elapsed refresh interval as stale', () => {
    const sample = { windows: [], capturedAt: iso(-59) };
    assert.equal(statusLineUsage(sample, 60, now).stale, false);
    for (const time of [null, 'invalid', iso(10), iso(-60)]) {
      const result = statusLineUsage({ ...sample, capturedAt: time }, 60, now);
      assert.equal(result.stale, true);
      assert.equal(result.capturedAt, time === iso(-60) ? time : null);
    }
    assert.equal(statusLineUsage({ ...sample, windows: [{ resetsAt: iso(0) }] }, 60, now).stale, true);
  });

  it('keeps the capture time separate from the check time and suppresses stale alerts', async t => {
    const old = statusLineUsage({ ...quota(98), capturedAt: iso(-3600) }, 180, now);
    const { scheduler, alerts, state, writes } = setup(t, () => old);
    await scheduler.refreshAll();
    assert.equal(state().snapshot.updatedAt, iso(-3600));
    assert.notEqual(state().snapshot.checkedAt, state().snapshot.updatedAt);
    assert.equal(state().snapshot.stale, true);
    assert.equal(writes[0].demo.stale, true);
    assert.equal(alerts.length, 0);
  });

  it('advances to the earliest future reset regardless of usage, ignoring disabled and failed accounts', () => {
    const provider = (id, secs, usedPercent) => ({
      id, enabled: true, snapshot: { ok: true, windows: [{ resetsAt: iso(secs), usedPercent }] },
    });
    const sample = [
      provider('high', 7200, 90), provider('near', 60, 30), provider('expired', -1, 100),
      { ...provider('off', 1, 95), enabled: false },
      { id: 'error', enabled: true, snapshot: { ok: false, windows: [{ resetsAt: iso(1) }] } },
    ];
    assert.equal(findNearestReset(sample, now).accountId, 'near');
    assert.equal(findNearestReset(sample, now + 60000).accountId, 'high');
    assert.equal(findNearestReset(sample, now + 7200000), null);
    assert.equal(formatLiveCountdown(iso(1), now + 999).expired, false);
  });

  it('updates the clock in place, refreshes once per account and advances at expiry', () => {
    let clock = now;
    let tick;
    const refreshed = [];
    const text = {};
    const node = {
      dataset: { countdownStyle: 'compact', resetsAt: iso(2) },
      querySelector: () => text, classList: { toggle() {} },
    };
    const bar = { addEventListener() {}, querySelector: () => ({}), querySelectorAll: () => [] };
    const noop = () => {};
    const ctx = vm.createContext({
      Date: class extends Date { static now() { return clock; } },
      document: { getElementById: () => bar, querySelectorAll: () => [node] },
      ResizeObserver: class { observe() {} },
      setInterval(fn, ms) { assert.equal(ms, 1000); tick = fn; },
      window: {
        addEventListener: noop,
        IslandIcons: { glyph: noop, renderMiniRing: noop, hexToRgb: noop, renderIconHtml: noop },
        islandAPI: {
          onAlert: noop, onModeChange: noop, onUsageUpdate: noop,
          getInitialState: () => ({ then: noop }),
          refreshProvider: id => refreshed.push(id),
        },
      },
      windows: [{ remainingAmount: 0, resetsAt: iso(2) }, { remainingAmount: 15, resetsAt: iso(2) },
        { remainingAmount: 20, resetsAt: iso(65) }],
    });
    ctx.window.IslandCountdown = vm.runInContext(
      fs.readFileSync(require.resolve('../src/renderer/countdown'), 'utf8') + '\nIslandCountdown', ctx);
    vm.runInContext(fs.readFileSync(require.resolve('../src/renderer/tokens'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(require.resolve('../src/renderer/renderer'), 'utf8'), ctx);
    const card = vm.runInContext(`
      state.providers = [{ id: 'one', name: 'Demo', enabled: true, snapshot: { ok: true, windows } }];
      renderCard(state.providers[0]);
    `, ctx);
    assert.match(card, /剩余 0/);
    assert.doesNotMatch(card, /NaN|bar-fill/);
    tick();
    assert.equal(text.textContent, '00:02');
    clock += 1000;
    tick();
    assert.equal(text.textContent, '00:01');
    assert.equal(bar.innerHTML, undefined);
    assert.deepEqual(refreshed, []);
    clock += 1000;
    tick();
    assert.match(bar.innerHTML, /01:03/);
    node.dataset.resetsAt = iso(65);
    tick();
    assert.deepEqual(refreshed, ['one']);
  });
});

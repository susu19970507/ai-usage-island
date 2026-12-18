'use strict';
// Passive local quota-percentage trend recorder.
// Records numeric window percentages already fetched by the Overview scheduler
// into a dedicated file (~/.ai-usage-island/quota-history.json) with zero extra
// network requests and zero access to credentials, prompts, or accounts.json.

const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('./store');

const DEFAULT_HISTORY_FILE = path.join(DATA_DIR, 'quota-history.json');
const MAX_AGE_MS = 366 * 86400 * 1000;
const MAX_POINTS_PER_ACCOUNT = 10_000;
const HEARTBEAT_MS = 15 * 60 * 1000;
const FLUSH_DEBOUNCE_MS = 3000;

function localDay(d) {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

function monthAge(nowDate, d) {
  return (nowDate.getFullYear() - d.getFullYear()) * 12 + (nowDate.getMonth() - d.getMonth());
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function normalizeWindows(rawWins) {
  if (!Array.isArray(rawWins)) return [];
  const out = [];
  for (const w of rawWins) {
    if (!w || typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) continue;
    const id = String(w.id || w.title || '').trim().slice(0, 60);
    const title = String(w.title || w.id || '额度').trim().slice(0, 60);
    if (!id) continue;
    out.push({
      id,
      title,
      used: round1(Math.max(0, Math.min(100, w.usedPercent))),
      resetsAt: typeof w.resetsAt === 'string' && w.resetsAt ? w.resetsAt : null,
    });
  }
  return out;
}

function resetDiffMs(a, b) {
  if (!a && !b) return 0;
  if (!a || !b) return Infinity;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return a === b ? 0 : Infinity;
  return Math.abs(ta - tb);
}

function isIdleRollingWindow(a, b) {
  return a.used === 0 && b.used === 0;
}

function windowsEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].used !== b[i].used) return false;
    // Idle 0% windows (e.g. Codex / Antigravity 5h) often return a rolling resetsAt = now + 5h.
    if (!isIdleRollingWindow(a[i], b[i]) && resetDiffMs(a[i].resetsAt, b[i].resetsAt) >= 60_000) return false;
  }
  return true;
}

function loadHistoryFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return { version: 1, accounts: {} };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.accounts !== 'object' || !parsed.accounts) {
      return { version: 1, accounts: {} };
    }
    return { version: 1, accounts: parsed.accounts };
  } catch {
    return { version: 1, accounts: {} };
  }
}

function writeHistoryFileAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, filePath);
}

function summarizeAccountPoints(points, now = Date.now()) {
  const sorted = (Array.isArray(points) ? points : [])
    .filter((pt) => pt && Number.isFinite(pt.ts) && pt.ts <= now + 5000 && Array.isArray(pt.w))
    .sort((a, b) => a.ts - b.ts);

  const nowDate = new Date(now);
  const today = localDay(nowDate);
  const winMeta = new Map();
  for (const pt of sorted) {
    for (const w of pt.w) {
      if (!winMeta.has(w.id)) winMeta.set(w.id, { id: w.id, title: w.title });
      else winMeta.get(w.id).title = w.title;
    }
  }

  const periods = [1, 7, 30, 0].map((days) => {
    const bucketCount = days === 1 ? 24 : (days === 0 ? 12 : days);
    const windows = [];

    for (const meta of winMeta.values()) {
      const series = Array.from({ length: bucketCount }, () => ({
        burned: 0,
        peakUsed: null,
        lastUsed: null,
        samples: 0,
      }));
      const changes = [];
      let prev = null;
      let totalBurned = 0;
      let peakUsed = null;
      let latestUsed = null;
      let latestResetsAt = null;
      let resets = 0;
      let samplesInPeriod = 0;

      for (const pt of sorted) {
        const w = pt.w.find((x) => x.id === meta.id);
        if (!w) continue;
        const d = new Date(pt.ts);
        const age = today - localDay(d);

        if (age >= 0 && (days === 0 || age < days)) {
          samplesInPeriod++;
          latestUsed = w.used;
          latestResetsAt = w.resetsAt || null;
          if (peakUsed === null || w.used > peakUsed) peakUsed = w.used;

          const mAge = monthAge(nowDate, d);
          const idx = days === 1
            ? d.getHours()
            : (days === 0 ? (mAge >= 0 && mAge < 12 ? 11 - mAge : -1) : days - 1 - age);
          const bucket = idx >= 0 ? series[idx] : null;
          if (bucket) {
            bucket.samples++;
            bucket.lastUsed = w.used;
            if (bucket.peakUsed === null || w.used > bucket.peakUsed) bucket.peakUsed = w.used;
          }

          if (prev) {
            const idleRolling = isIdleRollingWindow(prev, w);
            const resetChanged = !idleRolling && resetDiffMs(prev.resetsAt, w.resetsAt) >= 60_000;
            const drop = round1(prev.used - w.used);
            const gain = round1(w.used - prev.used);
            if (resetChanged || drop >= 5) {
              resets++;
              if (w.used > 0) {
                totalBurned = round1(totalBurned + w.used);
                if (bucket) bucket.burned = round1(bucket.burned + w.used);
              }
              changes.push({ ts: pt.ts, used: w.used, delta: w.used, reset: true });
            } else if (gain > 0) {
              totalBurned = round1(totalBurned + gain);
              if (bucket) bucket.burned = round1(bucket.burned + gain);
              changes.push({ ts: pt.ts, used: w.used, delta: gain, reset: false });
            }
          }
        }
        prev = w;
      }

      windows.push({
        id: meta.id,
        title: meta.title,
        latestUsed,
        latestResetsAt,
        peakUsed,
        totalBurned,
        resets,
        samples: samplesInPeriod,
        series,
        changes: changes.slice(-20).reverse(),
      });
    }

    return { days, windows };
  });

  return {
    sampleCount: sorted.length,
    firstAt: sorted.length ? sorted[0].ts : null,
    lastAt: sorted.length ? sorted[sorted.length - 1].ts : null,
    periods,
  };
}

function createQuotaHistoryStore(filePath = DEFAULT_HISTORY_FILE) {
  const state = loadHistoryFile(filePath);
  let dirty = false;
  let flushTimer = null;

  function flush() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (!dirty) return;
    dirty = false;
    try {
      writeHistoryFileAtomic(filePath, state);
    } catch {
      // Never impact accounts or app stability if history disk write fails.
    }
  }

  function scheduleFlush() {
    dirty = true;
    if (flushTimer) return;
    flushTimer = setTimeout(flush, FLUSH_DEBOUNCE_MS);
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
  }

  function pruneAccount(entry, now) {
    const cutoff = now - MAX_AGE_MS;
    if (!Array.isArray(entry.points)) entry.points = [];
    if (entry.points.length && entry.points[0].ts < cutoff) {
      entry.points = entry.points.filter((pt) => pt && pt.ts >= cutoff);
    }
    if (entry.points.length > MAX_POINTS_PER_ACCOUNT) {
      entry.points = entry.points.slice(-MAX_POINTS_PER_ACCOUNT);
    }
  }

  function recordAccount(p, now = Date.now()) {
    if (!p || !p.enabled || !p.id || !p.providerId) return false;
    const snap = p.snapshot;
    if (!snap || !snap.ok || snap.stale) return false;
    const wins = normalizeWindows(snap.windows);
    if (!wins.length) return false;

    const sampleTs = snap.updatedAt && Number.isFinite(Date.parse(snap.updatedAt))
      ? Math.min(now, Date.parse(snap.updatedAt))
      : now;

    let entry = state.accounts[p.id];
    if (!entry || typeof entry !== 'object') {
      entry = { providerId: p.providerId, name: String(p.name || p.providerId).slice(0, 48), points: [] };
      state.accounts[p.id] = entry;
    } else {
      entry.providerId = p.providerId;
      entry.name = String(p.name || p.providerId).slice(0, 48);
    }

    const last = entry.points[entry.points.length - 1];
    if (last) {
      if (sampleTs < last.ts) return false;
      const same = windowsEqual(last.w, wins);
      if (same && sampleTs - last.ts < HEARTBEAT_MS) return false;
    }

    entry.points.push({ ts: sampleTs, w: wins });
    pruneAccount(entry, now);
    scheduleFlush();
    return true;
  }

  function recordPayload(payload, now = Date.now()) {
    const list = Array.isArray(payload?.providers) ? payload.providers : [];
    let recorded = 0;
    for (const p of list) {
      if (recordAccount(p, now)) recorded++;
    }
    return recorded;
  }

  function getProviderTrend(providerId, now = Date.now(), activeAccountIds = null) {
    const activeSet = Array.isArray(activeAccountIds) ? new Set(activeAccountIds) : null;
    const allMatched = Object.entries(state.accounts)
      .filter(([, entry]) => entry && entry.providerId === providerId && Array.isArray(entry.points) && entry.points.length > 0)
      .map(([id, entry]) => {
        pruneAccount(entry, now);
        const summary = summarizeAccountPoints(entry.points, now);
        return {
          accountId: id,
          active: activeSet ? activeSet.has(id) : true,
          name: entry.name || providerId,
          ...summary,
        };
      });

    const activeMatched = activeSet ? allMatched.filter((a) => a.active) : allMatched;
    const matched = activeMatched.length ? activeMatched : allMatched;

    if (!matched.length) {
      return { ok: true, providerId, readAt: now, sampleCount: 0, firstAt: null, lastAt: null, accounts: [], periods: [] };
    }

    // Prefer the enabled account with the most samples.
    matched.sort((a, b) => b.sampleCount - a.sampleCount);
    const primary = matched[0];
    return {
      ok: true,
      providerId,
      readAt: now,
      sampleCount: primary.sampleCount,
      firstAt: primary.firstAt,
      lastAt: primary.lastAt,
      accounts: matched.map((a) => ({ name: a.name, sampleCount: a.sampleCount, periods: a.periods })),
      periods: primary.periods,
    };
  }

  function stop() {
    flush();
  }

  return {
    recordAccount,
    recordPayload,
    getProviderTrend,
    flush,
    stop,
  };
}

module.exports = {
  createQuotaHistoryStore,
  summarizeAccountPoints,
  DEFAULT_HISTORY_FILE,
};

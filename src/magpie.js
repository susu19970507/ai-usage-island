'use strict';

// Read only the local Magpie ledger and quota snapshots. Never forward raw
// records, provider accounts, hosts, free-form vendor messages or paths.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createInterface } = require('node:readline');
const { Worker, workerData, parentPort, isMainThread } = require('node:worker_threads');

async function locateDirectory() {
  if (process.env.MAGPIE_DIR) return process.env.MAGPIE_DIR;
  const candidates = [
    path.join(os.homedir(), '.ai-usage-island', 'magpie.local.json'),
    process.env.PORTABLE_EXECUTABLE_DIR ? path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'magpie.local.json') : null,
    path.join(path.dirname(process.execPath), 'magpie.local.json'),
    path.join(__dirname, '..', 'magpie.local.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const { directory } = JSON.parse((await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error();
      return directory;
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error('Invalid Magpie directory');
    }
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'magpie');
}

function label(s, fallback = '') {
  if (typeof s !== 'string' || !/^[\p{L}\p{N} _.+:&()/-]{1,80}$/u.test(s) ||
      /(?:^sk-|[a-f0-9]{32,})/i.test(s)) return fallback;
  return s.trim() || fallback;
}

function count(n) {
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

function empty() {
  return {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
    calls: 0, ttftSum: 0, ttftCalls: 0, flowMs: 0, flowOut: 0,
  };
}

function add(to, row) {
  const out = count(row.out);
  to.input += count(row.in);
  to.output += out;
  to.cacheRead += count(row.cache_read);
  to.cacheWrite += count(row.cache_write);
  to.reasoning += count(row.reasoning);
  // A failed attempt handed on to another provider isn't a second request.
  if (!row.handed_on) {
    to.calls++;
    const ttft = count(row.ttft_ms);
    if (ttft > 0) {
      to.ttftSum += ttft;
      to.ttftCalls++;
    }
  }
  const flow = count(row.flow_ms);
  if (flow >= 80 && out >= 4) {
    to.flowMs += flow;
    to.flowOut += out;
  }
}

function localDay(d) {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

function quotaIndex(data) {
  const byKey = new Map();
  const slots = new Map();
  for (const [key, entry] of Object.entries(data).sort(([a], [b]) => a.localeCompare(b))) {
    const q = entry?.quota;
    if (!q?.provider || q.error || !key.startsWith(q.provider + '/')) continue;
    const slot = (slots.get(q.provider) || 0) + 1;
    slots.set(q.provider, slot);
    const at = Date.parse(q.readAt || entry.at);
    const windows = [];
    if (Array.isArray(q.windows)) q.windows.forEach((w, i) => {
      if (!w || w.text) return;
      const match = entry.spans?.[i]?.model || w.model || w.pool || w.family;
      const scope = match ? label(match) : '';
      if (match && !scope) return;
      const reset = Date.parse(w.resetsAt);
      const win = {
        name: label(w.name, '额度'), unit: label(w.unit), scope,
        resetsAt: Number.isFinite(reset) ? reset : null,
      };
      if (w.unlimited) win.unlimited = true;
      else if (Number.isFinite(w.balance)) win.left = w.balance;
      else if (Number.isFinite(w.limit) && w.limit > 0 &&
          (Number.isFinite(w.amount) || (w.amount == null && w.used === 0))) {
        win.limit = w.limit;
        win.left = Math.max(0, w.limit - (w.amount || 0));
      } else if (Number.isFinite(w.used)) win.percent = Math.min(100, Math.max(0, 100 - w.used));
      else return;
      windows.push(win);
    });
    // A free-form balance can contain personal metadata. Accept only a number and currency/unit.
    const balance = typeof q.balance === 'string' && /^[$¥€￥]?\s*\d[\d,.]*\s*(?:USD|CNY|EUR|credits?|积分|元)?$/i.test(q.balance)
      ? q.balance : null;
    if (windows.length || balance) byKey.set(key.toLowerCase(), {
      slot, at: Number.isFinite(at) ? at : null, balance, windows,
    });
  }
  return byKey;
}

function modelQuota(source, model) {
  if (!source) return null;
  const windows = source.windows.filter(w => !w.scope ||
    w.scope.toLowerCase().split(/\s*[&/]\s*/).some(term => term && model.toLowerCase().includes(term)));
  if (!windows.length && !source.balance) return null;
  return { ...source, windows };
}

function monthAge(nowDate, d) {
  return (nowDate.getFullYear() - d.getFullYear()) * 12 + (nowDate.getMonth() - d.getMonth());
}

function aggregate(now, quotas) {
  const nowDate = new Date(now);
  const today = localDay(nowDate);
  const periods = [1, 7, 30, 0].map(days => ({
    ...empty(), days, firstAt: null,
    series: Array.from({ length: days === 1 ? 24 : (days === 0 ? 12 : days) }, () => ({ input: 0, output: 0, cacheRead: 0, calls: 0 })),
    models: new Map(),
  }));
  let skipped = 0;
  function consume(row) {
    if (!row || typeof row.t !== 'string' || !Number.isFinite(Date.parse(row.t))) {
      skipped++;
      return;
    }
    if (row.rejected || (!row.provider && row.status >= 400)) return;
    const time = new Date(row.t);
    const ts = time.getTime();
    const age = today - localDay(time);
    if (age < 0 || ts > now) return;
    const mAge = monthAge(nowDate, time);
    const model = label(row.model, '未知模型');
    const provider = label(row.provider, '其他网关');
    const id = JSON.stringify([provider, model]);
    const key = typeof row.provider === 'string' && typeof row.providerAccount === 'string' && row.providerAccount
      ? (row.provider + '/' + row.providerAccount).toLowerCase() : '';
    for (const period of periods) {
      if (period.days > 0 && age >= period.days) continue;
      if (period.firstAt === null || ts < period.firstAt) period.firstAt = ts;
      add(period, row);
      const bucketIdx = period.days === 1
        ? time.getHours()
        : (period.days === 0 ? (mAge >= 0 && mAge < 12 ? 11 - mAge : -1) : period.days - 1 - age);
      const bucket = bucketIdx >= 0 ? period.series[bucketIdx] : null;
      if (bucket) {
        bucket.input += count(row.in);
        bucket.output += count(row.out);
        bucket.cacheRead += count(row.cache_read);
        if (!row.handed_on) bucket.calls++;
      }
      let group = period.models.get(id);
      if (!group) {
        group = { ...empty(), provider, model, accounts: new Map() };
        period.models.set(id, group);
      }
      add(group, row);
      const quota = quotas.get(key);
      const slot = quota?.slot || 0;
      if (!group.accounts.has(slot)) {
        group.accounts.set(slot, { ...empty(), quota: modelQuota(quota, model) });
      }
      add(group.accounts.get(slot), row);
    }
  }
  function finalizeStats(item) {
    item.avgTtftMs = item.ttftCalls > 0 ? Math.round(item.ttftSum / item.ttftCalls) : null;
    item.tokPerSec = item.flowMs > 0 && item.flowOut > 0
      ? Math.round((item.flowOut * 1000 / item.flowMs) * 10) / 10
      : null;
    delete item.ttftSum;
    delete item.ttftCalls;
    delete item.flowMs;
    delete item.flowOut;
  }
  function finish() {
    const byVolume = (a, b) => b.input + b.output - a.input - a.output || b.calls - a.calls;
    for (const period of periods) {
      finalizeStats(period);
      period.models = Array.from(period.models.values()).sort(byVolume);
      for (const group of period.models) {
        finalizeStats(group);
        group.accounts = Array.from(group.accounts.values()).sort(byVolume);
        for (const acc of group.accounts) finalizeStats(acc);
      }
    }
    return { ok: true, readAt: now, skipped, periods };
  }
  return { consume, finish };
}

async function readUsage(dir, now = Date.now()) {
  let quotas = new Map();
  let quotaError = false;
  try {
    const file = path.join(dir, 'quotas.json');
    const meta = await fs.promises.stat(file);
    if (!meta.isFile() || meta.size > 16 * 1024 * 1024) throw new Error('Invalid quota snapshot');
    const raw = await fs.promises.readFile(file, 'utf8');
    const entries = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('Invalid quota map');
    quotas = quotaIndex(entries);
  } catch (err) {
    quotaError = err.code !== 'ENOENT';
  }
  const stats = aggregate(now, quotas);
  const stream = fs.createReadStream(path.join(dir, 'usage.jsonl'), { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line.replace(/^\uFEFF/, '')); } catch { row = null; }
    stats.consume(row);
  }
  return { ...stats.finish(), quotaError };
}

// Large logs are parsed outside Electron's event loop and only on demand.
if (!isMainThread && workerData?.magpieDir) {
  readUsage(workerData.magpieDir).then(
    result => parentPort.postMessage(result),
    () => parentPort.postMessage({ ok: false, reason: 'read' }),
  );
}

function resolveWorkerScript() {
  const unpacked = __filename.replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
  return unpacked !== __filename && fs.existsSync(unpacked) ? unpacked : __filename;
}

function runWorker(dir) {
  return new Promise(resolve => {
    const worker = new Worker(resolveWorkerScript(), { workerData: { magpieDir: dir } });
    const fail = () => resolve({ ok: false, reason: 'read' });
    worker.once('message', resolve);
    worker.once('error', fail);
    worker.once('exit', fail);
  });
}

function createReader(locate = locateDirectory) {
  let previous, pending;
  async function read() {
    const dir = await locate();
    const [log, quotas] = await Promise.all(['usage.jsonl', 'quotas.json'].map(async name => {
      try {
        const file = await fs.promises.stat(path.join(dir, name));
        if (!file.isFile()) throw new Error('Invalid source');
        return [file.ino, file.size, file.mtimeMs];
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        if (name === 'quotas.json') return 'unavailable';
        throw err;
      }
    }));
    if (!log) return { ok: false, reason: 'missing' };
    const stamp = JSON.stringify([dir, localDay(new Date()), log, quotas]);
    if (previous?.stamp === stamp) return previous.result;
    const result = await runWorker(dir);
    if (result.ok && !result.quotaError) previous = { stamp, result };
    return result;
  }
  return function getUsage() {
    if (!pending) pending = read().catch(() => ({ ok: false, reason: 'read' })).finally(() => { pending = null; });
    return pending;
  };
}

const LIVE_TAIL_BYTES = 64 * 1024;
const LIVE_ACTIVE_MS = 60 * 1000;
const LIVE_POLL_MS = 1200;

function round1(n) {
  return Math.round(n * 10) / 10;
}

function parseLiveRows(text, now = Date.now()) {
  const lines = String(text || '').split(/\r?\n/);
  const rows = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== '{') continue;
    let row;
    try { row = JSON.parse(trimmed.replace(/^\uFEFF/, '')); } catch { continue; }
    if (!row || typeof row.t !== 'string') continue;
    const at = Date.parse(row.t);
    if (!Number.isFinite(at) || at > now + 5000) continue;
    if (row.rejected || row.handed_on || (!row.provider && row.status >= 400)) continue;
    const output = count(row.out);
    const flowMs = count(row.flow_ms);
    const ttftMs = count(row.ttft_ms);
    const validFlow = flowMs >= 80 && output >= 4;
    rows.push({
      at,
      provider: label(row.provider, '其他网关'),
      model: label(row.model, '未知模型'),
      input: count(row.in),
      output,
      cacheRead: count(row.cache_read),
      reasoning: count(row.reasoning),
      ttftMs: ttftMs > 0 ? ttftMs : null,
      flowMs: validFlow ? flowMs : null,
      tokPerSec: validFlow ? round1((output * 1000) / flowMs) : null,
    });
  }
  if (!rows.length) return { ok: true, readAt: now, active: false, latest: null, rolling: null };

  // Prefer the most recent timestamp in case of concurrent completions.
  let latest = rows[rows.length - 1];
  for (const r of rows) {
    if (r.at >= latest.at) latest = r;
  }

  const cutoff = latest.at - LIVE_ACTIVE_MS;
  let calls = 0;
  let outSum = 0;
  let flowOut = 0;
  let flowMs = 0;
  let ttftSum = 0;
  let ttftCalls = 0;
  for (const r of rows) {
    if (r.at < cutoff || r.at > latest.at) continue;
    calls++;
    outSum += r.output;
    if (r.flowMs && r.output > 0) {
      flowOut += r.output;
      flowMs += r.flowMs;
    }
    if (r.ttftMs) {
      ttftSum += r.ttftMs;
      ttftCalls++;
    }
  }

  const active = now - latest.at <= LIVE_ACTIVE_MS;
  return {
    ok: true,
    readAt: now,
    active,
    latest,
    rolling: {
      windowSec: 60,
      calls,
      output: outSum,
      tokPerSec: flowMs > 0 && flowOut > 0 ? round1((flowOut * 1000) / flowMs) : latest.tokPerSec,
      avgTtftMs: ttftCalls > 0 ? Math.round(ttftSum / ttftCalls) : latest.ttftMs,
    },
  };
}

async function readLiveTail(dir, now = Date.now(), maxBytes = LIVE_TAIL_BYTES) {
  const file = path.join(dir, 'usage.jsonl');
  const meta = await fs.promises.stat(file);
  if (!meta.isFile()) throw new Error('Invalid source');
  if (meta.size === 0) return { ok: true, readAt: now, active: false, latest: null, rolling: null };

  const start = Math.max(0, meta.size - maxBytes);
  const length = meta.size - start;
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(length);
    const { bytesRead } = await fh.read(buf, 0, length, start);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    // Drop leading partial JSON line if we started mid-file.
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return parseLiveRows(text, now);
  } finally {
    await fh.close();
  }
}

function createLiveWatcher(locate = locateDirectory, onUpdate = () => {}, pollMs = LIVE_POLL_MS) {
  let timer = null;
  let watcher = null;
  let debounce = null;
  let idleTimer = null;
  let lastStamp = '';
  let lastSnapshot = { ok: false, reason: 'missing', active: false, latest: null, rolling: null };
  let watchedDir = '';
  let checking = false;
  let stopped = false;

  function emit(snap) {
    lastSnapshot = snap;
    clearTimeout(idleTimer);
    if (snap.ok && snap.active && snap.latest?.at) {
      const remaining = Math.max(250, LIVE_ACTIVE_MS - (Date.now() - snap.latest.at) + 120);
      idleTimer = setTimeout(() => {
        if (stopped || !lastSnapshot?.ok || !lastSnapshot.latest) return;
        if (Date.now() - lastSnapshot.latest.at > LIVE_ACTIVE_MS && lastSnapshot.active) {
          emit({ ...lastSnapshot, readAt: Date.now(), active: false });
        }
      }, remaining);
      if (typeof idleTimer.unref === 'function') idleTimer.unref();
    }
    try { onUpdate(snap); } catch { /* ignore listener errors */ }
  }

  function ensureFsWatch(dir) {
    if (watchedDir === dir && watcher) return;
    if (watcher) {
      try { watcher.close(); } catch { /* ignore */ }
      watcher = null;
    }
    watchedDir = dir;
    try {
      watcher = fs.watch(dir, { persistent: false }, (_event, filename) => {
        if (filename && String(filename).toLowerCase() !== 'usage.jsonl') return;
        clearTimeout(debounce);
        debounce = setTimeout(() => { check(); }, 120);
        if (typeof debounce.unref === 'function') debounce.unref();
      });
      watcher.on('error', () => {
        try { watcher.close(); } catch { /* ignore */ }
        watcher = null;
      });
    } catch {
      watcher = null;
    }
  }

  async function check(force = false) {
    if (stopped || checking) return lastSnapshot;
    checking = true;
    try {
      const dir = await locate();
      ensureFsWatch(dir);
      let stat;
      try {
        stat = await fs.promises.stat(path.join(dir, 'usage.jsonl'));
        if (!stat.isFile()) throw new Error('Invalid source');
      } catch (err) {
        const missing = { ok: false, reason: err.code === 'ENOENT' ? 'missing' : 'read', active: false, latest: null, rolling: null };
        if (lastStamp !== 'missing') {
          lastStamp = 'missing';
          emit(missing);
        }
        return lastSnapshot;
      }
      const stamp = `${dir}|${stat.ino}|${stat.size}|${stat.mtimeMs}`;
      if (!force && stamp === lastStamp) {
        if (lastSnapshot.ok && lastSnapshot.active && lastSnapshot.latest && Date.now() - lastSnapshot.latest.at > LIVE_ACTIVE_MS) {
          emit({ ...lastSnapshot, readAt: Date.now(), active: false });
        }
        return lastSnapshot;
      }
      const snap = await readLiveTail(dir);
      lastStamp = stamp;
      emit(snap);
      return snap;
    } catch {
      if (lastStamp !== 'error') {
        lastStamp = 'error';
        emit({ ok: false, reason: 'read', active: false, latest: null, rolling: null });
      }
      return lastSnapshot;
    } finally {
      checking = false;
    }
  }

  function start() {
    if (timer) return;
    stopped = false;
    check(true);
    timer = setInterval(() => { check(); }, Math.max(300, pollMs));
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
    clearTimeout(debounce);
    clearTimeout(idleTimer);
    timer = debounce = idleTimer = null;
    if (watcher) {
      try { watcher.close(); } catch { /* ignore */ }
      watcher = null;
    }
    watchedDir = '';
  }

  async function getSnapshot() {
    return check(false);
  }

  return { start, stop, getSnapshot };
}

module.exports = { createReader, readUsage, readLiveTail, createLiveWatcher, LIVE_ACTIVE_MS };

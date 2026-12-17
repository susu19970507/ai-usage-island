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
  try {
    const file = path.join(__dirname, '..', 'magpie.local.json');
    const { directory } = JSON.parse((await fs.promises.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error();
    return directory;
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error('Invalid Magpie directory');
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
  if (flow > 0 && out > 0) {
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

function aggregate(now, quotas) {
  const today = localDay(new Date(now));
  const periods = [1, 7, 30].map(days => ({
    ...empty(), days,
    series: Array.from({ length: days === 1 ? 24 : days }, () => ({ input: 0, output: 0, cacheRead: 0, calls: 0 })),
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
    const age = today - localDay(time);
    if (age < 0 || age >= 30 || time > now) return;
    const model = label(row.model, '未知模型');
    const provider = label(row.provider, '其他网关');
    const id = JSON.stringify([provider, model]);
    const key = typeof row.provider === 'string' && typeof row.providerAccount === 'string' && row.providerAccount
      ? (row.provider + '/' + row.providerAccount).toLowerCase() : '';
    for (const period of periods) {
      if (age >= period.days) continue;
      add(period, row);
      const bucket = period.series[period.days === 1 ? time.getHours() : period.days - 1 - age];
      bucket.input += count(row.in);
      bucket.output += count(row.out);
      bucket.cacheRead += count(row.cache_read);
      if (!row.handed_on) bucket.calls++;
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

function runWorker(dir) {
  return new Promise(resolve => {
    const worker = new Worker(__filename, { workerData: { magpieDir: dir } });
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

module.exports = { createReader, readUsage };

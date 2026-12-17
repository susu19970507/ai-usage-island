'use strict';
// Read-only local token usage scanners for Codex (~/.codex/sessions) and
// Antigravity (~/.gemini/antigravity*/conversations/*.db).
// Runs in a worker thread with per-file stat caching and never exposes
// prompts, conversation text, account IDs, emails, keys, or host paths.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createInterface } = require('node:readline');
const { Worker, workerData, parentPort, isMainThread } = require('node:worker_threads');

const MAX_SCAN_AGE_MS = 31 * 86400 * 1000;
const MAX_DB_ROWS = 10_000;
const MAX_BLOB_BYTES = 16 * 1024 * 1024;

function label(s, fallback = '') {
  if (typeof s !== 'string') return fallback;
  const cleaned = s.trim();
  if (!cleaned || !/^[\p{L}\p{N} _.+:&()/-]{1,80}$/u.test(cleaned) ||
      /(?:^sk-|[a-f0-9]{32,}|@)/i.test(cleaned)) return fallback;
  return cleaned;
}

function count(n) {
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

function localDay(d) {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

function emptyStats() {
  return {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
    calls: 0, avgTtftMs: null, tokPerSec: null,
  };
}

function addEvent(target, ev) {
  target.input += ev.input;
  target.output += ev.output;
  target.cacheRead += ev.cacheRead;
  target.cacheWrite += ev.cacheWrite;
  target.reasoning += ev.reasoning;
  target.calls += ev.calls;
}

function aggregateEvents(events, now = Date.now(), extra = {}) {
  const today = localDay(new Date(now));
  const periods = [1, 7, 30].map((days) => ({
    ...emptyStats(),
    days,
    series: Array.from({ length: days === 1 ? 24 : days }, () => ({ input: 0, output: 0, cacheRead: 0, calls: 0 })),
    models: new Map(),
  }));

  let latest = null;
  for (const ev of events) {
    if (!ev || !Number.isFinite(ev.ts) || ev.ts > now + 5000) continue;
    const time = new Date(ev.ts);
    const age = today - localDay(time);
    if (age < 0 || age >= 30) continue;

    if (!latest || ev.ts >= latest.at) {
      latest = {
        at: ev.ts,
        provider: ev.provider,
        model: ev.model,
        input: ev.input,
        output: ev.output,
        cacheRead: ev.cacheRead,
        reasoning: ev.reasoning,
        ttftMs: null,
        flowMs: null,
        tokPerSec: null,
      };
    }

    const id = JSON.stringify([ev.provider, ev.model]);
    for (const period of periods) {
      if (age >= period.days) continue;
      addEvent(period, ev);
      const bucket = period.series[period.days === 1 ? time.getHours() : period.days - 1 - age];
      bucket.input += ev.input;
      bucket.output += ev.output;
      bucket.cacheRead += ev.cacheRead;
      bucket.calls += ev.calls;

      let group = period.models.get(id);
      if (!group) {
        group = { ...emptyStats(), provider: ev.provider, model: ev.model, accounts: [] };
        period.models.set(id, group);
      }
      addEvent(group, ev);
    }
  }

  const byVolume = (a, b) => (b.input + b.output) - (a.input + a.output) || b.calls - a.calls;
  for (const period of periods) {
    period.models = Array.from(period.models.values()).sort(byVolume);
  }
  return { ok: true, readAt: now, skipped: extra.skipped || 0, partial: Boolean(extra.partial), latest, periods };
}

// ─── Codex Local Session Scanner (~/.codex/sessions & archived_sessions) ─────
function defaultCodexRoots() {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return [path.join(home, 'sessions'), path.join(home, 'archived_sessions')];
}

function collectJsonlFiles(roots, cutoffMs, maxDepth = 5) {
  const files = [];
  const seen = new Set();

  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs < cutoffMs || stat.size === 0) continue;
          const key = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
          if (seen.has(key)) continue;
          seen.add(key);
          files.push({ full, size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino });
        } catch {
          // Ignore unreadable files.
        }
      }
    }
  }

  for (const root of roots) {
    if (root) walk(root, 0);
  }
  return files;
}

async function parseCodexFile(filePath, cutoffMs) {
  const events = [];
  let currentModel = 'Codex';
  let prevTotal = null;
  let skipped = 0;

  const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of lines) {
    if (!line || line[0] !== '{') continue;
    const hasModelHint = line.includes('"turn_context"') || line.includes('"session_meta"');
    const hasToken = line.includes('"token_count"');
    if (!hasModelHint && !hasToken) continue;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }

    if (obj.type === 'turn_context' || obj.type === 'session_meta') {
      const m = label(obj.payload?.model || obj.model, '');
      if (m) currentModel = m;
      continue;
    }

    if (obj.type !== 'event_msg' || obj.payload?.type !== 'token_count') continue;
    const info = obj.payload?.info;
    if (!info || typeof info !== 'object') continue;

    const ts = Date.parse(obj.timestamp);
    if (!Number.isFinite(ts)) {
      skipped++;
      continue;
    }

    const tot = info.total_token_usage;
    const last = info.last_token_usage;
    let rawIn = 0;
    let rawCached = 0;
    let rawCacheWrite = 0;
    let rawOut = 0;
    let rawReason = 0;

    if (tot && typeof tot === 'object') {
      const cur = {
        in: count(tot.input_tokens),
        cached: count(tot.cached_input_tokens ?? tot.cache_read_input_tokens),
        cacheWrite: count(tot.cache_write_input_tokens),
        out: count(tot.output_tokens),
        reason: count(tot.reasoning_output_tokens),
      };
      if (
        prevTotal &&
        cur.in >= prevTotal.in &&
        cur.out >= prevTotal.out &&
        cur.cached >= prevTotal.cached
      ) {
        rawIn = cur.in - prevTotal.in;
        rawCached = cur.cached - prevTotal.cached;
        rawCacheWrite = Math.max(0, cur.cacheWrite - prevTotal.cacheWrite);
        rawOut = cur.out - prevTotal.out;
        rawReason = Math.max(0, cur.reason - prevTotal.reason);
      } else if (last && typeof last === 'object') {
        rawIn = count(last.input_tokens);
        rawCached = count(last.cached_input_tokens ?? last.cache_read_input_tokens);
        rawCacheWrite = count(last.cache_write_input_tokens);
        rawOut = count(last.output_tokens);
        rawReason = count(last.reasoning_output_tokens);
      } else {
        rawIn = cur.in;
        rawCached = cur.cached;
        rawCacheWrite = cur.cacheWrite;
        rawOut = cur.out;
        rawReason = cur.reason;
      }
      prevTotal = cur;
    } else if (last && typeof last === 'object') {
      rawIn = count(last.input_tokens);
      rawCached = count(last.cached_input_tokens ?? last.cache_read_input_tokens);
      rawCacheWrite = count(last.cache_write_input_tokens);
      rawOut = count(last.output_tokens);
      rawReason = count(last.reasoning_output_tokens);
    }

    if (rawIn === 0 && rawOut === 0 && rawCached === 0 && rawCacheWrite === 0) continue;
    if (ts < cutoffMs) continue;

    // Codex `input_tokens` includes `cached_input_tokens`.
    const cacheRead = Math.min(rawCached, rawIn);
    const input = Math.max(0, rawIn - cacheRead);
    events.push({
      ts,
      provider: 'codex',
      model: currentModel,
      input,
      output: rawOut,
      cacheRead,
      cacheWrite: rawCacheWrite,
      reasoning: rawReason,
      calls: 1,
    });
  }

  return { events, skipped };
}

async function scanCodex(roots = defaultCodexRoots(), now = Date.now(), fileCache = null) {
  const existingRoots = roots.filter((r) => {
    try { return fs.statSync(r).isDirectory(); } catch { return false; }
  });
  if (existingRoots.length === 0) {
    return { ok: false, reason: 'missing', periods: [] };
  }
  const cutoff = now - MAX_SCAN_AGE_MS;
  const files = collectJsonlFiles(existingRoots, cutoff);
  const activeKeys = new Set();
  const allEvents = [];
  let skipped = 0;

  for (const f of files) {
    activeKeys.add(f.full);
    const stamp = `${f.ino}:${f.size}:${Math.trunc(f.mtimeMs)}`;
    const cached = fileCache?.get(f.full);
    if (cached && cached.stamp === stamp) {
      for (const ev of cached.events) allEvents.push(ev);
      skipped += cached.skipped;
      continue;
    }
    try {
      const res = await parseCodexFile(f.full, cutoff);
      if (fileCache) fileCache.set(f.full, { stamp, events: res.events, skipped: res.skipped });
      for (const ev of res.events) allEvents.push(ev);
      skipped += res.skipped;
    } catch {
      skipped++;
    }
  }
  if (fileCache) {
    for (const k of fileCache.keys()) {
      if (!activeKeys.has(k)) fileCache.delete(k);
    }
  }

  return aggregateEvents(allEvents, now, { skipped });
}

// ─── Antigravity Local SQLite Scanner (~/.gemini/antigravity*/conversations/*.db) ───
function readVarint(buf, state) {
  let result = 0n;
  let shift = 0n;
  while (state.off < buf.length && shift < 64n) {
    const byte = buf[state.off++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return Number(result);
    shift += 7n;
  }
  throw new Error('bad varint');
}

function walkProto(buf, visit) {
  const state = { off: 0 };
  while (state.off < buf.length) {
    const tag = readVarint(buf, state);
    const number = tag >>> 3;
    const wire = tag & 7;
    if (number <= 0) throw new Error('bad field');
    if (wire === 0) {
      visit(number, 0, readVarint(buf, state));
    } else if (wire === 1) {
      if (state.off + 8 > buf.length) throw new Error('oob64');
      state.off += 8;
    } else if (wire === 5) {
      if (state.off + 4 > buf.length) throw new Error('oob32');
      state.off += 4;
    } else if (wire === 2) {
      const len = readVarint(buf, state);
      if (len < 0 || state.off + len > buf.length) throw new Error('oob2');
      const sub = buf.subarray(state.off, state.off + len);
      state.off += len;
      visit(number, 2, sub);
    } else {
      throw new Error('unsupported wire');
    }
  }
}

function decodeProtoTimestamp(buf) {
  let sec = 0;
  let nanos = 0;
  walkProto(buf, (n, w, v) => {
    if (w === 0 && n === 1) sec = v;
    if (w === 0 && n === 2) nanos = v;
  });
  if (sec <= 0 || sec > 253_402_300_799 || nanos > 999_999_999) return null;
  return sec * 1000 + Math.floor(nanos / 1e6);
}

function parseAntigravityTurn(rawBytes) {
  const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
  const turn = {
    input: 0, output: 0, cacheRead: 0, reasoning: 0,
    model: '', label: '', ts: null, stepUUID: '', botID: '', responseID: '',
    hasChat: false,
  };
  try {
    walkProto(buf, (n, w, v) => {
      if (n === 1 && w === 2) {
        turn.hasChat = true;
        walkProto(v, (cn, cw, cv) => {
          if (cn === 4 && cw === 2) {
            walkProto(cv, (un, uw, uv) => {
              if (uw === 0 && un === 2) turn.input = count(uv);
              else if (uw === 0 && un === 5) turn.cacheRead = count(uv);
              else if (uw === 2 && un === 7) turn.botID = cv && uv ? uv.toString('utf8').trim() : '';
              else if (uw === 0 && un === 9) turn.reasoning = count(uv);
              else if (uw === 0 && un === 10) turn.output = count(uv);
              else if (uw === 2 && un === 11) turn.responseID = uv.toString('utf8').trim();
            });
          } else if (cn === 9 && cw === 2) {
            walkProto(cv, (gn, gw, gv) => {
              if (gn === 4 && gw === 2) {
                const ts = decodeProtoTimestamp(gv);
                if (ts) turn.ts = ts;
              }
            });
          } else if (cn === 19 && cw === 2) {
            turn.model = cv.toString('utf8').trim();
          } else if (cn === 21 && cw === 2) {
            turn.label = cv.toString('utf8').trim();
          }
        });
      } else if (n === 4 && w === 2) {
        turn.stepUUID = v.toString('utf8').trim();
      }
    });
  } catch {
    return null;
  }
  return turn.hasChat ? turn : null;
}

function parseAntigravityStepMeta(rawBytes) {
  const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
  let ts = null;
  let stepUUID = '';
  let botID = '';
  try {
    walkProto(buf, (n, w, v) => {
      if (n === 1 && w === 2) ts = decodeProtoTimestamp(v);
      else if (n === 12 && w === 2) stepUUID = v.toString('utf8').trim();
      else if (n === 9 && w === 2) {
        walkProto(v, (bn, bw, bv) => {
          if (bn === 7 && bw === 2) botID = bv.toString('utf8').trim();
        });
      }
    });
  } catch {
    return null;
  }
  return { ts, stepUUID, botID };
}

function defaultAntigravityRoots() {
  const geminiHome = process.env.GEMINI_CLI_HOME || path.join(os.homedir(), '.gemini');
  return [
    path.join(geminiHome, 'antigravity', 'conversations'),
    path.join(geminiHome, 'antigravity-cli', 'conversations'),
    path.join(geminiHome, 'antigravity-acp', 'conversations'),
  ];
}

function openSqliteReadOnly(DatabaseSync, filePath) {
  try {
    return new DatabaseSync(filePath, { readOnly: true });
  } catch (err) {
    // Only retry immutable=1 when no -wal sidecar exists (cleanly closed DB).
    if (fs.existsSync(filePath + '-wal')) throw err;
    const uri = 'file:' + encodeURI(filePath.replace(/\\/g, '/')) + '?immutable=1';
    return new DatabaseSync(uri, { readOnly: true });
  }
}

function inferAntigravityProvider(modelLabel) {
  const lower = String(modelLabel || '').toLowerCase();
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('gpt')) return 'openai';
  return 'antigravity';
}

function parseAntigravityDb(DatabaseSync, filePath, cutoffMs) {
  const db = openSqliteReadOnly(DatabaseSync, filePath);
  const events = [];
  let skipped = 0;
  try {
    const hasGen = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gen_metadata'").get();
    if (!hasGen) return { events, skipped: 0, isHistory: false };

    const cols = db.prepare('PRAGMA table_xinfo(gen_metadata)').all().map((c) => c.name);
    if (!cols.includes('data')) return { events, skipped: 0, isHistory: false };

    // Index step timestamps for turns without embedded chat.#9.#4 timestamps.
    const byBot = new Map();
    const byUuid = new Map();
    const hasSteps = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").get();
    if (hasSteps) {
      const stepCols = db.prepare('PRAGMA table_xinfo(steps)').all().map((c) => c.name);
      if (stepCols.includes('metadata')) {
        const stmt = db.prepare('SELECT metadata FROM steps WHERE metadata IS NOT NULL AND length(metadata) <= ? LIMIT ?');
        for (const row of stmt.iterate(MAX_BLOB_BYTES, MAX_DB_ROWS)) {
          const meta = parseAntigravityStepMeta(row.metadata);
          if (!meta || !meta.ts || !meta.stepUUID) continue;
          if (meta.botID) {
            const k = `${meta.stepUUID}|${meta.botID}`;
            if (!byBot.has(k)) byBot.set(k, meta.ts);
          }
          let arr = byUuid.get(meta.stepUUID);
          if (!arr) {
            arr = [];
            byUuid.set(meta.stepUUID, arr);
          }
          arr.push(meta.ts);
        }
      }
    }

    const seenRespIds = new Set();
    const uuidCursor = new Map();
    const orderCol = cols.includes('idx') ? 'ORDER BY idx' : '';
    const genStmt = db.prepare(`SELECT data FROM gen_metadata WHERE data IS NOT NULL AND length(data) <= ? ${orderCol} LIMIT ?`);

    for (const row of genStmt.iterate(MAX_BLOB_BYTES, MAX_DB_ROWS)) {
      const turn = parseAntigravityTurn(row.data);
      if (!turn) {
        skipped++;
        continue;
      }
      if (turn.input === 0 && turn.output === 0 && turn.cacheRead === 0 && turn.reasoning === 0) continue;
      if (turn.responseID) {
        if (seenRespIds.has(turn.responseID)) continue;
        seenRespIds.add(turn.responseID);
      }

      let ts = turn.ts;
      if (!ts && turn.stepUUID) {
        if (turn.botID && byBot.has(`${turn.stepUUID}|${turn.botID}`)) {
          ts = byBot.get(`${turn.stepUUID}|${turn.botID}`);
        } else if (byUuid.has(turn.stepUUID)) {
          const arr = byUuid.get(turn.stepUUID);
          const pos = uuidCursor.get(turn.stepUUID) || 0;
          ts = arr[Math.min(pos, arr.length - 1)];
          uuidCursor.set(turn.stepUUID, pos + 1);
        }
      }
      if (!ts || ts < cutoffMs) continue;

      const modelName = label(turn.label, '') || label(turn.model, '') || 'Antigravity';
      events.push({
        ts,
        provider: inferAntigravityProvider(modelName),
        model: modelName,
        input: turn.input,
        output: turn.output,
        cacheRead: turn.cacheRead,
        cacheWrite: 0,
        reasoning: turn.reasoning,
        calls: 1,
      });
    }
    return { events, skipped, isHistory: true };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

function scanAntigravity(roots = defaultAntigravityRoots(), now = Date.now(), fileCache = null) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    return { ok: false, reason: 'unsupported', periods: [] };
  }

  const existingRoots = roots.filter((r) => {
    try { return fs.statSync(r).isDirectory(); } catch { return false; }
  });
  if (existingRoots.length === 0) {
    return { ok: false, reason: 'missing', periods: [] };
  }

  const cutoff = now - MAX_SCAN_AGE_MS;
  const dbFiles = [];
  const seenNames = new Set();

  for (const root of existingRoots) {
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.db')) continue;
      if (entry.name.toLowerCase() === 'conversation_summaries.db') continue;
      if (seenNames.has(entry.name)) continue;
      const full = path.join(root, entry.name);
      try {
        const stat = fs.statSync(full);
        const walPath = full + '-wal';
        const walStat = fs.existsSync(walPath) ? fs.statSync(walPath) : null;
        const latestMtime = Math.max(stat.mtimeMs, walStat?.mtimeMs || 0);
        if (latestMtime < cutoff) continue;
        seenNames.add(entry.name);
        dbFiles.push({
          full,
          stamp: `${stat.size}:${Math.trunc(stat.mtimeMs)}:${walStat?.size || 0}:${Math.trunc(walStat?.mtimeMs || 0)}`,
        });
      } catch {
        // Ignore inaccessible DB.
      }
    }
  }

  const activeKeys = new Set();
  const allEvents = [];
  let skipped = 0;
  let partial = false;
  for (const f of dbFiles) {
    activeKeys.add(f.full);
    const cached = fileCache?.get(f.full);
    if (cached && cached.stamp === f.stamp) {
      for (const ev of cached.events) allEvents.push(ev);
      skipped += cached.skipped;
      continue;
    }
    try {
      const res = parseAntigravityDb(DatabaseSync, f.full, cutoff);
      if (fileCache) fileCache.set(f.full, { stamp: f.stamp, events: res.events, skipped: res.skipped });
      for (const ev of res.events) allEvents.push(ev);
      skipped += res.skipped;
    } catch {
      partial = true;
    }
  }
  if (fileCache) {
    for (const k of fileCache.keys()) {
      if (!activeKeys.has(k)) fileCache.delete(k);
    }
  }

  return aggregateEvents(allEvents, now, { skipped, partial });
}

// ─── Worker Dispatch & Stat-Stamp Caching ────────────────────────────────────
function computeStamp(source, roots) {
  const cutoff = Date.now() - MAX_SCAN_AGE_MS;
  const parts = [source, localDay(new Date())];
  if (source === 'codex') {
    const files = collectJsonlFiles(roots, cutoff);
    for (const f of files.sort((a, b) => a.full.localeCompare(b.full))) {
      parts.push(`${f.ino}:${f.size}:${Math.trunc(f.mtimeMs)}`);
    }
  } else {
    for (const root of roots) {
      let entries;
      try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!e.isFile() || !e.name.toLowerCase().endsWith('.db')) continue;
        const full = path.join(root, e.name);
        try {
          const st = fs.statSync(full);
          const wal = fs.existsSync(full + '-wal') ? fs.statSync(full + '-wal') : null;
          if (Math.max(st.mtimeMs, wal?.mtimeMs || 0) < cutoff) continue;
          parts.push(`${e.name}:${st.size}:${Math.trunc(st.mtimeMs)}:${wal?.size || 0}:${Math.trunc(wal?.mtimeMs || 0)}`);
        } catch { /* ignore */ }
      }
    }
  }
  return parts.join('|');
}

if (!isMainThread && workerData?.localSource) {
  const { localSource } = workerData;
  const fileCache = new Map();
  parentPort.on('message', async ({ id, roots }) => {
    try {
      const result = localSource === 'codex'
        ? await scanCodex(roots, Date.now(), fileCache)
        : scanAntigravity(roots, Date.now(), fileCache);
      parentPort.postMessage({ id, result });
    } catch {
      parentPort.postMessage({ id, result: { ok: false, reason: 'read', periods: [] } });
    }
  });
}

function createLocalReader(source, getRoots) {
  const resolveRoots = getRoots || (source === 'codex' ? defaultCodexRoots : defaultAntigravityRoots);
  let previous = null;
  let pending = null;
  let worker = null;
  let nextReqId = 1;
  const inflight = new Map();

  function ensureWorker() {
    if (worker) return worker;
    const w = new Worker(__filename, { workerData: { localSource: source } });
    if (typeof w.unref === 'function') w.unref();
    w.on('message', ({ id, result }) => {
      const resolve = inflight.get(id);
      if (resolve) {
        inflight.delete(id);
        resolve(result);
      }
    });
    const resetAll = () => {
      if (worker === w) worker = null;
      for (const resolve of inflight.values()) resolve({ ok: false, reason: 'read', periods: [] });
      inflight.clear();
    };
    w.on('error', resetAll);
    w.on('exit', resetAll);
    worker = w;
    return w;
  }

  function queryWorker(roots) {
    return new Promise((resolve) => {
      const id = nextReqId++;
      inflight.set(id, resolve);
      ensureWorker().postMessage({ id, roots });
    });
  }

  async function read() {
    const roots = resolveRoots();
    const stamp = computeStamp(source, roots);
    if (previous?.stamp === stamp) return previous.result;
    const result = await queryWorker(roots);
    if (result.ok) previous = { stamp, result };
    return result;
  }

  function getUsage() {
    if (!pending) {
      pending = read().catch(() => ({ ok: false, reason: 'read', periods: [] })).finally(() => { pending = null; });
    }
    return pending;
  }

  getUsage.stop = () => {
    if (worker) {
      try { worker.terminate(); } catch { /* ignore */ }
      worker = null;
    }
    for (const resolve of inflight.values()) resolve({ ok: false, reason: 'read', periods: [] });
    inflight.clear();
  };

  return getUsage;
}

module.exports = {
  scanCodex,
  scanAntigravity,
  createLocalReader,
  parseAntigravityTurn,
  parseAntigravityStepMeta,
  defaultCodexRoots,
  defaultAntigravityRoots,
};

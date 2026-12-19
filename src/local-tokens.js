'use strict';
// Read-only local token usage scanners for Codex (~/.codex/sessions),
// Antigravity (~/.gemini/antigravity*/conversations/*.db), Claude Code
// (~/.claude/projects), Gemini CLI (~/.gemini/tmp/*/chats), and OpenCode
// (~/.local/share/opencode/opencode.db & storage/message).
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

function monthAge(nowDate, d) {
  return (nowDate.getFullYear() - d.getFullYear()) * 12 + (nowDate.getMonth() - d.getMonth());
}

function aggregateEvents(events, now = Date.now(), extra = {}) {
  const nowDate = new Date(now);
  const today = localDay(nowDate);
  const periods = [1, 7, 30, 0].map((days) => ({
    ...emptyStats(),
    days,
    firstAt: null,
    series: Array.from({ length: days === 1 ? 24 : (days === 0 ? 12 : days) }, () => ({ input: 0, output: 0, cacheRead: 0, calls: 0 })),
    models: new Map(),
  }));

  let latest = null;
  for (const ev of events) {
    if (!ev || !Number.isFinite(ev.ts) || ev.ts > now + 5000) continue;
    const time = new Date(ev.ts);
    const age = today - localDay(time);
    if (age < 0) continue;
    const mAge = monthAge(nowDate, time);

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
      if (period.days > 0 && age >= period.days) continue;
      if (period.firstAt === null || ev.ts < period.firstAt) period.firstAt = ev.ts;
      addEvent(period, ev);
      const bucketIdx = period.days === 1
        ? time.getHours()
        : (period.days === 0 ? (mAge >= 0 && mAge < 12 ? 11 - mAge : -1) : period.days - 1 - age);
      const bucket = bucketIdx >= 0 ? period.series[bucketIdx] : null;
      if (bucket) {
        bucket.input += ev.input;
        bucket.output += ev.output;
        bucket.cacheRead += ev.cacheRead;
        bucket.calls += ev.calls;
      }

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
          const key = stat.ino > 0 ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : `${path.resolve(full).toLowerCase()}:${stat.size}:${stat.mtimeMs}`;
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
  const cutoff = 0;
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

  const cutoff = 0;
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

// ─── Shared Helpers for Additional CLI Scanners ──────────────────────────────
function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return null;
}

function collectFilesByExt(roots, exts, cutoffMs, maxDepth = 5, pathFilter = null) {
  const files = [];
  const seen = new Set();

  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (!exts.some((ext) => lower.endsWith(ext))) continue;
        if (pathFilter && !pathFilter(full, lower)) continue;
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs < cutoffMs || stat.size === 0 || stat.size > MAX_BLOB_BYTES) continue;
          const key = stat.ino > 0 ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : `${path.resolve(full).toLowerCase()}:${stat.size}:${stat.mtimeMs}`;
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

function dedupeWeight(ev) {
  return ev.input + ev.output + ev.cacheRead + ev.cacheWrite + ev.reasoning;
}

// ─── Claude Code Local Scanner (~/.claude/projects/**/*.jsonl) ───────────────
function defaultClaudeRoots() {
  const roots = [];
  if (process.env.CLAUDE_CONFIG_DIR) {
    for (const part of String(process.env.CLAUDE_CONFIG_DIR).split(path.delimiter)) {
      const trimmed = part.trim();
      if (trimmed) roots.push(path.join(trimmed, 'projects'));
    }
  }
  if (!roots.length) {
    const home = os.homedir();
    roots.push(path.join(home, '.claude', 'projects'));
    roots.push(path.join(home, '.config', 'claude', 'projects'));
  }
  return roots;
}

async function parseClaudeFile(filePath, cutoffMs) {
  const byKey = new Map();
  const anonymous = [];
  let skipped = 0;

  const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of lines) {
    if (!line || line[0] !== '{' || !line.includes('"usage"')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { skipped++; continue; }
    const msg = obj.message && typeof obj.message === 'object' ? obj.message : null;
    const usage = msg?.usage || obj.usage;
    if (!usage || typeof usage !== 'object') continue;
    if (obj.type && obj.type !== 'assistant' && msg?.role !== 'assistant') continue;

    const rawModel = msg?.model || obj.model || '';
    if (typeof rawModel === 'string' && rawModel.includes('<synthetic>')) continue;

    const ts = parseTimestampMs(obj.timestamp || msg?.timestamp || obj.createdAt);
    if (!ts || ts < cutoffMs) continue;

    const input = count(usage.input_tokens);
    const output = count(usage.output_tokens);
    const cacheRead = count(usage.cache_read_input_tokens);
    let cacheWrite = count(usage.cache_creation_input_tokens);
    if (cacheWrite === 0 && usage.cache_creation && typeof usage.cache_creation === 'object') {
      cacheWrite = count(usage.cache_creation.ephemeral_5m_input_tokens) + count(usage.cache_creation.ephemeral_1h_input_tokens);
    }
    if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) continue;

    const ev = {
      ts,
      provider: 'claude',
      model: label(rawModel, 'Claude'),
      input,
      output,
      cacheRead,
      cacheWrite,
      reasoning: 0,
      calls: 1,
    };

    const msgId = typeof msg?.id === 'string' && msg.id ? msg.id : '';
    const reqId = typeof obj.requestId === 'string' && obj.requestId ? obj.requestId : '';
    const dedupKey = msgId && reqId ? `${msgId}:${reqId}` : (reqId || msgId || (typeof obj.uuid === 'string' ? obj.uuid : ''));
    if (dedupKey) {
      ev.dedupKey = dedupKey;
      const prev = byKey.get(dedupKey);
      if (!prev || dedupeWeight(ev) > dedupeWeight(prev) || (dedupeWeight(ev) === dedupeWeight(prev) && ev.ts > prev.ts)) {
        byKey.set(dedupKey, ev);
      }
    } else {
      anonymous.push(ev);
    }
  }

  return { events: [...byKey.values(), ...anonymous], skipped };
}

async function scanClaude(roots = defaultClaudeRoots(), now = Date.now(), fileCache = null) {
  const existingRoots = roots.filter((r) => r && fs.existsSync(r));
  if (!existingRoots.length) {
    return { ok: false, reason: 'missing', readAt: now, periods: [] };
  }

  const cutoff = 0;
  const files = collectJsonlFiles(existingRoots, cutoff, 5);
  const activeKeys = new Set();
  const deduped = new Map();
  const anonymous = [];
  let skipped = 0;
  let partial = false;

  for (const f of files) {
    activeKeys.add(f.full);
    const stamp = `${f.size}:${Math.trunc(f.mtimeMs)}`;
    let res = fileCache?.get(f.full);
    if (!res || res.stamp !== stamp) {
      try {
        const parsed = await parseClaudeFile(f.full, cutoff);
        res = { stamp, events: parsed.events, skipped: parsed.skipped };
        if (fileCache) fileCache.set(f.full, res);
      } catch {
        partial = true;
        continue;
      }
    }
    skipped += res.skipped;
    for (const ev of res.events) {
      if (ev.dedupKey) {
        const prev = deduped.get(ev.dedupKey);
        if (!prev || dedupeWeight(ev) > dedupeWeight(prev) || (dedupeWeight(ev) === dedupeWeight(prev) && ev.ts > prev.ts)) {
          deduped.set(ev.dedupKey, ev);
        }
      } else {
        anonymous.push(ev);
      }
    }
  }

  if (fileCache) {
    for (const k of fileCache.keys()) {
      if (!activeKeys.has(k)) fileCache.delete(k);
    }
  }

  return aggregateEvents([...deduped.values(), ...anonymous], now, { skipped, partial });
}

// ─── Gemini CLI Local Scanner (~/.gemini/tmp/*/chats/*.json*) ────────────────
function defaultGeminiCliRoots() {
  const base = process.env.GEMINI_CLI_HOME || path.join(os.homedir(), '.gemini');
  return [path.join(base, 'tmp')];
}

function extractGeminiCliEvent(item, fallbackTs, fallbackModel, cutoffMs) {
  if (!item || typeof item !== 'object') return null;
  const tokens = item.tokens && typeof item.tokens === 'object' ? item.tokens : null;
  if (!tokens) return null;
  if (item.type && item.type !== 'gemini' && item.type !== 'assistant' && item.type !== 'model') return null;

  const ts = parseTimestampMs(item.timestamp || fallbackTs);
  if (!ts || ts < cutoffMs) return null;

  const rawInput = count(tokens.input);
  const cacheRead = count(tokens.cached);
  const input = Math.max(0, rawInput - cacheRead);
  const output = count(tokens.output);
  const reasoning = count(tokens.thoughts);
  if (input === 0 && output === 0 && cacheRead === 0 && reasoning === 0) return null;

  return {
    ts,
    provider: 'gemini',
    model: label(item.model || fallbackModel, 'Gemini CLI'),
    input,
    output,
    cacheRead,
    cacheWrite: 0,
    reasoning,
    calls: 1,
    dedupKey: typeof item.id === 'string' && item.id ? item.id : '',
  };
}

function parseGeminiCliFile(filePath, cutoffMs) {
  const text = fs.readFileSync(filePath, 'utf8').trim();
  if (!text) return { events: [], skipped: 0 };

  const byKey = new Map();
  const anonymous = [];
  let skipped = 0;

  const pushEv = (ev) => {
    if (!ev) return;
    if (ev.dedupKey) {
      const prev = byKey.get(ev.dedupKey);
      if (!prev || dedupeWeight(ev) > dedupeWeight(prev)) byKey.set(ev.dedupKey, ev);
    } else {
      anonymous.push(ev);
    }
  };

  if (filePath.toLowerCase().endsWith('.jsonl')) {
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed[0] !== '{') continue;
      try {
        const obj = JSON.parse(trimmed);
        pushEv(extractGeminiCliEvent(obj, null, null, cutoffMs));
      } catch {
        skipped++;
      }
    }
  } else {
    let doc;
    try { doc = JSON.parse(text); } catch { return { events: [], skipped: 1 }; }
    const fallbackTs = doc?.lastUpdated || doc?.startTime || null;
    const fallbackModel = doc?.model || null;
    const list = Array.isArray(doc?.messages) ? doc.messages : (Array.isArray(doc) ? doc : [doc]);
    for (const item of list) {
      pushEv(extractGeminiCliEvent(item, fallbackTs, fallbackModel, cutoffMs));
    }
  }

  return { events: [...byKey.values(), ...anonymous], skipped };
}

function scanGeminiCli(roots = defaultGeminiCliRoots(), now = Date.now(), fileCache = null) {
  const existingRoots = roots.filter((r) => r && fs.existsSync(r));
  if (!existingRoots.length) {
    return { ok: false, reason: 'missing', readAt: now, periods: [] };
  }

  const cutoff = 0;
  const files = collectFilesByExt(
    existingRoots,
    ['.json', '.jsonl'],
    cutoff,
    4,
    (full) => /(?:^|[\\/])chats[\\/]/i.test(full)
  );
  const activeKeys = new Set();
  const allEvents = [];
  let skipped = 0;
  let partial = false;

  for (const f of files) {
    activeKeys.add(f.full);
    const stamp = `${f.size}:${Math.trunc(f.mtimeMs)}`;
    const cached = fileCache?.get(f.full);
    if (cached && cached.stamp === stamp) {
      for (const ev of cached.events) allEvents.push(ev);
      skipped += cached.skipped;
      continue;
    }
    try {
      const res = parseGeminiCliFile(f.full, cutoff);
      if (fileCache) fileCache.set(f.full, { stamp, events: res.events, skipped: res.skipped });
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

// ─── OpenCode Local Scanner (opencode.db + legacy storage/message/*.json) ───
function defaultOpenCodeRoots() {
  const home = os.homedir();
  const candidates = [
    process.env.OPENCODE_DATA_DIR || null,
    process.env.XDG_DATA_HOME ? path.join(process.env.XDG_DATA_HOME, 'opencode') : null,
    path.join(home, '.local', 'share', 'opencode'),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'opencode') : null,
    process.env.APPDATA ? path.join(process.env.APPDATA, 'opencode') : null,
  ].filter(Boolean);
  return [...new Set(candidates)];
}

function extractOpenCodeEvent(data, fallbackTs, fallbackId, cutoffMs) {
  if (!data || typeof data !== 'object') return null;
  if (data.role && data.role !== 'assistant') return null;
  const tokens = data.tokens && typeof data.tokens === 'object' ? data.tokens : null;
  if (!tokens) return null;

  const ts = parseTimestampMs(data.time?.completed || data.time?.created || data.timestamp || fallbackTs);
  if (!ts || ts < cutoffMs) return null;

  const input = count(tokens.input);
  const output = count(tokens.output);
  const reasoning = count(tokens.reasoning);
  const cacheRead = count(tokens.cache?.read);
  const cacheWrite = count(tokens.cache?.write);
  if (input === 0 && output === 0 && reasoning === 0 && cacheRead === 0 && cacheWrite === 0) return null;

  return {
    ts,
    provider: label(data.providerID || data.provider, 'opencode'),
    model: label(data.modelID || data.model, 'OpenCode'),
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    calls: 1,
    dedupKey: typeof (data.id || fallbackId) === 'string' ? (data.id || fallbackId) : '',
  };
}

function parseOpenCodeDb(DatabaseSync, dbPath, cutoffMs) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    const tableName = tables.includes('message') ? 'message' : (tables.includes('session_message') ? 'session_message' : null);
    if (!tableName) return { events: [], skipped: 0 };

    const cols = new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map((c) => c.name));
    if (!cols.has('data')) return { events: [], skipped: 0 };
    const idCol = cols.has('id') ? 'id' : 'NULL AS id';
    const rawTimeCol = cols.has('time_created') ? 'time_created' : (cols.has('created_at') ? 'created_at' : null);
    const timeCol = rawTimeCol || 'NULL AS time_created';
    const orderSql = rawTimeCol ? ` ORDER BY ${rawTimeCol} DESC` : '';
    const rows = db.prepare(`SELECT ${idCol}, ${timeCol}, data FROM ${tableName}${orderSql} LIMIT ?`).all(MAX_DB_ROWS * 5);

    const events = [];
    let skipped = 0;
    for (const row of rows) {
      if (typeof row.data !== 'string' || !row.data.includes('"tokens"')) continue;
      let parsed;
      try { parsed = JSON.parse(row.data); } catch { skipped++; continue; }
      const ev = extractOpenCodeEvent(parsed, row.time_created, row.id, cutoffMs);
      if (ev) events.push(ev);
    }
    return { events, skipped };
  } finally {
    db.close();
  }
}

function scanOpenCode(roots = defaultOpenCodeRoots(), now = Date.now(), fileCache = null) {
  const existingRoots = roots.filter((r) => r && fs.existsSync(r));
  if (!existingRoots.length) {
    return { ok: false, reason: 'missing', readAt: now, periods: [] };
  }

  let DatabaseSync = null;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch { DatabaseSync = null; }

  const cutoff = 0;
  const activeKeys = new Set();
  const deduped = new Map();
  const anonymous = [];
  let skipped = 0;
  let partial = false;
  let foundAnySource = false;

  const addEv = (ev) => {
    if (ev.dedupKey) {
      const prev = deduped.get(ev.dedupKey);
      if (!prev || dedupeWeight(ev) > dedupeWeight(prev)) deduped.set(ev.dedupKey, ev);
    } else {
      anonymous.push(ev);
    }
  };

  for (const root of existingRoots) {
    const dbPath = path.join(root, 'opencode.db');
    if (DatabaseSync && fs.existsSync(dbPath)) {
      foundAnySource = true;
      try {
        const stat = fs.statSync(dbPath);
        const walPath = dbPath + '-wal';
        const walStat = fs.existsSync(walPath) ? fs.statSync(walPath) : null;
        const stamp = `${stat.size}:${Math.trunc(stat.mtimeMs)}:${walStat?.size || 0}:${Math.trunc(walStat?.mtimeMs || 0)}`;
        activeKeys.add(dbPath);
        const cached = fileCache?.get(dbPath);
        if (cached && cached.stamp === stamp) {
          for (const ev of cached.events) addEv(ev);
          skipped += cached.skipped;
        } else {
          const res = parseOpenCodeDb(DatabaseSync, dbPath, cutoff);
          if (fileCache) fileCache.set(dbPath, { stamp, events: res.events, skipped: res.skipped });
          for (const ev of res.events) addEv(ev);
          skipped += res.skipped;
        }
      } catch {
        partial = true;
      }
    }

    const msgDir = path.join(root, 'storage', 'message');
    if (fs.existsSync(msgDir)) {
      const jsonFiles = collectFilesByExt([msgDir], ['.json'], cutoff, 4);
      if (jsonFiles.length) foundAnySource = true;
      for (const f of jsonFiles) {
        activeKeys.add(f.full);
        const stamp = `${f.size}:${Math.trunc(f.mtimeMs)}`;
        const cached = fileCache?.get(f.full);
        if (cached && cached.stamp === stamp) {
          for (const ev of cached.events) addEv(ev);
          skipped += cached.skipped;
          continue;
        }
        try {
          const parsed = JSON.parse(fs.readFileSync(f.full, 'utf8'));
          const ev = extractOpenCodeEvent(parsed, f.mtimeMs, path.basename(f.full, '.json'), cutoff);
          const list = ev ? [ev] : [];
          if (fileCache) fileCache.set(f.full, { stamp, events: list, skipped: 0 });
          for (const item of list) addEv(item);
        } catch {
          skipped++;
        }
      }
    }
  }

  if (fileCache) {
    for (const k of fileCache.keys()) {
      if (!activeKeys.has(k)) fileCache.delete(k);
    }
  }

  if (!foundAnySource) {
    return { ok: false, reason: 'missing', readAt: now, periods: [] };
  }

  return aggregateEvents([...deduped.values(), ...anonymous], now, { skipped, partial });
}

// ─── Fast Source Presence Detection (No Full Parsing) ────────────────────────
function defaultRootsFor(source) {
  if (source === 'codex') return defaultCodexRoots();
  if (source === 'antigravity') return defaultAntigravityRoots();
  if (source === 'claude') return defaultClaudeRoots();
  if (source === 'gemini') return defaultGeminiCliRoots();
  if (source === 'opencode') return defaultOpenCodeRoots();
  return [];
}

function hasAnyMatchingFile(roots, exts, cutoffMs, maxDepth = 5, pathFilter = null) {
  let found = false;
  function walk(dir, depth) {
    if (found || depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (found) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (!exts.some((ext) => lower.endsWith(ext))) continue;
        if (pathFilter && !pathFilter(full, lower)) continue;
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs >= cutoffMs && stat.size > 0 && stat.size <= MAX_BLOB_BYTES) {
            found = true;
            return;
          }
        } catch { /* ignore */ }
      }
    }
  }
  for (const root of roots) {
    if (root && !found) walk(root, 0);
  }
  return found;
}

function hasAnySourceData(source, roots = defaultRootsFor(source), now = Date.now()) {
  const existing = roots.filter((r) => r && fs.existsSync(r));
  if (!existing.length) return false;
  const cutoff = now - MAX_SCAN_AGE_MS;
  if (source === 'opencode') {
    for (const r of existing) {
      const dbPath = path.join(r, 'opencode.db');
      try {
        if (fs.existsSync(dbPath)) {
          const st = fs.statSync(dbPath);
          const wal = fs.existsSync(dbPath + '-wal') ? fs.statSync(dbPath + '-wal') : null;
          if (Math.max(st.mtimeMs, wal?.mtimeMs || 0) >= cutoff) return true;
        }
      } catch { /* ignore */ }
      const msgDir = path.join(r, 'storage', 'message');
      if (fs.existsSync(msgDir) && hasAnyMatchingFile([msgDir], ['.json'], cutoff, 4)) return true;
    }
    return false;
  }
  if (source === 'claude' || source === 'codex') {
    return hasAnyMatchingFile(existing, ['.jsonl'], cutoff, 5);
  }
  if (source === 'gemini') {
    return hasAnyMatchingFile(existing, ['.json', '.jsonl'], cutoff, 4, (full) => /(?:^|[\\/])chats[\\/]/i.test(full));
  }
  if (source === 'antigravity') {
    for (const r of existing) {
      try {
        for (const n of fs.readdirSync(r)) {
          const lower = n.toLowerCase();
          if (!lower.endsWith('.db') || lower === 'conversation_summaries.db') continue;
          const full = path.join(r, n);
          const st = fs.statSync(full);
          const wal = fs.existsSync(full + '-wal') ? fs.statSync(full + '-wal') : null;
          if (Math.max(st.mtimeMs, wal?.mtimeMs || 0) >= cutoff) return true;
        }
      } catch { /* ignore */ }
    }
    return false;
  }
  return false;
}

function detectLocalSources(customRoots = {}) {
  return {
    codex: hasAnySourceData('codex', customRoots.codex),
    antigravity: hasAnySourceData('antigravity', customRoots.antigravity),
    claude: hasAnySourceData('claude', customRoots.claude),
    gemini: hasAnySourceData('gemini', customRoots.gemini),
    opencode: hasAnySourceData('opencode', customRoots.opencode),
  };
}

// ─── Worker Dispatch & Stat-Stamp Caching ────────────────────────────────────
function computeStamp(source, roots) {
  const cutoff = 0;
  const parts = [source, localDay(new Date())];
  if (source === 'codex' || source === 'claude') {
    const files = collectJsonlFiles(roots, cutoff, 5);
    for (const f of files.sort((a, b) => a.full.localeCompare(b.full))) {
      parts.push(`${f.ino}:${f.size}:${Math.trunc(f.mtimeMs)}`);
    }
  } else if (source === 'gemini') {
    const files = collectFilesByExt(roots, ['.json', '.jsonl'], cutoff, 4, (full) => /(?:^|[\\/])chats[\\/]/i.test(full));
    for (const f of files.sort((a, b) => a.full.localeCompare(b.full))) {
      parts.push(`${f.ino}:${f.size}:${Math.trunc(f.mtimeMs)}`);
    }
  } else if (source === 'opencode') {
    for (const root of roots) {
      const dbPath = path.join(root, 'opencode.db');
      try {
        if (fs.existsSync(dbPath)) {
          const st = fs.statSync(dbPath);
          const wal = fs.existsSync(dbPath + '-wal') ? fs.statSync(dbPath + '-wal') : null;
          parts.push(`db:${st.size}:${Math.trunc(st.mtimeMs)}:${wal?.size || 0}:${Math.trunc(wal?.mtimeMs || 0)}`);
        }
      } catch { /* ignore */ }
      const msgDir = path.join(root, 'storage', 'message');
      if (fs.existsSync(msgDir)) {
        for (const f of collectFilesByExt([msgDir], ['.json'], cutoff, 4).sort((a, b) => a.full.localeCompare(b.full))) {
          parts.push(`${f.ino}:${f.size}:${Math.trunc(f.mtimeMs)}`);
        }
      }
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

async function runScan(source, roots, now, fileCache) {
  if (source === 'codex') return scanCodex(roots, now, fileCache);
  if (source === 'antigravity') return scanAntigravity(roots, now, fileCache);
  if (source === 'claude') return scanClaude(roots, now, fileCache);
  if (source === 'gemini') return scanGeminiCli(roots, now, fileCache);
  if (source === 'opencode') return scanOpenCode(roots, now, fileCache);
  return { ok: false, reason: 'missing', readAt: now, periods: [] };
}

if (!isMainThread && workerData?.localSource) {
  const { localSource } = workerData;
  const fileCache = new Map();
  parentPort.on('message', async ({ id, roots }) => {
    try {
      const result = await runScan(localSource, roots, Date.now(), fileCache);
      parentPort.postMessage({ id, result });
    } catch {
      parentPort.postMessage({ id, result: { ok: false, reason: 'read', periods: [] } });
    }
  });
}

function createLocalReader(source, getRoots) {
  const resolveRoots = getRoots || (() => defaultRootsFor(source));
  let previous = null;
  let pending = null;
  let worker = null;
  let nextReqId = 1;
  const inflight = new Map();

  function resolveWorkerScript() {
    const unpacked = __filename.replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
    return unpacked !== __filename && fs.existsSync(unpacked) ? unpacked : __filename;
  }

  function ensureWorker() {
    if (worker) return worker;
    const w = new Worker(resolveWorkerScript(), { workerData: { localSource: source } });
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
  scanClaude,
  scanGeminiCli,
  scanOpenCode,
  detectLocalSources,
  createLocalReader,
  parseAntigravityTurn,
  parseAntigravityStepMeta,
  defaultCodexRoots,
  defaultAntigravityRoots,
  defaultClaudeRoots,
  defaultGeminiCliRoots,
  defaultOpenCodeRoots,
};

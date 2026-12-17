'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const {
  scanCodex,
  scanAntigravity,
  scanClaude,
  scanGeminiCli,
  scanOpenCode,
  detectLocalSources,
  createLocalReader,
} = require('../src/local-tokens');

function encodeVarint(val) {
  const bytes = [];
  let v = BigInt(val);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function pbVarint(field, val) {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(val)]);
}

function pbBytes(field, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(b.length), b]);
}

describe('Local Codex & Antigravity token scanners', () => {
  it('scans Codex JSONL sessions with monotonic total deltas, uncached input separation, and privacy filtering', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-codex-scan-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const dayDir = path.join(dir, '2026', '12', '17');
    fs.mkdirSync(dayDir, { recursive: true });

    const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
    const t1 = new Date(2026, 11, 17, 10, 0, 0).toISOString();
    const t2 = new Date(2026, 11, 17, 10, 5, 0).toISOString();
    const t3 = new Date(2026, 11, 17, 10, 10, 0).toISOString();

    const lines = [
      JSON.stringify({ timestamp: t1, type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }),
      // First event: 1000 input (800 cached -> 200 new input), 50 output, 20 reasoning
      JSON.stringify({
        timestamp: t1,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50, reasoning_output_tokens: 20 },
            last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50, reasoning_output_tokens: 20 },
          },
        },
      }),
      // Duplicate cumulative emit (must be ignored!)
      JSON.stringify({
        timestamp: t2,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50, reasoning_output_tokens: 20 },
          },
        },
      }),
      // Next turn: +500 input (+400 cached -> +100 new input), +70 output, +30 reasoning
      JSON.stringify({
        timestamp: t3,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 1500, cached_input_tokens: 1200, output_tokens: 120, reasoning_output_tokens: 50 },
          },
        },
      }),
    ];
    fs.writeFileSync(path.join(dayDir, 'rollout-1.jsonl'), lines.join('\n') + '\n', 'utf8');

    const res = await scanCodex([dir], now);
    assert.equal(res.ok, true);
    const today = res.periods[0];
    assert.equal(today.calls, 2);
    assert.equal(today.input, 300);
    assert.equal(today.cacheRead, 1200);
    assert.equal(today.output, 120);
    assert.equal(today.reasoning, 50);
    assert.equal(today.models.length, 1);
    assert.equal(today.models[0].model, 'gpt-6.2-sol');
    assert.equal(today.models[0].provider, 'codex');
  });

  it('scans Antigravity SQLite gen_metadata with steps.metadata timestamp recovery and deduplication', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-agy-scan-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const dbPath = path.join(dir, 'conv-test.db');

    const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
    const sec1 = Math.floor(new Date(2026, 11, 17, 11, 0, 0).getTime() / 1000);
    const sec2 = Math.floor(new Date(2026, 11, 17, 12, 0, 0).getTime() / 1000);

    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE gen_metadata (idx INTEGER, data BLOB)');
    db.exec('CREATE TABLE steps (idx INTEGER, metadata BLOB)');

    const stepMeta1 = Buffer.concat([
      pbBytes(1, pbVarint(1, sec1)),
      pbBytes(9, pbBytes(7, 'bot-1')),
      pbBytes(12, 'uuid-1'),
    ]);
    db.prepare('INSERT INTO steps VALUES (?, ?)').run(0, stepMeta1);

    const makeGen = ({ input, cache, output, reason, model, labelText, tsSec, uuid, bot, respId }) => {
      const usage = Buffer.concat([
        pbVarint(1, 1535), // model enum ID - must NOT be counted as tokens
        pbVarint(2, input),
        pbVarint(5, cache),
        ...(bot ? [pbBytes(7, bot)] : []),
        pbVarint(9, reason),
        pbVarint(10, output),
        ...(respId ? [pbBytes(11, respId)] : []),
      ]);
      const chatParts = [pbBytes(4, usage)];
      if (tsSec) chatParts.push(pbBytes(9, pbBytes(4, pbVarint(1, tsSec))));
      if (model) chatParts.push(pbBytes(19, model));
      if (labelText) chatParts.push(pbBytes(21, labelText));
      return Buffer.concat([pbBytes(1, Buffer.concat(chatParts)), ...(uuid ? [pbBytes(4, uuid)] : [])]);
    };

    const g1 = makeGen({ input: 2000, cache: 10000, output: 150, reason: 80, model: 'gemini-4-neon', labelText: 'Gemini 4 Neon (High)', uuid: 'uuid-1', bot: 'bot-1', respId: 'resp-a' });
    const g1Dup = makeGen({ input: 2000, cache: 10000, output: 150, reason: 80, model: 'gemini-4-neon', labelText: 'Gemini 4 Neon (High)', uuid: 'uuid-1', bot: 'bot-1', respId: 'resp-a' });
    const g2 = makeGen({ input: 1000, cache: 5000, output: 250, reason: 40, model: 'claude-opus-5-5', labelText: 'Claude Opus 5.5 (High)', tsSec: sec2, respId: 'resp-b' });

    const ins = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
    ins.run(0, g1);
    ins.run(1, g1Dup);
    ins.run(2, g2);
    db.close();

    const res = scanAntigravity([dir], now);
    assert.equal(res.ok, true);
    const today = res.periods[0];
    assert.equal(today.calls, 2);
    assert.equal(today.input, 3000);
    assert.equal(today.cacheRead, 15000);
    assert.equal(today.output, 400);
    assert.equal(today.reasoning, 120);
    assert.deepEqual(today.models.map((m) => [m.provider, m.model]), [
      ['antigravity', 'Gemini 4 Neon (High)'],
      ['claude', 'Claude Opus 5.5 (High)'],
    ]);
  });

  it('caches worker scans by file stat stamp and refreshes on new data', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-codex-worker-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 's1.jsonl');
    const row = JSON.stringify({
      timestamp: new Date().toISOString(),
      type: 'event_msg',
      payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } } },
    });
    fs.writeFileSync(file, row + '\n');
    const get = createLocalReader('codex', () => [dir]);
    t.after(() => get.stop());
    const first = await get();
    assert.equal(first.ok, true);
    assert.equal(first.periods[0].input, 60);
    assert.equal(await get(), first);
    get.stop();
  });

  it('scans Claude Code JSONL with streaming chunk dedup, cache creation, and synthetic filtering', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-claude-scan-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const proj = path.join(dir, '-Users-dev-app');
    fs.mkdirSync(proj, { recursive: true });

    const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
    const t1 = new Date(2026, 11, 17, 11, 0, 0).toISOString();
    const t2 = new Date(2026, 11, 17, 11, 1, 0).toISOString();

    const rows = [
      // Preliminary streaming chunk (output_tokens=5)
      JSON.stringify({
        type: 'assistant',
        timestamp: t1,
        requestId: 'req_1',
        message: { id: 'msg_1', model: 'claude-sonnet-5-5', usage: { input_tokens: 1200, output_tokens: 5, cache_creation_input_tokens: 3000, cache_read_input_tokens: 8000 } },
      }),
      // Final chunk for same message.id + requestId (output_tokens=420 -> must win!)
      JSON.stringify({
        type: 'assistant',
        timestamp: t2,
        requestId: 'req_1',
        message: { id: 'msg_1', model: 'claude-sonnet-5-5', usage: { input_tokens: 1200, output_tokens: 420, cache_creation_input_tokens: 3000, cache_read_input_tokens: 8000 } },
      }),
      // Synthetic error placeholder (must be skipped)
      JSON.stringify({
        type: 'assistant',
        timestamp: t2,
        requestId: 'req_syn',
        message: { id: 'msg_syn', model: '<synthetic>', usage: { input_tokens: 100, output_tokens: 10 } },
      }),
    ];
    fs.writeFileSync(path.join(proj, 'session-1.jsonl'), rows.join('\n') + '\n', 'utf8');
    // Duplicate turn appearing in subagent transcript (cross-file dedup must prevent double count!)
    fs.writeFileSync(path.join(proj, 'subagent-1.jsonl'), rows[1] + '\n', 'utf8');

    const res = await scanClaude([dir], now);
    assert.equal(res.ok, true);
    const today = res.periods[0];
    assert.equal(today.calls, 1);
    assert.equal(today.input, 1200);
    assert.equal(today.output, 420);
    assert.equal(today.cacheWrite, 3000);
    assert.equal(today.cacheRead, 8000);
    assert.equal(today.models[0].provider, 'claude');
    assert.equal(today.models[0].model, 'claude-sonnet-5-5');
  });

  it('scans Gemini CLI chats JSON and JSONL with uncached input subtraction and thoughts separation', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-gemini-cli-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const chatsDir = path.join(dir, 'projhash123', 'chats');
    fs.mkdirSync(chatsDir, { recursive: true });

    const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
    const t1 = new Date(2026, 11, 17, 10, 30, 0).toISOString();
    const t2 = new Date(2026, 11, 17, 12, 30, 0).toISOString();

    const sessionJson = {
      sessionId: 'sess-1',
      startTime: t1,
      messages: [
        { type: 'user', timestamp: t1, content: 'hello' },
        {
          id: 'm1',
          type: 'gemini',
          timestamp: t1,
          model: 'gemini-3.8-flash',
          tokens: { input: 5000, cached: 4000, output: 300, thoughts: 150 },
        },
      ],
    };
    fs.writeFileSync(path.join(chatsDir, 'session-1.json'), JSON.stringify(sessionJson), 'utf8');

    const jsonlRow = JSON.stringify({
      id: 'm2',
      type: 'gemini',
      timestamp: t2,
      model: 'gemini-4-neon',
      tokens: { input: 2000, cached: 500, output: 400, thoughts: 200 },
    });
    fs.writeFileSync(path.join(chatsDir, 'session-2.jsonl'), jsonlRow + '\n', 'utf8');
    // Unrelated file outside chats/ must be ignored
    fs.writeFileSync(path.join(dir, 'projhash123', 'other.json'), JSON.stringify(sessionJson), 'utf8');

    const res = scanGeminiCli([dir], now);
    assert.equal(res.ok, true);
    const today = res.periods[0];
    assert.equal(today.calls, 2);
    // (5000 - 4000) + (2000 - 500) = 2500 uncached input
    assert.equal(today.input, 2500);
    assert.equal(today.cacheRead, 4500);
    assert.equal(today.output, 700);
    assert.equal(today.reasoning, 350);
    assert.equal(today.models.length, 2);
  });

  it('scans OpenCode SQLite opencode.db and legacy storage/message JSON with deduplication', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-opencode-scan-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
    const t1 = new Date(2026, 11, 17, 13, 0, 0).getTime();
    const t2 = new Date(2026, 11, 17, 13, 15, 0).getTime();

    const dbPath = path.join(dir, 'opencode.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE message (id TEXT PRIMARY KEY, time_created INTEGER, data TEXT)');
    const m1Data = {
      id: 'oc-msg-1',
      role: 'assistant',
      providerID: 'anthropic',
      modelID: 'claude-sonnet-5-5',
      time: { created: t1, completed: t1 + 1000 },
      tokens: { input: 800, output: 200, reasoning: 50, cache: { read: 2400, write: 300 } },
    };
    db.prepare('INSERT INTO message VALUES (?, ?, ?)').run('oc-msg-1', t1, JSON.stringify(m1Data));
    db.close();

    // Legacy folder has same oc-msg-1 (must dedup!) plus a distinct oc-msg-2
    const legacyDir = path.join(dir, 'storage', 'message', 'ses_1');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'oc-msg-1.json'), JSON.stringify(m1Data), 'utf8');
    fs.writeFileSync(path.join(legacyDir, 'oc-msg-2.json'), JSON.stringify({
      id: 'oc-msg-2',
      role: 'assistant',
      providerID: 'openai',
      modelID: 'gpt-6.2-sol',
      time: { created: t2 },
      tokens: { input: 600, output: 150, reasoning: 40, cache: { read: 1000, write: 0 } },
    }), 'utf8');

    const res = scanOpenCode([dir], now);
    assert.equal(res.ok, true);
    const today = res.periods[0];
    assert.equal(today.calls, 2);
    assert.equal(today.input, 1400);
    assert.equal(today.output, 350);
    assert.equal(today.reasoning, 90);
    assert.equal(today.cacheRead, 3400);
    assert.equal(today.cacheWrite, 300);
    assert.equal(today.models.length, 2);
  });

  it('detects only local CLI sources that have recent log files present on disk', (t) => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'island-detect-empty-'));
    const hasClaude = fs.mkdtempSync(path.join(os.tmpdir(), 'island-detect-claude-'));
    const staleGemini = fs.mkdtempSync(path.join(os.tmpdir(), 'island-detect-stale-'));
    t.after(() => {
      fs.rmSync(empty, { recursive: true, force: true });
      fs.rmSync(hasClaude, { recursive: true, force: true });
      fs.rmSync(staleGemini, { recursive: true, force: true });
    });
    fs.writeFileSync(path.join(hasClaude, 'a.jsonl'), '{}\n');
    const oldChats = path.join(staleGemini, 'proj', 'chats');
    fs.mkdirSync(oldChats, { recursive: true });
    const oldFile = path.join(oldChats, 'session-old.json');
    fs.writeFileSync(oldFile, '{}');
    const oldDate = new Date(Date.now() - 45 * 86400 * 1000);
    fs.utimesSync(oldFile, oldDate, oldDate);

    const found = detectLocalSources({
      codex: [empty],
      antigravity: [empty],
      claude: [hasClaude],
      gemini: [staleGemini],
      opencode: [empty],
    });
    assert.deepEqual(found, {
      codex: false,
      antigravity: false,
      claude: true,
      gemini: false,
      opencode: false,
    });
  });

  it('includes records older than 30 days in All-Time (days=0) while keeping 30d window bounded', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-codex-alltime-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
    const oldTs = new Date(2026, 9, 10, 12, 0, 0).toISOString(); // 69 days earlier (Oct 2026)
    const todayTs = new Date(2026, 11, 18, 10, 0, 0).toISOString();

    const rows = [
      JSON.stringify({ timestamp: oldTs, type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }),
      JSON.stringify({ timestamp: oldTs, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 5000, cached_input_tokens: 1000, output_tokens: 400 } } } }),
      JSON.stringify({ timestamp: todayTs, type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 100 } } } }),
    ];
    fs.writeFileSync(path.join(dir, 'hist.jsonl'), rows.join('\n') + '\n', 'utf8');

    const res = await scanCodex([dir], now);
    const p30 = res.periods.find((p) => p.days === 30);
    const pAll = res.periods.find((p) => p.days === 0);
    assert.equal(p30.calls, 1);
    assert.equal(p30.input, 800);
    assert.equal(pAll.calls, 2);
    assert.equal(pAll.input, 4800);
    assert.equal(pAll.output, 500);
    assert.equal(pAll.series.length, 12);
    assert.equal(pAll.series[9].calls, 1); // Oct is 2 months before Dec (11 - 2 = 9)
    assert.equal(pAll.series[11].calls, 1); // Dec is bucket 11
  });
});

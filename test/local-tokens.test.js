'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { scanCodex, scanAntigravity, createLocalReader } = require('../src/local-tokens');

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
});

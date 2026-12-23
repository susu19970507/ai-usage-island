'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const bridge = require('../src/gemini-bridge');
const { fetchGemini } = require('../src/providers/gemini');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-bridge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('Gemini localhost companion bridge', () => {
  it('generates and reuses per-machine auth token and writes extension bridge.local.js', (t) => {
    const dir = makeTempDir(t);
    const tokenFile = path.join(dir, 'bridge-token.json');
    const extDir = path.join(dir, 'ext');
    fs.mkdirSync(extDir);

    const a1 = bridge.loadOrCreateBridgeAuth(tokenFile, 41999);
    const a2 = bridge.loadOrCreateBridgeAuth(tokenFile, 41999);
    assert.equal(a1.token, a2.token);
    assert.match(a1.token, /^[a-f0-9]{64}$/);
    assert.equal(a1.port, 41999);

    bridge.syncExtensionBridgeConfig([extDir], a1);
    const generated = fs.readFileSync(path.join(extDir, 'bridge.local.js'), 'utf8');
    assert(generated.includes(a1.token));
    assert(generated.includes('41999'));
  });

  it('rejects web origins and invalid tokens, accepts sanitized extension pushes', async (t) => {
    const dir = makeTempDir(t);
    const tokenFile = path.join(dir, 'bridge-token.json');
    const snapshotFile = path.join(dir, 'gemini-bridge.json');
    let pushed = null;

    const srv = bridge.createGeminiBridgeServer({
      tokenFile,
      snapshotFile,
      port: 0, // OS-assigned ephemeral test port
      onSnapshot: (snap) => { pushed = snap; },
    });
    t.after(() => srv.stop());

    const { port, token } = await srv.start();
    assert(port > 0);
    const base = `http://127.0.0.1:${port}`;

    // 1. Cross-site webpage Origin MUST be blocked with 403 even with a token
    const evilRes = await fetch(`${base}/api/gemini-usage`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'X-Island-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ plan: 'Pro', windows: [{ id: 'gemini-5h', usedPercent: 10 }] }),
    });
    assert.equal(evilRes.status, 403);

    // 2. Wrong token MUST be rejected with 401
    const unauthRes = await fetch(`${base}/health`, {
      headers: {
        Origin: 'chrome-extension://abcdefghijklmnop',
        'X-Island-Token': 'wrong-token',
      },
    });
    assert.equal(unauthRes.status, 401);

    // 3. Valid extension push sanitizes out cookies/emails/extra fields
    const resetsAt = new Date(Date.now() + 3600_000).toISOString();
    const okRes = await fetch(`${base}/api/gemini-usage`, {
      method: 'POST',
      headers: {
        Origin: 'chrome-extension://abcdefghijklmnop',
        'X-Island-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        plan: 'Pro',
        cookie: 'SID=should-never-be-saved',
        email: 'user@example.invalid',
        windows: [
          { id: 'gemini-5h', usedPercent: 24.44, resetsAt, extra: 'drop-me' },
          { id: 'gemini-weekly', usedPercent: 7.2, resetsAt },
        ],
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(pushed.plan, 'Pro');
    assert.equal(pushed.windows.length, 2);
    assert.equal(pushed.windows[0].usedPercent, 24.4);

    const diskRaw = fs.readFileSync(snapshotFile, 'utf8');
    assert.doesNotMatch(diskRaw, /should-never-be-saved|example\.invalid|drop-me/);

    // 4. Health check confirms snapshot present
    const healthRes = await fetch(`${base}/health`, {
      headers: {
        Origin: 'chrome-extension://abcdefghijklmnop',
        'X-Island-Token': token,
      },
    });
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.hasSnapshot, true);
  });

  it('serves fresh bridge snapshots in fetchGemini without hitting Google and falls back cleanly when stale', async () => {
    const freshSnap = {
      ok: true,
      source: 'browser-bridge',
      plan: 'Pro',
      capturedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      windows: [{ id: 'gemini-5h', title: '5 小时', usedPercent: 18, resetsAt: null, windowMinutes: 300 }],
    };

    // Fresh bridge snapshot succeeds with zero cookie and zero network calls
    const fresh = await fetchGemini({
      readBridgeSnapshot: () => freshSnap,
      fetch: () => { throw new Error('network should not be called'); },
    });
    assert.equal(fresh.ok, true);
    assert.equal(fresh.source, 'browser-bridge');
    assert.equal(fresh.plan, 'Pro');
    assert.equal(fresh.windows[0].usedPercent, 18);

    // Stale bridge snapshot (2h old) with no cookie falls back gracefully as stale
    const staleSnap = { ...freshSnap, capturedAt: new Date(Date.now() - 2 * 3600_000).toISOString() };
    const stale = await fetchGemini({
      readBridgeSnapshot: () => staleSnap,
      fetch: () => { throw new Error('network should not be called'); },
    });
    assert.equal(stale.ok, true);
    assert.equal(stale.stale, true);

    // Explicit cookieOverride bypasses bridge so manual Cookie tests really test the Cookie
    let fetchCalled = false;
    const overrideRes = await fetchGemini({
      cookieOverride: 'SID=test',
      readBridgeSnapshot: () => freshSnap,
      fetch: async () => {
        fetchCalled = true;
        return { status: 401, headers: { get: () => '' }, text: async () => '' };
      },
    });
    assert.equal(fetchCalled, true);
    assert.equal(overrideRes.ok, false);
  });
});

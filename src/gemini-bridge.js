'use strict';
// Localhost-only companion bridge for the Chrome/Edge Gemini MV3 extension.
// Accepts ONLY sanitized numeric usage percentages + ISO reset timestamps
// authenticated via a per-machine random token and extension-origin checks.
// Cookies never leave the user's real browser.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { DATA_DIR } = require('./store');

const DEFAULT_PORT = 41937;
const BRIDGE_TOKEN_FILE = path.join(DATA_DIR, 'bridge-token.json');
const BRIDGE_SNAPSHOT_FILE = path.join(DATA_DIR, 'gemini-bridge.json');
const MAX_BODY_BYTES = 8 * 1024;
const EXTENSION_ORIGIN_RE = /^(?:chrome|edge|moz)-extension:\/\/[a-z0-9_-]+$/i;
const VALID_PLANS = new Set(['Pro', 'Ultra']);
const VALID_WINDOW_IDS = new Set(['gemini-5h', 'gemini-weekly']);

function ensureDataDir(filePath) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  } catch {
    // Ignore permission errors; caller handles write failures.
  }
}

function atomicWriteJson(filePath, data) {
  ensureDataDir(filePath);
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function loadOrCreateBridgeAuth(tokenFile = BRIDGE_TOKEN_FILE, port = DEFAULT_PORT) {
  try {
    if (fs.existsSync(tokenFile)) {
      const parsed = JSON.parse(fs.readFileSync(tokenFile, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed.token === 'string' && /^[a-f0-9]{48,128}$/i.test(parsed.token)) {
        const savedPort = Number.isInteger(parsed.port) && parsed.port >= 1024 && parsed.port <= 65535
          ? parsed.port : port;
        return { token: parsed.token, port: savedPort };
      }
    }
  } catch {
    // Regenerate below if unreadable.
  }
  const auth = {
    token: crypto.randomBytes(32).toString('hex'),
    port,
  };
  try {
    atomicWriteJson(tokenFile, auth);
  } catch {
    // Keep in-memory token if disk write fails.
  }
  return auth;
}

function syncExtensionBridgeConfig(extDirs, auth) {
  if (!auth?.token || !Array.isArray(extDirs)) return;
  const content =
    '// Auto-generated local pairing config for AI Usage Island (gitignored — do not share).\n' +
    `globalThis.ISLAND_BRIDGE_CONFIG = Object.freeze(${JSON.stringify({ port: auth.port, token: auth.token })});\n`;
  for (const dir of extDirs) {
    if (!dir) continue;
    try {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      const target = path.join(dir, 'bridge.local.js');
      const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
      if (existing !== content) fs.writeFileSync(target, content, 'utf8');
    } catch {
      // Non-fatal (e.g. read-only Program Files install).
    }
  }
}

function parseIso(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(raw)) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function sanitizeBridgeSnapshot(raw, nowIso = new Date().toISOString()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Array.isArray(raw.windows) || raw.windows.length === 0 || raw.windows.length > 4) return null;

  const windows = [];
  for (const w of raw.windows) {
    if (!w || typeof w !== 'object' || Array.isArray(w)) continue;
    const id = typeof w.id === 'string' && VALID_WINDOW_IDS.has(w.id) ? w.id : '';
    if (!id) continue;
    const pct = Number(w.usedPercent);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) continue;
    const title = id === 'gemini-5h' ? '5 小时' : '每周';
    const windowMinutes = id === 'gemini-5h' ? 300 : 10080;
    windows.push({
      id,
      title,
      usedPercent: Math.round(pct * 10) / 10,
      resetsAt: parseIso(w.resetsAt),
      windowMinutes,
    });
  }
  if (windows.length === 0) return null;

  const plan = typeof raw.plan === 'string' && VALID_PLANS.has(raw.plan) ? raw.plan : null;
  const capturedAt = parseIso(raw.capturedAt) || nowIso;

  return {
    ok: true,
    source: 'browser-bridge',
    plan,
    windows,
    capturedAt,
  };
}

function readBridgeSnapshot(snapshotFile = BRIDGE_SNAPSHOT_FILE) {
  try {
    if (!fs.existsSync(snapshotFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(snapshotFile, 'utf8').replace(/^\uFEFF/, ''));
    return sanitizeBridgeSnapshot(parsed, parsed?.capturedAt || new Date().toISOString());
  } catch {
    return null;
  }
}

function writeBridgeSnapshot(snapshot, snapshotFile = BRIDGE_SNAPSHOT_FILE) {
  const clean = sanitizeBridgeSnapshot(snapshot);
  if (!clean) throw new Error('Invalid Gemini bridge snapshot');
  atomicWriteJson(snapshotFile, clean);
  return clean;
}

function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function isAllowedOrigin(origin) {
  if (!origin) return true; // Non-CORS local extension fetches may omit Origin; token is still required.
  return EXTENSION_ORIGIN_RE.test(String(origin).trim());
}

function createGeminiBridgeServer({
  tokenFile = BRIDGE_TOKEN_FILE,
  snapshotFile = BRIDGE_SNAPSHOT_FILE,
  port = DEFAULT_PORT,
  extensionDirs = [],
  onSnapshot = null,
} = {}) {
  const auth = loadOrCreateBridgeAuth(tokenFile, port);
  syncExtensionBridgeConfig(extensionDirs, auth);

  let server = null;
  let actualPort = auth.port;

  function sendJson(res, status, body, origin) {
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    };
    if (origin && EXTENSION_ORIGIN_RE.test(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  }

  function handleRequest(req, res) {
    const origin = String(req.headers.origin || '').trim();
    if (!isAllowedOrigin(origin)) {
      return sendJson(res, 403, { ok: false, error: 'forbidden_origin' }, '');
    }

    if (req.method === 'OPTIONS') {
      const headers = {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Island-Token',
        'Access-Control-Max-Age': '600',
      };
      if (origin && EXTENSION_ORIGIN_RE.test(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Vary'] = 'Origin';
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const supplied = String(req.headers['x-island-token'] || '').trim();
    if (!tokenMatches(supplied, auth.token)) {
      return sendJson(res, 401, { ok: false, error: 'unauthorized' }, origin);
    }

    const reqPath = String(req.url || '/').split('?')[0];
    if (req.method === 'GET' && reqPath === '/health') {
      const snap = readBridgeSnapshot(snapshotFile);
      return sendJson(res, 200, {
        ok: true,
        app: 'ai-usage-island',
        hasSnapshot: Boolean(snap),
        capturedAt: snap?.capturedAt || null,
      }, origin);
    }

    if (req.method === 'POST' && reqPath === '/api/gemini-usage') {
      const chunks = [];
      let total = 0;
      let aborted = false;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          aborted = true;
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (aborted) return;
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return sendJson(res, 400, { ok: false, error: 'invalid_json' }, origin);
        }
        const clean = sanitizeBridgeSnapshot(parsed);
        if (!clean) {
          return sendJson(res, 400, { ok: false, error: 'invalid_payload' }, origin);
        }
        try {
          writeBridgeSnapshot(clean, snapshotFile);
        } catch {
          return sendJson(res, 500, { ok: false, error: 'write_failed' }, origin);
        }
        if (typeof onSnapshot === 'function') {
          try { onSnapshot(clean); } catch { /* ignore listener errors */ }
        }
        return sendJson(res, 200, { ok: true, capturedAt: clean.capturedAt }, origin);
      });
      req.on('error', () => {
        if (!res.headersSent) sendJson(res, 400, { ok: false, error: 'read_error' }, origin);
      });
      return;
    }

    return sendJson(res, 404, { ok: false, error: 'not_found' }, origin);
  }

  function start() {
    if (server) return Promise.resolve({ port: actualPort, token: auth.token });
    return new Promise((resolve) => {
      const srv = http.createServer(handleRequest);
      srv.on('error', () => {
        // Port busy or blocked — fail silently without disturbing the main app.
        resolve({ port: null, token: auth.token });
      });
      srv.listen(auth.port, '127.0.0.1', () => {
        server = srv;
        const addr = srv.address();
        actualPort = addr && typeof addr === 'object' ? addr.port : auth.port;
        if (typeof srv.unref === 'function') srv.unref();
        resolve({ port: actualPort, token: auth.token });
      });
    });
  }

  function stop() {
    if (!server) return;
    try { server.close(); } catch { /* ignore */ }
    server = null;
  }

  return {
    start,
    stop,
    getAuth: () => ({ port: actualPort, token: auth.token }),
    readSnapshot: () => readBridgeSnapshot(snapshotFile),
  };
}

module.exports = {
  DEFAULT_PORT,
  BRIDGE_TOKEN_FILE,
  BRIDGE_SNAPSHOT_FILE,
  loadOrCreateBridgeAuth,
  syncExtensionBridgeConfig,
  sanitizeBridgeSnapshot,
  readBridgeSnapshot,
  writeBridgeSnapshot,
  tokenMatches,
  isAllowedOrigin,
  createGeminiBridgeServer,
};

'use strict';
// Local encrypted secret storage for user-entered API keys, tokens, and cookies.
// Uses Electron's safeStorage (Windows DPAPI user-bound encryption) whenever running
// in Electron, with owner-only JSON fallback for headless/test environments.

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_DIR = path.join(os.homedir(), '.ai-usage-island');
const SECRETS_FILE = path.join(DATA_DIR, 'secrets.json');

function getSafeStorage() {
  try {
    const electron = require('electron');
    if (electron && electron.safeStorage && electron.safeStorage.isEncryptionAvailable()) {
      return electron.safeStorage;
    }
  } catch {
    // Running outside Electron (e.g., node --test).
  }
  return null;
}

function readRawMap(filePath = SECRETS_FILE) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeRawMap(map, filePath = SECRETS_FILE) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function encryptPayload(obj) {
  const json = JSON.stringify(obj);
  const ss = getSafeStorage();
  if (ss) {
    return { v: 1, enc: 'dpapi', data: ss.encryptString(json).toString('base64') };
  }
  return { v: 1, enc: 'plain', data: Buffer.from(json, 'utf8').toString('base64') };
}

function decryptPayload(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.data !== 'string') return null;
  try {
    if (entry.enc === 'dpapi') {
      const ss = getSafeStorage();
      if (!ss) return null;
      const text = ss.decryptString(Buffer.from(entry.data, 'base64'));
      return JSON.parse(text);
    }
    if (entry.enc === 'plain') {
      const text = Buffer.from(entry.data, 'base64').toString('utf8');
      return JSON.parse(text);
    }
  } catch {
    return null;
  }
  return null;
}

function getSecret(accountId, filePath = SECRETS_FILE) {
  if (!accountId) return null;
  const map = readRawMap(filePath);
  return decryptPayload(map[accountId]);
}

function setSecret(accountId, payload, filePath = SECRETS_FILE) {
  if (!accountId) return;
  const map = readRawMap(filePath);
  if (!payload || (!payload.secret && !payload.userAgent)) {
    delete map[accountId];
  } else {
    map[accountId] = encryptPayload({
      secret: payload.secret || '',
      userAgent: payload.userAgent || '',
    });
  }
  writeRawMap(map, filePath);
}

function deleteSecret(accountId, filePath = SECRETS_FILE) {
  if (!accountId) return;
  const map = readRawMap(filePath);
  if (Object.prototype.hasOwnProperty.call(map, accountId)) {
    delete map[accountId];
    writeRawMap(map, filePath);
  }
}

function hasSecret(accountId, filePath = SECRETS_FILE) {
  const s = getSecret(accountId, filePath);
  return Boolean(s && s.secret && String(s.secret).trim());
}

module.exports = {
  SECRETS_FILE,
  getSecret,
  setSecret,
  deleteSecret,
  hasSecret,
};

'use strict';

const os = require('node:os');
const path = require('node:path');
const { StorageError, isRecord, readJson, writeJson } = require('./json-file');

const SECRETS_FILE = path.join(os.homedir(), '.ai-usage-island', 'secrets.json');

function systemStorage() {
  if (!process.versions.electron) return null;
  return require('electron').safeStorage;
}

function validMap(value) {
  return isRecord(value) && Object.values(value).every(entry =>
    isRecord(entry) && ['dpapi', 'plain'].includes(entry.enc) &&
    typeof entry.data === 'string' && entry.data.length > 0);
}

function createSecretStore(getStorage = systemStorage) {
  function storage() {
    try {
      const backend = getStorage();
      if (backend?.isEncryptionAvailable()) return backend;
    } catch { /* Native initialization failures must never trigger a plaintext fallback. */ }
    throw new StorageError('系统加密不可用，已暂停读写凭据。请检查 Windows 登录环境后重试。');
  }

  function decode(entry) {
    const backend = storage();
    try {
      const bytes = Buffer.from(entry.data, 'base64');
      // The old Base64 format is accepted only to upgrade existing records.
      const json = entry.enc === 'plain' ? bytes.toString('utf8') : backend.decryptString(bytes);
      const payload = JSON.parse(json);
      if (!isRecord(payload) || typeof payload.secret !== 'string') throw new Error();
      return payload;
    } catch {
      throw new StorageError('凭据无法解密。请检查 Windows 用户或恢复原凭据文件。');
    }
  }

  function encode(payload) {
    const backend = storage();
    try {
      const json = JSON.stringify(payload);
      const bytes = backend.encryptString(json);
      if (backend.decryptString(bytes) !== json) throw new Error();
      return { v: 1, enc: 'dpapi', data: bytes.toString('base64') };
    } catch {
      throw new StorageError('凭据加密校验失败，原文件已保留。');
    }
  }

  function readMap(file) {
    return readJson(file, validMap) ?? {};
  }

  function upgradeSecrets(file = SECRETS_FILE) {
    const map = readMap(file);
    let changed = false;
    for (const [id, entry] of Object.entries(map)) {
      if (entry.enc === 'plain') {
        map[id] = encode(decode(entry));
        changed = true;
      }
    }
    if (changed) writeJson(file, map, validMap);
  }

  function getSecret(id, file = SECRETS_FILE) {
    const map = readMap(file);
    if (!id || !Object.hasOwn(map, id)) return null;
    if (map[id].enc === 'plain') {
      upgradeSecrets(file);
      return decode(readMap(file)[id]);
    }
    return decode(map[id]);
  }

  function deleteSecret(id, file = SECRETS_FILE) {
    const map = readMap(file);
    if (id && Object.hasOwn(map, id)) {
      delete map[id];
      writeJson(file, map, validMap);
    }
  }

  function setSecret(id, payload, file = SECRETS_FILE) {
    if (!id) return;
    if (!payload?.secret && !payload?.userAgent) return deleteSecret(id, file);
    const map = readMap(file);
    const entry = encode({ secret: payload.secret || '', userAgent: payload.userAgent || '' });
    writeJson(file, { ...map, [id]: entry }, validMap);
  }

  return { getSecret, setSecret, deleteSecret, upgradeSecrets,
    hasSecret: (id, file) => Boolean(getSecret(id, file)?.secret?.trim()) };
}

module.exports = { SECRETS_FILE, createSecretStore, ...createSecretStore() };

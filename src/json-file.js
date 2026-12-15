'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

class StorageError extends Error {}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Never forward JSON.parse diagnostics, which can contain part of a credential.
function readJson(file, validate = isRecord) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw new StorageError('无法读取 ' + path.basename(file) + '，请检查权限后重启。');
  }
  try {
    const value = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (validate(value)) return value;
  } catch { /* Fall through to a sanitized error. */ }
  throw new StorageError(path.basename(file) + ' 格式异常，已暂停写入。请备份并修复原文件后重启。');
}

function writeJson(file, value, validate = isRecord) {
  // Recheck just before replacement, including writes made after startup.
  readJson(file, validate);
  if (!validate(value)) throw new StorageError('拒绝写入无效的 ' + path.basename(file));
  const tmp = file + '.tmp-' + randomUUID();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* No temporary file to clean up. */ }
    throw new StorageError('无法保存 ' + path.basename(file) + '，请检查磁盘空间和文件权限。');
  }
}

module.exports = { StorageError, isRecord, readJson, writeJson };

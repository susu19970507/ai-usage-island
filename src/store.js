'use strict';
// Persistent local JSON configuration, multi-account instances, layout preferences,
// and last-known usage snapshot cache with automatic v0.1 -> v0.2 migration.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const secrets = require('./secrets');
const { readJson, writeJson, isRecord, StorageError } = require('./json-file');
const { cacheSnapshot } = require('./usage-data');

const DATA_DIR = path.join(os.homedir(), '.ai-usage-island');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const CACHE_FILE = path.join(DATA_DIR, 'cache.json');

const DEFAULT_LAYOUT = {
  theme: 'obsidian',       // 'obsidian' | 'aurora' | 'graphite' | 'porcelain'
  columns: 1,              // 1 | 2
  density: 'normal',       // 'normal' | 'compact' | 'minimal'
  position: 'center',      // 'left' | 'center' | 'right'
  opacity: 96,             // 85..100
  groupByCategory: false,  // false (manual drag order) | true (group by category)
  compactMaxItems: 3,      // 2..5
  showBalanceInCompact: true,
  showCountdownInCompact: true,
};

const DEFAULT_CONFIG = {
  autoHide: true,
  pinned: false,
  gameAutoDnd: true,
  manualDnd: false,
  refreshIntervalSec: 180,
  autoStart: false,
  displayPercentMode: 'used', // 'used' | 'remaining'
  enabledProviders: {},       // legacy compatibility map
  antigravityCliPath: '',
  alertThresholdPercent: 85,  // 50..99
  notifyOnReset: true,
  layout: { ...DEFAULT_LAYOUT },
};

function validConfig(value) {
  return isRecord(value) && (value.layout === undefined || isRecord(value.layout)) &&
    (value.enabledProviders === undefined || isRecord(value.enabledProviders));
}

function validAccounts(value) {
  if (!Array.isArray(value)) return false;
  const ids = new Set();
  return value.every(account => {
    if (!isRecord(account) || typeof account.providerId !== 'string' || !account.providerId.trim()) return false;
    if (typeof account.id !== 'string' || !account.id.trim() || ids.has(account.id)) return false;
    ids.add(account.id);
    return true;
  });
}

function checkAccountsFile(file = ACCOUNTS_FILE) {
  return readJson(file, validAccounts);
}

function normalizeLayout(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const theme = ['obsidian', 'aurora', 'graphite', 'porcelain'].includes(src.theme) ? src.theme : DEFAULT_LAYOUT.theme;
  const columns = Number(src.columns) === 2 ? 2 : 1;
  const density = ['normal', 'compact', 'minimal'].includes(src.density) ? src.density : DEFAULT_LAYOUT.density;
  const position = ['left', 'center', 'right'].includes(src.position) ? src.position : DEFAULT_LAYOUT.position;
  const opacity = Number.isFinite(Number(src.opacity))
    ? Math.max(85, Math.min(100, Math.round(Number(src.opacity))))
    : DEFAULT_LAYOUT.opacity;
  const compactMaxItems = Number.isFinite(Number(src.compactMaxItems))
    ? Math.max(1, Math.min(6, Math.round(Number(src.compactMaxItems))))
    : DEFAULT_LAYOUT.compactMaxItems;
  return {
    theme,
    columns,
    density,
    position,
    opacity,
    groupByCategory: Boolean(src.groupByCategory),
    compactMaxItems,
    showBalanceInCompact: src.showBalanceInCompact !== false,
    showCountdownInCompact: src.showCountdownInCompact !== false,
  };
}

function normalizeAlertThreshold(raw) {
  const thr = Number(raw);
  return Number.isFinite(thr) && thr >= 50 && thr <= 99
    ? Math.round(thr)
    : DEFAULT_CONFIG.alertThresholdPercent;
}

function normalizeConfig(saved) {
  const merged = {
    ...DEFAULT_CONFIG,
    ...(saved && typeof saved === 'object' ? saved : {}),
    enabledProviders: {
      ...(saved && typeof saved.enabledProviders === 'object' ? saved.enabledProviders : {}),
    },
    layout: normalizeLayout(saved?.layout),
  };
  if (!Number.isFinite(merged.refreshIntervalSec) || merged.refreshIntervalSec < 30) {
    merged.refreshIntervalSec = DEFAULT_CONFIG.refreshIntervalSec;
  }
  if (merged.displayPercentMode !== 'used' && merged.displayPercentMode !== 'remaining') {
    merged.displayPercentMode = 'used';
  }
  merged.alertThresholdPercent = normalizeAlertThreshold(merged.alertThresholdPercent);
  merged.notifyOnReset = merged.notifyOnReset !== false;
  return merged;
}

function loadConfig(configFile = CONFIG_FILE) {
  const saved = readJson(configFile, validConfig) ?? {};
  return normalizeConfig(saved);
}

function saveConfig(config, configFile = CONFIG_FILE) {
  const normalized = normalizeConfig(config);
  writeJson(configFile, normalized, validConfig);
}

function createAccountId(providerId) {
  const slug = String(providerId || 'acct').replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'acct';
  return `${slug}-${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeAccount(raw) {
  if (!raw || typeof raw !== 'object' || !raw.providerId) return null;
  return {
    id: String(raw.id || createAccountId(raw.providerId)),
    providerId: String(raw.providerId).trim().toLowerCase(),
    label: String(raw.label || '').trim(),
    region: String(raw.region || '').trim(),
    authMode: String(raw.authMode || 'auto').trim(),
    baseUrl: String(raw.baseUrl || '').trim(),
    localPath: String(raw.localPath || '').trim(),
    enabled: raw.enabled !== false,
    pinned: Boolean(raw.pinned),
    createdAt: raw.createdAt || new Date().toISOString(),
  };
}

function defaultStarterAccounts(config) {
  const enabledMap = config?.enabledProviders || {};
  const isEnabled = (id) =>
    Object.prototype.hasOwnProperty.call(enabledMap, id) ? Boolean(enabledMap[id]) : true;

  return [
    normalizeAccount({
      id: 'codex-default',
      providerId: 'codex',
      label: 'Codex',
      authMode: 'local',
      enabled: isEnabled('codex'),
      pinned: true,
    }),
    normalizeAccount({
      id: 'gemini-default',
      providerId: 'gemini',
      label: 'Gemini',
      authMode: 'cookie',
      enabled: isEnabled('gemini'),
      pinned: true,
    }),
    normalizeAccount({
      id: 'antigravity-default',
      providerId: 'antigravity',
      label: 'Antigravity',
      authMode: 'local',
      localPath: config?.antigravityCliPath || '',
      enabled: isEnabled('antigravity'),
      pinned: true,
    }),
  ];
}

function migrateCredentials(accounts, legacyFile, secretsFile, secretStore) {
  secretStore.upgradeSecrets(secretsFile);
  if (!accounts.some(a => a.id === 'gemini-default' && a.providerId === 'gemini')) return;

  let cookie;
  try {
    cookie = fs.readFileSync(legacyFile, 'utf8').trim();
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw new StorageError('无法读取旧版 Gemini 凭据，已保留原文件。');
  }
  if (!cookie) return;
  const saved = secretStore.getSecret('gemini-default', secretsFile);
  if (!saved) secretStore.setSecret('gemini-default', { secret: cookie }, secretsFile);
  // Re-read from disk and verify before removing the legacy copy.
  if (secretStore.getSecret('gemini-default', secretsFile)?.secret !== cookie) {
    throw new StorageError('旧版 Gemini 凭据与加密副本不同，请核对 gemini-cookie.txt。');
  }
  try {
    if (fs.readFileSync(legacyFile, 'utf8').trim() !== cookie) {
      throw new StorageError('迁移过程中旧版凭据已变更，请核对 gemini-cookie.txt。');
    }
    fs.unlinkSync(legacyFile);
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError('加密迁移已完成，请手动清理旧版 gemini-cookie.txt。');
  }
}

function loadAccounts({
  accountsFile = ACCOUNTS_FILE,
  config = loadConfig(),
  customProviders = [],
  legacyCookieFile = path.join(path.dirname(accountsFile), 'gemini-cookie.txt'),
  secretsFile = path.join(path.dirname(accountsFile), 'secrets.json'),
  secretStore = secrets,
  onWarning,
} = {}) {
  const stored = checkAccountsFile(accountsFile);
  const list = stored === undefined ? defaultStarterAccounts(config) : stored.map(normalizeAccount);
  let migrated = stored === undefined;

  // Ensure any user drop-in custom plugins in ~/.ai-usage-island/plugins/*.js automatically appear once
  const existingProviderIds = new Set(list.map((a) => a.providerId));
  for (const cp of customProviders) {
    if (cp.custom && !existingProviderIds.has(cp.id)) {
      list.push(
        normalizeAccount({
          id: `${cp.id}-default`,
          providerId: cp.id,
          label: cp.name,
          authMode: 'auto',
          enabled: cp.enabledByDefault !== false,
        })
      );
      migrated = true;
    }
  }

  if (migrated) saveAccounts(list, accountsFile);
  try {
    migrateCredentials(list, legacyCookieFile, secretsFile, secretStore);
  } catch (error) {
    if (!onWarning || !(error instanceof StorageError)) throw error;
    onWarning(error);
  }

  return list;
}

function saveAccounts(accounts, accountsFile = ACCOUNTS_FILE) {
  if (!validAccounts(accounts)) throw new StorageError('账号列表无效，已取消保存。');
  writeJson(accountsFile, accounts.map(normalizeAccount), validAccounts);
}

function validCache(value) {
  return isRecord(value) && Object.values(value).every(isRecord);
}

function cleanCache(cache) {
  return Object.fromEntries(Object.entries(cache).map(([id, snapshot]) => [id, cacheSnapshot(snapshot)]));
}

function loadCache(cacheFile = CACHE_FILE) {
  const saved = readJson(cacheFile, validCache) ?? {};
  const out = cleanCache(saved);
  // Remove obsolete personal fields even for accounts that no longer refresh.
  if (JSON.stringify(saved) !== JSON.stringify(out)) writeJson(cacheFile, out, validCache);
  for (const legacyId of ['codex', 'gemini', 'antigravity']) {
    const newId = `${legacyId}-default`;
    if (out[legacyId] && !out[newId]) {
      out[newId] = out[legacyId];
    }
  }
  return out;
}

function saveCache(cache, cacheFile = CACHE_FILE) {
  writeJson(cacheFile, cleanCache(cache), validCache);
}

module.exports = {
  DATA_DIR,
  CONFIG_FILE,
  ACCOUNTS_FILE,
  CACHE_FILE,
  DEFAULT_LAYOUT,
  DEFAULT_CONFIG,
  normalizeLayout,
  normalizeConfig,
  loadConfig,
  saveConfig,
  createAccountId,
  normalizeAccount,
  loadAccounts,
  checkAccountsFile,
  saveAccounts,
  loadCache,
  saveCache,
};

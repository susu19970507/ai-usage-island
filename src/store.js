'use strict';
// Persistent local JSON configuration, multi-account instances, layout preferences,
// and last-known usage snapshot cache with automatic v0.1 -> v0.2 migration.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { setSecret, hasSecret } = require('./secrets');

const DATA_DIR = path.join(os.homedir(), '.ai-usage-island');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const CACHE_FILE = path.join(DATA_DIR, 'cache.json');
const LEGACY_GEMINI_COOKIE = path.join(DATA_DIR, 'gemini-cookie.txt');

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
  layout: { ...DEFAULT_LAYOUT },
};

function ensureDir(dir = DATA_DIR) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, value) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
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

function loadConfig(configFile = CONFIG_FILE) {
  const saved = readJsonSafe(configFile, {});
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
  return merged;
}

function saveConfig(config, configFile = CONFIG_FILE) {
  const normalized = {
    ...config,
    layout: normalizeLayout(config?.layout),
  };
  writeJsonAtomic(configFile, normalized);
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

function loadAccounts({
  accountsFile = ACCOUNTS_FILE,
  config = loadConfig(),
  customProviders = [],
  legacyCookieFile = LEGACY_GEMINI_COOKIE,
  secretsFile,
} = {}) {
  let list = readJsonSafe(accountsFile, null);
  let migrated = false;

  if (!Array.isArray(list)) {
    list = defaultStarterAccounts(config);
    migrated = true;

    // Migrate legacy gemini-cookie.txt into encrypted secret store seamlessly
    try {
      if (fs.existsSync(legacyCookieFile) && !hasSecret('gemini-default', secretsFile)) {
        const rawCookie = fs.readFileSync(legacyCookieFile, 'utf8').trim();
        if (rawCookie) {
          setSecret('gemini-default', { secret: rawCookie }, secretsFile);
        }
      }
    } catch {
      // Non-fatal migration error; provider also keeps legacy file read fallback.
    }
  } else {
    list = list.map(normalizeAccount).filter(Boolean);
  }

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

  if (migrated) {
    try {
      saveAccounts(list, accountsFile);
    } catch {
      // Ignore write error in read-only test environments.
    }
  }

  return list;
}

function saveAccounts(accounts, accountsFile = ACCOUNTS_FILE) {
  const clean = (Array.isArray(accounts) ? accounts : []).map(normalizeAccount).filter(Boolean);
  writeJsonAtomic(accountsFile, clean);
}

function loadCache(cacheFile = CACHE_FILE) {
  const saved = readJsonSafe(cacheFile, {});
  if (!saved || typeof saved !== 'object') return {};
  // Migrate legacy single-provider keys (`codex` -> `codex-default`) transparently
  const out = { ...saved };
  for (const legacyId of ['codex', 'gemini', 'antigravity']) {
    const newId = `${legacyId}-default`;
    if (out[legacyId] && !out[newId]) {
      out[newId] = out[legacyId];
    }
  }
  return out;
}

function saveCache(cache, cacheFile = CACHE_FILE) {
  writeJsonAtomic(cacheFile, cache);
}

module.exports = {
  DATA_DIR,
  CONFIG_FILE,
  ACCOUNTS_FILE,
  CACHE_FILE,
  DEFAULT_LAYOUT,
  DEFAULT_CONFIG,
  normalizeLayout,
  loadConfig,
  saveConfig,
  createAccountId,
  normalizeAccount,
  loadAccounts,
  saveAccounts,
  loadCache,
  saveCache,
};

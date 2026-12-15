'use strict';
// Persistent local JSON configuration and last-known usage snapshot cache.

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_DIR = path.join(os.homedir(), '.ai-usage-island');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const CACHE_FILE = path.join(DATA_DIR, 'cache.json');

const DEFAULT_CONFIG = {
  autoHide: true,
  pinned: false,
  gameAutoDnd: true,
  manualDnd: false,
  refreshIntervalSec: 180,
  autoStart: false,
  displayPercentMode: 'used', // 'used' | 'remaining'
  enabledProviders: {}, // { [id]: boolean }
  antigravityCliPath: '',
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

function loadConfig(configFile = CONFIG_FILE) {
  const saved = readJsonSafe(configFile, {});
  const merged = {
    ...DEFAULT_CONFIG,
    ...(saved && typeof saved === 'object' ? saved : {}),
    enabledProviders: {
      ...(saved && typeof saved.enabledProviders === 'object' ? saved.enabledProviders : {}),
    },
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
  writeJsonAtomic(configFile, config);
}

function loadCache(cacheFile = CACHE_FILE) {
  const saved = readJsonSafe(cacheFile, {});
  return saved && typeof saved === 'object' ? saved : {};
}

function saveCache(cache, cacheFile = CACHE_FILE) {
  writeJsonAtomic(cacheFile, cache);
}

module.exports = {
  DATA_DIR,
  CONFIG_FILE,
  CACHE_FILE,
  DEFAULT_CONFIG,
  loadConfig,
  saveConfig,
  loadCache,
  saveCache,
};

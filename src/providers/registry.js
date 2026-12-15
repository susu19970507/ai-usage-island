'use strict';
// Unified provider catalog: built-in international & domestic AI Agent / Coding Plan /
// credit providers plus drop-in custom plugins from ~/.ai-usage-island/plugins/*.js.

const fs = require('fs');
const os = require('os');
const path = require('path');

const codex = require('./codex');
const gemini = require('./gemini');
const antigravity = require('./antigravity');
const { INTERNATIONAL_PROVIDERS } = require('./international');
const { DOMESTIC_PROVIDERS } = require('./domestic');

const USER_PLUGINS_DIR = path.join(os.homedir(), '.ai-usage-island', 'plugins');

const BUILTINS = [
  codex,
  gemini,
  antigravity,
  ...INTERNATIONAL_PROVIDERS,
  ...DOMESTIC_PROVIDERS,
];

const CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'international', label: '国外 Agent / 订阅' },
  { id: 'domestic', label: '国内 Coding Plan / 积分' },
  { id: 'gateway', label: '通用中转网关' },
  { id: 'custom', label: '本地自定义插件' },
];

function ensurePluginsDir(dir = USER_PLUGINS_DIR) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // Ignore permission issues during startup.
  }
  return dir;
}

function validatePlugin(mod, fallbackId, { builtin = false, custom = false } = {}) {
  if (!mod || typeof mod !== 'object') return null;
  const id = String(mod.id || fallbackId || '').trim().toLowerCase();
  const name = String(mod.name || id).trim();
  if (!id || typeof mod.fetch !== 'function') return null;
  return {
    id,
    name,
    shortName: String(mod.shortName || name.slice(0, 3).toUpperCase()),
    accent: typeof mod.accent === 'string' ? mod.accent : '#6366f1',
    category: mod.category || (custom ? 'custom' : 'international'),
    metricType: mod.metricType || 'quota',
    description: mod.description || (custom ? '用户本地自定义插件' : ''),
    regions: Array.isArray(mod.regions) ? mod.regions : [],
    authModes: Array.isArray(mod.authModes) && mod.authModes.length > 0
      ? mod.authModes
      : [{ id: 'auto', label: '插件自动处理' }],
    requiresBaseUrl: Boolean(mod.requiresBaseUrl),
    baseUrlPlaceholder: mod.baseUrlPlaceholder || '',
    docsUrl: mod.docsUrl || '',
    enabledByDefault: mod.enabledByDefault !== false,
    builtin,
    custom,
    fetch: mod.fetch,
  };
}

function serializeProviderMeta(p) {
  return {
    id: p.id,
    name: p.name,
    shortName: p.shortName,
    accent: p.accent,
    category: p.category,
    metricType: p.metricType,
    description: p.description,
    regions: p.regions,
    authModes: p.authModes.map((m) => ({
      id: m.id,
      label: m.label,
      dashboardUrl: m.dashboardUrl || '',
      placeholder: m.placeholder || '',
      filterHint: m.filterHint || '',
    })),
    requiresBaseUrl: p.requiresBaseUrl,
    baseUrlPlaceholder: p.baseUrlPlaceholder,
    docsUrl: p.docsUrl,
    builtin: p.builtin,
    custom: p.custom,
  };
}

function loadProviders(userDir = USER_PLUGINS_DIR) {
  const map = new Map();
  const errors = [];

  for (const mod of BUILTINS) {
    const p = validatePlugin(mod, mod.id, { builtin: true, custom: false });
    if (p) map.set(p.id, p);
  }

  ensurePluginsDir(userDir);
  if (fs.existsSync(userDir)) {
    const files = fs.readdirSync(userDir).filter((f) => f.endsWith('.js')).sort();
    for (const file of files) {
      const fullPath = path.join(userDir, file);
      try {
        delete require.cache[require.resolve(fullPath)];
        const mod = require(fullPath);
        const fallbackId = path.basename(file, '.js');
        const plugin = validatePlugin(mod, fallbackId, { builtin: false, custom: true });
        if (!plugin) {
          errors.push({ file, message: 'Plugin must export { id, name, fetch(ctx) }' });
          continue;
        }
        map.set(plugin.id, plugin);
      } catch (err) {
        errors.push({ file, message: err.message });
      }
    }
  }

  const providers = Array.from(map.values());
  return {
    providers,
    byId: map,
    catalog: providers.map(serializeProviderMeta),
    categories: CATEGORIES,
    errors,
    userDir,
  };
}

module.exports = {
  loadProviders,
  serializeProviderMeta,
  ensurePluginsDir,
  USER_PLUGINS_DIR,
  CATEGORIES,
};

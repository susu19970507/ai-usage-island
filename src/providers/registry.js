'use strict';
// Provider plugin registry: loads built-in plugins (Codex, Antigravity)
// plus any drop-in user plugins from ~/.ai-usage-island/plugins/*.js.

const fs = require('fs');
const os = require('os');
const path = require('path');

const codex = require('./codex');
const gemini = require('./gemini');
const antigravity = require('./antigravity');

const USER_PLUGINS_DIR = path.join(os.homedir(), '.ai-usage-island', 'plugins');
const BUILTINS = [codex, gemini, antigravity];

function ensurePluginsDir(dir = USER_PLUGINS_DIR) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // Ignore permission issues during startup.
  }
  return dir;
}

function validatePlugin(mod, fallbackId) {
  if (!mod || typeof mod !== 'object') return null;
  const id = String(mod.id || fallbackId || '').trim().toLowerCase();
  const name = String(mod.name || id).trim();
  if (!id || typeof mod.fetch !== 'function') return null;
  return {
    id,
    name,
    shortName: String(mod.shortName || name.slice(0, 3).toUpperCase()),
    accent: typeof mod.accent === 'string' ? mod.accent : '#6366f1',
    enabledByDefault: mod.enabledByDefault !== false,
    builtin: Boolean(mod.builtin),
    fetch: mod.fetch,
  };
}

function loadProviders(userDir = USER_PLUGINS_DIR) {
  const map = new Map();
  const errors = [];

  for (const mod of BUILTINS) {
    const p = validatePlugin({ ...mod, builtin: true });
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
        const plugin = validatePlugin(mod, fallbackId);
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

  return { providers: Array.from(map.values()), errors, userDir };
}

module.exports = { loadProviders, ensurePluginsDir, USER_PLUGINS_DIR };

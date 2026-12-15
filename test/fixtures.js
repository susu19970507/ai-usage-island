'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSecretStore } = require('../src/secrets');

// Simulate a platform vault. Only opaque handles are persisted in the test directory.
function testVault() {
  const values = new Map();
  return {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const handle = String(values.size + 1);
      values.set(handle, text);
      return Buffer.from(handle);
    },
    decryptString(bytes) {
      if (!values.has(bytes.toString())) throw new Error('Wrong vault');
      return values.get(bytes.toString());
    },
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'island-unit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const vault = testVault();
  return {
    secretStore: createSecretStore(() => vault),
    config: require('../src/store').DEFAULT_CONFIG,
    accountsFile: path.join(root, 'accounts.json'),
    secretsFile: path.join(root, 'secrets.json'),
    legacyCookieFile: path.join(root, 'gemini-cookie.txt'),
    cacheFile: path.join(root, 'cache.json'),
    configFile: path.join(root, 'config.json'),
  };
}

module.exports = { testVault, fixture };

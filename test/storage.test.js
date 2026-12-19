'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { fixture, testVault } = require('./fixtures');
const store = require('../src/store');
const { StorageError } = require('../src/json-file');
const { createSecretStore } = require('../src/secrets');
const { parseCodexResponse } = require('../src/providers/codex');
const { fetchGemini } = require('../src/providers/gemini');
const { resolveDraftCredentials, testConnection } = require('../src/account-test');

describe('Storage read failures', () => {
  it('initializes missing files, but never replaces corrupt or malformed account lists', t => {
    const f = fixture(t);
    assert.equal(store.loadAccounts(f).length, 3);
    for (const bad of ['[{"id":', 'null', '{}', '[null]', '[{"id":"lost"}]']) {
      fs.writeFileSync(f.accountsFile, bad);
      assert.throws(() => store.loadAccounts(f), StorageError);
      assert.throws(() => store.saveAccounts([], f.accountsFile), StorageError);
      assert.equal(fs.readFileSync(f.accountsFile, 'utf8'), bad);
    }
  });

  it('blocks mutations of invalid secrets, config and cache without echoing raw JSON', t => {
    const f = fixture(t);
    for (const bad of ['{"private-marker":', 'null', '[]']) {
      for (const [file, operations] of [
        [f.configFile, [() => store.loadConfig(f.configFile), () => store.saveConfig(f.config, f.configFile)]],
        [f.cacheFile, [() => store.loadCache(f.cacheFile), () => store.saveCache({}, f.cacheFile)]],
        [f.secretsFile, [
          () => f.secretStore.setSecret('other', { secret: 'sample' }, f.secretsFile),
          () => f.secretStore.deleteSecret('other', f.secretsFile),
        ]],
      ]) {
        fs.writeFileSync(file, bad);
        for (const op of operations) {
          assert.throws(op, error => error instanceof StorageError && !error.message.includes('private-marker'));
          assert.equal(fs.readFileSync(file, 'utf8'), bad);
        }
      }
    }
  });

  it('distinguishes an inaccessible path from a first run', t => {
    const f = fixture(t);
    fs.mkdirSync(f.accountsFile);
    assert.throws(() => store.loadAccounts(f), /无法读取/);
    assert(fs.statSync(f.accountsFile).isDirectory());
  });

  it('normalizes and persists alert threshold and reset notification defaults', t => {
    const { configFile } = fixture(t);
    const fresh = store.loadConfig(configFile);
    assert.equal(fresh.alertThresholdPercent, 85);
    assert.equal(fresh.notifyOnReset, true);

    fs.writeFileSync(configFile, JSON.stringify({ autoStart: true, alertThresholdPercent: 120, notifyOnReset: false }));
    const clamped = store.loadConfig(configFile);
    assert.equal(clamped.alertThresholdPercent, 85);
    assert.equal(clamped.notifyOnReset, false);

    store.saveConfig({ ...clamped, alertThresholdPercent: 70.4, notifyOnReset: false }, configFile);
    const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    assert.equal(saved.alertThresholdPercent, 70);
    assert.equal(saved.notifyOnReset, false);

    store.saveConfig({ alertThresholdPercent: 'bad', notifyOnReset: undefined }, configFile);
    const recovered = store.loadConfig(configFile);
    assert.equal(recovered.alertThresholdPercent, 85);
    assert.equal(recovered.notifyOnReset, true);
  });
});

describe('Credential migration and data minimization', () => {
  it('retries migration on an existing account, preserving the source until verified', async t => {
    const f = fixture(t);
    const cookie = 'sample=offline';
    fs.writeFileSync(f.legacyCookieFile, cookie);
    const unavailable = createSecretStore(() => null);
    assert.throws(() => store.loadAccounts({ ...f, secretStore: unavailable }), /系统加密不可用/);
    assert.equal(fs.readFileSync(f.legacyCookieFile, 'utf8'), cookie);
    assert(!fs.existsSync(f.secretsFile));
    assert.throws(() => store.loadAccounts({
      ...f, secretStore: { ...f.secretStore, getSecret: () => null },
    }), /加密副本不同/);
    assert(fs.existsSync(f.legacyCookieFile));
    store.loadAccounts(f);
    assert(!fs.existsSync(f.legacyCookieFile));
    assert.equal(f.secretStore.getSecret('gemini-default', f.secretsFile).secret, cookie);
    f.secretStore.deleteSecret('gemini-default', f.secretsFile);
    store.loadAccounts(f);
    assert.equal(f.secretStore.getSecret('gemini-default', f.secretsFile), null);
    const result = await fetchGemini({ account: { id: 'gemini-default' }, fetch: assert.fail });
    assert.equal(result.kind, 'setup');
  });

  it('preserves both records on a conflicting legacy cookie', t => {
    const f = fixture(t);
    f.secretStore.setSecret('gemini-default', { secret: 'new' }, f.secretsFile);
    fs.writeFileSync(f.legacyCookieFile, 'old');
    const warnings = [];
    store.loadAccounts({ ...f, onWarning: e => warnings.push(e.message) });
    assert.match(warnings[0], /核对/);
    assert.equal(f.secretStore.getSecret('gemini-default', f.secretsFile).secret, 'new');
    assert.equal(fs.readFileSync(f.legacyCookieFile, 'utf8'), 'old');
  });

  it('upgrades old Base64 entries only when the new ciphertext round-trips', t => {
    const f = fixture(t);
    const data = Buffer.from(JSON.stringify({ secret: 'mock-existing' })).toString('base64');
    const original = JSON.stringify({ example: { enc: 'plain', data } });
    fs.writeFileSync(f.secretsFile, original);
    const unavailable = { isEncryptionAvailable() { throw new Error('native error'); } };
    for (const backend of [null, unavailable, { ...testVault(), decryptString: () => 'wrong' }]) {
      const broken = createSecretStore(() => backend);
      assert.throws(() => broken.upgradeSecrets(f.secretsFile), StorageError);
      assert.throws(() => broken.setSecret('another', { secret: 'sample' }, f.secretsFile), StorageError);
      assert.equal(fs.readFileSync(f.secretsFile, 'utf8'), original);
    }
    f.secretStore.upgradeSecrets(f.secretsFile);
    assert.equal(JSON.parse(fs.readFileSync(f.secretsFile)).example.enc, 'dpapi');
    assert.equal(f.secretStore.getSecret('example', f.secretsFile).secret, 'mock-existing');
  });

  it('discards misleading check timestamps from legacy statusline cache entries', t => {
    const { cacheFile } = fixture(t);
    const entry = { ok: true, source: 'statusline', updatedAt: '2025-01-01T00:00:00Z' };
    const capturedAt = '2024-01-01T00:00:00Z';
    fs.writeFileSync(cacheFile, JSON.stringify({ known: { ...entry, capturedAt }, missing: entry }));
    const clean = store.loadCache(cacheFile);
    assert.equal(clean.known.updatedAt, capturedAt);
    assert.equal(clean.missing.updatedAt, null);
    assert.equal(JSON.parse(fs.readFileSync(cacheFile)).missing.updatedAt, null);
  });

  it('prunes emails and non-display metadata in new and previously saved cache entries', t => {
    const { cacheFile } = fixture(t);
    const email = 'demo@example.invalid';
    assert(!Object.hasOwn(parseCodexResponse({ account: { email } }), 'email'));
    const cache = { codex: { ok: true, name: 'local label', email, windows: [{ usedPercent: 14, email }],
      balance: { display: '12', details: [{ label: 'A', value: '12', email }] } } };
    fs.writeFileSync(cacheFile, JSON.stringify(cache));
    const clean = store.loadCache(cacheFile);
    assert.equal(clean['codex-default'].windows[0].usedPercent, 14);
    assert.equal(clean.codex.balance.details[0].value, '12');
    assert.doesNotMatch(fs.readFileSync(cacheFile, 'utf8'), /email|local label/);
    store.saveCache(cache, cacheFile);
    assert.doesNotMatch(fs.readFileSync(cacheFile, 'utf8'), /email|local label/);
  });
});

describe('Account test responses', () => {
  for (const mode of ['api-key', 'cookie']) {
    it('keeps saved and newly supplied ' + mode + ' credentials out of previews and errors', async () => {
      const value = mode === 'cookie' ? 'demo=sample-private' : 'sample-private';
      for (const editing of [false, true]) {
        const draft = { id: editing ? 'demo' : undefined, authMode: mode, secretInput: editing ? '' : value };
        const provider = { id: 'demo', authModes: [{ id: mode }] };
        const creds = resolveDraftCredentials(provider, draft, () => ({ secret: value }));
        assert.equal(creds.hasNewSecret, !editing);
        provider.fetch = async ({ secret }) => {
          assert.equal(secret.secret, value);
          return { ok: true, plan: 'trial', secret, balance: { display: '12', token: value },
            windows: [{ usedPercent: 2, cookie: value }] };
        };
        const preview = await testConnection(provider, draft, creds, {});
        assert.deepEqual(preview, { ok: true, plan: 'trial', balance: { display: '12' }, windows: [{ usedPercent: 2 }] });
        for (const fetch of [
          () => { throw new Error(value); },
          async () => ({ ok: false, error: 'failed ' + value, hint: value }),
          async () => ({ ok: true, plan: 'echo ' + value }),
        ]) {
          const response = await testConnection({ ...provider, fetch }, draft, creds, {});
          assert.equal(response.ok, false);
          assert.doesNotMatch(JSON.stringify(response), /sample-private|secretObj|creds/);
        }
      }
    });
  }
});

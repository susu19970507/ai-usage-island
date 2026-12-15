'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { fixture } = require('./fixtures');
const store = require('../src/store');
const { StorageError } = require('../src/json-file');

// Node-only harness. No Electron import, native windows, service calls or real user files.
function harness(t, settings = {}) {
  const f = fixture(t);
  const filename = require.resolve('../src/main');
  const localRequire = createRequire(filename);
  const handlers = new Map();
  const shown = [];
  const contents = new EventEmitter();
  contents.send = () => {};
  let visible = false;
  const electron = {
    app: { requestSingleInstanceLock: () => false, quit() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} },
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920 } }) },
    BrowserWindow: class {
      constructor(options) {
        assert.equal(options.show, false);
        assert.equal(options.focusable, false);
        this.webContents = contents;
      }
      isDestroyed() { return false; }
      isVisible() { return visible; }
      hide() { visible = false; }
      showInactive() { visible = true; shown.push('inactive'); }
      setAlwaysOnTop() {}
      setIgnoreMouseEvents() {}
      setVisibleOnAllWorkspaces() {}
      setBounds() {}
      loadFile() {}
    },
  };
  const provider = {
    id: 'demo', authModes: [{ id: 'api-key' }],
    fetch: async ({ secret }) => ({ ok: true, plan: 'Example', diagnostic: secret.secret }),
  };
  const account = store.normalizeAccount({ id: 'saved', providerId: provider.id, authMode: 'api-key' });
  const ctx = vm.createContext({
    __dirname: path.dirname(filename), clearTimeout,
    initialConfig: { ...store.DEFAULT_CONFIG, ...settings },
    account, provider,
    require(moduleName) {
      if (moduleName === 'electron') return electron;
      if (moduleName === './store') return {
        ...store,
        loadAccounts: assert.fail,
        checkAccountsFile: () => store.checkAccountsFile(f.accountsFile),
        saveAccounts(list) {
          if (f.failSave) throw new StorageError('simulated write error');
          store.saveAccounts(list, f.accountsFile);
        },
        saveConfig: config => store.saveConfig(config, f.configFile),
      };
      if (moduleName === './secrets') return {
        getSecret: id => f.secretStore.getSecret(id, f.secretsFile),
        setSecret: (id, data) => f.secretStore.setSecret(id, data, f.secretsFile),
      };
      return localRequire(moduleName);
    },
  });
  const run = code => vm.runInContext(code, ctx);
  run(fs.readFileSync(filename, 'utf8'));
  run(`
    config = initialConfig;
    accounts = [account];
    registry = { byId: new Map([[provider.id, provider]]), providers: [provider], errors: [] };
    scheduler = new UsageScheduler({providers: registry.providers, accounts, config, getSecret});
    islandMode = idleMode();
    setupIpc();
  `);
  const invoke = (name, ...args) => handlers.get('island:' + name)({}, ...args);
  return { f, run, invoke, shown, visible: () => visible, loaded: () => contents.emit('did-finish-load') };
}

describe('Island visibility and DND', () => {
  for (const autoHide of [true, false]) {
    for (const pinned of [true, false]) {
      it('restores without focus after fullscreen, autoHide=' + autoHide + ', pinned=' + pinned, t => {
        const h = harness(t, { autoHide, pinned });
        h.run('createWindow()');
        assert.equal(h.visible(), false);
        h.loaded();
        assert.equal(h.run('islandMode'), 'expanded');
        h.run('autoDndActive = true; syncDndVisibility(); peekIsland(6000)');
        assert.equal(h.visible(), false);
        assert.equal(h.run('peekUntil'), 0);
        h.run('autoDndActive = false; syncDndVisibility(); syncDndVisibility()');
        assert.deepEqual(h.shown, ['inactive', 'inactive']);
        assert.equal(h.run('islandMode'), pinned ? 'expanded' : autoHide ? 'hidden' : 'compact');
      });
    }
  }
  it('stays hidden at startup and until both manual and game DND clear', t => {
    const h = harness(t, { manualDnd: true, pinned: true });
    h.run('autoDndActive = true; createWindow()');
    h.loaded();
    h.run('autoDndActive = false; syncDndVisibility()');
    assert.deepEqual(h.shown, []);
    h.run('config.manualDnd = false; syncDndVisibility()');
    assert.deepEqual(h.shown, ['inactive']);
    assert.equal(h.run('islandMode'), 'expanded');
  });
});

describe('Main IPC contracts', () => {
  it('tests saved credentials via the actual IPC handler without returning them', async t => {
    const { f, invoke } = harness(t);
    f.secretStore.setSecret('saved', { secret: 'mock-private' }, f.secretsFile);
    const draft = { providerId: 'demo', id: 'saved', authMode: 'api-key' };
    const result = await invoke('test-account', draft);
    assert.equal(result.ok, true);
    assert.deepEqual(Object.keys(result).sort(), ['ok', 'plan']);
    const baseUrl = 'https://example.invalid';
    assert.equal((await invoke('test-account', { ...draft, baseUrl })).ok, false);
    assert.equal(await invoke('update-account-meta', draft.id, { baseUrl }), false);
  });

  it('rejects saving to an unreadable account list before touching the existing secret', async t => {
    const { f, invoke } = harness(t);
    f.secretStore.setSecret('saved', { secret: 'before' }, f.secretsFile);
    fs.writeFileSync(f.accountsFile, '[broken');
    const response = await invoke('save-account', { id: 'saved', providerId: 'demo', secretInput: 'replacement' });
    assert.equal(response.ok, false);
    assert.match(response.error, /accounts.json/);
    assert.equal(fs.readFileSync(f.accountsFile, 'utf8'), '[broken');
    assert.equal(f.secretStore.getSecret('saved', f.secretsFile).secret, 'before');
  });

  it('leaves the account in place if its secrets file is damaged', async t => {
    const { f, invoke, run } = harness(t);
    store.saveAccounts(run('accounts'), f.accountsFile);
    const before = fs.readFileSync(f.accountsFile);
    fs.writeFileSync(f.secretsFile, '{broken');
    const result = await invoke('delete-account', 'saved');
    assert.equal(result.ok, false);
    assert.match(result.error, /secrets.json/);
    assert.equal(run('accounts.length'), 1);
    assert.deepEqual(fs.readFileSync(f.accountsFile), before);
    assert.equal(fs.readFileSync(f.secretsFile, 'utf8'), '{broken');
  });

  it('restores the previous credential on account write failure and allows a retry', async t => {
    const { f, invoke, run } = harness(t);
    f.secretStore.setSecret('saved', { secret: 'original' }, f.secretsFile);
    f.failSave = true;
    const failed = await invoke('delete-account', 'saved');
    assert.equal(failed.ok, false);
    assert.equal(f.secretStore.getSecret('saved', f.secretsFile).secret, 'original');
    assert.equal(run('accounts.length'), 1);
    f.failSave = false;
    assert.equal(await invoke('delete-account', 'saved'), true);
    assert.equal(f.secretStore.getSecret('saved', f.secretsFile), null);
    assert.equal(run('accounts.length'), 0);
    assert.deepEqual(store.checkAccountsFile(f.accountsFile), []);
  });
});

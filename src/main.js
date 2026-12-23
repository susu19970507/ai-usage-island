'use strict';
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  screen,
  ipcMain,
  shell,
  clipboard,
  dialog,
  globalShortcut,
  net,
  session,
} = require('electron');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// This 2D translucent overlay does not need Chromium's heavyweight GPU process (~200 MB RAM + boot shader init).
if (typeof app?.disableHardwareAcceleration === 'function') app.disableHardwareAcceleration();
if (typeof app?.commandLine?.appendSwitch === 'function') {
  app.commandLine.appendSwitch('disable-features', 'Spellcheck,AutofillServerCommunication');
}

const {
  CONFIG_FILE,
  DEFAULT_CONFIG,
  checkAccountsFile,
  loadConfig,
  saveConfig,
  loadAccounts,
  saveAccounts,
  createAccountId,
  normalizeAccount,
  normalizeLayout,
  normalizeConfig,
  loadCache,
  saveCache,
  DATA_DIR,
} = require('./store');
const { StorageError } = require('./json-file');
const { getSecret, setSecret } = require('./secrets');
const { loadProviders, ensurePluginsDir, USER_PLUGINS_DIR } = require('./providers/registry');
const magpie = require('./magpie');
const { createLocalReader, detectLocalSources } = require('./local-tokens');
const { createQuotaHistoryStore } = require('./quota-history');
const { createGeminiBridgeServer, readBridgeSnapshot } = require('./gemini-bridge');
const getMagpieUsage = magpie.createReader();
let geminiBridge = null;
function resolveExtensionDirs() {
  const dirs = [];
  dirs.push(path.join(DATA_DIR, 'extensions', 'gemini-bridge'));
  dirs.push(path.join(path.dirname(process.execPath), '..', '..', 'extensions', 'gemini-bridge'));
  if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'extensions', 'gemini-bridge'));
  dirs.push(path.join(__dirname, '..', 'extensions', 'gemini-bridge'));
  return [...new Set(dirs.map((d) => path.resolve(d)))];
}
function getPrimaryExtensionDir() {
  for (const dir of resolveExtensionDirs()) {
    if (fs.existsSync(dir)) return dir;
  }
  return path.join(__dirname, '..', 'extensions', 'gemini-bridge');
}
let quotaHistory = null;
function getQuotaHistory() {
  if (!quotaHistory) quotaHistory = createQuotaHistoryStore();
  return quotaHistory;
}
let accountTestModule = null;
function getAccountTest() {
  if (!accountTestModule) accountTestModule = require('./account-test');
  return accountTestModule;
}
const localTokenReaders = {
  codex: createLocalReader('codex'),
  antigravity: createLocalReader('antigravity'),
  claude: createLocalReader('claude'),
  gemini: createLocalReader('gemini'),
  opencode: createLocalReader('opencode'),
};
const magpieLive = magpie.createLiveWatcher(undefined, (live) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('magpie:live', live);
  }
});
const { UsageScheduler } = require('./scheduler');

const WIN_HEIGHT = 720;
const POLL_MS = 55;
const WAKE_DWELL_MS = 120;
const COLLAPSE_DELAY_MS = 380;
const HOTKEY = 'Alt+Shift+U';

let mainWindow = null;
let centerWindow = null;
let pendingCenterNav = null;
let statelessSession = null;
let tray = null;
let scheduler = null;

let config = DEFAULT_CONFIG;
let registry;
let windowReady = false;
let configReadError;
let accountsReadError;
let cacheReadError;
const storageWarnings = new Set();

function warnStorage(error) {
  if (!(error instanceof StorageError)) throw error;
  storageWarnings.add(error.message);
}

// Storage failures must not surface as unhandled IPC rejections or tray exceptions.
function storageHandler(handler) {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      warnStorage(error);
      broadcastUpdate();
      return { ok: false, error: error.message };
    }
  };
}

function persistCache(cache) {
  if (cacheReadError) return;
  try {
    saveCache(cache);
  } catch (error) {
    warnStorage(error);
    cacheReadError = error;
  }
}

function persistAccounts(next, secretChange = null) {
  if (accountsReadError) throw accountsReadError;
  if (secretChange) {
    // Do not remove an account until its credential can also be removed.
    checkAccountsFile();
    const { id, payload } = secretChange;
    const previous = getSecret(id);
    setSecret(id, payload);
    try {
      saveAccounts(next);
    } catch (error) {
      setSecret(id, previous);
      throw error;
    }
  } else {
    saveAccounts(next);
  }
  accounts = next;
  scheduler.setProvidersAndAccounts(registry.providers, accounts, {}, secretChange ? [secretChange.id] : []);
}

let accounts = [];

let islandMode = config.autoHide ? 'hidden' : 'compact';
let islandRect = { x: 160, y: 0, width: 120, height: 6 };
let isIgnoringMouse = true;
let dwellStart = 0;
let collapseTimer = null;
let peekUntil = 0;
let expandGraceUntil = 0;
let pollTimer = null;
let dndTimer = null;
let detectFullscreen = null;
let autoDndActive = false;
let dndClearSince = 0;
let currentTrayTone = null;

// --- Pure-JS crisp anti-aliased PNG tray icon generator ---
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildStatusIconPng(tone) {
  const palette = {
    ok: [34, 197, 94],
    warn: [245, 158, 11],
    danger: [239, 68, 68],
    idle: [100, 116, 139],
  };
  const [cr, cg, cb] = palette[tone] || palette.idle;
  const size = 32;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const px = Math.max(Math.abs(dx) - 5.5, 0);
      const py = Math.abs(dy);
      const capsuleDist = Math.hypot(px, py) - 8.5;
      const dotDist = Math.hypot(dx, dy) - 4.2;

      let r = 0, g = 0, b = 0, a = 0;
      if (capsuleDist < 1) {
        const outerAlpha = Math.max(0, Math.min(1, 0.5 - capsuleDist));
        r = 16; g = 18; b = 26; a = Math.round(outerAlpha * 245);
        if (capsuleDist > -1.3) { r = 72; g = 78; b = 96; }
        if (dotDist < 1) {
          const blend = Math.max(0, Math.min(1, 0.5 - dotDist));
          r = Math.round(r * (1 - blend) + cr * blend);
          g = Math.round(g * (1 - blend) + cg * blend);
          b = Math.round(b * (1 - blend) + cb * blend);
        }
      }
      const off = rowStart + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw);
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
  return nativeImage.createFromBuffer(png, { scaleFactor: 2 });
}

// --- Isolated stateless network fetch (respects Windows system proxy, never overwrites explicit Cookie) ---
function getStatelessSession() {
  if (!statelessSession) {
    statelessSession = session.fromPartition('stateless-fetch');
  }
  return statelessSession;
}

async function proxiedFetch(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    return await net.fetch(url, {
      ...options,
      session: getStatelessSession(),
      credentials: 'omit',
      signal: options.signal || controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

// --- Dynamic Island Geometry & Custom Layout ---
function currentWindowWidth() {
  return config.layout?.columns === 2 ? 700 : 440;
}

function positionWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const display = screen.getPrimaryDisplay();
  const winW = currentWindowWidth();
  const pos = config.layout?.position || 'center';
  let x;
  if (pos === 'left') {
    x = display.bounds.x + 28;
  } else if (pos === 'right') {
    x = display.bounds.x + display.bounds.width - winW - 28;
  } else {
    x = display.bounds.x + Math.round((display.bounds.width - winW) / 2);
  }
  const y = display.bounds.y;
  mainWindow.setBounds({ x, y, width: winW, height: WIN_HEIGHT });
}

function setClickThrough(ignore) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (isIgnoringMouse === ignore) return;
  isIgnoringMouse = ignore;
  mainWindow.setIgnoreMouseEvents(ignore);
}

function idleMode() {
  return config.autoHide ? 'hidden' : 'compact';
}

function setIslandMode(nextMode) {
  if (islandMode === nextMode) return;
  islandMode = nextMode;
  if (nextMode === 'hidden') {
    setClickThrough(true);
  } else if (nextMode === 'expanded') {
    expandGraceUntil = Date.now() + 360;
    const winW = currentWindowWidth();
    const cardW = config.layout?.columns === 2 ? 664 : 404;
    islandRect = {
      x: Math.round((winW - cardW) / 2),
      y: 6,
      width: cardW,
      height: Math.max(islandRect.height || 0, 220),
    };
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('island:mode', { mode: nextMode });
  }
}

function isDndActive() {
  return Boolean(config.manualDnd) || (Boolean(config.gameAutoDnd) && autoDndActive);
}

function syncDndVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (isDndActive()) {
    peekUntil = 0;
    if (collapseTimer) {
      clearTimeout(collapseTimer);
      collapseTimer = null;
    }
    setClickThrough(true);
    if (islandMode !== idleMode()) setIslandMode(idleMode());
    if (mainWindow.isVisible()) mainWindow.hide();
  } else if (windowReady && !mainWindow.isVisible()) {
    if (config.pinned) setIslandMode('expanded');
    positionWindow();
    mainWindow.showInactive();
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
  }
}

function startDndWatcher() {
  const { createWindowsDetector } = require('./dnd');
  detectFullscreen = createWindowsDetector();
  if (!detectFullscreen) return;
  if (dndTimer) clearInterval(dndTimer);
  dndTimer = setInterval(() => {
    if (!config.gameAutoDnd) {
      if (autoDndActive) {
        autoDndActive = false;
        dndClearSince = 0;
        syncDndVisibility();
        updateTray();
      }
      return;
    }
    const res = detectFullscreen();
    const now = Date.now();
    if (res.active) {
      dndClearSince = 0;
      if (!autoDndActive) {
        autoDndActive = true;
        syncDndVisibility();
        updateTray();
      }
    } else if (autoDndActive) {
      if (!dndClearSince) dndClearSince = now;
      if (now - dndClearSince >= 700) {
        autoDndActive = false;
        dndClearSince = 0;
        syncDndVisibility();
        updateTray();
      }
    }
  }, 1000);
}

function peekIsland(durationMs = 4500) {
  if (isDndActive()) return;
  peekUntil = Math.max(peekUntil, Date.now() + durationMs);
  clearTimeout(collapseTimer);
  collapseTimer = null;
  setIslandMode('expanded');
}

function toggleIsland() {
  if (isDndActive()) {
    if (config.manualDnd) {
      applyConfigPatch({ manualDnd: false });
      peekIsland(6000);
    }
    return;
  }
  if (islandMode === 'expanded') {
    peekUntil = 0;
    if (config.pinned) applyConfigPatch({ pinned: false });
    setIslandMode(idleMode());
  } else {
    peekIsland(6000);
  }
}

function startCursorWatcher() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed() || isDndActive()) return;
    const pt = screen.getCursorScreenPoint();
    const bounds = mainWindow.getBounds();
    const lx = pt.x - bounds.x;
    const ly = pt.y - bounds.y;
    const now = Date.now();
    const winW = bounds.width;

    const pad = islandMode === 'expanded' ? 8 : 4;
    const inRect =
      islandRect.width > 0 &&
      lx >= islandRect.x - pad &&
      lx <= islandRect.x + islandRect.width + pad &&
      ly >= Math.max(-2, islandRect.y - pad) &&
      ly <= islandRect.y + islandRect.height + pad;

    if (islandMode === 'hidden') {
      setClickThrough(true);
      const inWakeZone = lx >= winW / 2 - 86 && lx <= winW / 2 + 86 && ly >= -2 && ly <= 8;
      if (inWakeZone) {
        if (!dwellStart) dwellStart = now;
        if (now - dwellStart >= WAKE_DWELL_MS) {
          dwellStart = 0;
          setIslandMode('expanded');
          setClickThrough(false);
        }
      } else {
        dwellStart = 0;
      }
      return;
    }

    if (islandMode === 'compact') {
      setClickThrough(!inRect);
      if (inRect) {
        if (!dwellStart) dwellStart = now;
        if (now - dwellStart >= WAKE_DWELL_MS) {
          dwellStart = 0;
          setIslandMode('expanded');
        }
      } else {
        dwellStart = 0;
      }
      return;
    }

    if (now < expandGraceUntil) {
      setClickThrough(!inRect);
      return;
    }
    setClickThrough(!inRect);
    if (inRect) {
      if (collapseTimer) {
        clearTimeout(collapseTimer);
        collapseTimer = null;
      }
      return;
    }

    if (config.pinned || now < peekUntil) return;

    if (!collapseTimer) {
      collapseTimer = setTimeout(() => {
        collapseTimer = null;
        setIslandMode(idleMode());
      }, COLLAPSE_DELAY_MS);
    }
  }, POLL_MS);
}

// --- Account & Layout Center Window ---
function openAccountCenter(opts = {}) {
  if (centerWindow && !centerWindow.isDestroyed()) {
    centerWindow.focus();
    centerWindow.webContents.send('center:navigate', opts);
    return;
  }

  pendingCenterNav = opts;
  centerWindow = new BrowserWindow({
    width: 920,
    height: 620,
    minWidth: 780,
    minHeight: 520,
    title: '账号与排版中心 - AI 用量灵动岛',
    autoHideMenuBar: true,
    backgroundColor: '#0b0d12',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  centerWindow.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error' || event.level >= 2) {
      process.stderr.write(`[center:${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})\n`);
    }
  });
  hardenWindowNavigation(centerWindow);

  centerWindow.on('closed', () => {
    centerWindow = null;
    pendingCenterNav = null;
  });

  centerWindow.loadFile(path.join(__dirname, 'renderer', 'accounts.html'));
}

function prepareDraft(draft) {
  const provider = registry.byId.get(draft.providerId);
  if (!provider) return { ok: false, error: '未知服务' };
  if (draft.authMode && !provider.authModes.some(m => m.id === draft.authMode)) {
    return { ok: false, error: '不支持此接入方式。' };
  }
  if (draft.id) {
    const current = accounts.find(account => account.id === draft.id);
    if (!current || current.providerId !== provider.id) return { ok: false, error: '账号已变更，请重新选择。' };
    const mode = draft.authMode || provider.authModes[0]?.id;
    if (['cookie', 'api-key'].includes(mode) && !draft.secretInput?.trim() &&
        (current.authMode !== mode || current.baseUrl !== (draft.baseUrl || '').trim())) {
      return { ok: false, error: '更换接入方式或网关后，请重新填写凭据。' };
    }
  }
  const creds = getAccountTest().resolveDraftCredentials(provider, draft, getSecret);
  return creds.ok ? { ok: true, provider, creds } : { ok: false, error: creds.error };
}

// --- Overall Tone, Tray & Broadcast ---
function computeToneAndTooltip(payload) {
  let maxUsed = -1;
  const dndTag = isDndActive() ? '（免打扰中）' : '';
  const lines = [`AI 用量灵动岛${dndTag}`];
  for (const p of payload.providers || []) {
    if (!p.enabled) continue;
    const snap = p.snapshot;
    if (snap?.ok) {
      const parts = [];
      if (snap.balance?.short) parts.push(snap.balance.short);
      if (Array.isArray(snap.windows) && snap.windows.length > 0) {
        for (const w of snap.windows.slice(0, 2)) {
          if (typeof w.usedPercent === 'number' && w.usedPercent > maxUsed) maxUsed = w.usedPercent;
          const usage = Number.isFinite(w.usedPercent)
            ? Math.round(w.usedPercent) + '%'
            : (w.valueLabel || (Number.isFinite(w.remainingAmount) ? '余 ' + w.remainingAmount : ''));
          if (usage) parts.push(`${w.title} ${usage}`);
        }
      }
      lines.push(`${p.name}: ${parts.join(' · ') || '在线'}`);
    } else if (snap?.error) {
      lines.push(`${p.name}: ${snap.error}`);
    } else {
      lines.push(`${p.name}: 同步中…`);
    }
  }
  const dangerThr = config.alertThresholdPercent || 85;
  const warnThr = Math.min(60, Math.max(40, dangerThr - 15));
  const tone = maxUsed < 0
    ? ((payload.providers || []).some((p) => p.enabled && p.snapshot?.ok) ? 'ok' : 'idle')
    : maxUsed >= dangerThr ? 'danger' : maxUsed >= warnThr ? 'warn' : 'ok';
  return { tone, tooltip: lines.join('\n') };
}

function updateTray(payload) {
  if (!tray) return;
  const { tone, tooltip } = computeToneAndTooltip(payload || scheduler.getPayload());
  if (tone !== currentTrayTone) {
    currentTrayTone = tone;
    tray.setImage(buildStatusIconPng(tone));
  }
  tray.setToolTip(tooltip.slice(0, 127));
  rebuildTrayMenu();
}

function rebuildTrayMenu() {
  if (!tray) return;
  const intervals = [
    { label: '每 1 分钟', sec: 60 },
    { label: '每 3 分钟（推荐）', sec: 180 },
    { label: '每 5 分钟', sec: 300 },
    { label: '每 10 分钟', sec: 600 },
  ];
  const menu = Menu.buildFromTemplate([
    { label: `展开 / 收起灵动岛 (${HOTKEY})`, click: () => toggleIsland() },
    { label: '立即刷新全部', click: () => scheduler.refreshAll({ manual: true }) },
    { type: 'separator' },
    { label: '添加 / 管理账号…', click: () => openAccountCenter({ tab: 'add' }) },
    { label: '灵动岛自定义排版…', click: () => openAccountCenter({ tab: 'layout' }) },
    { type: 'separator' },
    {
      label: '自动隐藏模式',
      type: 'checkbox',
      checked: Boolean(config.autoHide),
      click: (item) => applyConfigPatch({ autoHide: item.checked }),
    },
    {
      label: '游戏 / 全屏自动免打扰',
      type: 'checkbox',
      checked: Boolean(config.gameAutoDnd),
      click: (item) => applyConfigPatch({ gameAutoDnd: item.checked }),
    },
    {
      label: '立即开启免打扰（暂停显示）',
      type: 'checkbox',
      checked: Boolean(config.manualDnd),
      click: (item) => applyConfigPatch({ manualDnd: item.checked }),
    },
    {
      label: '固定展开',
      type: 'checkbox',
      checked: Boolean(config.pinned),
      click: (item) => applyConfigPatch({ pinned: item.checked }),
    },
    {
      label: '刷新频率',
      submenu: intervals.map((it) => ({
        label: it.label,
        type: 'radio',
        checked: config.refreshIntervalSec === it.sec,
        click: () => applyConfigPatch({ refreshIntervalSec: it.sec }),
      })),
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: Boolean(config.autoStart),
      click: (item) => applyConfigPatch({ autoStart: item.checked }),
    },
    { type: 'separator' },
    { label: '打开插件目录', click: () => shell.openPath(ensurePluginsDir()) },
    { label: '重新加载插件', click: storageHandler(reloadAllPlugins) },
    { label: '打开 Gemini 伴侣扩展目录', click: () => shell.openPath(getPrimaryExtensionDir()) },
    {
      label: '复制伴侣扩展配对令牌',
      click: () => {
        if (geminiBridge) clipboard.writeText(geminiBridge.getAuth().token);
      },
    },
    ...Array.from(storageWarnings, label => ({ label, enabled: false })),
    { label: '打开配置目录', click: () => shell.openPath(DATA_DIR) },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function applyAutoStart(enabled) {
  try {
    if (app.isPackaged) {
      const exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        path: exePath,
        args: [],
      });
    } else {
      const appPath = app.getAppPath();
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        path: process.execPath,
        args: [appPath.includes(' ') ? `"${appPath}"` : appPath],
      });
    }
  } catch {
    // Ignore on unsupported environments.
  }
}

function applyConfigPatch(patch) {
  const prevAutoHide = config.autoHide;
  const prevPinned = config.pinned;
  const prevAutoStart = config.autoStart;
  const prevCols = config.layout?.columns;
  const prevPos = config.layout?.position;

  const next = normalizeConfig({
    ...config,
    ...patch,
    layout: patch.layout
      ? normalizeLayout({ ...(config.layout || {}), ...patch.layout })
      : config.layout,
  });
  try {
    if (configReadError) throw configReadError;
    saveConfig(next);
  } catch (error) {
    warnStorage(error);
    broadcastUpdate();
    return;
  }
  config = next;

  if (config.autoStart !== prevAutoStart) applyAutoStart(config.autoStart);

  if (config.layout?.columns !== prevCols || config.layout?.position !== prevPos) {
    positionWindow();
  }

  if (config.pinned && !prevPinned) {
    setIslandMode('expanded');
  } else if (!config.pinned && prevPinned && islandMode === 'expanded') {
    peekUntil = Date.now() + 800;
  }

  if (config.autoHide !== prevAutoHide && islandMode !== 'expanded') {
    setIslandMode(idleMode());
  }

  syncDndVisibility();
  scheduler.updateConfig(config);
  rebuildTrayMenu();
}

function buildFullPayload(schedulerPayload) {
  return {
    ...(schedulerPayload || scheduler.getPayload()),
    catalog: registry.catalog,
    categories: registry.categories,
    pluginErrors: registry.errors,
    storageWarning: [...storageWarnings].join(' '),
    mode: islandMode,
  };
}

function broadcastUpdate(schedulerPayload) {
  const full = buildFullPayload(schedulerPayload);
  if (backgroundStarted) getQuotaHistory().recordPayload(full);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('usage:update', full);
  }
  if (centerWindow && !centerWindow.isDestroyed()) {
    centerWindow.webContents.send('usage:update', full);
  }
  updateTray(full);
}

function reloadAllPlugins() {
  if (accountsReadError) throw accountsReadError;
  const next = loadProviders(USER_PLUGINS_DIR);
  accounts = loadAccounts({ config, customProviders: next.providers, onWarning: warnStorage });
  registry = next;
  scheduler.setProvidersAndAccounts(registry.providers, accounts);
  return { count: registry.providers.length, errors: registry.errors };
}

let backgroundStarted = false;
function startBackgroundServices() {
  if (backgroundStarted) return;
  backgroundStarted = true;
  startDndWatcher();
  if (detectFullscreen && config.gameAutoDnd && detectFullscreen().active) {
    autoDndActive = true;
    syncDndVisibility();
    updateTray();
  }
  if (scheduler && typeof scheduler.start === 'function') scheduler.start();
  magpieLive.start();
  if (!geminiBridge) {
    geminiBridge = createGeminiBridgeServer({
      extensionDirs: resolveExtensionDirs(),
      onSnapshot: () => {
        if (!scheduler) return;
        for (const acc of accounts) {
          if (acc.enabled && acc.providerId === 'gemini') {
            scheduler.refreshAccount(acc.id, { manual: true });
          }
        }
      },
    });
    geminiBridge.start();
  }
}

function hardenWindowNavigation(win) {
  const wc = win?.webContents;
  if (!wc) return;
  if (typeof wc.setWindowOpenHandler === 'function') {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  }
  if (typeof wc.on === 'function') {
    wc.on('will-navigate', (event, url) => {
      if (typeof url === 'string' && !url.startsWith('file://')) event.preventDefault();
    });
  }
}

function createWindow() {
  const winW = currentWindowWidth();
  mainWindow = new BrowserWindow({
    width: winW,
    height: WIN_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setIgnoreMouseEvents(true);
  positionWindow();

  mainWindow.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error' || event.level >= 2) {
      process.stderr.write(`[renderer:${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})\n`);
    }
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    process.stderr.write(`[renderer-gone] ${JSON.stringify(details)}\n`);
  });
  hardenWindowNavigation(mainWindow);

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.webContents.once('did-finish-load', () => {
    windowReady = true;
    broadcastUpdate(scheduler.getPayload());
    syncDndVisibility();
    if (!isDndActive() && !config.pinned) peekIsland(4200);
    if (typeof setTimeout === 'function' && scheduler) {
      setTimeout(startBackgroundServices, 220);
    }
  });
}

function setupIpc() {
  const handleStorage = (channel, handler) => ipcMain.handle(channel, storageHandler(handler));
  ipcMain.handle('island:get-state', (event) => {
    const payload = buildFullPayload(scheduler.getPayload());
    if (centerWindow && !centerWindow.isDestroyed() && event.sender === centerWindow.webContents && pendingCenterNav) {
      payload.initialNav = pendingCenterNav;
      pendingCenterNav = null;
    }
    return payload;
  });

  ipcMain.handle('island:magpie-usage', () => getMagpieUsage());
  ipcMain.handle('island:magpie-live', () => magpieLive.getSnapshot());
  ipcMain.handle('island:local-sources', () => detectLocalSources());
  ipcMain.handle('island:quota-trend', (_e, providerId, selectedSlot) => {
    const pid = String(providerId || 'gemini');
    const activeIds = accounts.filter((a) => a.enabled && a.providerId === pid).map((a) => a.id);
    const slot = Number.isInteger(selectedSlot) ? selectedSlot : 0;
    return getQuotaHistory().getProviderTrend(pid, Date.now(), activeIds, slot);
  });
  ipcMain.handle('island:eta-map', () => getQuotaHistory().getEtaMap());
  ipcMain.handle('island:save-export', async (_e, { defaultName, content, ext } = {}) => {
    try {
      if (typeof content !== 'string' || !content.length) return { ok: false, error: '内容为空' };
      const safeExt = ext === 'md' ? 'md' : 'csv';
      const safeName = String(defaultName || `ai-usage-report.${safeExt}`).replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 80);
      const res = await dialog.showSaveDialog({
        title: safeExt === 'md' ? '导出 Markdown 报告' : '导出 CSV 用量账单',
        defaultPath: safeName,
        filters: safeExt === 'md'
          ? [{ name: 'Markdown', extensions: ['md'] }]
          : [{ name: 'CSV 表格', extensions: ['csv'] }],
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(res.filePath, content, 'utf8');
      return { ok: true };
    } catch {
      return { ok: false, error: '保存文件失败' };
    }
  });
  ipcMain.handle('island:local-tokens', (_e, source) => {
    const reader = localTokenReaders[source];
    if (reader) return reader();
    return getMagpieUsage();
  });
  ipcMain.handle('island:refresh-all', () => scheduler.refreshAll({ manual: true }));
  ipcMain.handle('island:refresh-provider', (_e, accountId) => scheduler.refreshAccount(accountId, { manual: true }));
  ipcMain.handle('island:update-config', (_e, patch) => {
    applyConfigPatch(patch || {});
    return config;
  });
  ipcMain.handle('island:open-account-center', (_e, opts) => {
    openAccountCenter(opts || {});
    return true;
  });

  handleStorage('island:test-account', (_e, draft = {}) => {
    const prepared = prepareDraft(draft);
    if (!prepared.ok) return prepared;
    return getAccountTest().testConnection(prepared.provider, draft, prepared.creds, { fetch: proxiedFetch, config });
  });

  handleStorage('island:save-account', async (_e, draft = {}) => {
    const prepared = prepareDraft(draft);
    if (!prepared.ok) return prepared;
    const { provider, creds } = prepared;
    const authMode = draft.authMode || provider.authModes[0]?.id || 'auto';
    const original = draft.id && accounts.find(a => a.id === draft.id);
    let preview = null;
    if (authMode === 'api-key' || authMode === 'cookie') {
      const check = await getAccountTest().testConnection(provider, draft, creds, { fetch: proxiedFetch, config });
      if (!check.ok) return { ok: false, error: check.error };
      preview = { plan: check.plan, balance: check.balance, windows: check.windows };
    }

    if (draft.id && !accounts.includes(original)) return { ok: false, error: '账号已变更，请重新选择。' };
    const isEdit = Boolean(original);
    const accountId = isEdit ? draft.id : createAccountId(provider.id);
    const updatedAcc = normalizeAccount({
      id: accountId,
      providerId: provider.id,
      label: (draft.label || '').trim() || provider.name,
      region: draft.region || '',
      authMode,
      baseUrl: draft.baseUrl || '',
      localPath: draft.localPath || '',
      enabled: true,
      pinned: Boolean(draft.pinned),
    });

    const next = isEdit
      ? accounts.map(a => a.id === accountId ? { ...a, ...updatedAcc, enabled: a.enabled } : a)
      : [...accounts, updatedAcc];
    const replaceSecret = creds.hasNewSecret || (isEdit && original.authMode !== authMode);
    persistAccounts(next, replaceSecret ? { id: accountId, payload: creds.secretObj } : null);
    await scheduler.refreshAccount(accountId, { manual: true });
    if (accounts.some(a => a.id === accountId && a.enabled)) peekIsland(5000);
    return { ok: true, id: accountId, preview };
  });

  handleStorage('island:delete-account', (_e, accountId) => {
    if (!accounts.some(a => a.id === accountId)) return false;
    persistAccounts(accounts.filter(a => a.id !== accountId), { id: accountId, payload: null });
    return true;
  });

  handleStorage('island:reorder-accounts', (_e, orderedIds) => {
    if (!Array.isArray(orderedIds)) return false;
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const next = [];
    for (const id of orderedIds) {
      if (byId.has(id)) {
        next.push(byId.get(id));
        byId.delete(id);
      }
    }
    for (const rest of byId.values()) next.push(rest);
    persistAccounts(next);
    if (config.layout?.groupByCategory) applyConfigPatch({ layout: { groupByCategory: false } });
    return true;
  });

  handleStorage('island:update-account-meta', async (_e, accountId, patch = {}) => {
    // Connection changes must pass through the account form and credential check.
    if (Object.keys(patch).some(key => !['label', 'pinned', 'enabled'].includes(key))) return false;
    let reEnabled = false;
    const next = accounts.map((a) => {
      if (a.id !== accountId) return a;
      if (patch.enabled === true && a.enabled === false) reEnabled = true;
      return normalizeAccount({ ...a, ...patch, id: a.id, providerId: a.providerId });
    });
    persistAccounts(next);
    if (reEnabled) await scheduler.refreshAccount(accountId, { manual: true });
    return true;
  });

  handleStorage('island:reload-plugins', () => reloadAllPlugins());
  ipcMain.handle('island:open-plugins-dir', () => shell.openPath(ensurePluginsDir()));
  ipcMain.handle('island:open-external', (_e, url) => {
    if (typeof url === 'string' && /^https:\/\//i.test(url)) return shell.openExternal(url);
    return false;
  });
  ipcMain.handle('island:copy-text', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
  ipcMain.handle('island:read-clipboard', () => clipboard.readText());
  ipcMain.handle('island:copy-statusline-snippet', () => {
    const unpackedDir = __dirname.replace(/([\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
    const unpackedScript = path.join(unpackedDir, 'capture-statusline.js');
    const scriptPath = unpackedDir !== __dirname && fs.existsSync(unpackedScript)
      ? unpackedScript
      : path.join(__dirname, 'capture-statusline.js');
    const snippet = JSON.stringify(
      {
        statusLine: {
          type: 'command',
          command: `node "${scriptPath}"`,
          enabled: true,
          stack_with_default: true,
        },
      },
      null,
      2
    );
    clipboard.writeText(snippet);
    return snippet;
  });

  ipcMain.on('island:rect', (_e, rect) => {
    if (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
      islandRect = rect;
    }
  });

  ipcMain.on('island:request-state', (_e, mode) => {
    if (mode === 'expanded') {
      peekIsland(5500);
    } else if (mode === 'compact' || mode === 'hidden') {
      setIslandMode(mode);
    }
  });
}

// Single-instance guard
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    peekIsland(5000);
  });

  app.whenReady().then(() => {
    try {
      config = loadConfig();
      try {
        if (fs.existsSync(CONFIG_FILE)) {
          const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, ''));
          if (raw && typeof raw === 'object' && !Array.isArray(raw) &&
              (raw.alertThresholdPercent === undefined || raw.notifyOnReset === undefined)) {
            saveConfig(config);
          }
        }
      } catch {
        // Non-fatal: defaults are already active in memory.
      }
    } catch (error) {
      warnStorage(error);
      configReadError = error;
    }
    islandMode = idleMode();
    registry = loadProviders(USER_PLUGINS_DIR);
    try {
      accounts = loadAccounts({ config, customProviders: registry.providers, onWarning: warnStorage });
    } catch (error) {
      warnStorage(error);
      accountsReadError = error;
    }
    let cache = {};
    try {
      cache = loadCache();
    } catch (error) {
      warnStorage(error);
      cacheReadError = error;
    }

    scheduler = new UsageScheduler({
      providers: registry.providers,
      accounts,
      config,
      fetchFn: proxiedFetch,
      getSecret,
      extraCtx: {
        readBridgeSnapshot: () => (geminiBridge ? geminiBridge.readSnapshot() : readBridgeSnapshot()),
      },
      cache,
      onSaveCache: persistCache,
    });

    scheduler.on('update', broadcastUpdate);
    scheduler.on('alert', (alert) => {
      if (isDndActive()) return;
      peekIsland(6000);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('usage:alert', alert);
      }
    });

    // Show cached Dynamic Island UI first so first-paint never waits on Tray, koffi, DPAPI, or agy CLI.
    setupIpc();
    createWindow();
    startCursorWatcher();

    tray = new Tray(buildStatusIconPng('idle'));
    tray.setToolTip('AI 用量灵动岛');
    tray.on('click', () => toggleIsland());
    rebuildTrayMenu();

    globalShortcut.register(HOTKEY, () => toggleIsland());

    screen.on('display-metrics-changed', positionWindow);
    screen.on('display-added', positionWindow);
    screen.on('display-removed', positionWindow);

    // Safety fallback in case did-finish-load takes longer than expected.
    setTimeout(startBackgroundServices, 1200);
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (pollTimer) clearInterval(pollTimer);
    if (dndTimer) clearInterval(dndTimer);
    if (scheduler) scheduler.stop();
    magpieLive.stop();
    if (geminiBridge) geminiBridge.stop();
    if (quotaHistory) quotaHistory.stop();
    Object.values(localTokenReaders).forEach((reader) => reader.stop());
  });

  app.on('window-all-closed', (e) => {
    e.preventDefault();
  });
}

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
  globalShortcut,
  net,
  session,
} = require('electron');
const path = require('path');
const zlib = require('zlib');

const {
  loadConfig,
  saveConfig,
  loadAccounts,
  saveAccounts,
  createAccountId,
  normalizeAccount,
  normalizeLayout,
  loadCache,
  saveCache,
  DATA_DIR,
} = require('./store');
const { getSecret, setSecret, deleteSecret } = require('./secrets');
const { loadProviders, ensurePluginsDir, USER_PLUGINS_DIR } = require('./providers/registry');
const { extractRequestMeta, diagnoseExtractionFailure } = require('./providers/http-utils');
const { createWindowsDetector } = require('./dnd');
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

let config = loadConfig();
let registry = loadProviders(USER_PLUGINS_DIR);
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
    const cardW = config.layout?.columns === 2 ? 656 : 396;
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
  } else if (!mainWindow.isVisible()) {
    positionWindow();
    mainWindow.showInactive();
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
  }
}

function startDndWatcher() {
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
      sandbox: false,
    },
  });

  centerWindow.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error' || event.level >= 2) {
      process.stderr.write(`[center:${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})\n`);
    }
  });

  centerWindow.on('closed', () => {
    centerWindow = null;
    pendingCenterNav = null;
  });

  centerWindow.loadFile(path.join(__dirname, 'renderer', 'accounts.html'));
}

// --- Account Validation & Secret Resolution ---
function resolveDraftCredentials(provider, draft) {
  const authMode = draft.authMode || provider.authModes[0]?.id || 'auto';
  const modeMeta = provider.authModes.find((m) => m.id === authMode) || provider.authModes[0];
  const rawInput = String(draft.secretInput || '').trim();

  if (authMode === 'local' || authMode === 'auto') {
    return { ok: true, secretObj: null, hasNewSecret: false };
  }

  if (!rawInput && draft.id) {
    const existing = getSecret(draft.id);
    if (existing && existing.secret) {
      return { ok: true, secretObj: existing, hasNewSecret: false };
    }
  }

  if (authMode === 'cookie') {
    const meta = extractRequestMeta(rawInput);
    if (!meta.cookie) {
      return { ok: false, error: diagnoseExtractionFailure(rawInput) };
    }
    if (typeof modeMeta?.validateCookie === 'function' && !modeMeta.validateCookie(meta.cookie)) {
      return { ok: false, error: modeMeta.missingCookieMsg || 'Cookie 中缺少必需的登录字段' };
    }
    return {
      ok: true,
      secretObj: { secret: meta.cookie, userAgent: meta.userAgent || '' },
      hasNewSecret: true,
    };
  }

  if (!rawInput) {
    return { ok: false, error: '请填写 API Key / Token' };
  }
  return {
    ok: true,
    secretObj: { secret: rawInput, userAgent: '' },
    hasNewSecret: true,
  };
}

async function runAccountTest(draft) {
  const provider = registry.byId.get(draft.providerId);
  if (!provider) return { ok: false, error: `未知服务类型：${draft.providerId}` };

  const creds = resolveDraftCredentials(provider, draft);
  if (!creds.ok) return { ok: false, error: creds.error };

  const tempAccount = normalizeAccount({
    id: draft.id || `test-${draft.providerId}`,
    providerId: draft.providerId,
    label: draft.label || provider.name,
    region: draft.region || '',
    authMode: draft.authMode || provider.authModes[0]?.id || 'auto',
    baseUrl: draft.baseUrl || '',
    localPath: draft.localPath || '',
    enabled: true,
    pinned: Boolean(draft.pinned),
  });

  try {
    const res = await provider.fetch({
      fetch: proxiedFetch,
      config,
      account: tempAccount,
      secret: creds.secretObj,
    });
    if (!res.ok) {
      return { ok: false, error: res.error || '验证未通过', hint: res.hint || '' };
    }
    return { ok: true, plan: res.plan, balance: res.balance, windows: res.windows, creds };
  } catch (err) {
    return { ok: false, error: err?.message || '请求失败' };
  }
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
          if (w.usedPercent > maxUsed) maxUsed = w.usedPercent;
          parts.push(`${w.title} ${Math.round(w.usedPercent)}%`);
        }
      }
      lines.push(`${p.name}: ${parts.join(' · ') || '在线'}`);
    } else if (snap?.error) {
      lines.push(`${p.name}: ${snap.error}`);
    } else {
      lines.push(`${p.name}: 同步中…`);
    }
  }
  const tone = maxUsed < 0
    ? ((payload.providers || []).some((p) => p.enabled && p.snapshot?.ok) ? 'ok' : 'idle')
    : maxUsed >= 85 ? 'danger' : maxUsed >= 60 ? 'warn' : 'ok';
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
    { label: '重新加载插件', click: () => reloadAllPlugins() },
    { label: '打开配置目录', click: () => shell.openPath(DATA_DIR) },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function applyAutoStart(enabled) {
  try {
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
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

  config = {
    ...config,
    ...patch,
    layout: patch.layout
      ? normalizeLayout({ ...(config.layout || {}), ...patch.layout })
      : config.layout,
  };
  saveConfig(config);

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
    mode: islandMode,
  };
}

function broadcastUpdate(schedulerPayload) {
  const full = buildFullPayload(schedulerPayload);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('usage:update', full);
  }
  if (centerWindow && !centerWindow.isDestroyed()) {
    centerWindow.webContents.send('usage:update', full);
  }
  updateTray(full);
}

function reloadAllPlugins() {
  registry = loadProviders(USER_PLUGINS_DIR);
  accounts = loadAccounts({ config, customProviders: registry.providers });
  scheduler.setProvidersAndAccounts(registry.providers, accounts, loadCache());
  broadcastUpdate(scheduler.getPayload());
  return { count: registry.providers.length, errors: registry.errors };
}

function createWindow() {
  const winW = currentWindowWidth();
  mainWindow = new BrowserWindow({
    width: winW,
    height: WIN_HEIGHT,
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
      sandbox: false,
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

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.webContents.once('did-finish-load', () => {
    broadcastUpdate(scheduler.getPayload());
    if (isDndActive()) {
      syncDndVisibility();
    } else if (config.pinned) {
      setIslandMode('expanded');
    } else {
      peekIsland(4200);
    }
  });
}

function setupIpc() {
  ipcMain.handle('island:get-state', (event) => {
    const payload = buildFullPayload(scheduler.getPayload());
    if (centerWindow && !centerWindow.isDestroyed() && event.sender === centerWindow.webContents && pendingCenterNav) {
      payload.initialNav = pendingCenterNav;
      pendingCenterNav = null;
    }
    return payload;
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

  ipcMain.handle('island:test-account', (_e, draft) => runAccountTest(draft || {}));

  ipcMain.handle('island:save-account', async (_e, draft = {}) => {
    const provider = registry.byId.get(draft.providerId);
    if (!provider) return { ok: false, error: `未知服务：${draft.providerId}` };

    const authMode = draft.authMode || provider.authModes[0]?.id || 'auto';
    const creds = resolveDraftCredentials(provider, draft);
    if (!creds.ok) return { ok: false, error: creds.error };

    let preview = null;
    if (authMode === 'api-key' || authMode === 'cookie') {
      const check = await runAccountTest(draft);
      if (!check.ok) return { ok: false, error: check.error };
      preview = { plan: check.plan, balance: check.balance, windows: check.windows };
    }

    const isEdit = Boolean(draft.id && accounts.some((a) => a.id === draft.id));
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

    if (creds.hasNewSecret && creds.secretObj) {
      setSecret(accountId, creds.secretObj);
    }

    if (isEdit) {
      accounts = accounts.map((a) => (a.id === accountId ? { ...a, ...updatedAcc, enabled: a.enabled } : a));
    } else {
      accounts = [...accounts, updatedAcc];
    }
    saveAccounts(accounts);
    scheduler.setProvidersAndAccounts(registry.providers, accounts, loadCache());
    await scheduler.refreshAccount(accountId, { manual: true });
    peekIsland(5000);
    return { ok: true, id: accountId, preview };
  });

  ipcMain.handle('island:delete-account', (_e, accountId) => {
    accounts = accounts.filter((a) => a.id !== accountId);
    saveAccounts(accounts);
    deleteSecret(accountId);
    scheduler.setProvidersAndAccounts(registry.providers, accounts, loadCache());
    return true;
  });

  ipcMain.handle('island:reorder-accounts', (_e, orderedIds) => {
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
    accounts = next;
    saveAccounts(accounts);
    // Switch out of category grouping automatically if user manually drags to reorder
    if (config.layout?.groupByCategory) {
      config = { ...config, layout: normalizeLayout({ ...config.layout, groupByCategory: false }) };
      saveConfig(config);
    }
    scheduler.setProvidersAndAccounts(registry.providers, accounts, loadCache());
    return true;
  });

  ipcMain.handle('island:update-account-meta', async (_e, accountId, patch = {}) => {
    let reEnabled = false;
    accounts = accounts.map((a) => {
      if (a.id !== accountId) return a;
      if (patch.enabled === true && a.enabled === false) reEnabled = true;
      return normalizeAccount({ ...a, ...patch, id: a.id, providerId: a.providerId });
    });
    saveAccounts(accounts);
    scheduler.setProvidersAndAccounts(registry.providers, accounts, loadCache());
    if (reEnabled) await scheduler.refreshAccount(accountId, { manual: true });
    return true;
  });

  ipcMain.handle('island:reload-plugins', () => reloadAllPlugins());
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
    const scriptPath = path.join(__dirname, 'capture-statusline.js');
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
    registry = loadProviders(USER_PLUGINS_DIR);
    accounts = loadAccounts({ config, customProviders: registry.providers });

    scheduler = new UsageScheduler({
      providers: registry.providers,
      accounts,
      config,
      fetchFn: proxiedFetch,
      getSecret,
      cache: loadCache(),
      onSaveCache: saveCache,
    });

    scheduler.on('update', broadcastUpdate);
    scheduler.on('alert', (alert) => {
      peekIsland(6000);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('usage:alert', alert);
      }
    });

    tray = new Tray(buildStatusIconPng('idle'));
    tray.setToolTip('AI 用量灵动岛');
    tray.on('click', () => toggleIsland());
    rebuildTrayMenu();

    setupIpc();
    startDndWatcher();
    if (detectFullscreen && config.gameAutoDnd && detectFullscreen().active) {
      autoDndActive = true;
    }
    createWindow();
    startCursorWatcher();
    scheduler.start();

    globalShortcut.register(HOTKEY, () => toggleIsland());

    screen.on('display-metrics-changed', positionWindow);
    screen.on('display-added', positionWindow);
    screen.on('display-removed', positionWindow);
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (pollTimer) clearInterval(pollTimer);
    if (dndTimer) clearInterval(dndTimer);
    if (scheduler) scheduler.stop();
  });

  app.on('window-all-closed', (e) => {
    e.preventDefault();
  });
}

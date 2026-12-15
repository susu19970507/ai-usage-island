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

const { loadConfig, saveConfig, loadCache, saveCache, DATA_DIR } = require('./store');
const { loadProviders, ensurePluginsDir, USER_PLUGINS_DIR } = require('./providers/registry');
const { createWindowsDetector } = require('./dnd');
const {
  extractCookieHeader,
  hasGoogleAuthCookie,
  diagnoseExtractionFailure,
  saveManualCookie,
  clearManualCookie,
  fetchGemini,
} = require('./providers/gemini');
const { UsageScheduler } = require('./scheduler');

const WIN_WIDTH = 440;
const WIN_HEIGHT = 680;
const POLL_MS = 55;
const WAKE_DWELL_MS = 120;
const COLLAPSE_DELAY_MS = 380;
const HOTKEY = 'Alt+Shift+U';

let mainWindow = null;
let geminiSetupWindow = null;
let statelessSession = null;
let tray = null;
let scheduler = null;
let config = loadConfig();
let pluginErrors = [];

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

// --- Pure-JS crisp anti-aliased PNG tray icon generator (zero external assets) ---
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
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      // Draw a rounded Dynamic Island black capsule with colored status core
      const px = Math.max(Math.abs(dx) - 5.5, 0);
      const py = Math.abs(dy);
      const capsuleDist = Math.hypot(px, py) - 8.5;
      const dotDist = Math.hypot(dx, dy) - 4.2;

      let r = 0, g = 0, b = 0, a = 0;
      if (capsuleDist < 1) {
        const outerAlpha = Math.max(0, Math.min(1, 0.5 - capsuleDist));
        r = 16; g = 18; b = 26; a = Math.round(outerAlpha * 245);
        // Subtle light rim
        if (capsuleDist > -1.3) {
          r = 72; g = 78; b = 96;
        }
        // Colored glowing core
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw);
  const png = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
  return nativeImage.createFromBuffer(png, { scaleFactor: 2 });
}

// --- Native Gemini cookie setup dialog (avoids Google blocking embedded Electron login) ---
function openGeminiSetupWindow() {
  if (geminiSetupWindow && !geminiSetupWindow.isDestroyed()) {
    geminiSetupWindow.focus();
    return;
  }

  geminiSetupWindow = new BrowserWindow({
    width: 550,
    height: 500,
    title: '配置 Gemini 用量凭证',
    autoHideMenuBar: true,
    resizable: true,
    backgroundColor: '#0d0f15',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  geminiSetupWindow.on('closed', () => {
    geminiSetupWindow = null;
  });

  geminiSetupWindow.loadFile(path.join(__dirname, 'renderer', 'gemini-setup.html'));
}

// --- Network helper (uses an isolated stateless Electron session with credentials:'omit'
// so Windows system proxy works AND Chromium's cookie jar never overwrites explicit Cookie headers) ---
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

// --- Positioning & click-through ---
function positionWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const display = screen.getPrimaryDisplay();
  const x = display.bounds.x + Math.round((display.bounds.width - WIN_WIDTH) / 2);
  const y = display.bounds.y;
  mainWindow.setBounds({ x, y, width: WIN_WIDTH, height: WIN_HEIGHT });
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
    expandGraceUntil = Date.now() + 350;
    // Pre-seed expanded hit area while CSS spring animation starts.
    islandRect = {
      x: Math.round((WIN_WIDTH - 392) / 2),
      y: 6,
      width: 392,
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
      // Brief settle so quick Alt-Tab transitions don't flicker the island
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
    // Pressing hotkey or clicking tray while in manual DND exits manual DND so user can see usage
    if (config.manualDnd) {
      applyConfigPatch({ manualDnd: false });
      peekIsland(6000);
    }
    return;
  }
  if (islandMode === 'expanded') {
    peekUntil = 0;
    if (config.pinned) {
      applyConfigPatch({ pinned: false });
    }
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

    const pad = islandMode === 'expanded' ? 8 : 4;
    const inRect =
      islandRect.width > 0 &&
      lx >= islandRect.x - pad &&
      lx <= islandRect.x + islandRect.width + pad &&
      ly >= Math.max(-2, islandRect.y - pad) &&
      ly <= islandRect.y + islandRect.height + pad;

    if (islandMode === 'hidden') {
      setClickThrough(true);
      const inWakeZone = lx >= WIN_WIDTH / 2 - 86 && lx <= WIN_WIDTH / 2 + 86 && ly >= -2 && ly <= 8;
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

    // Expanded state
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

    if (config.pinned || now < peekUntil) {
      return;
    }

    if (!collapseTimer) {
      collapseTimer = setTimeout(() => {
        collapseTimer = null;
        setIslandMode(idleMode());
      }, COLLAPSE_DELAY_MS);
    }
  }, POLL_MS);
}

// --- Overall tone & Tray ---
function computeToneAndTooltip(payload) {
  let maxUsed = -1;
  const dndTag = isDndActive() ? '（免打扰中）' : '';
  const lines = [`AI 用量灵动岛${dndTag}`];
  for (const p of payload.providers || []) {
    if (!p.enabled) continue;
    const snap = p.snapshot;
    if (snap?.ok && Array.isArray(snap.windows) && snap.windows.length > 0) {
      const summary = snap.windows
        .slice(0, 2)
        .map((w) => {
          if (w.usedPercent > maxUsed) maxUsed = w.usedPercent;
          return `${w.title} ${Math.round(w.usedPercent)}%`;
        })
        .join(' · ');
      lines.push(`${p.name}: ${summary}`);
    } else if (snap?.error) {
      lines.push(`${p.name}: ${snap.error}`);
    } else {
      lines.push(`${p.name}: 同步中…`);
    }
  }
  const tone = maxUsed < 0 ? 'idle' : maxUsed >= 85 ? 'danger' : maxUsed >= 60 ? 'warn' : 'ok';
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
    { label: '配置 Gemini 凭证…', click: () => openGeminiSetupWindow() },
    {
      label: '清除 Gemini 凭证',
      click: () => {
        clearManualCookie();
        scheduler.refreshProvider('gemini', { manual: true });
      },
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
    // Ignore on platforms/environments where login items are unsupported.
  }
}

function applyConfigPatch(patch) {
  const prevAutoHide = config.autoHide;
  const prevPinned = config.pinned;
  const prevAutoStart = config.autoStart;

  config = {
    ...config,
    ...patch,
    enabledProviders: patch.enabledProviders
      ? { ...config.enabledProviders, ...patch.enabledProviders }
      : config.enabledProviders,
  };
  saveConfig(config);

  if (config.autoStart !== prevAutoStart) {
    applyAutoStart(config.autoStart);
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

function reloadAllPlugins() {
  const loaded = loadProviders(USER_PLUGINS_DIR);
  pluginErrors = loaded.errors;
  scheduler.setProviders(loaded.providers, loadCache());
  broadcastUpdate(scheduler.getPayload());
  return { count: loaded.providers.length, errors: pluginErrors };
}

function broadcastUpdate(payload) {
  const full = { ...payload, pluginErrors, mode: islandMode };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('usage:update', full);
  }
  updateTray(full);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: WIN_WIDTH,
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
      // Briefly peek on launch so the user sees it alive, then auto-hide smoothly.
      peekIsland(4200);
    }
  });
}

function setupIpc() {
  ipcMain.handle('island:get-state', () => ({
    ...scheduler.getPayload(),
    pluginErrors,
    mode: islandMode,
  }));

  ipcMain.handle('island:refresh-all', () => scheduler.refreshAll({ manual: true }));
  ipcMain.handle('island:refresh-provider', (_e, id) => scheduler.refreshProvider(id, { manual: true }));
  ipcMain.handle('island:update-config', (_e, patch) => {
    applyConfigPatch(patch || {});
    return config;
  });
  ipcMain.handle('island:reload-plugins', () => reloadAllPlugins());
  ipcMain.handle('island:open-plugins-dir', () => shell.openPath(ensurePluginsDir()));
  ipcMain.handle('island:open-external', (_e, url) => {
    if (typeof url === 'string' && /^https:\/\//i.test(url)) {
      return shell.openExternal(url);
    }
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

  ipcMain.handle('island:open-gemini-setup', () => {
    openGeminiSetupWindow();
    return true;
  });
  ipcMain.handle('island:save-gemini-cookie', async (_e, rawInput) => {
    const cookie = extractCookieHeader(rawInput);
    if (!cookie) {
      return { ok: false, error: diagnoseExtractionFailure(rawInput) };
    }
    if (!hasGoogleAuthCookie(cookie)) {
      return {
        ok: false,
        error: '提取到的 Cookie 中缺少 Google 登录态（SID / __Secure-1PSID），请确认在 Network 面板选择的是 gemini.google.com 下的 usage 或 executeQuery 请求。',
      };
    }
    try {
      const check = await fetchGemini({ fetch: proxiedFetch, config, cookieOverride: cookie });
      if (!check.ok) {
        return { ok: false, error: check.error || 'Gemini 凭证无效或已过期' };
      }
      saveManualCookie(cookie);
      if (scheduler) await scheduler.refreshProvider('gemini', { manual: true });
      peekIsland(5000);
      return { ok: true, plan: check.plan, windows: check.windows };
    } catch (err) {
      return { ok: false, error: err?.message || '验证失败' };
    }
  });
  ipcMain.handle('island:clear-gemini-cookie', async () => {
    clearManualCookie();
    if (scheduler) await scheduler.refreshProvider('gemini', { manual: true });
    return true;
  });

  ipcMain.on('island:rect', (_e, rect) => {
    if (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height)) {
      islandRect = rect;
    }
  });

  ipcMain.on('island:request-state', (_e, mode) => {
    if (mode === 'expanded' || mode === 'compact' || mode === 'hidden') {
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
    const loaded = loadProviders(USER_PLUGINS_DIR);
    pluginErrors = loaded.errors;

    scheduler = new UsageScheduler({
      providers: loaded.providers,
      config,
      fetchFn: proxiedFetch,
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
    // Stay resident in system tray.
    e.preventDefault();
  });
}

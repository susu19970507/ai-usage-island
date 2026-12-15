'use strict';
// Lightweight in-process Windows fullscreen / game Do-Not-Disturb detector.
// Uses Win32 SHQueryUserNotificationState + foreground window geometry via koffi
// (<0.05ms per check, zero subprocesses, zero CPU impact during gaming).

const QUNS_BUSY = 2;
const QUNS_RUNNING_D3D_FULL_SCREEN = 3;
const QUNS_PRESENTATION_MODE = 4;

const WS_CAPTION = 0x00c00000;
const MONITOR_DEFAULTTONEAREST = 2;
const MONITORINFOF_PRIMARY = 1;
const GWL_STYLE = -16;

const SHELL_CLASSES = new Set([
  'progman',
  'workerw',
  'shell_traywnd',
  'shell_secondarytraywnd',
  'notifyiconoverflowwindow',
  'dv2controlhost',
]);

/**
 * Pure decision function (unit-testable without Win32).
 */
function evaluateFullscreenState({
  quns,
  hasForeground,
  pid,
  selfPid,
  className,
  rect,
  rcMonitor,
  rcWork,
  isPrimary,
  style,
}) {
  // Exclusive Direct3D fullscreen game or presentation mode
  if (quns === QUNS_RUNNING_D3D_FULL_SCREEN || quns === QUNS_PRESENTATION_MODE) {
    return { active: true, reason: quns === QUNS_RUNNING_D3D_FULL_SCREEN ? 'd3d-fullscreen' : 'presentation' };
  }

  if (!hasForeground) return { active: false, reason: null };
  if (selfPid && pid === selfPid) return { active: false, reason: null };

  const cls = String(className || '').trim().toLowerCase();
  if (!cls || SHELL_CLASSES.has(cls)) return { active: false, reason: null };

  if (!rect || !rcMonitor) return { active: false, reason: null };
  const monW = rcMonitor.right - rcMonitor.left;
  const monH = rcMonitor.bottom - rcMonitor.top;
  if (monW <= 0 || monH <= 0) return { active: false, reason: null };

  const coversFullMonitor =
    rect.left <= rcMonitor.left + 2 &&
    rect.top <= rcMonitor.top + 2 &&
    rect.right >= rcMonitor.right - 2 &&
    rect.bottom >= rcMonitor.bottom - 2;

  if (!coversFullMonitor) return { active: false, reason: null };

  // Only hide the primary-monitor island for borderless/F11 fullscreen on the primary monitor
  if (isPrimary === false) return { active: false, reason: null };

  const taskbarPresent =
    rcWork &&
    (rcMonitor.bottom - rcWork.bottom > 4 ||
      rcWork.top - rcMonitor.top > 4 ||
      rcWork.left - rcMonitor.left > 4 ||
      rcMonitor.right - rcWork.right > 4);

  const isBorderless = ((style >>> 0) & WS_CAPTION) === 0;

  if (quns === QUNS_BUSY || taskbarPresent || isBorderless) {
    return { active: true, reason: 'fullscreen-window', className };
  }

  return { active: false, reason: null };
}

function createWindowsDetector() {
  if (process.platform !== 'win32') return null;
  try {
    const koffi = require('koffi');
    const shell32 = koffi.load('shell32.dll');
    const user32 = koffi.load('user32.dll');

    const RECT = koffi.struct('DndRECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
    const MONITORINFO = koffi.struct('DndMONITORINFO', {
      cbSize: 'uint32',
      rcMonitor: RECT,
      rcWork: RECT,
      dwFlags: 'uint32',
    });

    const SHQueryUserNotificationState = shell32.func('int __stdcall SHQueryUserNotificationState(_Out_ int *state)');
    const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
    const GetWindowRect = user32.func('bool __stdcall GetWindowRect(void* hwnd, _Out_ DndRECT *rect)');
    const GetClassNameW = user32.func('int __stdcall GetClassNameW(void* hwnd, _Out_ uint16 *buf, int maxCount)');
    const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(void* hwnd, _Out_ uint32 *pid)');
    const MonitorFromWindow = user32.func('void* __stdcall MonitorFromWindow(void* hwnd, uint32 flags)');
    const GetMonitorInfoW = user32.func('bool __stdcall GetMonitorInfoW(void* hMon, _Inout_ DndMONITORINFO *mi)');
    const GetWindowLongW = user32.func('long __stdcall GetWindowLongW(void* hwnd, int nIndex)');

    const monitorInfoSize = koffi.sizeof(MONITORINFO);
    const clsBuf = Buffer.alloc(512);

    return function detect() {
      const stOut = [0];
      const hr = SHQueryUserNotificationState(stOut);
      const quns = hr === 0 ? stOut[0] : 0;

      const hwnd = GetForegroundWindow();
      if (!hwnd) {
        return evaluateFullscreenState({ quns, hasForeground: false });
      }

      const pidOut = [0];
      GetWindowThreadProcessId(hwnd, pidOut);

      const rect = {};
      if (!GetWindowRect(hwnd, rect)) {
        return evaluateFullscreenState({ quns, hasForeground: false });
      }

      const clsLen = GetClassNameW(hwnd, clsBuf, 256);
      const className = clsLen > 0 ? clsBuf.toString('utf16le', 0, clsLen * 2) : '';

      const hMon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
      const mi = { cbSize: monitorInfoSize };
      const hasMon = hMon ? GetMonitorInfoW(hMon, mi) : false;

      const style = GetWindowLongW(hwnd, GWL_STYLE);

      return evaluateFullscreenState({
        quns,
        hasForeground: true,
        pid: pidOut[0],
        selfPid: process.pid,
        className,
        rect,
        rcMonitor: hasMon ? mi.rcMonitor : null,
        rcWork: hasMon ? mi.rcWork : null,
        isPrimary: hasMon ? (mi.dwFlags & MONITORINFOF_PRIMARY) !== 0 : true,
        style,
      });
    };
  } catch {
    return null;
  }
}

module.exports = {
  evaluateFullscreenState,
  createWindowsDetector,
  QUNS_BUSY,
  QUNS_RUNNING_D3D_FULL_SCREEN,
  QUNS_PRESENTATION_MODE,
  WS_CAPTION,
};

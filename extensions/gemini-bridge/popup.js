'use strict';

const dotEl = document.getElementById('dot');
const pairBadgeEl = document.getElementById('pair-badge');
const statusTextEl = document.getElementById('status-text');
const statusTimeEl = document.getElementById('status-time');
const winsEl = document.getElementById('wins');
const btnSync = document.getElementById('btn-sync');
const btnOpen = document.getElementById('btn-open');
const selEnabled = document.getElementById('sel-enabled');
const selInterval = document.getElementById('sel-interval');
const selSlot = document.getElementById('sel-slot');
const inpToken = document.getElementById('inp-token');

function renderStatus(lastStatus, settings) {
  if (settings) {
    selEnabled.checked = settings.enabled !== false;
    selInterval.value = String(settings.intervalMin || 10);
    selSlot.value = String(settings.accountIndex ?? 'auto');
    pairBadgeEl.textContent = settings.token
      ? (settings.hasAutoToken ? '已自动配对' : '已配置令牌')
      : '待配对';
  }

  if (!lastStatus) return;
  dotEl.className = `dot ${lastStatus.ok ? 'ok' : 'err'}`;
  statusTextEl.className = `status ${lastStatus.ok ? 'ok' : 'err'}`;
  statusTextEl.textContent = lastStatus.message || (lastStatus.ok ? '同步成功' : '同步失败');
  if (lastStatus.updatedAt) {
    statusTimeEl.textContent = `上次更新：${new Date(lastStatus.updatedAt).toLocaleTimeString()}`;
  }

  if (lastStatus.ok && Array.isArray(lastStatus.windows) && lastStatus.windows.length) {
    winsEl.hidden = false;
    winsEl.textContent = '';
    for (const w of lastStatus.windows) {
      const rem = Math.max(0, Math.round(100 - Number(w.usedPercent || 0)));
      const box = document.createElement('div');
      box.className = 'win';
      const k = document.createElement('div');
      k.className = 'win-k';
      k.textContent = String(w.title || '');
      const v = document.createElement('div');
      v.className = 'win-v';
      v.textContent = `剩 ${rem}%`;
      box.append(k, v);
      winsEl.appendChild(box);
    }
  } else {
    winsEl.hidden = true;
    winsEl.textContent = '';
  }
}

async function refreshPopup() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
  if (res?.ok) renderStatus(res.lastStatus, res.settings);
}

btnSync.addEventListener('click', async () => {
  btnSync.disabled = true;
  btnSync.textContent = '正在同步…';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SYNC_NOW' });
    renderStatus(res, null);
  } finally {
    btnSync.disabled = false;
    btnSync.textContent = '立即同步到灵动岛';
  }
});

btnOpen.addEventListener('click', () => {
  window.open('https://gemini.google.com/usage', '_blank', 'noopener');
});

async function savePatch(patch) {
  const res = await chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', patch });
  if (res?.ok) renderStatus(null, res.settings);
}

selEnabled.addEventListener('change', () => savePatch({ enabled: selEnabled.checked }));
selInterval.addEventListener('change', () => savePatch({ intervalMin: Number(selInterval.value) }));
selSlot.addEventListener('change', () => savePatch({ accountIndex: selSlot.value }));
inpToken.addEventListener('change', () => {
  const val = inpToken.value.trim();
  savePatch({ token: val });
});

refreshPopup();

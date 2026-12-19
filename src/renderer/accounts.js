'use strict';

const state = {
  tab: 'add',
  category: 'all',
  query: '',
  catalog: [],
  categories: [],
  providers: [], // account states from scheduler
  config: {},
  selectedProviderId: null,
  editingAccountId: null,
  currentAuthMode: '',
};

const navButtons = document.querySelectorAll('.nav-item');
const tabPanels = {
  add: document.getElementById('tab-add'),
  accounts: document.getElementById('tab-accounts'),
  layout: document.getElementById('tab-layout'),
};

const countCatalogEl = document.getElementById('count-catalog');
const countAccountsEl = document.getElementById('count-accounts');
const searchInput = document.getElementById('catalog-search');
const categoryBar = document.getElementById('category-bar');
const catalogGrid = document.getElementById('catalog-grid');

const emptyPane = document.getElementById('empty-pane');
const formEl = document.getElementById('account-form');
const formBadge = document.getElementById('form-badge');
const formTitle = document.getElementById('form-title');
const formDesc = document.getElementById('form-desc');
const btnCancelEdit = document.getElementById('btn-cancel-edit');

const fLabel = document.getElementById('f-label');
const wrapRegion = document.getElementById('wrap-region');
const fRegion = document.getElementById('f-region');
const wrapAuthMode = document.getElementById('wrap-authmode');
const fAuthModeGroup = document.getElementById('f-authmode-group');
const wrapBaseUrl = document.getElementById('wrap-baseurl');
const fBaseUrl = document.getElementById('f-baseurl');
const wrapLocalPath = document.getElementById('wrap-localpath');
const fLocalPath = document.getElementById('f-localpath');
const wrapApiKey = document.getElementById('wrap-apikey');
const fApiKey = document.getElementById('f-apikey');
const btnOpenKeyPage = document.getElementById('btn-open-key-page');
const hintKeepSecret = document.getElementById('hint-keep-secret');
const wrapCookie = document.getElementById('wrap-cookie');
const fCookie = document.getElementById('f-cookie');
const cookieGuide = document.getElementById('cookie-guide');
const btnOpenCookiePage = document.getElementById('btn-open-cookie-page');
const btnPasteCookie = document.getElementById('btn-paste-cookie');
const hintKeepCookie = document.getElementById('hint-keep-cookie');
const fPinned = document.getElementById('f-pinned');
const testBox = document.getElementById('test-box');
const btnTest = document.getElementById('btn-test');
const btnSave = document.getElementById('btn-save');

const accountListEl = document.getElementById('account-list');

// Layout controls
const layTheme = document.getElementById('lay-theme');
const layColumns = document.getElementById('lay-columns');
const layDensity = document.getElementById('lay-density');
const layPosition = document.getElementById('lay-position');
const layGroup = document.getElementById('lay-group');
const layOpacity = document.getElementById('lay-opacity');
const valOpacity = document.getElementById('val-opacity');
const layCompactMax = document.getElementById('lay-compact-max');
const valCompactMax = document.getElementById('val-compact-max');
const layShowBalance = document.getElementById('lay-show-balance');
const layShowCountdown = document.getElementById('lay-show-countdown');
const cfgAutohide = document.getElementById('cfg-autohide');
const cfgGameDnd = document.getElementById('cfg-gamednd');
const cfgAutostart = document.getElementById('cfg-autostart');
const cfgInterval = document.getElementById('cfg-interval');
const cfgNotifyReset = document.getElementById('cfg-notify-reset');
const cfgAlertThreshold = document.getElementById('cfg-alert-threshold');

let dragAccountId = null;
const { hexToRgb, renderIconHtml, glyph } = window.IslandIcons;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getProviderMeta(id) {
  return state.catalog.find((p) => p.id === id) || null;
}

function switchTab(tab) {
  state.tab = tab;
  navButtons.forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  Object.entries(tabPanels).forEach(([k, el]) => el.classList.toggle('active', k === tab));
}

function setTestBox(kind, text) {
  if (!text) {
    testBox.className = 'test-box hidden';
    testBox.textContent = '';
    return;
  }
  testBox.className = `test-box ${kind}`;
  testBox.textContent = text;
}

const categoryNames = {
  all: '全部', international: '海外服务', domestic: '国内服务', gateway: '中转网关', custom: '本地插件',
};

function renderCategories() {
  categoryBar.innerHTML = state.categories
    .map((c) => `<button type="button" class="cat-pill ${state.category === c.id ? 'active' : ''}" data-cat="${esc(c.id)}">${esc(categoryNames[c.id] || c.label)}</button>`)
    .join('');
}

function renderCatalog() {
  const q = state.query.trim().toLowerCase();
  const countByProvider = new Map();
  for (const acc of state.providers) {
    countByProvider.set(acc.providerId, (countByProvider.get(acc.providerId) || 0) + 1);
  }

  const filtered = state.catalog.filter((p) => {
    if (state.category !== 'all' && p.category !== state.category) return false;
    if (q) {
      const hay = `${p.name} ${p.id} ${p.shortName} ${p.description}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  catalogGrid.innerHTML = filtered
    .map((p) => {
      const cnt = countByProvider.get(p.id) || 0;
      const methods = { cookie: 'cURL', 'api-key': 'API Key', local: '本地', auto: '自动' };
      const modeTag = p.authModes.map(m => methods[m.id] || m.label).join(' / ');
      const metricTag = p.metricType === 'balance' ? '余额' : p.metricType === 'hybrid' ? '额度与余额' : p.metricType === 'forecast' ? '预测雷达' : '周期额度';
      const pRgb = hexToRgb(p.accent);
      const iconHtml = renderIconHtml(p.id, p.shortName, p.accent, 'badge-sm');
      return `
        <button type="button" class="cat-card ${state.selectedProviderId === p.id ? 'selected' : ''}" title="${esc(p.description || p.name)}" aria-pressed="${state.selectedProviderId === p.id}" data-provider="${esc(p.id)}" style="--p-rgb:${pRgb}">
          <div class="cat-card-top">
            ${iconHtml}
            <span class="cat-card-name">${esc(p.name)}</span>
          </div>
          <div class="cat-card-tags">
            <span>${esc(modeTag)}</span><span>${esc(metricTag)}</span>
            ${cnt > 0 ? `<span class="added" title="已添加 ${cnt} 个账号">${glyph('check')}${cnt}</span>` : ''}
          </div>
        </button>
      `;
    })
    .join('') || '<div class="no-results">没有匹配的服务<br>请更换分类或搜索词</div>';
}

function applyAuthModeFields(provider, authModeId) {
  clearFeedback();
  state.currentAuthMode = authModeId;
  const modeObj = provider.authModes.find((m) => m.id === authModeId) || provider.authModes[0];
  const editing = state.providers.some(p => p.id === state.editingAccountId && p.authMode === modeObj.id);

  fAuthModeGroup.querySelectorAll('.seg-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === modeObj.id);
  });

  wrapBaseUrl.classList.toggle('hidden', !provider.requiresBaseUrl);
  if (provider.requiresBaseUrl) {
    fBaseUrl.placeholder = provider.baseUrlPlaceholder || 'https://example.com';
  }

  wrapLocalPath.classList.toggle('hidden', modeObj.id !== 'local');
  if (modeObj.id === 'local') {
    fLocalPath.placeholder = '留空自动检测默认路径';
    fLocalPath.title = modeObj.placeholder || fLocalPath.placeholder;
  }

  wrapApiKey.classList.toggle('hidden', modeObj.id !== 'api-key');
  if (modeObj.id === 'api-key') {
    fApiKey.placeholder = modeObj.placeholder || '粘贴 API Key / Token';
    btnOpenKeyPage.classList.toggle('hidden', !modeObj.dashboardUrl);
    btnOpenKeyPage.dataset.url = modeObj.dashboardUrl || '';
    hintKeepSecret.textContent = provider.requiresBaseUrl
      ? '留空可沿用已保存的密钥。更换网关地址后需重新填写。'
      : '留空可沿用已保存的密钥。';
    hintKeepSecret.classList.toggle('hidden', !editing);
  }

  wrapCookie.classList.toggle('hidden', modeObj.id !== 'cookie');
  if (modeObj.id === 'cookie') {
    btnOpenCookiePage.dataset.url = modeObj.dashboardUrl || provider.docsUrl || '';
    cookieGuide.textContent = modeObj.filterHint || '打开页面按 F12 → Network → 刷新 → 右键主请求 Copy as cURL，然后点「从剪贴板粘贴」。';
    hintKeepCookie.classList.toggle('hidden', !editing);
  }
}

function openFormForProvider(providerId, existingAccount = null) {
  const provider = getProviderMeta(providerId);
  if (!provider) return;

  state.selectedProviderId = provider.id;
  state.editingAccountId = existingAccount ? existingAccount.id : null;

  emptyPane.classList.add('hidden');
  formEl.classList.remove('hidden');
  btnCancelEdit.classList.toggle('hidden', !existingAccount);

  formEl.querySelector('.form-scroll').scrollTop = 0;
  formBadge.innerHTML = renderIconHtml(provider.id, provider.shortName, provider.accent, 'badge-sm');
  formTitle.textContent = existingAccount ? `编辑 ${existingAccount.name}` : provider.name;
  formDesc.textContent = provider.description || '';

  fLabel.value = existingAccount ? existingAccount.name : provider.name;
  fBaseUrl.value = existingAccount ? existingAccount.baseUrl || '' : '';
  fLocalPath.value = existingAccount ? existingAccount.localPath || '' : '';
  fApiKey.value = '';
  fCookie.value = '';
  fPinned.checked = existingAccount ? Boolean(existingAccount.pinned) : state.providers.length < 3;

  // Regions
  if (provider.regions && provider.regions.length > 0) {
    wrapRegion.classList.remove('hidden');
    fRegion.innerHTML = provider.regions
      .map((r) => `<option value="${esc(r.id)}">${esc(r.label)}</option>`)
      .join('');
    fRegion.value = existingAccount?.region || provider.regions[0].id;
  } else {
    wrapRegion.classList.add('hidden');
    fRegion.innerHTML = '';
  }

  // Auth modes
  if (provider.authModes.length > 1) {
    wrapAuthMode.classList.remove('hidden');
    fAuthModeGroup.innerHTML = provider.authModes
      .map((m) => `<button type="button" class="seg-pill" data-mode="${esc(m.id)}">${esc(m.label)}</button>`)
      .join('');
  } else {
    wrapAuthMode.classList.add('hidden');
    fAuthModeGroup.innerHTML = '';
  }

  const initialMode =
    (existingAccount && provider.authModes.some((m) => m.id === existingAccount.authMode) && existingAccount.authMode) ||
    provider.authModes[0].id;
  applyAuthModeFields(provider, initialMode);

  btnSave.textContent = existingAccount ? '保存修改' : '添加账号';
  setTestBox('', '');
  catalogGrid.querySelectorAll('.cat-card').forEach(card => {
    const selected = card.dataset.provider === providerId;
    card.classList.toggle('selected', selected);
    card.setAttribute('aria-pressed', String(selected));
  });
}

function buildDraft() {
  const provider = getProviderMeta(state.selectedProviderId);
  const authMode = state.currentAuthMode || provider?.authModes?.[0]?.id || 'auto';
  const secretInput = authMode === 'cookie' ? fCookie.value : authMode === 'api-key' ? fApiKey.value : '';
  return {
    id: state.editingAccountId || undefined,
    providerId: state.selectedProviderId,
    label: fLabel.value.trim() || provider?.name || state.selectedProviderId,
    region: !wrapRegion.classList.contains('hidden') ? fRegion.value : '',
    authMode,
    baseUrl: fBaseUrl.value.trim(),
    localPath: fLocalPath.value.trim(),
    pinned: fPinned.checked,
    secretInput: secretInput.trim(),
  };
}

function formatPreviewSummary(res) {
  const parts = [];
  if (res.plan) parts.push(`[${res.plan}]`);
  if (res.balance?.display) parts.push(res.balance.display);
  if (Array.isArray(res.windows) && res.windows.length > 0) {
    parts.push(res.windows.map(w => {
      const metric = Number.isFinite(w.usedPercent) ? Math.round(w.usedPercent) + '%' : '剩余 ' + w.remainingAmount;
      return w.title + ' ' + metric;
    }).join(' · '));
  }
  return parts.join(' ') || '连接成功';
}

function summarizeAccountState(acc) {
  const snap = acc.snapshot;
  if (!acc.enabled) return { cls: '', text: '已停用' };
  if (acc.loading) return { cls: '', text: '正在刷新…' };
  if (!snap) return { cls: '', text: '等待同步' };
  if (snap.ok) {
    return { cls: snap.stale ? 'stale' : 'ok', text: (snap.stale ? '缓存 · ' : '') + formatPreviewSummary(snap) };
  }
  return { cls: 'err', text: snap.error || '未配置或需要更新凭证' };
}

function renderAccountList() {
  if (dragAccountId) return;
  if (state.providers.length === 0) {
    accountListEl.innerHTML = `<div class="empty-pane"><div class="empty-title">暂无已添加账号</div><div class="empty-desc">点击右上角「+ 添加账号」接入你的第一个 AI 客户端</div></div>`;
    return;
  }

  const rows = [...accountListEl.querySelectorAll('.acct-row')];
  const reorder = rows.length === state.providers.length && rows.some((row, i) => row.dataset.id !== state.providers[i].id);
  const oldTops = new Map();
  if (reorder && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const row of rows) oldTops.set(row.dataset.id, row.offsetTop);
  }
  accountListEl.innerHTML = state.providers
    .map((acc, idx) => {
      const st = summarizeAccountState(acc);
      const iconHtml = renderIconHtml(acc.providerId, acc.shortName, acc.accent, 'badge-sm');
      return `
        <div class="acct-row" draggable="true" data-id="${esc(acc.id)}">
          <span class="drag-handle" title="拖拽调整顺序">${glyph('grip')}</span>
          ${iconHtml}
          <div class="acct-info">
            <div class="acct-name-line">
              <span class="acct-name" title="${esc(acc.name)}">${esc(acc.name)}</span>
              ${acc.name !== acc.providerName ? `<span class="mini-tag">${esc(acc.providerName || acc.providerId)}</span>` : ''}
              ${acc.region ? `<span class="mini-tag">${esc(acc.region)}</span>` : ''}
            </div>
            <div class="acct-status ${st.cls}" title="${esc(st.text)}">${esc(st.text)}</div>
          </div>
          <div class="acct-controls">
            <button type="button" class="ctrl-btn" data-act="up" data-idx="${idx}" title="上移" ${idx === 0 ? 'disabled' : ''}>${glyph('up')}</button>
            <button type="button" class="ctrl-btn" data-act="down" data-idx="${idx}" title="下移" ${idx === state.providers.length - 1 ? 'disabled' : ''}>${glyph('down')}</button>
            <button type="button" class="ctrl-btn ${acc.pinned ? 'active' : ''}" data-act="pin" data-id="${esc(acc.id)}" title="置顶到顶部胶囊">${glyph('star')}</button>
            <button type="button" class="ctrl-btn ${acc.enabled ? 'on' : ''}" data-act="toggle" data-id="${esc(acc.id)}">${acc.enabled ? '已启用' : '已停用'}</button>
            <button type="button" class="ctrl-btn" data-act="edit" data-id="${esc(acc.id)}">编辑</button>
            <button type="button" class="ctrl-btn danger" data-act="delete" data-id="${esc(acc.id)}" title="删除账号">${glyph('trash')}</button>
          </div>
        </div>
      `;
    })
    .join('');
  if (oldTops.size) {
    for (const row of accountListEl.children) {
      const dy = oldTops.get(row.dataset.id) - row.offsetTop;
      if (dy) row.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
        duration: 240, easing: 'cubic-bezier(.2,.85,.24,1)',
      });
    }
  }
}

function renderLayoutPanel() {
  const lay = state.config.layout || {};
  layTheme.querySelectorAll('.theme-swatch').forEach((b) => b.classList.toggle('active', b.dataset.theme === (lay.theme || 'obsidian')));
  layColumns.querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', Number(b.dataset.val) === (lay.columns || 1)));
  layDensity.querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', b.dataset.val === (lay.density || 'normal')));
  layPosition.querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', b.dataset.val === (lay.position || 'center')));
  layGroup.querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', String(Boolean(lay.groupByCategory)) === b.dataset.val));

  const op = lay.opacity ?? 96;
  layOpacity.value = op;
  valOpacity.textContent = `${op}%`;

  const cm = lay.compactMaxItems ?? 3;
  layCompactMax.value = cm;
  valCompactMax.textContent = `${cm} 项`;

  layShowBalance.checked = lay.showBalanceInCompact !== false;
  layShowCountdown.checked = lay.showCountdownInCompact !== false;
  cfgAutohide.checked = Boolean(state.config.autoHide);
  cfgGameDnd.checked = state.config.gameAutoDnd !== false;
  cfgAutostart.checked = Boolean(state.config.autoStart);
  cfgInterval.value = String(state.config.refreshIntervalSec || 180);
  if (cfgNotifyReset) cfgNotifyReset.checked = state.config.notifyOnReset !== false;
  if (cfgAlertThreshold) {
    const thr = String(state.config.alertThresholdPercent || 85);
    cfgAlertThreshold.value = ['70', '80', '85', '90'].includes(thr) ? thr : '85';
  }
}

function renderAll() {
  countCatalogEl.textContent = String(state.catalog.length);
  countAccountsEl.textContent = String(state.providers.length);
  syncCatalog();
  renderAccountList();
  renderLayoutPanel();
}

// Only the catalog needs to be rebuilt when its metadata or account counts change.
let catalogKey = '';
function syncCatalog() {
  const key = JSON.stringify([state.catalog, state.categories, state.providers.map(p => p.providerId)]);
  if (catalogKey !== key) {
    catalogKey = key;
    renderCategories();
    renderCatalog();
  }
}

document.addEventListener('keydown', e => {
  if (e.ctrlKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    switchTab('add');
    searchInput.focus();
    searchInput.select();
  }
});

for (const preview of layTheme.querySelectorAll('.swatch-preview')) {
  preview.innerHTML = `<span class="sample-island"><span>${glyph('pulse')}<b>AI</b><strong>68%</strong></span><i></i></span>`;
}

// --- Events ---
navButtons.forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

searchInput.addEventListener('input', () => {
  catalogGrid.scrollTop = 0;
  state.query = searchInput.value;
  renderCatalog();
});

categoryBar.addEventListener('click', (e) => {
  const pill = e.target.closest('.cat-pill');
  if (!pill) return;
  catalogGrid.scrollTop = 0;
  state.category = pill.dataset.cat;
  renderCategories();
  renderCatalog();
});

catalogGrid.addEventListener('click', (e) => {
  const card = e.target.closest('.cat-card');
  if (!card || (card.dataset.provider === state.selectedProviderId && !state.editingAccountId)) return;
  openFormForProvider(card.dataset.provider, null);
});

fAuthModeGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-pill');
  if (!btn) return;
  const provider = getProviderMeta(state.selectedProviderId);
  if (provider && btn.dataset.mode !== state.currentAuthMode) applyAuthModeFields(provider, btn.dataset.mode);
});

btnCancelEdit.addEventListener('click', () => {
  state.editingAccountId = null;
  openFormForProvider(state.selectedProviderId, null);
});

btnOpenKeyPage.addEventListener('click', () => {
  if (btnOpenKeyPage.dataset.url) window.islandAPI.openExternal(btnOpenKeyPage.dataset.url);
});

btnOpenCookiePage.addEventListener('click', () => {
  if (btnOpenCookiePage.dataset.url) window.islandAPI.openExternal(btnOpenCookiePage.dataset.url);
});

let formRevision = 0;
function clearFeedback() {
  formRevision++;
  setTestBox('', '');
  formEl.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
}

formEl.addEventListener('input', clearFeedback);

function validateDraft(draft) {
  const provider = getProviderMeta(draft.providerId);
  const previous = state.providers.find(p => p.id === draft.id);
  const keepSecret = previous && previous.authMode === draft.authMode;
  function invalid(field, message) {
    setTestBox('err', message);
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', 'test-box');
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: 'nearest' });
    return false;
  }
  if (provider?.requiresBaseUrl && (!/^https?:\/\//i.test(draft.baseUrl) || !fBaseUrl.validity.valid)) {
    return invalid(fBaseUrl, '请填写完整的网关地址，例如 https://example.com');
  }
  if (!draft.secretInput && keepSecret && provider.requiresBaseUrl && previous.baseUrl !== draft.baseUrl) {
    return invalid(fApiKey, '更换网关地址后，请重新填写密钥。');
  }
  if (!draft.secretInput && !keepSecret) {
    if (draft.authMode === 'api-key') return invalid(fApiKey, '请填写 API Key 或 Token。');
    if (draft.authMode === 'cookie') return invalid(fCookie, '请粘贴浏览器请求或 Cookie。');
  }
  return true;
}

btnPasteCookie.addEventListener('click', async () => {
  const revision = formRevision;
  try {
    const txt = await window.islandAPI.readClipboardText();
    if (revision !== formRevision) return;
    if (!txt?.trim()) return setTestBox('err', '剪贴板中没有可用文本。');
    fCookie.value = txt;
    clearFeedback();
    btnTest.click();
  } catch {
    if (revision === formRevision) setTestBox('err', '无法读取剪贴板，请手动粘贴。');
  }
});

async function submitDraft(save) {
  if (btnSave.disabled) return;
  const draft = buildDraft();
  if (!validateDraft(draft)) return;
  const revision = formRevision;
  btnSave.disabled = btnTest.disabled = true;
  setTestBox('info', save ? '正在保存并同步…' : '正在测试连接…');
  try {
    const result = save ? await window.islandAPI.saveAccount(draft) : await window.islandAPI.testAccount(draft);
    if (revision !== formRevision) {
      if (save) showToast(result.ok ? '账号已保存' : result.error || '保存失败');
      return;
    }
    if (!result.ok) {
      setTestBox('err', [result.error || '连接失败，请检查配置', result.hint].filter(Boolean).join(' · '));
    } else if (save) {
      fApiKey.value = fCookie.value = '';
      state.editingAccountId = result.id;
      btnCancelEdit.classList.remove('hidden');
      btnSave.textContent = '保存修改';
      formTitle.textContent = '编辑 ' + draft.label;
      applyAuthModeFields(getProviderMeta(draft.providerId), draft.authMode);
      setTestBox('ok', result.preview ? '已保存 · ' + formatPreviewSummary(result.preview) : '已保存，刷新结果可在账号管理中查看。');
    } else {
      setTestBox('ok', (result.stale ? '本地缓存 · ' : '验证通过 · ') + formatPreviewSummary(result));
    }
  } catch (err) {
    if (revision === formRevision) setTestBox('err', err.message || '操作失败，请重试。');
  } finally {
    btnSave.disabled = btnTest.disabled = false;
  }
}

btnTest.addEventListener('click', () => submitDraft(false));
formEl.addEventListener('submit', e => {
  e.preventDefault();
  submitDraft(true);
});

// Synchronize the grouping switch with manual ordering in both windows.
async function reorderAccounts(ids) {
  await window.islandAPI.reorderAccounts(ids);
  if (state.config.layout?.groupByCategory) patchLayout({ groupByCategory: false });
}

// Account list buttons & Drag-and-Drop
accountListEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === 'up' || act === 'down') {
    const idx = Number(btn.dataset.idx);
    const swap = act === 'up' ? idx - 1 : idx + 1;
    if (swap < 0 || swap >= state.providers.length) return;
    const ids = state.providers.map((p) => p.id);
    [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
    await reorderAccounts(ids);
  } else if (act === 'pin') {
    const acc = state.providers.find((p) => p.id === btn.dataset.id);
    if (acc) await window.islandAPI.updateAccountMeta(acc.id, { pinned: !acc.pinned });
  } else if (act === 'toggle') {
    const acc = state.providers.find((p) => p.id === btn.dataset.id);
    if (acc) await window.islandAPI.updateAccountMeta(acc.id, { enabled: !acc.enabled });
  } else if (act === 'edit') {
    const acc = state.providers.find((p) => p.id === btn.dataset.id);
    if (acc) {
      switchTab('add');
      openFormForProvider(acc.providerId, acc);
    }
  } else if (act === 'delete') {
    const id = btn.dataset.id;
    const account = state.providers.find(p => p.id === id);
    if (account && window.confirm(`删除账号「${account.name}」及其本机凭据？此操作无法撤销。`)) {
      const result = await window.islandAPI.deleteAccount(id);
      if (result?.ok === false) return showToast(result.error);
      if (state.editingAccountId === id) openFormForProvider(account.providerId);
    }
  }
});

accountListEl.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.acct-row');
  if (!row) return;
  dragAccountId = row.dataset.id;
  e.dataTransfer.setData('text/plain', dragAccountId);
  row.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
});

accountListEl.addEventListener('dragover', (e) => {
  if (!dragAccountId) return;
  e.preventDefault();
  const row = e.target.closest('.acct-row');
  if (row?.classList.contains('drag-over')) return;
  accountListEl.querySelectorAll('.acct-row.drag-over').forEach((r) => r.classList.remove('drag-over'));
  if (row && row.dataset.id !== dragAccountId) row.classList.add('drag-over');
});

accountListEl.addEventListener('drop', async (e) => {
  e.preventDefault();
  const target = e.target.closest('.acct-row');
  accountListEl.querySelectorAll('.acct-row').forEach((r) => r.classList.remove('drag-over', 'dragging'));
  if (!target || !dragAccountId || target.dataset.id === dragAccountId) return;
  const ids = state.providers.map((p) => p.id);
  const from = ids.indexOf(dragAccountId);
  const to = ids.indexOf(target.dataset.id);
  if (from < 0 || to < 0) return;
  ids.splice(from, 1);
  ids.splice(to, 0, dragAccountId);
  dragAccountId = null;
  await reorderAccounts(ids);
});

accountListEl.addEventListener('dragend', () => {
  dragAccountId = null;
  accountListEl.querySelectorAll('.acct-row').forEach((r) => r.classList.remove('drag-over', 'dragging'));
  renderAccountList();
});

// Layout studio handlers
function patchLayout(patch) {
  window.islandAPI.updateConfig({ layout: patch });
}

layTheme.addEventListener('click', (e) => {
  const b = e.target.closest('.theme-swatch');
  if (b) patchLayout({ theme: b.dataset.theme });
});
layColumns.addEventListener('click', (e) => {
  const b = e.target.closest('.seg-pill');
  if (b) patchLayout({ columns: Number(b.dataset.val) });
});
layDensity.addEventListener('click', (e) => {
  const b = e.target.closest('.seg-pill');
  if (b) patchLayout({ density: b.dataset.val });
});
layPosition.addEventListener('click', (e) => {
  const b = e.target.closest('.seg-pill');
  if (b) patchLayout({ position: b.dataset.val });
});
layGroup.addEventListener('click', (e) => {
  const b = e.target.closest('.seg-pill');
  if (b) patchLayout({ groupByCategory: b.dataset.val === 'true' });
});
layOpacity.addEventListener('input', () => {
  valOpacity.textContent = `${layOpacity.value}%`;
  patchLayout({ opacity: Number(layOpacity.value) });
});
layCompactMax.addEventListener('input', () => {
  valCompactMax.textContent = `${layCompactMax.value} 项`;
  patchLayout({ compactMaxItems: Number(layCompactMax.value) });
});
layShowBalance.addEventListener('change', () => patchLayout({ showBalanceInCompact: layShowBalance.checked }));
layShowCountdown.addEventListener('change', () => patchLayout({ showCountdownInCompact: layShowCountdown.checked }));

cfgAutohide.addEventListener('change', () => window.islandAPI.updateConfig({ autoHide: cfgAutohide.checked }));
cfgGameDnd.addEventListener('change', () => window.islandAPI.updateConfig({ gameAutoDnd: cfgGameDnd.checked }));
cfgAutostart.addEventListener('change', () => window.islandAPI.updateConfig({ autoStart: cfgAutostart.checked }));
cfgInterval.addEventListener('change', () => window.islandAPI.updateConfig({ refreshIntervalSec: Number(cfgInterval.value) }));
if (cfgNotifyReset) cfgNotifyReset.addEventListener('change', () => window.islandAPI.updateConfig({ notifyOnReset: cfgNotifyReset.checked }));
if (cfgAlertThreshold) cfgAlertThreshold.addEventListener('change', () => window.islandAPI.updateConfig({ alertThresholdPercent: Number(cfgAlertThreshold.value) }));

document.getElementById('btn-refresh-all').addEventListener('click', () => window.islandAPI.refreshAll());
document.getElementById('btn-goto-add').addEventListener('click', () => handleNavigation({ tab: 'add' }));
document.getElementById('btn-preview-island').addEventListener('click', () => window.islandAPI.requestState('expanded'));
document.getElementById('btn-open-plugins').addEventListener('click', () => window.islandAPI.openPluginsDir());
let toastTimer;
function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 2600);
}

document.getElementById('btn-reload-plugins').addEventListener('click', async () => {
  const result = await window.islandAPI.reloadPlugins();
  if (result?.ok === false) return showToast(result.error);
  showToast(result.errors?.length ? `${result.errors.length} 个插件加载失败` : '已重新加载插件');
});

function handleNavigation(opts) {
  if (!opts) return;
  if (opts.tab && tabPanels[opts.tab]) switchTab(opts.tab);
  if (opts.tab === 'add' && !opts.editAccountId && state.editingAccountId) openFormForProvider(state.selectedProviderId);
  if (opts.editAccountId) {
    const acc = state.providers.find((p) => p.id === opts.editAccountId);
    if (acc) {
      switchTab('add');
      openFormForProvider(acc.providerId, acc);
    }
  } else if (opts.preselectProviderId) {
    switchTab('add');
    openFormForProvider(opts.preselectProviderId, null);
  }
}

let lastWarning = '';
function showStorageWarning(message) {
  if (message && message !== lastWarning) showToast(message);
  lastWarning = message || '';
}

window.islandAPI.onUsageUpdate((payload) => {
  showStorageWarning(payload.storageWarning);
  if (Array.isArray(payload.providers)) state.providers = payload.providers;
  if (Array.isArray(payload.catalog)) state.catalog = payload.catalog;
  if (Array.isArray(payload.categories)) state.categories = payload.categories;
  if (payload.config) state.config = payload.config;
  renderAll();
});

window.islandAPI.onCenterNavigate(handleNavigation);

window.islandAPI.getInitialState().then((init) => {
  showStorageWarning(init.storageWarning);
  state.providers = init.providers || [];
  state.catalog = init.catalog || [];
  state.categories = init.categories || [];
  state.config = init.config || {};
  renderAll();
  if (init.initialNav) handleNavigation(init.initialNav);
  if (!state.selectedProviderId && state.catalog.length) openFormForProvider(state.catalog[0].id);
});

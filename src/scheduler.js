'use strict';
// Per-account auto-refresh scheduler with adaptive exponential backoff,
// encrypted secret injection, stale-snapshot preservation, and dynamic account CRUD/reordering.

const EventEmitter = require('events');
const { cacheSnapshot } = require('./usage-data');

const CONNECTION_FIELDS = ['providerId', 'region', 'authMode', 'baseUrl', 'localPath'];

const MAX_BACKOFF_MS = 30 * 60 * 1000;
const ALERT_THRESHOLD = 85;

class UsageScheduler extends EventEmitter {
  constructor({ providers, accounts, config, fetchFn, getSecret, extraCtx = {}, cache = {}, onSaveCache }) {
    super();
    this.providersById = new Map((providers || []).map((p) => [p.id, p]));
    this.config = config;
    this.fetchFn = fetchFn;
    this.getSecret = getSecret || (() => null);
    this.extraCtx = extraCtx;
    this.onSaveCache = onSaveCache || (() => {});
    this.accounts = [];
    this.states = new Map();
    this.timers = new Map();
    this.inFlight = new Map();
    this.alertedKeys = new Set();
    this.prevWindowState = new Map();
    this.started = false;

    this._syncAccounts(accounts || this._fallbackAccounts(providers || []), cache);
  }

  // Backward-compatible helper for unit tests that pass `providers` without `accounts`
  _fallbackAccounts(providers) {
    const enabledMap = this.config?.enabledProviders || {};
    return providers.map((p) => ({
      id: p.id,
      providerId: p.id,
      label: p.name,
      region: '',
      authMode: 'auto',
      baseUrl: '',
      localPath: '',
      enabled: Object.prototype.hasOwnProperty.call(enabledMap, p.id)
        ? Boolean(enabledMap[p.id])
        : p.enabledByDefault !== false,
      pinned: false,
    }));
  }

  _invalidate(id) {
    this._clearTimer(id);
    this.inFlight.delete(id);
    this.states.delete(id);
    for (const key of this.alertedKeys) {
      if (key.startsWith(id + ':')) this.alertedKeys.delete(key);
    }
    for (const key of this.prevWindowState.keys()) {
      if (key.startsWith(id + ':')) this.prevWindowState.delete(key);
    }
  }

  _syncAccounts(accounts, initialCache = {}, changed = new Set()) {
    const nextIds = new Set(accounts.map((a) => a.id));
    for (const oldId of Array.from(this.states.keys())) {
      if (!nextIds.has(oldId)) {
        this._invalidate(oldId);
      }
    }

    this.accounts = accounts;
    for (const acc of accounts) {
      const provider = this.providersById.get(acc.providerId);
      const baseMeta = {
        id: acc.id,
        accountId: acc.id,
        providerId: acc.providerId,
        name: acc.label || provider?.name || acc.providerId,
        providerName: provider?.name || acc.providerId,
        shortName: provider?.shortName || acc.providerId.slice(0, 3).toUpperCase(),
        accent: provider?.accent || '#6366f1',
        category: provider?.category || 'international',
        metricType: provider?.metricType || 'quota',
        builtin: Boolean(provider?.builtin),
        region: acc.region || '',
        authMode: acc.authMode || 'auto',
        baseUrl: acc.baseUrl || '',
        localPath: acc.localPath || '',
        enabled: acc.enabled !== false,
        pinned: Boolean(acc.pinned),
      };

      let existing = this.states.get(acc.id);
      const connectionChanged = changed.has(acc.id) || (existing &&
        CONNECTION_FIELDS.some(field => existing[field] !== baseMeta[field]));
      if (connectionChanged) {
        this._invalidate(acc.id);
        existing = null;
        changed.add(acc.id);
      }
      const cached = connectionChanged ? null : initialCache[acc.id];
      if (existing) {
        if (!existing.enabled && baseMeta.enabled) changed.add(acc.id);
        Object.assign(existing, baseMeta);
        if (!existing.enabled) {
          this._clearTimer(acc.id);
          this.inFlight.delete(acc.id);
          existing.loading = false;
          existing.nextRefreshAt = null;
        }
      } else {
        this.states.set(acc.id, {
          ...baseMeta,
          loading: false,
          failures: 0,
          nextRefreshAt: null,
          snapshot: cached && cached.ok ? { ...cached, stale: true } : null,
          lastGood: cached && cached.ok ? cached : null,
        });
      }
    }
  }

  setProvidersAndAccounts(providers, accounts, cache = {}, credentialsChanged = []) {
    const nextProviders = new Map((providers || []).map(p => [p.id, p]));
    const changed = new Set(credentialsChanged);
    for (const acc of accounts) {
      const old = this.providersById.get(acc.providerId);
      if (old?.fetch !== nextProviders.get(acc.providerId)?.fetch) changed.add(acc.id);
    }
    this.providersById = nextProviders;
    this._syncAccounts(accounts, cache, changed);
    this._persistCache();
    this.emitState();
    if (!this.started) return;
    for (const acc of this.accounts) {
      const st = this.states.get(acc.id);
      if (!st?.enabled || this.inFlight.has(acc.id)) continue;
      if (changed.has(acc.id)) this.refreshAccount(acc.id, { manual: true });
      else if (!this.timers.has(acc.id)) this._scheduleNext(acc.id, this.baseIntervalMs());
    }
  }

  // Backward-compatible alias
  setProviders(providers, cache = {}) {
    this.setProvidersAndAccounts(providers, this._fallbackAccounts(providers), cache);
  }

  updateConfig(newConfig) {
    const prevInterval = this.config.refreshIntervalSec;
    this.config = newConfig;

    // Reschedule timers if interval changed
    if (prevInterval !== newConfig.refreshIntervalSec && this.started) {
      for (const acc of this.accounts) {
        const st = this.states.get(acc.id);
        if (st && st.enabled) {
          this._scheduleNext(acc.id, this.baseIntervalMs());
        }
      }
    }
    this.emitState();
  }

  baseIntervalMs() {
    return Math.max(30, Number(this.config.refreshIntervalSec) || 180) * 1000;
  }

  backoffMs(failures) {
    if (failures <= 0) return this.baseIntervalMs();
    return Math.min(MAX_BACKOFF_MS, this.baseIntervalMs() * Math.pow(2, Math.min(failures, 5)));
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.refreshAll({ manual: false });
  }

  stop() {
    this.started = false;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  _clearTimer(id) {
    const existing = this.timers.get(id);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(id);
    }
  }

  _scheduleNext(id, delayMs) {
    if (!this.started) return;
    const st = this.states.get(id);
    if (!st || !st.enabled) return;
    this._clearTimer(id);
    st.nextRefreshAt = new Date(Date.now() + delayMs).toISOString();
    const timer = setTimeout(() => {
      this.timers.delete(id);
      this.refreshAccount(id, { manual: false });
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.set(id, timer);
  }

  async refreshAll({ manual = true } = {}) {
    const tasks = [];
    for (const acc of this.accounts) {
      const st = this.states.get(acc.id);
      if (st && st.enabled) {
        tasks.push(this.refreshAccount(acc.id, { manual }));
      }
    }
    await Promise.allSettled(tasks);
  }

  // Alias for backward compatibility
  async refreshProvider(id, opts) {
    return this.refreshAccount(id, opts);
  }

  async refreshAccount(accountId, { manual = false } = {}) {
    const acc = this.accounts.find((a) => a.id === accountId);
    const st = this.states.get(accountId);
    if (!acc || !st || !st.enabled) return;
    const provider = this.providersById.get(acc.providerId);
    if (!provider) {
      st.snapshot = {
        id: acc.id,
        providerId: acc.providerId,
        name: st.name,
        shortName: st.shortName,
        accent: st.accent,
        ok: false,
        kind: 'setup',
        error: `未找到服务插件：${acc.providerId}`,
        hint: '请检查本地自定义插件是否存在或重新加载插件',
        updatedAt: new Date().toISOString(),
      };
      this.emitState();
      return;
    }

    if (this.inFlight.has(accountId)) {
      return this.inFlight.get(accountId);
    }

    this._clearTimer(accountId);
    st.loading = true;
    if (manual) st.failures = 0;
    // Register first, then enter provider code. A synchronous throw must not
    // leave a settled promise in the map. The promise also identifies this run.
    const current = () => this.inFlight.get(accountId) === promise &&
      this.states.get(accountId) === st && st.enabled;
    const promise = Promise.resolve().then(async () => {
      if (!current()) return;
      try {
        const secret = st.authMode === 'local' ? null : this.getSecret(acc.id);
        const result = await provider.fetch({
          ...this.extraCtx,
          fetch: this.fetchFn,
          config: this.config,
          account: acc,
          secret,
        });
        if (!current()) return;
        const checkedAt = new Date().toISOString();
        const normalized = {
          ...result,
          id: acc.id,
          providerId: acc.providerId,
          name: st.name,
          shortName: result.shortName || st.shortName,
          accent: result.accent || st.accent,
          checkedAt,
          updatedAt: result.source === 'statusline' ? result.capturedAt || null : checkedAt,
          stale: Boolean(result.stale),
          staleReason: result.staleReason || null,
        };

        if (normalized.ok) {
          st.failures = 0;
          st.lastGood = normalized;
          st.snapshot = normalized;
          this._persistCache();
          if (!normalized.stale) this._checkAlerts(normalized);
          this._scheduleNext(accountId, this.baseIntervalMs());
        } else {
          st.failures = 0;
          st.snapshot = normalized;
          this._scheduleNext(accountId, this.baseIntervalMs());
        }
      } catch (err) {
        if (!current()) return;
        st.failures += 1;
        const msg = err?.message || '刷新失败';
        if (st.lastGood) {
          st.snapshot = {
            ...st.lastGood,
            stale: true,
            staleReason: msg,
          };
        } else {
          st.snapshot = {
            id: acc.id,
            providerId: acc.providerId,
            name: st.name,
            shortName: st.shortName,
            accent: st.accent,
            ok: false,
            kind: 'error',
            error: msg,
            hint: '网络异常或服务暂不可用，将自动退避重试',
            updatedAt: new Date().toISOString(),
            stale: true,
          };
        }
        this._scheduleNext(accountId, this.backoffMs(st.failures));
      } finally {
        if (current()) {
          st.loading = false;
          this.inFlight.delete(accountId);
          this.emitState();
        }
      }
    });
    this.inFlight.set(accountId, promise);
    this.emitState();
    return promise;
  }

  _checkAlerts(snapshot) {
    if (!Array.isArray(snapshot.windows)) return;
    const rawThr = Number(this.config?.alertThresholdPercent);
    const threshold = Number.isFinite(rawThr) && rawThr >= 50 && rawThr <= 99 ? rawThr : ALERT_THRESHOLD;
    const notifyReset = this.config?.notifyOnReset !== false;
    for (const w of snapshot.windows) {
      if (typeof w.usedPercent !== 'number') continue;
      const winKey = `${snapshot.id}:${w.id}`;
      const prev = this.prevWindowState.get(winKey);
      this.prevWindowState.set(winKey, { usedPercent: w.usedPercent, resetsAt: w.resetsAt || null });

      if (notifyReset && prev && prev.usedPercent >= 60) {
        const drop = prev.usedPercent - w.usedPercent;
        const resetChanged = prev.resetsAt && w.resetsAt && prev.resetsAt !== w.resetsAt && w.usedPercent <= 20;
        if (resetChanged || (drop >= 25 && w.usedPercent <= 20)) {
          this.emit('alert', {
            kind: 'reset',
            providerId: snapshot.id,
            providerName: snapshot.name,
            windowTitle: w.title,
            usedPercent: w.usedPercent,
          });
        }
      }

      const key = `${snapshot.id}:${w.id}:${w.resetsAt || 'none'}`;
      if (w.usedPercent >= threshold) {
        if (!this.alertedKeys.has(key)) {
          this.alertedKeys.add(key);
          this.emit('alert', {
            kind: 'threshold',
            providerId: snapshot.id,
            providerName: snapshot.name,
            windowTitle: w.title,
            usedPercent: w.usedPercent,
          });
        }
      } else if (w.usedPercent < threshold - 10) {
        this.alertedKeys.delete(key);
      }
    }
  }

  _persistCache() {
    const out = {};
    for (const [id, st] of this.states.entries()) {
      if (st.lastGood) out[id] = cacheSnapshot(st.lastGood);
    }
    try {
      this.onSaveCache(out);
    } catch {
      // Non-fatal.
    }
  }

  getPayload() {
    const providers = [];
    for (const acc of this.accounts) {
      const st = this.states.get(acc.id);
      if (!st) continue;
      providers.push({
        id: st.id,
        accountId: st.accountId,
        providerId: st.providerId,
        name: st.name,
        providerName: st.providerName,
        shortName: st.shortName,
        accent: st.accent,
        category: st.category,
        metricType: st.metricType,
        builtin: st.builtin,
        region: st.region,
        authMode: st.authMode,
        baseUrl: st.baseUrl,
        localPath: st.localPath,
        enabled: st.enabled,
        pinned: st.pinned,
        loading: st.loading,
        failures: st.failures,
        nextRefreshAt: st.nextRefreshAt,
        snapshot: st.snapshot,
      });
    }
    return {
      providers,
      config: this.config,
      updatedAt: new Date().toISOString(),
    };
  }

  emitState() {
    this.emit('update', this.getPayload());
  }
}

module.exports = { UsageScheduler, MAX_BACKOFF_MS, ALERT_THRESHOLD };

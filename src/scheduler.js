'use strict';
// Per-account auto-refresh scheduler with adaptive exponential backoff,
// encrypted secret injection, stale-snapshot preservation, and dynamic account CRUD/reordering.

const EventEmitter = require('events');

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

  _syncAccounts(accounts, initialCache = {}) {
    const nextIds = new Set(accounts.map((a) => a.id));
    for (const oldId of Array.from(this.states.keys())) {
      if (!nextIds.has(oldId)) {
        this._clearTimer(oldId);
        this.states.delete(oldId);
      }
    }

    this.accounts = accounts;
    for (const acc of accounts) {
      const provider = this.providersById.get(acc.providerId);
      const existing = this.states.get(acc.id);
      const cached = initialCache[acc.id];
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

      if (existing) {
        Object.assign(existing, baseMeta);
        if (!existing.enabled) {
          this._clearTimer(acc.id);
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

  setProvidersAndAccounts(providers, accounts, cache = {}) {
    this.providersById = new Map((providers || []).map((p) => [p.id, p]));
    const prevLastGood = {};
    for (const [id, st] of this.states.entries()) {
      if (st.lastGood) prevLastGood[id] = st.lastGood;
    }
    this._syncAccounts(accounts, { ...cache, ...prevLastGood });
    this._persistCache();
    this.emitState();
    if (this.started) {
      for (const acc of this.accounts) {
        const st = this.states.get(acc.id);
        if (st && st.enabled && !this.timers.has(acc.id) && !this.inFlight.has(acc.id)) {
          this._scheduleNext(acc.id, this.baseIntervalMs());
        }
      }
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
    this.emitState();

    const promise = (async () => {
      const nowIso = new Date().toISOString();
      try {
        const secret = this.getSecret(acc.id);
        const result = await provider.fetch({
          ...this.extraCtx,
          fetch: this.fetchFn,
          config: this.config,
          account: acc,
          secret,
        });
        const normalized = {
          ...result,
          id: acc.id,
          providerId: acc.providerId,
          name: st.name,
          shortName: result.shortName || st.shortName,
          accent: result.accent || st.accent,
          updatedAt: nowIso,
          stale: false,
          staleReason: null,
        };

        if (normalized.ok) {
          st.failures = 0;
          st.lastGood = normalized;
          st.snapshot = normalized;
          this._persistCache();
          this._checkAlerts(normalized);
          this._scheduleNext(accountId, this.baseIntervalMs());
        } else {
          st.failures = 0;
          st.snapshot = normalized;
          this._scheduleNext(accountId, this.baseIntervalMs());
        }
      } catch (err) {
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
            updatedAt: nowIso,
            stale: true,
          };
        }
        this._scheduleNext(accountId, this.backoffMs(st.failures));
      } finally {
        st.loading = false;
        this.inFlight.delete(accountId);
        this.emitState();
      }
    })();

    this.inFlight.set(accountId, promise);
    return promise;
  }

  _checkAlerts(snapshot) {
    if (!Array.isArray(snapshot.windows)) return;
    for (const w of snapshot.windows) {
      if (typeof w.usedPercent !== 'number') continue;
      const key = `${snapshot.id}:${w.id}:${w.resetsAt || 'none'}`;
      if (w.usedPercent >= ALERT_THRESHOLD) {
        if (!this.alertedKeys.has(key)) {
          this.alertedKeys.add(key);
          this.emit('alert', {
            providerId: snapshot.id,
            providerName: snapshot.name,
            windowTitle: w.title,
            usedPercent: w.usedPercent,
          });
        }
      } else if (w.usedPercent < ALERT_THRESHOLD - 10) {
        this.alertedKeys.delete(key);
      }
    }
  }

  _persistCache() {
    const out = {};
    for (const [id, st] of this.states.entries()) {
      if (st.lastGood) out[id] = st.lastGood;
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

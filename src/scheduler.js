'use strict';
// Per-provider auto-refresh scheduler with adaptive exponential backoff,
// stale-snapshot preservation on transient errors, and high-usage peek events.

const EventEmitter = require('events');

const MAX_BACKOFF_MS = 30 * 60 * 1000;
const ALERT_THRESHOLD = 85;

class UsageScheduler extends EventEmitter {
  constructor({ providers, config, fetchFn, extraCtx = {}, cache = {}, onSaveCache }) {
    super();
    this.providers = providers;
    this.config = config;
    this.fetchFn = fetchFn;
    this.extraCtx = extraCtx;
    this.onSaveCache = onSaveCache || (() => {});
    this.states = new Map();
    this.timers = new Map();
    this.inFlight = new Map();
    this.alertedKeys = new Set();
    this.started = false;

    this._initStates(cache);
  }

  _initStates(cache) {
    for (const p of this.providers) {
      const cached = cache[p.id];
      const enabled = this.isEnabled(p);
      this.states.set(p.id, {
        id: p.id,
        name: p.name,
        shortName: p.shortName,
        accent: p.accent,
        builtin: p.builtin,
        enabled,
        loading: false,
        failures: 0,
        nextRefreshAt: null,
        snapshot: cached && cached.ok ? { ...cached, stale: true } : null,
        lastGood: cached && cached.ok ? cached : null,
      });
    }
  }

  setProviders(providers, cache = {}) {
    this.stop();
    this.providers = providers;
    const prevLastGood = {};
    for (const [id, st] of this.states.entries()) {
      if (st.lastGood) prevLastGood[id] = st.lastGood;
    }
    this.states.clear();
    this._initStates({ ...cache, ...prevLastGood });
    this.emitState();
    this.start();
  }

  isEnabled(provider) {
    const map = this.config.enabledProviders || {};
    if (Object.prototype.hasOwnProperty.call(map, provider.id)) {
      return Boolean(map[provider.id]);
    }
    return provider.enabledByDefault !== false;
  }

  updateConfig(newConfig) {
    const prevInterval = this.config.refreshIntervalSec;
    this.config = newConfig;

    for (const p of this.providers) {
      const st = this.states.get(p.id);
      if (!st) continue;
      const nowEnabled = this.isEnabled(p);
      const changed = st.enabled !== nowEnabled;
      st.enabled = nowEnabled;

      if (!nowEnabled) {
        this._clearTimer(p.id);
        st.nextRefreshAt = null;
      } else if (changed || prevInterval !== newConfig.refreshIntervalSec) {
        if (changed) {
          this.refreshProvider(p.id, { manual: true });
        } else if (this.started) {
          this._scheduleNext(p.id, this.baseIntervalMs());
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
      this.refreshProvider(id, { manual: false });
    }, delayMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.timers.set(id, timer);
  }

  async refreshAll({ manual = true } = {}) {
    const tasks = [];
    for (const p of this.providers) {
      const st = this.states.get(p.id);
      if (st && st.enabled) {
        tasks.push(this.refreshProvider(p.id, { manual }));
      }
    }
    await Promise.allSettled(tasks);
  }

  async refreshProvider(id, { manual = false } = {}) {
    const provider = this.providers.find((p) => p.id === id);
    const st = this.states.get(id);
    if (!provider || !st || !st.enabled) return;

    if (this.inFlight.has(id)) {
      return this.inFlight.get(id);
    }

    this._clearTimer(id);
    st.loading = true;
    if (manual) st.failures = 0;
    this.emitState();

    const promise = (async () => {
      const nowIso = new Date().toISOString();
      try {
        const result = await provider.fetch({
          ...this.extraCtx,
          fetch: this.fetchFn,
          config: this.config,
        });
        const normalized = {
          id: provider.id,
          name: result.name || provider.name,
          shortName: result.shortName || provider.shortName,
          accent: result.accent || provider.accent,
          ...result,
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
          this._scheduleNext(id, this.baseIntervalMs());
        } else {
          // Actionable non-transient state (setup needed or auth expired).
          st.failures = 0;
          st.snapshot = normalized;
          this._scheduleNext(id, this.baseIntervalMs());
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
            id: provider.id,
            name: provider.name,
            shortName: provider.shortName,
            accent: provider.accent,
            ok: false,
            kind: 'error',
            error: msg,
            hint: '网络异常或服务暂不可用，将自动退避重试',
            updatedAt: nowIso,
            stale: true,
          };
        }
        this._scheduleNext(id, this.backoffMs(st.failures));
      } finally {
        st.loading = false;
        this.inFlight.delete(id);
        this.emitState();
      }
    })();

    this.inFlight.set(id, promise);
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
      // Non-fatal cache write error.
    }
  }

  getPayload() {
    const providers = [];
    for (const p of this.providers) {
      const st = this.states.get(p.id);
      if (!st) continue;
      providers.push({
        id: st.id,
        name: st.name,
        shortName: st.shortName,
        accent: st.accent,
        builtin: st.builtin,
        enabled: st.enabled,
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

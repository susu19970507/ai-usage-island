'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const codex = require('../src/providers/codex');
const gemini = require('../src/providers/gemini');
const agy = require('../src/providers/antigravity');
const statusLine = require('../src/capture-statusline');
const { loadProviders } = require('../src/providers/registry');
const { UsageScheduler } = require('../src/scheduler');
const dnd = require('../src/dnd');
const intl = require('../src/providers/international');
const dom = require('../src/providers/domestic');
const httpUtils = require('../src/providers/http-utils');
const { createSecretStore } = require('../src/secrets');
const { testVault } = require('./fixtures');
const store = require('../src/store');
const countdown = require('../src/renderer/countdown');

describe('Codex provider', () => {
  it('maps primary and secondary windows, plan, and credits', () => {
    const parsed = codex.parseCodexResponse({
      plan_type: 'plus',
      rate_limit: {
        primary_window: { used_percent: 21.4, reset_at: 1797346019, limit_window_seconds: 18000 },
        secondary_window: { used_percent: 16, resets_at: 1797755693, limit_window_seconds: 604800 },
      },
      credits: { has_credits: true, balance: '12.5' },
    });

    assert.equal(parsed.plan, 'plus');
    assert.equal(parsed.credits, 12.5);
    assert.equal(parsed.windows.length, 2);
    assert.equal(parsed.windows[0].title, '5 小时');
    assert.equal(parsed.windows[0].usedPercent, 21.4);
    assert.equal(parsed.windows[1].title, '每周');
    assert.equal(parsed.windows[1].usedPercent, 16);
  });

  it('clamps out-of-range percentages safely', () => {
    const parsed = codex.parseCodexResponse({
      primary_window: { used_percent: 135, limit_window_seconds: 18000 },
      secondary_window: { used_percent: -5, limit_window_seconds: 604800 },
    });
    assert.equal(parsed.windows[0].usedPercent, 100);
    assert.equal(parsed.windows[1].usedPercent, 0);
  });
});

describe('Gemini app provider', () => {
  it('parses XSSI-prefixed deferred GraphQL response with 5h, weekly, and Pro tier', () => {
    const body = `)]}'\n` + JSON.stringify([
      { data: { viewer: {} } },
      {
        data: {
          viewer: {
            if_can_see_usage_limits: {
              rpcs: {
                getUsageInfo: {
                  subscriptionTier: 'TIER1',
                  pools: [
                    {
                      poolType: 'GXU_FIVE_HOURLY',
                      percentageUsed: 0.34,
                      gxu: { windowRefreshesAt: '2026-12-15T16:30:00Z' },
                    },
                    {
                      poolType: 'GXU_WEEKLY',
                      percentageUsed: 0.125,
                      gxu: { windowRefreshesAt: '2026-12-21T00:00:00Z' },
                    },
                  ],
                },
              },
            },
          },
        },
      },
    ]);

    const parsed = gemini.parseGeminiUsageBody(body);
    assert.equal(parsed.outcome, 'usage');
    assert.equal(parsed.plan, 'Pro');
    assert.equal(parsed.windows.length, 2);
    assert.equal(parsed.windows[0].title, '5 小时');
    assert.equal(parsed.windows[0].usedPercent, 34);
    assert.equal(parsed.windows[1].title, '每周');
    assert.equal(parsed.windows[1].usedPercent, 12.5);
  });

  it('treats denied null limits container with permission code 7 as rejected so next slot is tried', async () => {
    let calls = 0;
    const mockFetch = async (url) => {
      calls += 1;
      if (!url.includes('/u/1')) {
        return {
          status: 200,
          headers: new Map(),
          async text() {
            return JSON.stringify([
              {
                data: { viewer: { if_can_see_usage_limits: null } },
                errors: [
                  {
                    path: ['viewer', 'if_can_see_usage_limits'],
                    extensions: { status: { code: 7 } },
                  },
                ],
              },
            ]);
          },
        };
      }
      return {
        status: 200,
        headers: new Map(),
        async text() {
          return JSON.stringify([
            {
              data: {
                viewer: {
                  rpcs: {
                    getUsageInfo: {
                      pools: [{ poolType: 'GXU_FIVE_HOURLY', percentageUsed: 0.5 }],
                    },
                  },
                },
              },
            },
          ]);
        },
      };
    };

    const result = await gemini.fetchGemini({
      fetch: mockFetch,
      cookieOverride: 'SID=abc; __Secure-1PSID=xyz',
      config: {},
    });
    assert.equal(calls, 2);
    assert.equal(result.ok, true);
    assert.equal(result.windows[0].usedPercent, 50);
  });

  it('extracts Cookie header from curl bash ($-quoted), curl cmd (multiline & %%), PowerShell, DevTools table headers, and bare cookie', () => {
    assert.equal(
      gemini.extractCookieHeader(`curl 'https://gemini.google.com/usage' \\\n  -H 'accept: */*' \\\n  -b $'SID=a1; __Secure-1PSID=b\\'2'`),
      `SID=a1; __Secure-1PSID=b'2`
    );
    assert.equal(
      gemini.extractCookieHeader(`curl ^"https://gemini.google.com/usage^" ^\r\n  -b ^"SID=a1^; __Secure-1PSID=b%%202^" ^\r\n  -H ^"accept: */*^"`),
      'SID=a1; __Secure-1PSID=b%202'
    );
    assert.equal(
      gemini.extractCookieHeader(`$session.Cookies.Add((New-Object System.Net.Cookie('SID', 'a1', '/', '.google.com')))\n$session.Cookies.Add((New-Object System.Net.Cookie("__Secure-1PSID", "b2", "/", ".google.com")))`),
      'SID=a1; __Secure-1PSID=b2'
    );
    assert.equal(
      gemini.extractCookieHeader(`GET /usage HTTP/2\nHost: gemini.google.com\nCookie: SID=a1; __Secure-1PSID=b2\nAccept: */*`),
      'SID=a1; __Secure-1PSID=b2'
    );
    assert.equal(
      gemini.extractCookieHeader(`cookie\nSID=a1; __Secure-1PSID=b2\naccept\n*/*`),
      'SID=a1; __Secure-1PSID=b2'
    );
    assert.equal(gemini.extractCookieHeader('SID=a1; __Secure-1PSID=b2'), 'SID=a1; __Secure-1PSID=b2');
    assert.equal(gemini.hasGoogleAuthCookie('SID=a1; __Secure-1PSID=b2'), true);
    assert.equal(gemini.hasGoogleAuthCookie('NID=123'), false);
    assert.equal(gemini.extractCookieHeader(`curl 'https://gemini.google.com/usage' -H 'accept: */*'`), null);
    assert.match(gemini.diagnoseExtractionFailure(`fetch("https://gemini.google.com/usage", { credentials: "include" })`), /fetch/);
  });

  it('returns setup prompt immediately when no Gemini cookie is configured', async () => {
    const result = await gemini.fetchGemini({
      cookieOverride: '',
      config: {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'setup');
    assert.equal(result.action.type, 'edit-account');
  });
});

describe('Antigravity provider', () => {
  it('parses official agy usage --json CLI envelope with snake_case and camelCase', () => {
    const raw = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              display_name: 'Claude and GPT models',
              buckets: [
                {
                  bucket_id: '3p-weekly',
                  display_name: 'Weekly',
                  remaining_fraction: 0.72,
                  reset_time: '2026-12-22T00:00:00Z',
                },
                {
                  bucket_id: '3p-5h',
                  display_name: '5-hour',
                  remaining_fraction: 0.4,
                  reset_time: '2026-12-15T16:00:00Z',
                },
              ],
            },
            {
              displayName: 'Gemini Models',
              buckets: [
                {
                  bucketId: 'gemini-5h',
                  displayName: '5h',
                  remaining: { case: 'remainingFraction', value: 0.85 },
                  resetTime: '2026-12-15T15:30:00Z',
                },
                {
                  bucketId: 'gemini-disabled',
                  displayName: 'Disabled',
                  remainingFraction: 0.1,
                  disabled: true,
                },
              ],
            },
          ],
        },
      },
    });

    const windows = agy.parseAgyUsageJson(raw);
    assert.equal(windows.length, 3);
    // Gemini sorted before Claude/GPT
    assert.equal(windows[0].title, 'Gemini · 5 小时');
    assert.equal(windows[0].usedPercent, 15);
    // 5-hour sorted before weekly within Claude/GPT
    assert.equal(windows[1].title, 'Claude/GPT · 5 小时');
    assert.equal(windows[1].usedPercent, 60);
    assert.equal(windows[2].title, 'Claude/GPT · 每周');
    assert.equal(windows[2].usedPercent, 28);

    const details = agy.parseAgyUsageDetails(
      JSON.stringify({
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen',
            buckets: [{ id: 'g5h', window: '5h', remaining_fraction: 0.6 }],
          },
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
            buckets: [{ id: '3pw', window: 'weekly', remaining_fraction: 0.2 }],
          },
        ],
      })
    );
    assert.deepEqual(details.modelGroups, [
      { title: 'Gemini', models: ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen'] },
      { title: 'Claude/GPT', models: ['Claude Opus 5.5', 'Claude Sonnet 5.5'] },
    ]);
  });

  it('parses direct groups payload and statusLine snapshots', () => {
    const direct = agy.parseAgyUsageJson(JSON.stringify({
      groups: [
        { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-weekly', remainingFraction: 0.5 }] },
      ],
    }));
    assert.equal(direct.length, 1);
    assert.equal(direct[0].usedPercent, 50);

    const captured = statusLine.normalizeEvent(
      JSON.stringify({
        quota: {
          'gemini-5h': { remainingFraction: 0.65, resetInSeconds: 3600 },
          'claude-weekly': { remainingFraction: 0.9, resetTime: '2026-12-20T00:00:00Z' },
        },
      }),
      new Date('2026-12-15T12:00:00Z')
    );
    assert.ok(captured);
    const parsed = agy.parseStatusLineSnapshot(captured);
    assert.equal(parsed.windows.length, 2);
    assert.equal(parsed.windows[0].title, 'Gemini · 5 小时');
    assert.equal(parsed.windows[0].usedPercent, 35);
    assert.equal(parsed.windows[1].title, 'Claude/GPT · 每周');
    assert.equal(parsed.windows[1].usedPercent, 10);
  });

  it('compares agy semver accurately', () => {
    assert.equal(agy.isVersionAtLeast(agy.parseVersion('1.5.22'), [1, 5, 22]), true);
    assert.equal(agy.isVersionAtLeast(agy.parseVersion('v1.6.0'), [1, 5, 22]), true);
    assert.equal(agy.isVersionAtLeast(agy.parseVersion('1.5.21'), [1, 5, 22]), false);
    assert.equal(agy.isVersionAtLeast(agy.parseVersion('invalid'), [1, 5, 22]), false);
  });
});

describe('Plugin registry & scheduler', () => {
  it('loads built-ins plus drop-in plugins and isolates broken plugins', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-island-test-'));
    try {
      fs.writeFileSync(
        path.join(tmp, 'demo.js'),
        `module.exports = { id: 'demo', name: 'Demo', shortName: 'DMO', async fetch() { return { ok: true, windows: [] }; } };`
      );
      fs.writeFileSync(path.join(tmp, 'broken.js'), `throw new Error('boom');`);

      const { providers, errors } = loadProviders(tmp);
      const ids = providers.map((p) => p.id);
      assert.ok(ids.includes('codex'));
      assert.ok(ids.includes('gemini'));
      assert.ok(ids.includes('antigravity'));
      assert.ok(ids.includes('demo'));
      assert.equal(errors.length, 1);
      assert.equal(errors[0].file, 'broken.js');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('preserves last good snapshot as stale on transient failure and backs off', async () => {
    let calls = 0;
    const fakeProvider = {
      id: 'mock',
      name: 'Mock',
      shortName: 'MCK',
      accent: '#fff',
      enabledByDefault: true,
      builtin: false,
      async fetch() {
        calls += 1;
        if (calls === 1) {
          return {
            ok: true,
            windows: [{ id: 'w1', title: '5 小时', usedPercent: 90, resetsAt: '2026-12-16T00:00:00Z' }],
          };
        }
        throw new Error('network down');
      },
    };

    const alerts = [];
    const sched = new UsageScheduler({
      providers: [fakeProvider],
      config: { refreshIntervalSec: 60, enabledProviders: {} },
      fetchFn: fetch,
    });
    sched.on('alert', (a) => alerts.push(a));

    await sched.refreshProvider('mock', { manual: false });
    let state = sched.getPayload().providers[0];
    assert.equal(state.snapshot.ok, true);
    assert.equal(state.snapshot.stale, false);
    assert.equal(alerts.length, 1);

    await sched.refreshProvider('mock', { manual: false });
    state = sched.getPayload().providers[0];
    assert.equal(state.snapshot.ok, true);
    assert.equal(state.snapshot.stale, true);
    assert.equal(state.snapshot.staleReason, 'network down');
    assert.equal(state.failures, 1);
    assert.equal(sched.backoffMs(1), 120_000);
    sched.stop();
  });
});

describe('Game / Fullscreen DND detector', () => {
  const mon = { left: 0, top: 0, right: 2560, bottom: 1440 };
  const work = { left: 0, top: 0, right: 2560, bottom: 1392 };

  it('triggers on exclusive Direct3D fullscreen games', () => {
    const res = dnd.evaluateFullscreenState({ quns: dnd.QUNS_RUNNING_D3D_FULL_SCREEN, hasForeground: false });
    assert.equal(res.active, true);
    assert.equal(res.reason, 'd3d-fullscreen');
  });

  it('triggers on borderless fullscreen games (e.g. RiotWindowClass covering primary monitor)', () => {
    const res = dnd.evaluateFullscreenState({
      quns: dnd.QUNS_BUSY,
      hasForeground: true,
      pid: 9999,
      selfPid: 1000,
      className: 'RiotWindowClass',
      rect: { left: 0, top: 0, right: 2560, bottom: 1440 },
      rcMonitor: mon,
      rcWork: work,
      isPrimary: true,
      style: 0x94000000,
    });
    assert.equal(res.active, true);
    assert.equal(res.reason, 'fullscreen-window');
  });

  it('does NOT trigger on normal maximized desktop windows or Windows shell classes', () => {
    const maximizedChrome = dnd.evaluateFullscreenState({
      quns: 5,
      hasForeground: true,
      pid: 4200,
      selfPid: 1000,
      className: 'Chrome_WidgetWin_1',
      rect: { left: -8, top: -8, right: 2568, bottom: 1400 },
      rcMonitor: mon,
      rcWork: work,
      isPrimary: true,
      style: 0x17cf0000,
    });
    assert.equal(maximizedChrome.active, false);

    const desktop = dnd.evaluateFullscreenState({
      quns: 5,
      hasForeground: true,
      pid: 200,
      selfPid: 1000,
      className: 'WorkerW',
      rect: mon,
      rcMonitor: mon,
      rcWork: work,
      isPrimary: true,
      style: 0x94000000,
    });
    assert.equal(desktop.active, false);
  });
});

describe('Domestic & international provider parsers', () => {
  it('parses DeepSeek, SiliconFlow, OpenRouter, and One-API/New-API balances', () => {
    const ds = dom.parseDeepSeekBalance({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '48.20', granted_balance: '8.20', topped_up_balance: '40.00' }],
    });
    assert.equal(ds.balance.display, '¥48.20');
    assert.equal(ds.balance.details.length, 2);

    const sf = dom.parseSiliconFlow({ code: 20000, data: { totalBalance: '12.50', chargeBalance: '10.00', balance: '2.50' } }, 'cn');
    assert.equal(sf.balance.display, '¥12.50');

    const or = intl.parseOpenRouter({ data: { total_credits: 20, total_usage: 5.5 } }, { data: { limit: 10, usage: 2.5 } });
    assert.equal(or.balance.display, '$14.50');
    assert.equal(or.windows[0].usedPercent, 25);

    const gw = dom.parseOneApiBilling({ hard_limit_usd: 50 }, { total_usage: 1250 });
    assert.equal(gw.balance.display, '$37.50');
    assert.equal(gw.windows[0].usedPercent, 25);
  });

  it('parses Claude, Cursor, Copilot, Kimi Code, MiniMax, Z.ai, WorkBuddy, and Trae CN', () => {
    const cld = intl.parseClaudeUsageWindows({
      five_hour: { utilization: 34.5, resets_at: '2026-12-16T05:00:00Z' },
      seven_day: { utilization: 12, resets_at: '2026-12-20T00:00:00Z' },
    });
    assert.equal(cld.length, 2);
    assert.equal(cld[0].usedPercent, 34.5);

    const cur = intl.parseCursorSummary({
      membershipType: 'pro',
      individualUsage: { plan: { used: 1000, limit: 2000 } },
    });
    assert.equal(cur.windows[0].usedPercent, 50);

    const cpl = intl.parseCopilotUsage({
      copilot_plan: 'pro',
      quota_snapshots: { premium_interactions: { remaining: 240, entitlement: 300 } },
    });
    assert.equal(cpl.windows[0].usedPercent, 20);

    const km = dom.parseKimiCodeUsage({ limit_5h: { total: 100, used: 30 }, limit_7d: { total: 1000, remaining: 750 } });
    assert.equal(km.windows.length, 2);
    assert.equal(km.windows[0].usedPercent, 30);
    assert.equal(km.windows[1].usedPercent, 25);

    const mm = dom.parseMiniMaxRemains({
      model_remains: [{ current_interval_total_count: 100, current_interval_usage_count: 60, end_time: 1797400000000 }],
    });
    assert.equal(mm.windows[0].usedPercent, 40);

    const zai = dom.parseZaiQuota({ data: { limits: [{ type: 'TOKENS_LIMIT', usage: 100, remaining: 70, number: 5 }] } });
    assert.equal(zai.windows[0].title, '5 小时');
    assert.equal(zai.windows[0].usedPercent, 30);

    const wb = dom.parseWorkBuddySummary({
      code: 0,
      data: {
        SubscriptionPackageName: 'Pro',
        Packages: [{ CapacityUnit: 'credits', CycleTotalCapacity: '500', CycleRemainCapacity: '350' }],
      },
    });
    assert.equal(wb.windows[0].usedPercent, 30);
    assert.equal(wb.balance.amount, 350);

    const trae = dom.parseTraeEntitlements({
      usage_summary: { total_amount: 600, consumed_amount: 150 },
      user_entitlement_pack_list: [{ display_desc: 'Trae Pro' }],
    });
    assert.equal(trae.plan, 'Trae Pro');
    assert.equal(trae.windows[0].usedPercent, 25);
  });

  it('extracts both Cookie and User-Agent from cURL, stores secrets, and migrates accounts + layout', () => {
    const meta = httpUtils.extractRequestMeta(
      `curl 'https://www.workbuddy.cn/billing' -H 'user-agent: Mozilla/5.0 Chrome/136.0' -b 'sid=ok123'`
    );
    assert.equal(meta.cookie, 'sid=ok123');
    assert.equal(meta.userAgent, 'Mozilla/5.0 Chrome/136.0');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-island-v2-'));
    try {
      const vault = testVault();
      const secrets = createSecretStore(() => vault);
      const sf = path.join(tmp, 'secrets.json');
      const af = path.join(tmp, 'accounts.json');
      const lf = path.join(tmp, 'gemini-cookie.txt');
      fs.writeFileSync(lf, 'SID=legacy1; __Secure-1PSID=legacy2', 'utf8');

      const accs = store.loadAccounts({ accountsFile: af, legacyCookieFile: lf, secretsFile: sf, secretStore: secrets, config: store.DEFAULT_CONFIG });
      assert.equal(accs.length, 3);
      assert.equal(secrets.getSecret('gemini-default', sf).secret, 'SID=legacy1; __Secure-1PSID=legacy2');

      secrets.setSecret('ds-1', { secret: 'sk-test-123' }, sf);
      assert.equal(secrets.getSecret('ds-1', sf).secret, 'sk-test-123');
      secrets.deleteSecret('ds-1', sf);
      assert.equal(secrets.getSecret('ds-1', sf), null);

      const lay = store.normalizeLayout({ columns: 2, density: 'compact', position: 'right', opacity: 120 });
      assert.equal(lay.columns, 2);
      assert.equal(lay.density, 'compact');
      assert.equal(lay.position, 'right');
      assert.equal(lay.opacity, 100);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('formats live per-second countdowns for days, hours, minutes, soon highlight, and expired', () => {
    const now = Date.parse('2026-12-16T00:00:00Z');
    const d2 = countdown.formatLiveCountdown('2026-12-18T07:05:09Z', now);
    assert.equal(d2.text, '2天 07:05:09 后重置');
    assert.equal(d2.soon, false);
    assert.equal(d2.expired, false);

    const h4 = countdown.formatLiveCountdown('2026-12-16T04:08:03Z', now);
    assert.equal(h4.text, '04:08:03 后重置');
    assert.equal(h4.shortText, '04:08:03');

    const m10 = countdown.formatLiveCountdown('2026-12-16T00:10:05Z', now);
    assert.equal(m10.text, '10:05 后重置');
    assert.equal(m10.soon, true);

    const exp = countdown.formatLiveCountdown('2026-12-15T23:59:55Z', now);
    assert.equal(exp.expired, true);
    assert.equal(exp.text, '已重置 · 同步中');
  });
});

'use strict';
// Google Antigravity / Gemini usage provider plugin.
// Uses ONLY officially documented Antigravity CLI interfaces:
//   1. `agy usage --json` (agy CLI v1.5.22+, https://antigravity.google/docs/cli/commands/usage/)
//   2. Official `agy` statusLine local snapshot (https://antigravity.google/docs/cli/statusline/)
// Never probes undocumented internal language-server RPCs or extracts IDE credentials.

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MIN_AGY_VERSION = [1, 5, 22];
const MAX_OUTPUT_BYTES = 1024 * 1024;
const CLI_TIMEOUT_MS = 45_000;
const VERSION_TIMEOUT_MS = 4_000;
const INSTALL_CMD_WIN = 'irm https://antigravity.google/cli/install.ps1 | iex';
const DOCS_URL = 'https://antigravity.google/docs/cli/commands/usage/';

const versionCache = new Map();

function getStatusLinePaths() {
  const home = os.homedir();
  return [
    path.join(home, '.ai-usage-island', 'antigravity-statusline.json'),
    path.join(home, '.codexbar', 'antigravity', 'statusline.json'),
  ];
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findInPath(exeNames) {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of exeNames) {
      const candidate = path.join(dir, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

function locateAgyBinary(configOverride) {
  const explicit = (process.env.ANTIGRAVITY_CLI_PATH ?? configOverride ?? '').trim();
  const hasExplicit = process.env.ANTIGRAVITY_CLI_PATH !== undefined || Boolean(configOverride && configOverride.trim());
  if (hasExplicit) {
    if (explicit && isFile(explicit)) return { binary: explicit };
    return {
      binary: null,
      overrideError: `已设置的 ANTIGRAVITY_CLI_PATH 无效：${explicit || '(空)'}`,
    };
  }

  const isWin = process.platform === 'win32';
  const fromPath = findInPath(isWin ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy']);
  if (fromPath) return { binary: fromPath };

  const candidates = [];
  if (isWin && process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'));
  }
  candidates.push(path.join(os.homedir(), '.local', 'bin', isWin ? 'agy.exe' : 'agy'));

  for (const c of candidates) {
    if (isFile(c)) return { binary: c };
  }
  return { binary: null };
}

function parseVersion(text) {
  const cleaned = String(text || '').trim().replace(/^v/i, '');
  const m = cleaned.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function isVersionAtLeast(actual, min) {
  if (!actual) return false;
  for (let i = 0; i < 3; i++) {
    if (actual[i] > min[i]) return true;
    if (actual[i] < min[i]) return false;
  }
  return true;
}

function childEnv() {
  const env = { ...process.env };
  delete env.ANTIGRAVITY_OAUTH_CREDENTIALS_JSON;
  delete env.ANTIGRAVITY_OAUTH_CLIENT_ID;
  delete env.ANTIGRAVITY_OAUTH_CLIENT_SECRET;
  env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
  // Prevent a signed-out background refresh from popping open a browser window.
  env.BROWSER = 'false';
  return env;
}

function runCommand(binary, args, timeoutMs, cwd) {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        cwd,
        env: childEnv(),
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

async function getAgyVersion(binary, cwd) {
  try {
    const stat = fs.statSync(binary);
    const key = `${binary}|${stat.mtimeMs}|${stat.size}`;
    if (versionCache.has(key)) return versionCache.get(key);
    const { stdout } = await runCommand(binary, ['--version'], VERSION_TIMEOUT_MS, cwd);
    const ver = parseVersion(stdout);
    if (ver) versionCache.set(key, ver);
    return ver;
  } catch {
    return null;
  }
}

function shortGroupTitle(displayName) {
  const title = String(displayName || '').trim();
  const lower = title.toLowerCase();
  if (lower.includes('gemini') && !/\d/.test(title)) return 'Gemini';
  if (lower.includes('claude') || lower.includes('gpt')) return 'Claude/GPT';
  return title.replace(/\s+models?$/i, '').trim() || 'Quota';
}

function groupSortRank(title) {
  if (title === 'Gemini') return 0;
  if (title === 'Claude/GPT') return 1;
  return 2;
}

const SESSION_ALIASES = ['session', '5h', '5-hour', 'five hour', 'five-hour'];

function normalizeCadenceText(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/\s+limit$/, '');
}

function detectCadence(bucket) {
  const explicit = String(bucket.window || '').trim();
  const values = explicit ? [explicit] : [bucket.bucketId, bucket.displayName];
  const normalized = values.map(normalizeCadenceText).filter(Boolean);
  const matches = (alias) => normalized.some((v) => v === alias || v.endsWith(`-${alias}`));

  if (SESSION_ALIASES.some(matches)) return { rank: 0, title: '5 小时', minutes: 300 };
  if (matches('weekly')) return { rank: 1, title: '每周', minutes: 10080 };
  return { rank: 2, title: bucket.displayName || bucket.bucketId || '额度', minutes: null };
}

function parseIsoDate(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value.trim());
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function readRemainingFraction(bucket) {
  const direct = bucket.remainingFraction ?? bucket.remaining_fraction;
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const rem = bucket.remaining;
  if (rem && typeof rem === 'object') {
    const nested = rem.remainingFraction ?? rem.remaining_fraction;
    if (typeof nested === 'number' && Number.isFinite(nested)) return nested;
    if ((rem.case === 'remainingFraction' || rem.case === 'remaining_fraction') && typeof rem.value === 'number') {
      return rem.value;
    }
  }
  return null;
}

function parseGroupModels(description) {
  const raw = String(description || '').trim();
  if (!raw) return [];
  const cleaned = raw.replace(/^models?\s+(?:within|in)\s+this\s+group\s*[:：]\s*/i, '').trim();
  if (!cleaned) return [];
  return cleaned
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter((s) => s && s.length <= 64);
}

function parseQuotaSummaryGroups(groups, { includeModelGroups = false } = {}) {
  if (!Array.isArray(groups)) return includeModelGroups ? { windows: [], modelGroups: [] } : [];
  const normalizedGroups = groups
    .map((g) => {
      const displayName = g.displayName ?? g.display_name ?? g.name ?? '';
      const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
      const buckets = rawBuckets
        .map((b) => {
          const bucketId = String(b.bucketId ?? b.bucket_id ?? b.id ?? '').trim();
          const bName = String(b.displayName ?? b.display_name ?? b.name ?? bucketId).trim();
          return {
            bucketId: bucketId || bName,
            displayName: bName || bucketId,
            remainingFraction: readRemainingFraction(b),
            remainingAmount: Number.isFinite(b.remainingAmount) && b.remainingAmount >= 0 ? b.remainingAmount : null,
            resetTime: parseIsoDate(b.resetTime ?? b.reset_time),
            resetDescription: b.description || null,
            disabled: Boolean(b.disabled),
            window: b.window || null,
          };
        })
        .filter((b) => !b.disabled && (b.remainingFraction !== null || b.remainingAmount !== null));

      return {
        title: shortGroupTitle(displayName),
        models: parseGroupModels(g.description),
        buckets,
      };
    })
    .filter((g) => g.buckets.length > 0)
    .sort((a, b) => groupSortRank(a.title) - groupSortRank(b.title));

  const windows = [];
  const modelGroups = [];
  for (const g of normalizedGroups) {
    if (g.models.length > 0) {
      modelGroups.push({ title: g.title, models: g.models });
    }
    const withCadence = g.buckets
      .map((b) => ({ bucket: b, cadence: detectCadence(b) }))
      .sort((a, b) => a.cadence.rank - b.cadence.rank);

    for (const { bucket, cadence } of withCadence) {
      // An absolute count without a denominator does not imply a percentage.
      const usage = bucket.remainingFraction === null
        ? { remainingAmount: bucket.remainingAmount }
        : { usedPercent: Math.round((1 - Math.max(0, Math.min(1, bucket.remainingFraction))) * 1000) / 10 };
      windows.push({
        id: `agy-${bucket.bucketId}`,
        title: `${g.title} · ${cadence.title}`,
        ...usage,
        resetsAt: bucket.resetTime,
        resetDescription: bucket.resetDescription,
        windowMinutes: cadence.minutes,
      });
    }
  }
  return includeModelGroups ? { windows, modelGroups } : windows;
}

function parseAgyUsageDetails(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('agy usage returned empty output');
  // Handle occasional non-JSON prefix lines by locating first JSON object.
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      parsed = JSON.parse(trimmed.slice(start, end + 1));
    } else {
      throw new Error('agy usage output is not valid JSON');
    }
  }

  let payload = null;
  if (parsed.command) {
    if (parsed.status !== 'SUCCESS' || parsed.command.name !== 'usage') {
      throw new Error('agy usage command reported non-success status');
    }
    payload = parsed.command.data;
  } else if (parsed.response && Array.isArray(parsed.response.groups)) {
    payload = parsed.response;
  } else if (parsed.summary && Array.isArray(parsed.summary.groups)) {
    payload = parsed.summary;
  } else if (Array.isArray(parsed.groups)) {
    payload = parsed;
  }

  if (!payload || !Array.isArray(payload.groups)) {
    throw new Error('agy usage report missing quota groups');
  }

  const { windows, modelGroups } = parseQuotaSummaryGroups(payload.groups, { includeModelGroups: true });
  if (windows.length === 0) {
    throw new Error('agy usage report has no enabled quota buckets');
  }
  return { windows, modelGroups };
}

function parseAgyUsageJson(rawText) {
  return parseAgyUsageDetails(rawText).windows;
}

function inferGroupForStatusLineId(bucketId) {
  const lower = String(bucketId || '').toLowerCase();
  if (lower.includes('gemini')) return 'Gemini';
  if (lower.includes('claude') || lower.includes('gpt') || lower.includes('3p')) return 'Claude/GPT';
  return 'Antigravity';
}

function parseStatusLineSnapshot(rawJson) {
  const obj = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  const quota = obj?.quota;
  if (!quota || typeof quota !== 'object') return null;

  const grouped = new Map();
  for (const [id, entry] of Object.entries(quota)) {
    if (!entry || typeof entry !== 'object') continue;
    const frac = entry.fraction ?? entry.remainingFraction ?? entry.remaining_fraction;
    const amount = entry.amount ?? entry.remainingAmount ?? entry.remaining_amount;
    const hasFraction = Number.isFinite(frac) && frac >= 0 && frac <= 1;
    if (!hasFraction && !(Number.isFinite(amount) && amount >= 0)) continue;
    const groupName = inferGroupForStatusLineId(id);
    if (!grouped.has(groupName)) grouped.set(groupName, []);
    grouped.get(groupName).push({
      bucketId: id,
      displayName: id,
      remainingFraction: hasFraction ? frac : null,
      remainingAmount: amount,
      resetTime: parseIsoDate(entry.reset ?? entry.resetTime ?? entry.reset_time),
      disabled: false,
    });
  }

  const groups = Array.from(grouped.entries()).map(([displayName, buckets]) => ({ displayName, buckets }));
  const windows = parseQuotaSummaryGroups(groups);
  if (windows.length === 0) return null;

  return {
    windows,
    capturedAt: parseIsoDate(obj.capturedAt || obj.captured_at),
  };
}

function statusLineUsage(snapshot, intervalSec = 180, now = Date.now()) {
  const captured = Date.parse(snapshot.capturedAt);
  const ageLimit = Math.max(30, Number(intervalSec) || 180) * 1000;
  const expired = snapshot.windows.some(w => w.resetsAt && Date.parse(w.resetsAt) <= now);
  const validTime = Number.isFinite(captured) && captured <= now;
  const stale = !validTime || now - captured >= ageLimit || expired;
  return {
    ok: true,
    source: 'statusline',
    plan: 'StatusLine',
    capturedAt: validTime ? snapshot.capturedAt : null,
    stale,
    staleReason: stale ? '本地快照已过期或缺少有效采集时间' : null,
    windows: snapshot.windows,
  };
}

function readStatusLineFallback(customPaths) {
  const paths = customPaths || getStatusLinePaths();
  for (const filePath of paths) {
    if (!isFile(filePath)) continue;
    try {
      const parsed = parseStatusLineSnapshot(fs.readFileSync(filePath, 'utf8'));
      if (parsed) return { ...parsed, filePath };
    } catch {
      // Ignore corrupt snapshot and try next candidate.
    }
  }
  return null;
}

function classifyCliError(err) {
  const combined = `${err?.message || ''}\n${err?.stderr || ''}\n${err?.stdout || ''}`.toLowerCase();
  if (err?.killed || combined.includes('timed out')) {
    return { kind: 'transient', error: 'agy usage 查询超时，将自动重试' };
  }
  if (
    combined.includes('not logged in') ||
    combined.includes('sign in') ||
    combined.includes('unauthenticated') ||
    combined.includes('401') ||
    combined.includes('403') ||
    combined.includes('login')
  ) {
    return {
      kind: 'auth',
      error: 'Antigravity CLI 尚未登录或会话已过期',
      hint: '请在终端运行 agy 完成 Google 账号登录后自动同步',
      copyCommand: 'agy',
    };
  }
  if (combined.includes('api key') || combined.includes('api_key')) {
    return {
      kind: 'setup',
      error: 'API Key 模式不支持查询订阅额度',
      hint: '请改用 Google 账号登录 agy CLI 后查询订阅额度',
      copyCommand: 'agy',
    };
  }
  return { kind: 'transient', error: 'agy usage 执行失败，将自动重试' };
}

async function fetchAntigravity(ctx = {}) {
  const base = { id: 'antigravity', name: 'Antigravity', shortName: 'AGY', accent: '#4285f4' };
  const located = locateAgyBinary(ctx.account?.localPath || ctx.config?.antigravityCliPath);

  if (located.overrideError) {
    return {
      ...base,
      ok: false,
      kind: 'setup',
      source: 'cli',
      error: located.overrideError,
      hint: '请检查环境变量 ANTIGRAVITY_CLI_PATH 或配置文件中的路径',
    };
  }

  let cliFailure = null;

  if (located.binary) {
    let tempDir = null;
    try {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-island-agy-'));
      const ver = await getAgyVersion(located.binary, tempDir);
      if (ver && !isVersionAtLeast(ver, MIN_AGY_VERSION)) {
        cliFailure = {
          kind: 'setup',
          error: `agy 版本过旧（当前 ${ver.join('.')}，需要 v1.5.22+）`,
          hint: '请升级 Antigravity CLI 到 v1.5.22 或更高版本',
          copyCommand: INSTALL_CMD_WIN,
          docsUrl: DOCS_URL,
        };
      } else {
        const { stdout } = await runCommand(located.binary, ['usage', '--json'], CLI_TIMEOUT_MS, tempDir);
        const { windows, modelGroups } = parseAgyUsageDetails(stdout);
        return {
          ...base,
          ok: true,
          source: 'agy-cli',
          plan: 'CLI',
          windows,
          ...(modelGroups.length ? { modelGroups } : {}),
        };
      }
    } catch (err) {
      cliFailure = classifyCliError(err);
    } finally {
      if (tempDir) {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
  }

  // Fallback to official `agy` statusLine local snapshot if configured.
  const statusLine = readStatusLineFallback();
  if (statusLine) {
    return { ...base, ...statusLineUsage(statusLine, ctx.config?.refreshIntervalSec) };
  }

  if (cliFailure) {
    if (cliFailure.kind === 'transient') {
      throw new Error(cliFailure.error);
    }
    return { ...base, ok: false, source: 'cli', ...cliFailure };
  }

  return {
    ...base,
    ok: false,
    kind: 'setup',
    source: 'cli',
    error: '未检测到官方 agy CLI',
    hint: '安装 Antigravity CLI（v1.5.22+）并运行 agy 登录，即可自动同步 Gemini 与 Claude/GPT 额度',
    copyCommand: INSTALL_CMD_WIN,
    docsUrl: DOCS_URL,
  };
}

module.exports = {
  id: 'antigravity',
  name: 'Antigravity',
  shortName: 'AGY',
  accent: '#4285f4',
  category: 'international',
  metricType: 'quota',
  description: 'Google Antigravity 官方 CLI（Gemini 与 Claude/GPT 额度）',
  authModes: [
    { id: 'local', label: '官方 agy CLI / statusLine', placeholder: '留空自动定位 agy.exe，也可手动指定路径' },
  ],
  docsUrl: DOCS_URL,
  enabledByDefault: true,
  fetch: fetchAntigravity,
  fetchAntigravity,
  parseAgyUsageJson,
  parseAgyUsageDetails,
  parseStatusLineSnapshot,
  statusLineUsage,
  parseVersion,
  isVersionAtLeast,
  locateAgyBinary,
};

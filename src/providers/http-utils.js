'use strict';
// Shared HTTP, cURL/Cookie/User-Agent extraction, numeric clamping, and formatting helpers.

function unescapeCmdCarets(str) {
  return str
    .replace(/\^\r?\n/g, '')
    .replace(/\^(.)/g, '$1')
    .replace(/%%/g, '%');
}

function unescapeAnsiC(str) {
  return str.replace(/\\(['"\\nrt]|x[0-9a-fA-F]{2})/g, (_m, seq) => {
    if (seq === "'") return "'";
    if (seq === '"') return '"';
    if (seq === '\\') return '\\';
    if (seq === 'n') return '\n';
    if (seq === 'r') return '\r';
    if (seq === 't') return '\t';
    if (seq.startsWith('x')) return String.fromCharCode(parseInt(seq.slice(1), 16));
    return seq;
  });
}

function sanitizeCookie(str) {
  let cleaned = String(str || '')
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || !cleaned.includes('=')) return null;
  return cleaned;
}

function extractUserAgent(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) return '';
  const cmdJoined = text.replace(/\^\r?\n\s*/g, ' ');
  const bashJoined = text.replace(/\\\r?\n\s*/g, ' ');

  const cmdUa = cmdJoined.match(/(?:-H|--header)\s+\^"user-agent\s*:\s*([\s\S]*?)\^"(?=\s|$)/i);
  if (cmdUa) return unescapeCmdCarets(cmdUa[1]).trim();

  const ansiUa = bashJoined.match(/(?:-H|--header)\s+\$'user-agent\s*:\s*((?:[^'\\]|\\.)*)'/i);
  if (ansiUa) return unescapeAnsiC(ansiUa[1]).trim();

  const bashUa =
    bashJoined.match(/(?:-H|--header)\s+'user-agent\s*:\s*([^']+)'/i) ||
    bashJoined.match(/(?:-H|--header)\s+"user-agent\s*:\s*((?:[^"\\]|\\.)+)"/i);
  if (bashUa) return bashUa[1].replace(/\\"/g, '"').trim();

  const lineUa = text.match(/^\s*user-agent\s*:\s*(.+)$/im);
  if (lineUa) return lineUa[1].trim();

  return '';
}

function extractCookieHeader(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) return null;

  // 1. Copy as PowerShell: System.Net.Cookie("name", "value", ...)
  if (/System\.Net\.Cookie\s*\(/i.test(text)) {
    const pairs = [];
    const re = /System\.Net\.Cookie\s*\(\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
      pairs.push(`${m[1]}=${m[2]}`);
    }
    if (pairs.length > 0) return sanitizeCookie(pairs.join('; '));
  }

  const cmdJoined = text.replace(/\^\r?\n\s*/g, ' ');
  const bashJoined = text.replace(/\\\r?\n\s*/g, ' ');

  // 2. Copy as cURL (cmd)
  const cmdFlag = cmdJoined.match(/(?:-b|--cookie)\s+\^"([\s\S]*?)\^"(?=\s|$)/i);
  if (cmdFlag) return sanitizeCookie(unescapeCmdCarets(cmdFlag[1]));
  const cmdHdr = cmdJoined.match(/(?:-H|--header)\s+\^"cookie\s*:\s*([\s\S]*?)\^"(?=\s|$)/i);
  if (cmdHdr) return sanitizeCookie(unescapeCmdCarets(cmdHdr[1]));

  // 3. Copy as cURL (bash ANSI-C $'...' or standard quotes)
  const ansiB = bashJoined.match(/(?:-b|--cookie)\s+\$'((?:[^'\\]|\\.)*)'/i);
  if (ansiB) return sanitizeCookie(unescapeAnsiC(ansiB[1]));
  const ansiH = bashJoined.match(/(?:-H|--header)\s+\$'cookie\s*:\s*((?:[^'\\]|\\.)*)'/i);
  if (ansiH) return sanitizeCookie(unescapeAnsiC(ansiH[1]));

  const bashB =
    bashJoined.match(/(?:-b|--cookie)\s+'([^']+)'/i) ||
    bashJoined.match(/(?:-b|--cookie)\s+"((?:[^"\\]|\\.)+)"/i);
  if (bashB) return sanitizeCookie(bashB[1].replace(/\\"/g, '"'));

  const bashH =
    bashJoined.match(/(?:-H|--header)\s+'cookie\s*:\s*([^']+)'/i) ||
    bashJoined.match(/(?:-H|--header)\s+"cookie\s*:\s*((?:[^"\\]|\\.)+)"/i);
  if (bashH) return sanitizeCookie(bashH[1].replace(/\\"/g, '"'));

  // 4. Explicit JSON header object
  const fetchCookie = text.match(/["']cookie["']\s*:\s*["']([^"']+)["']/i);
  if (fetchCookie) return sanitizeCookie(fetchCookie[1]);

  // 5. Multiline request headers (`cookie: val` or DevTools table `cookie\nval`)
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const sameLine = line.match(/^cookie\s*:\s*(.+)$/i);
    if (sameLine) return sanitizeCookie(sameLine[1]);
    if (/^cookie\s*:?$/i.test(line) && i + 1 < lines.length) {
      const nextVal = sanitizeCookie(lines[i + 1]);
      if (nextVal) return nextVal;
    }
  }

  // 6. Bare cookie string
  if (/^\s*(curl|fetch|Invoke-WebRequest|\$session)\b/i.test(text)) return null;
  if (lines.length === 1) return sanitizeCookie(text);

  return null;
}

function extractRequestMeta(rawInput) {
  return {
    cookie: extractCookieHeader(rawInput),
    userAgent: extractUserAgent(rawInput),
  };
}

function diagnoseExtractionFailure(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) return '内容为空，请先复制请求或 Cookie。';
  if (/^\s*fetch\s*\(/i.test(text)) {
    return '检测到「复制为 fetch」格式：浏览器不会在 fetch 代码里包含 Cookie。请改选「复制为 cURL (bash / cmd)」或「复制请求标头」。';
  }
  if (/^\s*curl\b/i.test(text)) {
    return '已识别到 cURL 命令，但该请求中不包含 Cookie。请在 Network 面板选择主文档或 API 请求后再右键复制。';
  }
  return '未在粘贴内容中识别到 Cookie，请确认复制了「复制为 cURL (bash / cmd)」、「复制为 PowerShell」、「复制请求标头」或直接复制 cookie 值。';
}

function clampPct(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(0, Math.min(100, n)) * 10) / 10;
}

function toNum(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function toIsoDate(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    const ms = val > 1e12 ? val : val * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    const d = new Date(val.trim());
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function formatMoney(amount, currency = 'USD') {
  const n = toNum(amount);
  if (n === null) return '--';
  const cur = String(currency || 'USD').toUpperCase();
  const sym = cur === 'CNY' || cur === 'RMB' ? '¥' : cur === 'USD' ? '$' : `${cur} `;
  const fixed = Math.abs(n) >= 100 ? n.toFixed(1) : n.toFixed(2);
  return `${sym}${fixed}`;
}

function normalizeBaseUrl(rawUrl, fallback) {
  const text = String(rawUrl || '').trim();
  const target = text || fallback;
  if (!target) return null;
  const withScheme = /^https?:\/\//i.test(target) ? target : `https://${target}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname))) {
      return null;
    }
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

module.exports = {
  sanitizeCookie,
  extractCookieHeader,
  extractUserAgent,
  extractRequestMeta,
  diagnoseExtractionFailure,
  clampPct,
  toNum,
  toIsoDate,
  formatMoney,
  normalizeBaseUrl,
};

'use strict';
// Official Antigravity CLI `statusLine` capture callback.
// Reads one JSON statusLine event from stdin, extracts only quota fractions/reset times,
// and atomically saves ~/.ai-usage-island/antigravity-statusline.json (prints nothing to stdout).
// Configure in ~/.gemini/antigravity-cli/settings.json:
//   "statusLine": {
//     "type": "command",
//     "command": "node \"<path-to-this-file>\"",
//     "enabled": true,
//     "stack_with_default": true
//   }

const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_STDIN_BYTES = 256 * 1024;
const OUT_DIR = path.join(os.homedir(), '.ai-usage-island');
const OUT_FILE = path.join(OUT_DIR, 'antigravity-statusline.json');

function normalizeEvent(rawText, now = new Date()) {
  const event = JSON.parse(rawText);
  const inputQuota = event && typeof event.quota === 'object' ? event.quota : null;
  if (!inputQuota) return null;

  const quota = {};
  for (const [id, item] of Object.entries(inputQuota)) {
    if (!item || typeof item !== 'object' || item.disabled === true) continue;
    const rawFrac = item.remainingFraction ?? item.remaining_fraction ?? item.fraction;
    const fraction = typeof rawFrac === 'number' && Number.isFinite(rawFrac) && rawFrac >= 0 && rawFrac <= 1 ? rawFrac : null;
    const rawAmount = item.remainingAmount ?? item.remaining_amount ?? item.amount;
    const amount = typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount >= 0 ? rawAmount : null;
    if (fraction === null && amount === null) continue;

    let reset = null;
    const abs = item.resetTime ?? item.reset_time ?? item.reset;
    if (typeof abs === 'string' && abs.trim()) {
      const d = new Date(abs.trim());
      if (!Number.isNaN(d.getTime())) reset = d.toISOString();
    } else if (typeof item.resetInSeconds === 'number' && item.resetInSeconds > 0) {
      reset = new Date(now.getTime() + item.resetInSeconds * 1000).toISOString();
    }
    quota[id] = { fraction, amount, reset };
  }

  if (Object.keys(quota).length === 0) return null;
  return { capturedAt: now.toISOString(), quota };
}

function saveAtomic(snapshot, outFile = OUT_FILE) {
  const dir = path.dirname(outFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${outFile}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
  fs.renameSync(tmp, outFile);
}

if (require.main === module) {
  const chunks = [];
  let total = 0;
  process.stdin.on('data', (chunk) => {
    total += chunk.length;
    if (total <= MAX_STDIN_BYTES) chunks.push(chunk);
  });
  process.stdin.on('end', () => {
    if (total === 0 || total > MAX_STDIN_BYTES) return;
    try {
      const snap = normalizeEvent(Buffer.concat(chunks).toString('utf8'));
      if (snap) saveAtomic(snap);
    } catch {
      // Never pollute agy status line stdout/stderr on empty or partial events.
    }
  });
}

module.exports = { normalizeEvent, saveAtomic, OUT_FILE };

'use strict';

// Select display fields explicitly. Providers may also return personal metadata.
function fields(source, keys) {
  const result = {};
  for (const key of keys) {
    const value = source?.[key];
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) result[key] = value;
  }
  return result;
}

function usagePreview(snapshot) {
  const out = fields(snapshot, ['plan', 'credits', 'capturedAt', 'stale']);
  if (snapshot.balance) {
    out.balance = fields(snapshot.balance, ['display', 'short', 'amount', 'currency']);
    if (Array.isArray(snapshot.balance.details)) {
      out.balance.details = snapshot.balance.details.map(d => fields(d, ['label', 'value']));
    }
  }
  if (Array.isArray(snapshot.windows)) {
    out.windows = snapshot.windows.map(w => fields(w, [
      'id', 'title', 'usedPercent', 'remainingAmount', 'resetsAt', 'windowMinutes', 'subtitle', 'resetDescription',
    ]));
  }
  return out;
}

function cacheSnapshot(snapshot) {
  const out = {
    ...fields(snapshot, ['ok', 'source', 'updatedAt', 'checkedAt']),
    ...usagePreview(snapshot),
  };
  // Old caches used the time the file was checked, even for expired snapshots.
  if (out.source === 'statusline') {
    if (!(Date.parse(out.capturedAt) <= Date.now())) out.capturedAt = null;
    out.updatedAt = out.capturedAt || null;
  }
  return out;
}

module.exports = { usagePreview, cacheSnapshot };

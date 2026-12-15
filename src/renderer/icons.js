'use strict';
// Crisp minimalist inline SVG brand marks for built-in AI providers.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.IslandIcons = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SVGS = {
    codex: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 4.8L2.6 8l2.9 3.2"/><path d="M10.5 4.8L13.4 8l-2.9 3.2"/><path d="M9 3.5L7 12.5"/></svg>`,
    gemini: `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d="M8 1.5C8.5 5.1 10.9 7.5 14.5 8c-3.6.5-6 2.9-6.5 6.5-.5-3.6-2.9-6-6.5-6.5C5.1 7.5 7.5 5.1 8 1.5z"/></svg>`,
    antigravity: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 12.5L8 2.8l4.8 9.7"/><path d="M4.8 9.5c2-1.2 4.4-1.2 6.4 0"/><circle cx="8" cy="6.2" r="1" fill="currentColor" stroke="none"/></svg>`,
    claude: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 2v12M2 8h12M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4"/></svg>`,
    cursor: `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d="M3.2 2.2l10.2 4.6-4.5 1.7-1.7 4.5L3.2 2.2z"/></svg>`,
    copilot: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="4.5" width="11.6" height="7.5" rx="3"/><circle cx="6" cy="8.2" r="1" fill="currentColor" stroke="none"/><circle cx="10" cy="8.2" r="1" fill="currentColor" stroke="none"/><path d="M6 2.5h4"/></svg>`,
    openrouter: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="3.5" cy="8" r="1.5"/><circle cx="12.5" cy="4" r="1.5"/><circle cx="12.5" cy="12" r="1.5"/><path d="M5 7.4l6-2.8M5 8.6l6 2.8"/></svg>`,
    manus: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12V4.5l5 4.2 5-4.2V12"/></svg>`,
    kimi: `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d="M10.8 2.6a5.6 5.6 0 1 0 2.6 8.9 4.5 4.5 0 1 1-2.6-8.9z"/></svg>`,
    minimax: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.8 11V5l2.7 3.5L8 5v6M10.6 5l2.6 6M13.2 5l-2.6 6"/></svg>`,
    zai: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 3.5h9L3.5 12.5h9"/></svg>`,
    deepseek: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 9.5c1.8-3.6 5.6-5.2 9.6-4.2 1.2.3 2 1.3 2 2.4 0 2.6-2.8 4.6-6.2 4.6-2.4 0-4.2-.9-5.4-2.8z"/><circle cx="9.8" cy="7.6" r=".8" fill="currentColor" stroke="none"/></svg>`,
    siliconflow: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.6"/><path d="M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2"/></svg>`,
    workbuddy: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4.8" width="11" height="8.2" rx="2"/><path d="M5.8 4.8V3.6a1.4 1.4 0 0 1 1.4-1.4h1.6a1.4 1.4 0 0 1 1.4 1.4v1.2"/></svg>`,
    traecn: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3.5h10M8 3.5v9"/><circle cx="8" cy="12.5" r="1" fill="currentColor" stroke="none"/></svg>`,
    mimo: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 11.5V4.8h5.4c1 0 1.6.6 1.6 1.6v5.1M6.3 7.5v4M12.6 4.8v6.7"/></svg>`,
    newapi: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2L13.2 5v6L8 13.8 2.8 11V5L8 2.2z"/><path d="M8 8v5.8M8 8l5.2-3M8 8L2.8 5"/></svg>`,
  };

  function hexToRgb(hex) {
    const clean = String(hex || '#6366f1').replace('#', '');
    if (clean.length !== 6) return '99, 102, 241';
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)
      ? `${r}, ${g}, ${b}`
      : '99, 102, 241';
  }

  function renderIconHtml(providerId, shortName, accent, sizeClass = 'provider-badge') {
    const rgb = hexToRgb(accent);
    const svg = SVGS[String(providerId || '').toLowerCase()];
    const inner = svg || String(shortName || 'AI').slice(0, 3);
    return `<span class="${sizeClass}" style="--p-rgb:${rgb};background:linear-gradient(145deg, rgba(${rgb}, 0.95), rgba(${rgb}, 0.65));box-shadow:0 2px 8px rgba(${rgb}, 0.32), inset 0 1px 0 rgba(255,255,255,0.28);">${inner}</span>`;
  }

  function renderMiniRing(percent, toneColor) {
    const p = Math.max(0, Math.min(100, Number(percent) || 0));
    const r = 5.2;
    const c = 2 * Math.PI * r;
    const offset = c * (1 - p / 100);
    return `<svg class="mini-ring" viewBox="0 0 14 14" width="13" height="13"><circle cx="7" cy="7" r="${r}" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1.8"/><circle cx="7" cy="7" r="${r}" fill="none" stroke="${toneColor}" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 7 7)"/></svg>`;
  }

  return { SVGS, hexToRgb, renderIconHtml, renderMiniRing };
});

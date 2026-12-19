'use strict';
// Crisp minimalist inline SVG brand marks for built-in AI providers.

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.IslandIcons = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function mark(paths) {
    return `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  }

  const symbols = {
    pulse: 'M2 9v2m4-6v10M10 2v16m4-12v8m4-6v4',
    plus: 'M10 3v14M3 10h14',
    refresh: 'M17 8a7 7 0 1 0-.6 5M17 3v5h-5',
    layout: 'M4 3h12q1.5 0 1.5 1.5v11Q17.5 17 16 17H4q-1.5 0-1.5-1.5v-11Q2.5 3 4 3ZM8.5 3v14m0-8h9',
    settings: 'M2 6h3m4 0h9M2 14h9m4 0h3M5 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    clock: 'M2.5 10a7.5 7.5 0 1 0 15 0 7.5 7.5 0 1 0-15 0M10 5.7V10l3 1.8',
    pin: 'M6 3h8l-1 5 3 3v1H4v-1l3-3zM10 12v5',
    hide: 'M3 3h14M6 11l4-4 4 4M10 7v10',
    search: 'M14.5 8.5a6 6 0 1 1-12 0 6 6 0 1 1 12 0ZM13 13l4.5 4.5',
    folder: 'M2 5q0-1.5 1.5-1.5H8l2 2h6.5Q18 5.5 18 7v8q0 1.5-1.5 1.5h-13Q2 16.5 2 15ZM2 8.5h16',
    lock: 'M6 9V6a4 4 0 1 1 8 0v3M5 9h10q1 0 1 1v6q0 1-1 1H5q-1 0-1-1v-6q0-1 1-1M10 12v2',
    grip: 'M7 5h.2M7 10h.2M7 15h.2M13 5h.2M13 10h.2M13 15h.2',
    up: 'm5 12 5-5 5 5',
    down: 'm5 8 5 5 5-5',
    star: 'm10 2 2.5 5 5.5.8-4 4 .9 5.6-4.9-2.6-4.9 2.6.9-5.6-4-4L7.5 7Z',
    check: 'm4 10 4 4 8-8',
    edit: 'm13 3 4 4L7 17l-4 .5.5-4zM11 5l4 4',
    wallet: 'M16 7V4L4 6Q2 6 2 8v7q0 2 2 2h12q2 0 2-2V9q0-2-2-2H4m14 4h-4v2h4',
    trash: 'M3 5h14M8 5V3h4v2M5 5l1 12h8l1-12M8.5 9v4m3-4v4',
  };

  function glyph(name) {
    return mark(`<path d="${symbols[name]}"/>`);
  }

  if (typeof document !== 'undefined') {
    document.querySelectorAll('[data-icon]').forEach(el => el.insertAdjacentHTML('afterbegin', glyph(el.dataset.icon)));
  }

  const SVGS = {
    codex: mark('<path d="M7 6.5 3.5 10 7 13.5M11 13.5h5"/><rect x="1.5" y="2.5" width="17" height="15" rx="5"/>'),
    gemini: mark('<path fill="currentColor" stroke="none" d="M10 0Q11 9 20 10 11 11 10 20 9 11 0 10 9 9 10 0"/>'),
    antigravity: mark('<path stroke-width="2.7" d="M1.8 16C6 16 6.4 4 10 4s4 12 8.2 12"/>'),
    claude: mark(Array.from({length:14}, (_,i) => `<path transform="rotate(${i*360/14} 10 10)" d="M10 10 9.3 ${1+i%3*.55}"/>`).join('')),
    cursor: mark('<path d="M10 1 18 5.5v9L10 19l-8-4.5v-9z"/><path fill="currentColor" stroke="none" d="m2 5.5 16 0-8 13.5V10z"/><path d="m2 14.5 8-4.5"/>'),
    copilot: mark('<rect x="2" y="3" width="8" height="6.7" rx="3"/><rect x="10" y="3" width="8" height="6.7" rx="3"/><path d="M3 9 2 11v4q8 6 16 0v-4l-1-2M7 12v2m6-2v2"/>'),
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
    'reset-radar': mark('<circle cx="10" cy="10" r="7.2"/><circle cx="10" cy="10" r="3.6" opacity=".6"/><path d="M10 10l5-5"/><circle cx="10" cy="10" r="1.2" fill="currentColor" stroke="none"/>'),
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
    const key = String(providerId || '').toLowerCase();
    const fallback = String(shortName || 'AI').slice(0, 3).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    const inner = Object.hasOwn(SVGS, key) ? SVGS[key] : fallback;
    return `<span class="${sizeClass}" style="--p-rgb:${rgb}" aria-hidden="true">${inner}</span>`;
  }

  function renderMiniRing(percent, toneColor) {
    const p = Math.max(0, Math.min(100, Number(percent) || 0));
    const r = 5.2;
    const c = 2 * Math.PI * r;
    const offset = c * (1 - p / 100);
    return `<svg class="mini-ring" viewBox="0 0 14 14" width="16" height="16" aria-hidden="true"><circle cx="7" cy="7" r="${r}" fill="none" stroke="currentColor" opacity=".2" stroke-width="1.8"/><circle cx="7" cy="7" r="${r}" fill="none" stroke="${toneColor}" opacity="${p ? 1 : 0}" stroke-width="1.8" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" transform="rotate(-90 7 7)"/></svg>`;
  }

  return { SVGS, glyph, hexToRgb, renderIconHtml, renderMiniRing };
});

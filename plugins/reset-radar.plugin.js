'use strict';
// AI Reset Radar (AI 重置雷达) — lightweight drop-in plugin for AI Usage Island.
// Combines public AI news RSS, official release feeds, status-page outage feeds,
// and holiday/calendar patterns to predict the next promotional/global quota reset
// window for ChatGPT/Codex, Claude, and Gemini/Antigravity.
//
// Zero API keys, zero credentials, read-only public feeds, 15-minute memory cache.
// Install: copy to %USERPROFILE%\.ai-usage-island\plugins\reset-radar.js

const CACHE_TTL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6500;
const DAY_MS = 86400 * 1000;

const FEEDS = {
  googleEn:
    'https://news.google.com/rss/search?q=(%22banked+reset%22+OR+%22limit+reset%22+OR+%22quota+reset%22+OR+%22resets+quota%22+OR+%22usage+reset%22+OR+%22reset+landing%22+OR+%222x+usage%22+OR+%22free+reset%22+OR+Tibo)+(OpenAI+OR+ChatGPT+OR+Codex+OR+Claude+OR+Anthropic+OR+Gemini+OR+Antigravity)+when:14d&hl=en-US&gl=US&ceid=US:en',
  googleZh:
    'https://news.google.com/rss/search?q=(ChatGPT+OR+Codex+OR+Claude+OR+Gemini+OR+Antigravity)+(%E9%87%8D%E7%BD%AE+OR+%E6%B8%85%E9%9B%B6+OR+%E7%BF%BB%E5%80%8D+OR+%E4%BF%83%E9%94%80+OR+%E9%A2%84%E5%91%8A)+when:14d&hl=zh-CN&gl=CN&ceid=CN:zh-Hans',
  openaiRss: 'https://openai.com/news/rss.xml',
  openaiStatus: 'https://status.openai.com/api/v2/incidents.json',
  claudeStatus: 'https://status.claude.com/api/v2/incidents.json',
};

const NOISE_RE =
  /银行信贷|信贷额度|贷款|融资|股市|股价|财报|烧钱|市值|价格翻倍|涨价|上下文.{0,6}清零|排查指南|stock jumps|the onion|community center|wi-?fi password|surveillance|iphone pin|post-election|wealth firm|book report|选型|对比|how to get one|when do .* limits reset\?|usage limits:\s*session/i;

const PLATFORMS = [
  {
    id: 'openai',
    title: 'ChatGPT / Codex',
    matchRe: /\b(openai|chatgpt|codex|gpt-?\d(?:\.\d)?|gpt-live|skydive|tibo|thsottiaux)\b|openai|chatgpt|codex/i,
    holidayWeight: { christmas: 24, newYear: 18, monthStart: 6 },
    defaultCadenceLabel: '下个周五/重大发布',
  },
  {
    id: 'claude',
    title: 'Claude',
    matchRe: /\b(claude|anthropic|fable|mythos|opus|sonnet)\b|claude|anthropic/i,
    holidayWeight: { christmas: 26, newYear: 16, monthStart: 4 },
    defaultCadenceLabel: '重大故障/节日窗口',
  },
  {
    id: 'gemini',
    title: 'Gemini / Antigravity',
    matchRe: /\b(gemini|antigravity|google ai)\b|gemini|antigravity/i,
    holidayWeight: { christmas: 14, newYear: 20, monthStart: 22 },
    defaultCadenceLabel: '月初全局同步/里程碑',
  },
];

const TEASER_RE =
  /reset\s+landing|schedules?\s+(?:a\s+)?(?:[a-z]+\s+\d+\s+)?(?:global\s+)?(?:chatgpt|codex|claude|gemini|usage|quota|limit).{0,24}reset|offers?\s+one-time.{0,18}reset|reset\s+promise|prepares?\s+(?:a\s+)?(?:reset\s+button|banked\s+resets?)|banked\s+resets?\s+(?:coming|rollout|for)|2x\s+(?:usage|limit)|double\s+(?:usage|limit)|holiday\s+(?:boost|reset|promo)|free\s+(?:usage\s+)?reset|即将重置|明日重置|将为.{0,8}重置|预告.{0,12}重置|额度翻倍|双倍额度|圣诞.{0,10}(?:重置|福利|翻倍)/i;

const RECENT_RESET_RE =
  /resets?\s+(?:gemini|codex|chatgpt|claude|usage|all)?\s*quotas?|额度已重置|全员重置|又重置了|已重置.{0,12}额度|usage\s+limit\s+reset\s+landed|free\s+reset\s+window/i;

const LAUNCH_RE =
  /\b(introducing|releases?|launches?|unveils?|persistent mode|chat\s*&\s*work)\b|正式上线|重大改版|深夜掀桌|合二为一|发布\s*(?:gpt|claude|gemini|codex)/i;

function decodeXml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripPublisher(title) {
  return String(title || '').replace(/\s+[-–—|]\s+[^-–—|]{2,40}$/, '').trim();
}

function parseRssItems(xml, sourceName, maxItems = 25) {
  const text = String(xml || '');
  const items = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(text)) !== null && items.length < maxItems) {
    const block = m[1];
    const rawTitle = (block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
    const rawDate = (block.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1] || '';
    const rawDesc = (block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i) || [])[1] || '';
    const title = decodeXml(rawTitle);
    if (!title) continue;
    const pubMs = Date.parse(decodeXml(rawDate));
    items.push({
      source: sourceName,
      title: stripPublisher(title),
      rawTitle: title,
      snippet: decodeXml(rawDesc).slice(0, 180),
      pubMs: Number.isFinite(pubMs) ? pubMs : null,
    });
  }
  return items;
}

function parseStatusIncidents(json, platformId, nowMs) {
  const incidents = Array.isArray(json?.incidents) ? json.incidents : [];
  const out = [];
  for (const inc of incidents.slice(0, 15)) {
    const createdMs = Date.parse(inc?.created_at || inc?.updated_at);
    if (!Number.isFinite(createdMs) || nowMs - createdMs > 7 * DAY_MS) continue;
    const impact = String(inc?.impact || 'minor').toLowerCase();
    const name = String(inc?.name || '').trim();
    if (!name) continue;
    // Focus on user-facing chat/agent/quota/model incidents rather than pure enterprise SSO/billing admin noise.
    const relevant =
      platformId === 'openai'
        ? /chatgpt|codex|gpt|api|plan|plus|pro|limit|usage|elevated|error|outage/i.test(name)
        : /claude|opus|sonnet|fable|mythos|code|limit|usage|elevated|error|outage/i.test(name);
    if (!relevant) continue;
    out.push({
      platformId,
      name,
      impact,
      createdMs,
      ageHours: Math.max(0, (nowMs - createdMs) / 3600000),
    });
  }
  return out;
}

function isNoiseHeadline(title) {
  return NOISE_RE.test(String(title || ''));
}

function formatMonthDay(ms) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatDateTimeShort(ms) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function parseExplicitTargetMs(text, pubMs, nowMs) {
  const s = String(text || '');
  const baseMs = Number.isFinite(pubMs) ? pubMs : nowMs;

  // e.g. "tomorrow by 4pm PST"
  const relMatch = s.match(/\btomorrow\b(?:[^0-9]{0,20}(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(pst|pdt|utc|est|edt)?)?/i);
  if (relMatch) {
    if (relMatch[1]) {
      let hr = Number(relMatch[1]) % 12;
      if (String(relMatch[3]).toLowerCase() === 'pm') hr += 12;
      const min = Number(relMatch[2] || 0);
      const tz = String(relMatch[4] || 'pst').toLowerCase();
      const tzOffsetHours = tz === 'pst' ? -8 : tz === 'pdt' ? -7 : tz === 'est' ? -5 : tz === 'edt' ? -4 : 0;
      const tzBase = new Date(baseMs + tzOffsetHours * 3600000);
      const utcMs = Date.UTC(
        tzBase.getUTCFullYear(),
        tzBase.getUTCMonth(),
        tzBase.getUTCDate() + 1,
        hr - tzOffsetHours,
        min,
        0
      );
      if (utcMs > nowMs && utcMs - nowMs <= 14 * DAY_MS) return utcMs;
    } else {
      const d = new Date(baseMs + DAY_MS);
      const utcMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 16, 0, 0);
      if (utcMs > nowMs && utcMs - nowMs <= 7 * DAY_MS) return utcMs;
    }
  }

  // e.g. "Dec 25" / "December 25" / "Jan 1"
  const monthNames = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const enDate = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i);
  if (enDate) {
    const month = monthNames[enDate[1].toLowerCase().slice(0, 3)];
    const day = Number(enDate[2]);
    if (day >= 1 && day <= 31) {
      const now = new Date(nowMs);
      let year = now.getFullYear();
      let candidate = new Date(year, month, day, 8, 0, 0).getTime();
      if (candidate < nowMs - 2 * DAY_MS && month === 0 && now.getMonth() === 11) {
        candidate = new Date(year + 1, month, day, 8, 0, 0).getTime();
      }
      if (candidate > nowMs && candidate - nowMs <= 21 * DAY_MS) return candidate;
    }
  }

  // e.g. "12月25日"
  const zhDate = s.match(/(\d{1,2})月(\d{1,2})[日号]/);
  if (zhDate) {
    const month = Number(zhDate[1]) - 1;
    const day = Number(zhDate[2]);
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      const now = new Date(nowMs);
      let year = now.getFullYear();
      let candidate = new Date(year, month, day, 8, 0, 0).getTime();
      if (candidate < nowMs - 2 * DAY_MS && month === 0 && now.getMonth() === 11) {
        candidate = new Date(year + 1, month, day, 8, 0, 0).getTime();
      }
      if (candidate > nowMs && candidate - nowMs <= 21 * DAY_MS) return candidate;
    }
  }

  return null;
}

function snapToUtcHour(ms, utcHour = 0) {
  const d = new Date(ms);
  let target = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), utcHour, 0, 0);
  if (target <= ms) target += DAY_MS;
  return target;
}

function nextMonthFirstUtcMs(nowMs) {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 0, 0);
}

function nextMondayUtcMs(nowMs) {
  const d = new Date(nowMs);
  const day = d.getUTCDay(); // 0=Sun..1=Mon..6=Sat
  const delta = (1 - day + 7) % 7 || 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + delta, 0, 0, 0);
}

function upcomingCalendarWindows(nowMs) {
  const now = new Date(nowMs);
  const y = now.getFullYear();
  const m = now.getMonth();
  const candidates = [
    // Dec 24 16:00 PST == Dec 25 00:00 UTC (08:00 Beijing)
    { key: 'christmas', label: '圣诞窗口', ts: Date.UTC(y, 11, 25, 0, 0, 0) },
    // Dec 31 16:00 PST == Jan 1 00:00 UTC (08:00 Beijing)
    { key: 'newYear', label: '元旦窗口', ts: Date.UTC(m === 11 ? y + 1 : y, 0, 1, 0, 0, 0) },
    // 1st of next month 00:00 UTC (08:00 Beijing)
    { key: 'monthStart', label: '月初同步', ts: nextMonthFirstUtcMs(nowMs) },
  ];
  return candidates
    .map((c) => ({ ...c, daysAway: (c.ts - nowMs) / DAY_MS }))
    .filter((c) => c.daysAway >= 0 && c.daysAway <= 14)
    .sort((a, b) => a.daysAway - b.daysAway);
}

function nextFridayAfternoonMs(nowMs) {
  const d = new Date(nowMs);
  const day = d.getUTCDay(); // Friday 16:00 PST == Saturday 00:00 UTC (08:00 Beijing)
  const delta = (6 - day + 7) % 7 || 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + delta, 0, 0, 0);
}

function shortenHeadline(title, maxLen = 36) {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen - 1);
  // Avoid cutting an English word in half when a space is near the end.
  const cut = /[a-z0-9]$/i.test(slice) && slice.lastIndexOf(' ') > maxLen * 0.55
    ? slice.slice(0, slice.lastIndexOf(' '))
    : slice;
  return cut.trimEnd() + '…';
}

function matchPlatformsForHeadline(title) {
  const s = String(title || '');
  const hits = [];
  for (const plat of PLATFORMS) {
    const m = s.match(plat.matchRe);
    if (m && typeof m.index === 'number') hits.push({ id: plat.id, index: m.index });
  }
  if (hits.length <= 1) return hits.map((h) => h.id);
  // If multiple vendors appear in a comparison/rivalry title ("GPT-6.3 beats Claude"),
  // attribute only to the primary (earliest) subject unless explicitly joint.
  if (/\b(?:both|all)\b|同时|一起|均宣布/i.test(s)) return hits.map((h) => h.id);
  hits.sort((a, b) => a.index - b.index);
  return [hits[0].id];
}

function predictResets({ newsItems = [], incidents = [], nowMs = Date.now(), feedsOk = 0 } = {}) {
  const calendar = upcomingCalendarWindows(nowMs);
  const filteredNews = newsItems.filter((it) => {
    if (!it || !it.title || isNoiseHeadline(it.rawTitle || it.title)) return false;
    if (Number.isFinite(it.pubMs) && nowMs - it.pubMs > 15 * DAY_MS) return false;
    return true;
  });

  const newsByPlatform = new Map(PLATFORMS.map((p) => [p.id, []]));
  for (const it of filteredNews) {
    for (const pid of matchPlatformsForHeadline(it.rawTitle || it.title)) {
      newsByPlatform.get(pid)?.push(it);
    }
  }

  const windows = [];
  const highlights = [];
  let maxScore = 0;

  for (const plat of PLATFORMS) {
    let score = 16; // Honest baseline when quiet
    const reasons = [];
    let explicitTargetMs = null;
    let hasTeaser = false;
    let recentResetMs = null;
    let majorIncidentMs = null;
    let minorIncidentCount = 0;
    let recentLaunchMs = null;

    const platNews = newsByPlatform.get(plat.id) || [];
    for (const it of platNews) {
      const ageHours = Number.isFinite(it.pubMs) ? Math.max(0, (nowMs - it.pubMs) / 3600000) : 72;
      const text = `${it.title} ${it.snippet || ''}`;

      if (TEASER_RE.test(text) && ageHours <= 10 * 24) {
        hasTeaser = true;
        const parsed = parseExplicitTargetMs(text, it.pubMs, nowMs);
        if (parsed && (!explicitTargetMs || parsed < explicitTargetMs)) explicitTargetMs = parsed;
        if (highlights.length < 6) {
          highlights.push({
            score: 100 - ageHours * 0.2,
            label: `${Number.isFinite(it.pubMs) ? formatMonthDay(it.pubMs) + ' ' : ''}${shortenHeadline(it.title)}`,
          });
        }
      } else if (RECENT_RESET_RE.test(text)) {
        if (!recentResetMs || (Number.isFinite(it.pubMs) && it.pubMs > recentResetMs)) {
          recentResetMs = it.pubMs || nowMs - 3 * DAY_MS;
        }
        if (highlights.length < 6) {
          highlights.push({
            score: 80 - ageHours * 0.3,
            label: `${Number.isFinite(it.pubMs) ? formatMonthDay(it.pubMs) + ' ' : ''}${shortenHeadline(it.title)}`,
          });
        }
      } else if (LAUNCH_RE.test(text) && ageHours <= 96) {
        if (!recentLaunchMs || (Number.isFinite(it.pubMs) && it.pubMs > recentLaunchMs)) {
          recentLaunchMs = it.pubMs || nowMs - 24 * 3600000;
        }
        if (highlights.length < 6) {
          highlights.push({
            score: 65 - ageHours * 0.3,
            label: `${Number.isFinite(it.pubMs) ? formatMonthDay(it.pubMs) + ' ' : ''}${shortenHeadline(it.title)}`,
          });
        }
      }
    }

    const platInc = incidents.filter((inc) => inc.platformId === plat.id);
    for (const inc of platInc) {
      if ((inc.impact === 'major' || inc.impact === 'critical') && inc.ageHours <= 120) {
        if (!majorIncidentMs || inc.createdMs > majorIncidentMs) majorIncidentMs = inc.createdMs;
        highlights.push({
          score: 90 - inc.ageHours * 0.4,
          label: `${formatMonthDay(inc.createdMs)} ${plat.id === 'openai' ? 'OpenAI' : 'Claude'} 故障: ${shortenHeadline(inc.name, 28)}`,
        });
      } else if (inc.ageHours <= 72) {
        minorIncidentCount += 1;
      }
    }

    // Score composition
    if (explicitTargetMs) {
      score += 68;
      reasons.push(`新闻预告 ${formatDateTimeShort(explicitTargetMs)}`);
    } else if (hasTeaser) {
      score += 36;
      reasons.push('发现重置/功能预告');
    }

    if (majorIncidentMs) {
      const ageH = (nowMs - majorIncidentMs) / 3600000;
      score += ageH <= 72 ? 28 : 16;
      reasons.push(`${formatMonthDay(majorIncidentMs)} 严重故障(补偿可能)`);
    } else if (minorIncidentCount >= 2) {
      score += 14;
      reasons.push(`近72h ${minorIncidentCount}次服务异常`);
    } else if (minorIncidentCount === 1) {
      score += 7;
      reasons.push('近期轻微波动');
    }

    if (recentLaunchMs) {
      score += 16;
      reasons.push(`${formatMonthDay(recentLaunchMs)} 新品/改版`);
    }

    // Calendar holiday / monthly sync bonus
    let bestCal = null;
    for (const cal of calendar) {
      const w = plat.holidayWeight[cal.key] || 0;
      if (w <= 0) continue;
      const proximity = cal.daysAway <= 3 ? 1 : cal.daysAway <= 7 ? 0.85 : 0.55;
      const bonus = Math.round(w * proximity);
      if (!bestCal || bonus > bestCal.bonus) bestCal = { ...cal, bonus };
    }
    if (bestCal && bestCal.bonus >= 8) {
      score += bestCal.bonus;
      reasons.push(bestCal.label);
    }

    // Recent reset cooldown (if reset happened < 48h ago and no fresh explicit teaser)
    if (recentResetMs && !explicitTargetMs) {
      const hoursSince = (nowMs - recentResetMs) / 3600000;
      if (hoursSince <= 48) {
        score -= 18;
        reasons.push(`${formatMonthDay(recentResetMs)}刚重置`);
      } else {
        reasons.push(`上次${formatMonthDay(recentResetMs)}重置`);
      }
    }

    score = Math.max(12, Math.min(95, Math.round(score)));
    if (score > maxScore) maxScore = score;

    // Always compute a concrete predicted timestamp so the UI shows both exact predicted time and live countdown.
    let predictedMs = null;
    let timeTag = '预计';
    if (explicitTargetMs) {
      predictedMs = explicitTargetMs;
      timeTag = '预告';
    } else if (majorIncidentMs && (!bestCal || bestCal.daysAway > 3.5)) {
      // Compensation resets typically land ~2-3 days after a major incident, aligned to 00:00 UTC (08:00 Beijing / 16:00 PST).
      predictedMs = snapToUtcHour(Math.max(nowMs + 12 * 3600000, majorIncidentMs + 2 * DAY_MS), 0);
    } else if (bestCal && bestCal.ts > nowMs) {
      predictedMs = bestCal.ts;
    } else if (plat.id === 'gemini') {
      predictedMs = nextMonthFirstUtcMs(nowMs);
    } else if (plat.id === 'openai') {
      predictedMs = nextFridayAfternoonMs(nowMs);
    } else {
      predictedMs = nextMondayUtcMs(nowMs);
    }

    const resetsAt = new Date(predictedMs).toISOString();
    const predictedLabel = `${timeTag} ${formatDateTimeShort(predictedMs)}`;
    const reasonText = reasons.length ? reasons.slice(0, 3).join(' · ') : plat.defaultCadenceLabel;

    const level = explicitTargetMs ? '预告' : score >= 70 ? '高' : score >= 45 ? '中' : '低';
    const tone = explicitTargetMs || score >= 70 ? 'ok' : score >= 45 ? 'warn' : 'muted';

    windows.push({
      id: `${plat.id}-radar`,
      title: plat.title,
      valueLabel: `${level} ${score}%`,
      tone,
      resetsAt,
      resetDescription: predictedLabel,
      subtitle: `${predictedLabel} · ${reasonText}`,
    });
  }

  // Deduplicate top 3 news signals
  const seen = new Set();
  const topNews = highlights
    .sort((a, b) => b.score - a.score)
    .filter((h) => {
      const key = h.label.toLowerCase().slice(0, 22);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 3)
    .map((h) => h.label);

  const plan =
    feedsOk === 0
      ? '离线日历'
      : maxScore >= 75
        ? '高概率窗口'
        : maxScore >= 48
          ? '新闻关注'
          : '常规观测';

  const modelGroups = topNews.length
    ? [{ title: '最新信号', models: topNews }]
    : [{ title: '信号源', models: [feedsOk > 0 ? '近14天暂无明确全局重置预告' : '网络暂不可达，已回退日历推算'] }];

  return {
    ok: true,
    plan,
    source: 'plugin',
    windows,
    modelGroups,
  };
}

async function fetchWithTimeout(fetchFn, url, kind = 'text') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'AI-Usage-Island-Radar/0.3',
        Accept: kind === 'json' ? 'application/json' : 'application/rss+xml, application/xml, text/xml, */*',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return kind === 'json' ? await res.json() : await res.text();
  } finally {
    clearTimeout(timer);
  }
}

let cachedResult = null;
let cachedAt = 0;

async function fetchLiveForecast(ctx = {}) {
  const nowMs = Date.now();
  if (cachedResult && nowMs - cachedAt < CACHE_TTL_MS) {
    return cachedResult;
  }

  const fetchFn = ctx.fetch || globalThis.fetch;
  const tasks = [
    fetchWithTimeout(fetchFn, FEEDS.googleEn, 'text').then((xml) => ({ kind: 'rss', items: parseRssItems(xml, 'google-en', 25) })),
    fetchWithTimeout(fetchFn, FEEDS.googleZh, 'text').then((xml) => ({ kind: 'rss', items: parseRssItems(xml, 'google-zh', 25) })),
    fetchWithTimeout(fetchFn, FEEDS.openaiRss, 'text').then((xml) => ({ kind: 'rss', items: parseRssItems(xml.slice(0, 120_000), 'openai-rss', 12) })),
    fetchWithTimeout(fetchFn, FEEDS.openaiStatus, 'json').then((j) => ({ kind: 'inc', items: parseStatusIncidents(j, 'openai', nowMs) })),
    fetchWithTimeout(fetchFn, FEEDS.claudeStatus, 'json').then((j) => ({ kind: 'inc', items: parseStatusIncidents(j, 'claude', nowMs) })),
  ];

  const settled = await Promise.allSettled(tasks);
  const newsItems = [];
  const incidents = [];
  let feedsOk = 0;

  for (const r of settled) {
    if (r.status !== 'fulfilled') continue;
    feedsOk += 1;
    if (r.value.kind === 'rss') newsItems.push(...r.value.items);
    else if (r.value.kind === 'inc') incidents.push(...r.value.items);
  }

  const result = predictResets({ newsItems, incidents, nowMs, feedsOk });
  if (feedsOk > 0) {
    cachedResult = result;
    cachedAt = nowMs;
  }
  return result;
}

module.exports = {
  id: 'reset-radar',
  name: 'AI 重置雷达',
  shortName: 'RDR',
  accent: '#f59e0b',
  category: 'custom',
  metricType: 'forecast',
  description: '结合 OpenAI / Anthropic 官方动态、故障页与公开 AI 新闻，预测下一次全局或福利额度重置窗口（仅供参考）。',
  enabledByDefault: true,
  fetch: fetchLiveForecast,
  _internal: {
    FEEDS,
    decodeXml,
    parseRssItems,
    parseStatusIncidents,
    parseExplicitTargetMs,
    isNoiseHeadline,
    predictResets,
    clearCache() {
      cachedResult = null;
      cachedAt = 0;
    },
  },
};

// Live market data (dates, price band, GMP, subscription, offer-document links) from ipogyani.com's
// public IPO pages. Their robots.txt allows these pages with a 10s crawl delay, which lib/http.js honours.
// Only factual market fields are kept; their editorial content (AI predictions, reviews, flags) is not copied.
import { get } from '../http.js';

const BASE = 'https://ipogyani.com';
export const SOURCE_NAME = 'ipogyani.com';

export async function listSlugs() {
  const slugs = new Set();
  for (const path of ['/live-ipo', '/upcoming-ipo', '/ipo-gmp-today']) {
    const html = await get(BASE + path);
    for (const m of html.matchAll(/href="\/ipo\/([a-z0-9-]+)"/g)) slugs.add(m[1]);
  }
  return [...slugs];
}

function rscText(html) {
  let s = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)<\/script>/g)) {
    try { s += JSON.parse('"' + m[1] + '"'); } catch { /* skip malformed chunk */ }
  }
  return s;
}

// Return the balanced {...} JSON value starting at index `start`, or null.
function balancedAt(s, start) {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

function findIpoObject(s, slug) {
  const key = `"slug":"${slug}"`;
  let from = 0, best = null;
  while ((from = s.indexOf(key, from)) !== -1) {
    const start = s.lastIndexOf('{"id":', from);
    if (start !== -1 && from - start < 400) {
      const txt = balancedAt(s, start);
      try {
        const o = JSON.parse(txt);
        if (o.slug === slug && (!best || Object.keys(o).length > Object.keys(best).length)) best = o;
      } catch { /* not a clean object */ }
    }
    from += key.length;
  }
  return best;
}

const num = (v) => { if (v === null || v === undefined || v === '') return null; const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };

export async function getIpo(slug) {
  const html = await get(`${BASE}/ipo/${slug}`);
  const o = findIpoObject(rscText(html), slug);
  if (!o) throw new Error(`no structured data on page for ${slug}`);
  const sub = o.subscription || {};
  const notOpen = !num(sub.total) && !sub.day;
  const issue = o.issueDetails || {};
  return {
    slug: o.slug,
    name: o.name,
    exchange: o.exchange,
    sector: o.sector || null,
    logoUrl: o.logoUrl || null,
    openDate: o.openDate, closeDate: o.closeDate, allotmentDate: o.allotmentDate, listDate: o.listDate,
    priceMin: num(o.priceMin), priceMax: num(o.priceMax), lotSize: num(o.lotSize), faceValue: num(o.faceValue),
    issueSizeCr: num(o.issueSizeCr ?? o.issueSize),
    freshIssueCr: num(issue.freshIssueCr), ofsCr: num(issue.ofsCr),
    quota: { qib: num(issue.qibQuotaPercent), nii: num(issue.niiQuotaPercent), retail: num(issue.retailQuotaPercent), employee: num(issue.employeeQuotaPercent) },
    status: o.status,
    registrar: o.registrar || null, leadManager: o.leadManager || null,
    marketCapCr: num(o.marketCap), peRatio: num(o.peRatio),
    about: o.aboutCompany || null,
    gmp: num(o.gmp), gmpPercent: num(o.gmpPercent), gmpUpdated: o.gmpLastUpdated || null,
    gmpHistory: (o.gmpHistory || []).map((h) => ({ t: h.date, gmp: num(h.gmp), pct: num(h.gmpPercent) })).filter((h) => h.gmp !== null),
    subscription: notOpen ? { total: null, qib: null, nii: null, snii: null, retail: null, day: null, isFinal: false, updated: null } : {
      total: num(sub.total), qib: num(sub.qib), nii: num(sub.nii), bnii: null, snii: num(sub.shni), retail: num(sub.retail),
      day: sub.day ?? null, isFinal: !!sub.isFinal, updated: o.subscriptionLastUpdated || null,
    },
    subscriptionHistory: (o.subscriptionHistory || []).map((h) => ({
      date: h.date, time: h.time, day: h.dayNumber, qib: num(h.qib), nii: num(h.nii), bnii: num(h.bnii), snii: num(h.snii),
      retail: num(h.retail), employee: num(h.employee), total: num(h.total),
    })),
    anchorInvestors: (o.anchorBook || []).map((a) => a.name).filter(Boolean),
    drhpUrl: o.drhpUrl || null, rhpUrl: o.rhpUrl || null, anchorInvestorsUrl: o.anchorInvestorsUrl || null,
    sourceFinancials: o.financials || null,
    sourceUrl: `${BASE}/ipo/${slug}`,
  };
}

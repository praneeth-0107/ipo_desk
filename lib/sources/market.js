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

// Recently listed IPOs, from the GMP page's "GMP vs actual listing" table:
// name, listing date, exchange, issue price and the last GMP recorded before listing.
export async function listListed() {
  const html = await get(BASE + '/ipo-gmp-today');
  const out = [];
  for (const row of html.match(/<tr[\s\S]*?<\/tr>/g) || []) {
    const href = row.match(/href="(\/listed-ipo\/\d{4}\/([a-z0-9-]+))"/);
    if (!href) continue;
    const t = row.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const m = t.match(/^(.*?) Listing (\d{4}-\d{2}-\d{2}) (Mainboard|SME|[A-Z]+ SME) Rs ([\d,.]+) ([+-])\s?Rs ([\d,.]+)/);
    if (!m) continue;
    const num = (x) => parseFloat(x.replace(/,/g, ''));
    out.push({ path: href[1], slug: href[2] + '-ipo', name: m[1], listedOn: m[2], exchange: m[3], issuePrice: num(m[4]), lastGmp: (m[5] === '-' ? -1 : 1) * num(m[6]) });
  }
  return out;
}

// Actual listing outcome, read from the listed-IPO page's summary text.
export async function getListing(path) {
  const html = await get(BASE + path);
  const t = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const n = (re) => { const m = t.match(re); return m ? parseFloat(m[1].replace(/,/g, '')) : null; };
  const date = t.match(/Listed on (\d{1,2} [A-Z][a-z]+ \d{4})/);
  return {
    issuePrice: n(/Issue Price \(Upper\) Rs ([\d,.]+)/),
    price: n(/Listing Price Rs ([\d,.]+)/),
    close: n(/Closing Price \([A-Z]+\) Rs ([\d,.]+)/),
    listedOn: date ? new Date(date[1] + ' 12:00 UTC').toISOString().slice(0, 10) : null,
    mainboard: !/SME/.test(t.slice(0, 600)),
    url: BASE + path,
  };
}

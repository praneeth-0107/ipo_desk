// API response builders, shared by the live server (server.js) and the static snapshot (scripts/snapshot.js).
import { getDb } from './store.js';
import { analyze } from './analysis.js';
import { SOURCE_NAME } from './sources/market.js';

const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); // IST date

export function phase(ipo) {
  const t = today();
  if (ipo.listDate && ipo.listDate <= t) return 'listed';
  if (['open', 'closed', 'upcoming'].includes(ipo.status) && !(ipo.status === 'open' && ipo.closeDate < t)) return ipo.status;
  if (ipo.openDate && ipo.openDate > t) return 'upcoming';
  if (ipo.closeDate && ipo.closeDate >= t) return 'open';
  return 'closed';
}

function summary(ipo) {
  const a = analyze(ipo);
  return {
    slug: ipo.slug, name: ipo.name, sector: ipo.sector, logoUrl: ipo.logoUrl, phase: phase(ipo),
    openDate: ipo.openDate, closeDate: ipo.closeDate, listDate: ipo.listDate, allotmentDate: ipo.allotmentDate,
    priceMin: ipo.priceMin, priceMax: ipo.priceMax, lotSize: ipo.lotSize, issueSizeCr: ipo.issueSizeCr,
    gmp: ipo.gmp, gmpPercent: ipo.gmpPercent, subscription: ipo.subscription,
    gmpTrend: (ipo.gmpHistory || []).slice(-12).map((h) => h.gmp),
    score: a.score, signal: a.signal, estListing: a.estListing, gainPerLot: a.gainPerLot,
    revenueCagr: a.growth?.revenueCagr ?? null, patMargin: a.growth?.patMargin ?? null,
    docStatus: ipo.document ? (ipo.document.error ? 'error' : 'parsed') : 'pending',
    doubts: ipo.document?.doubts?.length || 0,
    listing: ipo.listing || null,
  };
}

export function iposView() {
  const db = getDb();
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const list = Object.values(db.ipos).filter((i) => !i.listDate || i.listDate >= cutoff).map(summary);
  const order = { open: 0, closed: 1, upcoming: 2, listed: 3 };
  list.sort((a, b) => order[a.phase] - order[b.phase] || (a.closeDate || '').localeCompare(b.closeDate || ''));
  return { ipos: list, status: db.status, source: SOURCE_NAME, generatedAt: new Date().toISOString() };
}

export function ipoView(slug) {
  const db = getDb(), ipo = db.ipos[slug];
  if (!ipo) return null;
  const news = (db.news || []).filter((n) => n.slug === ipo.slug).slice(0, 25);
  return { ...ipo, phase: phase(ipo), analysis: analyze(ipo), source: SOURCE_NAME, news };
}

export function pipelineView() {
  const db = getDb(), parsed = db.pipeline || {};
  return { filings: (db.filings || []).map((f) => ({ ...f, ...(parsed[f.page] || {}), growth: analyze({ document: parsed[f.page]?.document }).growth })) };
}

export const newsView = (limit = 100) => ({ news: (getDb().news || []).slice(0, Math.min(limit, 400)) });

export function listingsView() {
  const rows = Object.values(getDb().ipos).filter((i) => i.listing?.price).map((i) => ({ slug: i.slug, name: i.name, logoUrl: i.logoUrl, sector: i.sector, ...i.listing }))
    .sort((a, b) => (b.listedOn || '').localeCompare(a.listedOn || ''));
  return { listings: rows };
}

export const statusView = () => getDb().status;

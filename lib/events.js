// Change detection -> "news" events. Every refresh diffs what it fetched against what was stored and
// turns meaningful changes (new IPO, price band, open/close, GMP moves, subscription updates, SEBI
// filings, parsed offer documents) into events that are saved and pushed live to browsers.
import { EventEmitter } from 'events';

export const bus = new EventEmitter();
bus.setMaxListeners(200);

const MAX_NEWS = 400;
let seq = 0;

export function emitNews(db, ev) {
  db.news = db.news || [];
  const e = { id: `${Date.now().toString(36)}-${(seq++).toString(36)}`, t: new Date().toISOString(), tone: 'info', ...ev };
  // Collapse repeats of the same kind for the same IPO within 30 minutes (e.g. several GMP ticks).
  const dup = db.news.find((n) => n.slug && n.slug === e.slug && n.type === e.type && Date.now() - Date.parse(n.t) < 30 * 60e3);
  if (dup && (e.type === 'gmp' || e.type === 'subscription')) Object.assign(dup, { ...e, id: dup.id, t: e.t });
  else db.news.unshift(e);
  if (db.news.length > MAX_NEWS) db.news.length = MAX_NEWS;
  bus.emit('news', dup && (e.type === 'gmp' || e.type === 'subscription') ? dup : e);
  return e;
}

const fx = (n, d = 2) => (n == null ? '–' : (+n).toLocaleString('en-IN', { maximumFractionDigits: d }));
const rs = (n) => `₹${fx(n, 1)}`;

export function diffIpo(old, rec) {
  const out = [];
  const base = { slug: rec.slug, name: rec.name };
  if (!old) {
    out.push({ ...base, type: 'new_ipo', tone: 'info', title: `${rec.name} IPO announced`,
      detail: [rec.openDate && `Opens ${rec.openDate}`, rec.priceMax && `price band ₹${fx(rec.priceMin, 0)}–${fx(rec.priceMax, 0)}`, rec.issueSizeCr && `issue ₹${fx(rec.issueSizeCr, 0)} Cr`].filter(Boolean).join(' · ') });
    return out;
  }
  if (!old.priceMax && rec.priceMax) out.push({ ...base, type: 'price_band', title: `${rec.name}: price band set at ₹${fx(rec.priceMin, 0)}–${fx(rec.priceMax, 0)}`, detail: rec.lotSize ? `Lot ${rec.lotSize} shares` : '' });
  else if (old.priceMax && rec.priceMax && old.priceMax !== rec.priceMax) out.push({ ...base, type: 'price_band', title: `${rec.name}: price band revised to ₹${fx(rec.priceMin, 0)}–${fx(rec.priceMax, 0)}`, detail: `was ₹${fx(old.priceMin, 0)}–${fx(old.priceMax, 0)}` });
  if (old.openDate !== rec.openDate && rec.openDate) out.push({ ...base, type: 'dates', title: `${rec.name}: bidding dates ${rec.openDate} → ${rec.closeDate}`, detail: rec.listDate ? `Listing ${rec.listDate}` : '' });
  if (old.status !== rec.status && rec.status) {
    const s = rec.subscription || {};
    const t = { open: `${rec.name} IPO opens for bidding`, closed: `${rec.name} IPO closes${s.total ? ` — subscribed ${fx(s.total)}x` : ''}`, listed: `${rec.name} lists today`, upcoming: `${rec.name} IPO scheduled` }[rec.status];
    if (t) out.push({ ...base, type: 'status', tone: rec.status === 'open' ? 'up' : 'info', title: t, detail: rec.status === 'closed' && s.qib != null ? `QIB ${fx(s.qib)}x · NII ${fx(s.nii)}x · Retail ${fx(s.retail)}x` : '' });
  }
  if (rec.gmp != null && old.gmp != null) {
    const d = rec.gmp - old.gmp;
    const thresh = Math.max(1, (rec.priceMax || 100) * 0.01);
    if (Math.abs(d) >= thresh) out.push({ ...base, type: 'gmp', tone: d > 0 ? 'up' : 'down',
      title: `${rec.name} GMP ${d > 0 ? 'rises' : 'falls'} to ${rs(rec.gmp)}${rec.gmpPercent != null ? ` (${rec.gmpPercent > 0 ? '+' : ''}${fx(rec.gmpPercent, 1)}%)` : ''}`, detail: `from ${rs(old.gmp)}` });
  }
  const a = old.subscription || {}, b = rec.subscription || {};
  if (b.total != null && (b.total !== a.total || b.isFinal !== a.isFinal)) {
    const big = a.total == null || b.day !== a.day || b.isFinal || Math.abs(b.total - a.total) >= Math.max(0.25, (a.total || 0) * 0.1);
    if (big) out.push({ ...base, type: 'subscription', tone: 'up',
      title: `${rec.name} ${b.isFinal ? 'final subscription' : `subscribed ${fx(b.total)}x`}${b.isFinal ? ` ${fx(b.total)}x` : b.day ? ` (day ${b.day})` : ''}`,
      detail: `QIB ${fx(b.qib)}x · NII ${fx(b.nii)}x · Retail ${fx(b.retail)}x` });
  }
  if (!old.listDate && rec.listDate) out.push({ ...base, type: 'dates', title: `${rec.name}: listing date ${rec.listDate}`, detail: rec.allotmentDate ? `Allotment ${rec.allotmentDate}` : '' });
  if (!old.rhpUrl && rec.rhpUrl) out.push({ ...base, type: 'document', title: `${rec.name} files its Red Herring Prospectus`, detail: 'Queued for automatic analysis' });
  return out;
}

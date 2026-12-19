// Orchestrates the automatic pipeline (schedule lives in server.js):
//   market   - IPO list, GMP, subscription (mainboard only); changes become news events
//   filings  - SEBI public-issue filings; new DRHP/RHP filings become news events
//   documents- right after either: download + parse any new/changed DRHP/RHP, incl. the SEBI pipeline
import * as market from './sources/market.js';
import * as sebi from './sources/sebi.js';
import { analyzeDocument } from './drhp.js';
import { getDb, save, setStatus, upsertIpo } from './store.js';
import { bus, diffIpo, emitNews } from './events.js';
import { growthMetrics } from './analysis.js';

const running = new Set();
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function once(name, fn) {
  if (running.has(name)) return { skipped: true };
  running.add(name);
  setStatus(name, { running: true, startedAt: new Date().toISOString() });
  bus.emit('status');
  try {
    const r = await fn();
    setStatus(name, { running: false, ok: true, finishedAt: new Date().toISOString(), error: null, ...r });
    return r;
  } catch (e) {
    log(name, 'failed:', e.message);
    setStatus(name, { running: false, ok: false, finishedAt: new Date().toISOString(), error: e.message });
  } finally { running.delete(name); save(); bus.emit('status'); }
}

export const isRunning = (name) => running.has(name);

export function refreshMarket() {
  return once('market', async () => {
    const slugs = await market.listSlugs();
    log(`market: ${slugs.length} IPO pages to check`);
    let kept = 0, failed = 0, changes = 0;
    const db = getDb();
    const bootstrap = Object.keys(db.ipos).length === 0; // don't flood the feed on the very first run
    for (const slug of slugs) {
      try {
        const rec = await market.getIpo(slug);
        if (!/mainboard/i.test(rec.exchange || '')) continue;
        const old = db.ipos[slug] ? structuredClone(db.ipos[slug]) : null;
        upsertIpo(rec); kept++;
        const evs = bootstrap ? [] : diffIpo(old, rec);
        for (const e of evs) emitNews(db, e);
        changes += evs.length;
        save();
        bus.emit('update', { slug });
      } catch (e) { failed++; log('market', slug, e.message); }
    }
    return { checked: slugs.length, mainboard: kept, failed, changes };
  });
}

function docFor(ipo, filings) {
  if (ipo.rhpUrl) return { url: ipo.rhpUrl, type: 'RHP' };
  if (ipo.drhpUrl) return { url: ipo.drhpUrl, type: 'DRHP' };
  const f = sebi.matchFiling(filings, ipo.name);
  return f ? { filing: f, type: /RHP/.test(f.docType) && !/DRHP/.test(f.docType) ? 'RHP' : 'DRHP' } : null;
}

export function refreshDocuments({ force = false } = {}) {
  return once('documents', async () => {
    const db = getDb();
    let filings = db.filings || [];
    let done = 0, failed = 0;
    for (const ipo of Object.values(db.ipos)) {
      const d = docFor(ipo, filings);
      if (!d) continue;
      if (d.filing) d.url = d.filing.pdfUrl || (d.filing.pdfUrl = await sebi.pdfUrlForFiling(d.filing.page));
      if (!d.url) continue;
      const recentFail = ipo.document?.error && Date.now() - Date.parse(ipo.document.parsedAt || 0) < 6 * 36e5;
      if (!force && ipo.document?.url === d.url && (!ipo.document.error || recentFail)) continue;
      log(`docs: ${ipo.name} (${d.type})`);
      try {
        const firstRead = !ipo.document || ipo.document.url !== d.url;
        ipo.document = await analyzeDocument(ipo.slug, d.url, d.type, ipo.sourceFinancials); done++;
        if (firstRead) emitNews(db, docEvent(ipo.slug, ipo.name, ipo.document));
        bus.emit('update', { slug: ipo.slug });
      } catch (e) {
        failed++; ipo.document = { url: d.url, docType: d.type, error: e.message, parsedAt: new Date().toISOString() };
      }
      save();
    }
    // Pipeline: DRHPs filed with SEBI, parsed the same way.
    db.pipeline = db.pipeline || {};
    for (const f of filings.filter((x) => /^(U)?DRHP/i.test(x.docType)).slice(0, 15)) {
      const key = f.page;
      if (db.pipeline[key]?.document && !db.pipeline[key].document.error && !force) continue;
      try {
        f.pdfUrl = f.pdfUrl || await sebi.pdfUrlForFiling(f.page);
        if (!f.pdfUrl) continue;
        log(`docs: pipeline ${f.company}`);
        const slug = 'sebi-' + (f.page.match(/_(\d+)\.html/) || [, Date.now()])[1];
        const firstRead = !db.pipeline[key]?.document;
        db.pipeline[key] = { ...f, slug, document: await analyzeDocument(slug, f.pdfUrl, f.docType) }; done++;
        if (firstRead && !force) emitNews(db, docEvent(null, f.company, db.pipeline[key].document, 'pipeline'));
        bus.emit('update', { pipeline: true });
      } catch (e) { failed++; db.pipeline[key] = { ...f, document: { error: e.message } }; }
      save();
    }
    return { parsed: done, failed };
  });
}

export function refreshFilings() {
  return once('filings', async () => {
    const list = await sebi.listFilings();
    const db = getDb();
    const prev = new Map((db.filings || []).map((f) => [f.page, f]));
    const seenBefore = prev.size > 0;
    db.filings = list.map((f) => ({ ...prev.get(f.page), ...f }));
    let fresh = 0;
    for (const f of list) {
      if (prev.has(f.page) || !seenBefore) continue;
      fresh++;
      const kind = /addendum|corrigendum/i.test(f.docType) ? 'an update to its offer document' : /^RHP|red herring/i.test(f.docType) ? 'its Red Herring Prospectus' : 'a Draft Red Herring Prospectus';
      emitNews(db, { type: 'filing', name: f.company, title: `${f.company} files ${kind} with SEBI`, detail: f.docType, url: f.page });
    }
    if (fresh) bus.emit('update', { pipeline: true });
    return { filings: list.length, fresh };
  });
}

// Actual listing prices for recently listed mainboard IPOs, compared with what GMP implied.
export function refreshListings() {
  return once('listings', async () => {
    const db = getDb();
    let added = 0;
    for (const l of await market.listListed()) {
      if (!/mainboard/i.test(l.exchange)) continue;
      if (db.ipos[l.slug]?.listing?.price) continue;
      try {
        if (!db.ipos[l.slug]) {
          // Listed before the tracker saw it: keep a minimal record from the listing table.
          upsertIpo({ slug: l.slug, name: l.name, exchange: 'Mainboard', priceMax: l.issuePrice, listDate: l.listedOn, status: 'listed',
            gmpHistory: [], subscription: {}, sourceUrl: 'https://ipogyani.com' + l.path });
        }
        const ipo = db.ipos[l.slug];
        const lst = await market.getListing(l.path);
        if (!lst.price) continue;
        const before = (ipo.gmpHistory || []).filter((h) => !lst.listedOn || h.t.slice(0, 10) < lst.listedOn).pop();
        const lastGmp = before?.gmp ?? l.lastGmp ?? null;
        const issue = lst.issuePrice || l.issuePrice || ipo.priceMax;
        ipo.listing = { ...lst, issuePrice: issue, lastGmp, impliedPrice: lastGmp !== null && issue ? +(issue + lastGmp).toFixed(2) : null,
          gainPct: issue ? +(((lst.price - issue) / issue) * 100).toFixed(2) : null };
        if (!ipo.listDate && lst.listedOn) ipo.listDate = lst.listedOn;
        added++;
        const g = ipo.listing;
        emitNews(db, { slug: ipo.slug, name: ipo.name, type: 'status', tone: g.gainPct >= 0 ? 'up' : 'down',
          title: `${ipo.name} lists at ₹${g.price} (${g.gainPct >= 0 ? '+' : ''}${g.gainPct}%)`,
          detail: g.impliedPrice ? `GMP had implied ₹${g.impliedPrice} · closed day one at ₹${g.close ?? '–'}` : `closed day one at ₹${g.close ?? '–'}` });
        save(); bus.emit('update', { slug: ipo.slug });
      } catch (e) { log('listings', l.slug, e.message); }
    }
    return { added };
  });
}

export async function fullRefresh() {
  await refreshFilings();
  await refreshMarket();
  await refreshListings();
  await refreshDocuments();
}

function docEvent(slug, name, doc, where = 'ipo') {
  if (doc.error) return { slug, name, type: 'document', tone: 'down', title: `Could not read ${name}'s ${doc.docType || 'offer document'}`, detail: doc.error };
  const g = growthMetrics(doc.financials);
  const top = doc.shareholders?.holders?.[0];
  const bits = [g?.revenueCagr != null && `revenue CAGR ${g.revenueCagr}%`, g?.patMargin != null && `PAT margin ${g.patMargin}%`, top && `largest holder ${top.name} (${top.pct}%)`].filter(Boolean);
  return { slug, name, type: 'document', tone: 'info', where, title: `${name}: ${doc.docType || 'offer document'} analysed`, detail: bits.join(' · ') || 'Read automatically' };
}

// One-time backfill so the feed has history: replay stored GMP and subscription histories as events
// with their real timestamps.
export function backfillNews() {
  const db = getDb();
  if (db.news?.length) return;
  const evs = [];
  for (const ipo of Object.values(db.ipos)) {
    const base = { slug: ipo.slug, name: ipo.name };
    const h = ipo.gmpHistory || [];
    for (let i = 1; i < h.length; i++) {
      const d = h[i].gmp - h[i - 1].gmp;
      if (Math.abs(d) < Math.max(1, (ipo.priceMax || 100) * 0.01)) continue;
      evs.push({ ...base, t: h[i].t, type: 'gmp', tone: d > 0 ? 'up' : 'down', title: `${ipo.name} GMP ${d > 0 ? 'rises' : 'falls'} to ₹${h[i].gmp}${h[i].pct != null ? ` (${h[i].pct > 0 ? '+' : ''}${h[i].pct}%)` : ''}`, detail: `from ₹${h[i - 1].gmp}` });
    }
    for (const s of ipo.subscriptionHistory || []) {
      if (!s.total) continue;
      const t = new Date(`${s.date}T${(s.time || '17:00').padStart(5, '0')}:00+05:30`).toISOString();
      evs.push({ ...base, t, type: 'subscription', tone: 'up', title: `${ipo.name} subscribed ${s.total}x (day ${s.day})`, detail: `QIB ${s.qib ?? '–'}x · NII ${s.nii ?? '–'}x · Retail ${s.retail ?? '–'}x` });
    }
    if (ipo.openDate) evs.push({ ...base, t: new Date(`${ipo.openDate}T10:00:00+05:30`).toISOString(), type: 'status', tone: 'up', title: `${ipo.name} IPO opens for bidding`, detail: `₹${ipo.priceMin}–${ipo.priceMax} · lot ${ipo.lotSize}` });
    if (ipo.document && !ipo.document.error) evs.push({ ...docEvent(ipo.slug, ipo.name, ipo.document), t: ipo.document.parsedAt });
  }
  for (const f of db.filings || []) evs.push({ type: 'filing', name: f.company, t: new Date(`${f.date}T12:00:00+05:30`).toISOString(), title: `${f.company} files ${f.docType} with SEBI`, detail: f.docType, url: f.page });
  const now = Date.now();
  db.news = evs.filter((e) => e.t && Date.parse(e.t) <= now).sort((a, b) => b.t.localeCompare(a.t)).slice(0, 400)
    .map((e, i) => ({ id: `bf-${i}`, tone: 'info', ...e }));
  save();
}

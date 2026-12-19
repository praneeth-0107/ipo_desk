import express from 'express';
import cron from 'node-cron';
import { getDb } from './lib/store.js';
import { analyze } from './lib/analysis.js';
import { bus } from './lib/events.js';
import { fullRefresh, refreshMarket, refreshDocuments, refreshFilings, refreshListings, isRunning, backfillNews } from './lib/refresh.js';
import { SOURCE_NAME } from './lib/sources/market.js';

const PORT = +process.env.PORT || 3030;
const app = express();
app.use(express.static('public'));

const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); // IST date

function phase(ipo) {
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

app.get('/api/ipos', (req, res) => {
  const db = getDb();
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const list = Object.values(db.ipos).filter((i) => !i.listDate || i.listDate >= cutoff).map(summary);
  const order = { open: 0, closed: 1, upcoming: 2, listed: 3 };
  list.sort((a, b) => order[a.phase] - order[b.phase] || (a.closeDate || '').localeCompare(b.closeDate || ''));
  res.json({ ipos: list, status: db.status, source: SOURCE_NAME, generatedAt: new Date().toISOString() });
});

app.get('/api/ipos/:slug', (req, res) => {
  const ipo = getDb().ipos[req.params.slug];
  if (!ipo) return res.status(404).json({ error: 'not found' });
  const news = (getDb().news || []).filter((n) => n.slug === ipo.slug).slice(0, 25);
  res.json({ ...ipo, phase: phase(ipo), analysis: analyze(ipo), source: SOURCE_NAME, news });
});

app.get('/api/pipeline', (req, res) => {
  const db = getDb();
  const parsed = db.pipeline || {};
  res.json({ filings: (db.filings || []).map((f) => ({ ...f, ...(parsed[f.page] || {}), growth: analyze({ document: parsed[f.page]?.document }).growth })) });
});

app.get('/api/news', (req, res) => {
  const limit = Math.min(+req.query.limit || 100, 400);
  res.json({ news: (getDb().news || []).slice(0, limit) });
});

// GMP vs actual listing for recently listed IPOs
app.get('/api/listings', (req, res) => {
  const rows = Object.values(getDb().ipos).filter((i) => i.listing?.price).map((i) => ({ slug: i.slug, name: i.name, logoUrl: i.logoUrl, sector: i.sector, ...i.listing }))
    .sort((a, b) => (b.listedOn || '').localeCompare(a.listedOn || ''));
  res.json({ listings: rows });
});

app.get('/api/status', (req, res) => res.json(getDb().status));

// Live push: browsers keep this open and get every news event and data change as it happens.
app.get('/api/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const onNews = (e) => send('news', e);
  const onUpdate = (u) => send('update', u);
  const onStatus = () => send('status', getDb().status);
  bus.on('news', onNews); bus.on('update', onUpdate); bus.on('status', onStatus);
  onStatus();
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { clearInterval(ping); bus.off('news', onNews); bus.off('update', onUpdate); bus.off('status', onStatus); });
});

app.post('/api/refresh', (req, res) => {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return res.status(403).end();
  if (isRunning('market') || isRunning('documents')) return res.json({ started: false, reason: 'already running' });
  if (req.query.force === '1') refreshFilings().then(refreshListings).then(() => refreshDocuments({ force: true }));
  else fullRefresh();
  res.json({ started: true });
});

// Fully automatic schedule, in Indian market time.
//  - Bidding hours (Mon-Sat 09:00-19:59 IST): market data every 5 min, so GMP/subscription news lands fast.
//  - Off hours: every 30 min.
//  - SEBI filings every 30 min; any new DRHP/RHP is downloaded and analysed right away.
const TZ = { timezone: 'Asia/Kolkata' };
const marketCycle = async () => { await refreshMarket(); await refreshDocuments(); };
cron.schedule('20 10,11,12,16 * * 1-5', refreshListings, TZ); // listing day: open, mid-morning, close
cron.schedule('*/5 9-19 * * 1-6', marketCycle, TZ);
cron.schedule('*/30 0-8,20-23 * * 1-6', marketCycle, TZ);
cron.schedule('*/30 * * * 0', marketCycle, TZ);
cron.schedule('15,45 * * * *', async () => { await refreshFilings(); await refreshDocuments(); }, TZ);

app.listen(PORT, () => {
  console.log(`IPO Desk on http://localhost:${PORT}`);
  backfillNews();
  const last = getDb().status.market?.finishedAt;
  if (!last || Date.now() - Date.parse(last) > 10 * 60e3) fullRefresh();
});

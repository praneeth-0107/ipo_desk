import express from 'express';
import cron from 'node-cron';
import { getDb } from './lib/store.js';
import { iposView, ipoView, pipelineView, newsView, listingsView, statusView } from './lib/views.js';
import { bus } from './lib/events.js';
import { fullRefresh, refreshMarket, refreshDocuments, refreshFilings, refreshListings, isRunning, backfillNews } from './lib/refresh.js';

const PORT = +process.env.PORT || 3030;
const app = express();
app.use(express.static('public'));

app.get('/api/ipos', (req, res) => res.json(iposView()));
app.get('/api/ipos/:slug', (req, res) => { const v = ipoView(req.params.slug); v ? res.json(v) : res.status(404).json({ error: 'not found' }); });
app.get('/api/pipeline', (req, res) => res.json(pipelineView()));
app.get('/api/news', (req, res) => res.json(newsView(+req.query.limit || 100)));
app.get('/api/listings', (req, res) => res.json(listingsView()));
app.get('/api/status', (req, res) => res.json(statusView()));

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

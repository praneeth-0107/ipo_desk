// Static snapshot for hosting without a server (Vercel): runs one refresh cycle, then writes every
// API response as a JSON file.  Usage: node scripts/snapshot.js --out <dir> [--export-only]
import fs from 'fs';
import path from 'path';
import { fullRefresh } from '../lib/refresh.js';
import { iposView, ipoView, pipelineView, newsView, listingsView, statusView } from '../lib/views.js';
import { getDb } from '../lib/store.js';

const outIdx = process.argv.indexOf('--out');
const out = path.resolve(outIdx > 0 ? process.argv[outIdx + 1] : 'snapshot');
if (!process.argv.includes('--export-only')) await fullRefresh();

const write = (rel, obj) => { const f = path.join(out, 'api', rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(obj)); };
fs.rmSync(path.join(out, 'api'), { recursive: true, force: true });
write('ipos.json', iposView());
for (const slug of Object.keys(getDb().ipos)) write(`ipos/${slug}.json`, ipoView(slug));
write('news.json', newsView(400));
write('pipeline.json', pipelineView());
write('listings.json', listingsView());
write('status.json', statusView());
console.log(`snapshot written to ${out}/api (${Object.keys(getDb().ipos).length} IPOs)`);

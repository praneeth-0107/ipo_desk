import fs from 'fs';
import path from 'path';

const FILE = path.resolve(process.env.DATA_DIR || 'data', 'ipos.json');
fs.mkdirSync(path.dirname(FILE), { recursive: true });

let db = { ipos: {}, filings: [], status: {} };
if (fs.existsSync(FILE)) { try { db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* start fresh */ } }

// A process that was killed mid-job leaves running:true behind; nothing is running at startup.
for (const st of Object.values(db.status || {})) st.running = false;

export const getDb = () => db;
export function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, FILE);
}
export function setStatus(key, val) { db.status[key] = { ...(db.status[key] || {}), ...val }; }

// Merge fresh market data into the stored record, keeping our own GMP snapshots so the
// history survives even if the source trims theirs.
export function upsertIpo(rec) {
  const old = db.ipos[rec.slug] || {};
  const hist = new Map();
  for (const h of [...(old.gmpHistory || []), ...(rec.gmpHistory || [])]) if (h.t) hist.set(h.t, h);
  if (rec.gmp != null) {
    const last = [...hist.values()].sort((a, b) => a.t.localeCompare(b.t)).pop();
    if (!last || last.gmp !== rec.gmp) { const t = rec.gmpUpdated || new Date().toISOString(); hist.set(t, { t, gmp: rec.gmp, pct: rec.gmpPercent }); }
  }
  db.ipos[rec.slug] = {
    ...old, ...rec,
    gmpHistory: [...hist.values()].sort((a, b) => a.t.localeCompare(b.t)),
    document: old.document || null,
    firstSeen: old.firstSeen || new Date().toISOString(),
    lastSeen: new Date().toISOString(),
  };
  return db.ipos[rec.slug];
}

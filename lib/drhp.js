// Offer-document (DRHP / RHP) analysis: download, extract text, and parse
//  - shareholders holding >= 1% (SEBI ICDR mandated table in "Capital Structure")
//  - promoters
//  - restated financial summary (P&L + balance sheet) for growth analysis
// Heuristic parsing runs on every document. If DRHP_AI=1 and Anthropic credentials are available,
// Claude is also asked to extract the same fields from the relevant pages and fills any gaps.
import fs from 'fs';
import path from 'path';
import { get } from './http.js';
import { pdfPagesInWorker } from './pdfworker.js';

const PDF_DIR = path.resolve(process.env.DATA_DIR || 'data', 'pdfs');
fs.mkdirSync(PDF_DIR, { recursive: true });

// ---------- number helpers ----------
const NUM_RE = /^\(?-?[\d,]+(?:\.\d+)?\)?$/;
export function parseNum(cell) {
  const s = String(cell).replace(/[₹*%\s]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (!/^-?[\d,]+(\.\d+)?$/.test(s)) return null;
  const n = parseFloat(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}
const cells = (line) => line.split('|').map((c) => c.trim()).filter(Boolean);

// Pull trailing numeric cells from a table row. Handles "Label | 1,234.5 | (12.3) | -".
function rowValues(line) {
  const parts = line.split('|').map((c) => c.trim());
  const label = parts.shift() || '';
  const vals = [];
  for (const p of parts) {
    for (const tok of p.split(/\s+/)) {
      if (tok === '-' || tok === '–' || tok === '—') vals.push(null);
      else if (NUM_RE.test(tok)) vals.push(parseNum(tok));
    }
  }
  return { label, vals };
}

function unitFactorToCrore(text) {
  const head = text.slice(0, 1500).toLowerCase();
  if (/in\s*₹?\s*(rs\.?\s*)?lakhs?|₹\s*in\s*lakhs?|rs\.?\s*in\s*lakhs?|\(in lakhs?\)|lakh/.test(head)) return 1 / 100;
  if (/crore/.test(head)) return 1;
  if (/thousand/.test(head)) return 1 / 10000;
  return 1 / 10; // ₹ million is the most common DRHP unit
}

// ---------- period labels ----------
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
function periodLabels(headerText, n) {
  const re = new RegExp(`(?:(${MONTHS})\\s+(\\d{1,2}),?\\s*)?(20\\d\\d)`, 'g');
  const toks = [];
  for (const m of headerText.matchAll(re)) toks.push({ month: m[1] || null, year: +m[3] });
  const t = toks.slice(-Math.max(n, 1) * 2); // header area only
  if (!t.length) return [];
  // Multi-line PDF headers scramble the visual order of tokens, so rebuild the columns from
  // the set of years and the overall direction (newest-first is the DRHP norm).
  const interimMonthWord = (headerText.match(new RegExp(`(${MONTHS.replace('March|', '')})`)) || [])[1] || null;
  const explicit = t.filter((x) => x.month && x.month !== 'March');
  const distinct = [...new Set(t.map((x) => x.year))].sort((a, b) => b - a);
  const interimCount = Math.min(n - 1, Math.max(explicit.length, n - distinct.length, 0));
  const fyYears = distinct.slice(0, n - interimCount);
  if (fyYears.length !== n - interimCount) return [];
  const iMax = t.findIndex((x) => x.year === distinct[0]);
  const iMin = t.findIndex((x) => x.year === distinct[distinct.length - 1]);
  const newestFirst = iMax <= iMin;
  let interims = explicit.length >= interimCount ? explicit.slice(0, interimCount)
    : Array.from({ length: interimCount }, (_, k) => ({ month: interimMonthWord || 'Interim', year: distinct[0] - k }));
  interims = [...interims].sort((a, b) => b.year - a.year);
  const fyCols = fyYears.map((y) => ({ label: `FY${String(y).slice(2)}`, fy: true, year: y }));
  const inCols = interims.map((x) => ({ label: `${x.month.slice(0, 3)} ${x.year}`, fy: false, year: x.year }));
  return newestFirst ? [...inCols, ...fyCols] : [...fyCols.reverse(), ...inCols.reverse()];
}

// ---------- financial summary ----------
const ROW_PATTERNS = {
  revenue: /^revenue from operations/i,
  totalIncome: /^total (income|revenue)/i,
  pat: /^(restated )?(net )?profit after tax|^(restated )?(net )?profit\s*\/?\s*(\(loss\)\s*)?(for the (period|year)|after tax)|^restated profit for the|^profit\s*\/\s*\(loss\) for the/i,
  ebitda: /^ebitda\b/i,
  netWorth: /^(total equity|net ?worth|total equity attributable)/i,
  totalAssets: /^total assets/i,
  borrowings: /^(i+\.\s*|\(?[a-z]\)\s*)?(total )?borrowings\b/i,
};

function findTablePage(pages, must, startAt) {
  for (let i = startAt; i < pages.length; i++) {
    const t = pages[i];
    if (!must.every((re) => re.test(t))) continue;
    return i;
  }
  return -1;
}

function parseStatement(pageText, keys) {
  const lines = pageText.split('\n');
  const out = {};
  let firstDataIdx = -1, width = 0;
  lines.forEach((line, idx) => {
    for (const key of keys) {
      if (out[key] && key !== 'borrowings') continue;
      if (!ROW_PATTERNS[key].test(line)) continue;
      let { vals } = rowValues(line.replace(/\((in )?(₹|rs\.?)?\s*(in )?(million|lakhs?|crores?)\)/gi, ''));
      let rowText = line;
      if (vals.length < 2 && lines[idx + 1]) {
        // label wrapped: values may sit on the following line(s)
        for (const nxt of [lines[idx + 1], lines[idx + 2] || '']) {
          const v2 = rowValues('x | ' + nxt).vals;
          if (v2.length >= 1 && !/[a-z]{4,}/i.test(nxt.replace(/lakhs?|crores?|million/gi, ''))) { vals = [...vals, ...v2]; rowText += ' ' + nxt; break; }
          rowText += ' ' + nxt;
        }
      }
      if (vals.length < 2) continue;
      const rowUnit = /lakh/i.test(rowText) ? 1 / 100 : /crore/i.test(rowText) ? 1 : /million/i.test(rowText) ? 1 / 10 : null;
      if (rowUnit !== null) out._unit = rowUnit;
      if (firstDataIdx === -1) firstDataIdx = idx;
      width = Math.max(width, vals.length);
      if (key === 'borrowings' && out.borrowings) {
        if (vals.length === out.borrowings.length) out.borrowings = out.borrowings.map((v, i) => (v ?? 0) + (vals[i] ?? 0));
      } else out[key] = vals;
    }
  });
  const header = firstDataIdx > 0 ? lines.slice(Math.max(0, firstDataIdx - 25), firstDataIdx).join(' ').replace(/Financial Measures|GAAP Measures/gi, '') : '';
  return { out, header, width };
}

function buildPeriods(pages, i, keys) {
  const st = parseStatement(pages[i], keys);
  const n = st.out.revenue?.length || st.out.netWorth?.length || st.width;
  return { st, n, periods: periodLabels(st.header, n) };
}

// reference: optional {revenue:{fy24:..}, pat:{...}} in ₹ crore from the market source, used only to
// choose between candidate tables and to report agreement - values always come from the document.
export function parseFinancials(pages, reference = null) {
  const summaryAt = pages.findIndex((t) => /summary of (the )?restated (consolidated |standalone )?(financial|statement)/i.test(t));
  const cands = [];
  pages.forEach((t, i) => {
    if (i < 5 || !/^revenue from operations/im.test(t)) return;
    const { st, n, periods } = buildPeriods(pages, i, ['revenue', 'totalIncome', 'pat', 'ebitda', 'netWorth', 'borrowings']);
    const rev = st.out.revenue, pat = st.out.pat;
    if (!rev || !pat || rev.length !== pat.length || rev.length < 2 || periods.length !== rev.length) return;
    if (rev.some((v) => v !== null && v <= 0)) return;
    // Reject tables that aren't the recent restated series: fiscal years must be consecutive and
    // recent (old merger/history tables mix e.g. FY11 with FY24), and income can't be negative.
    const fyYears = periods.filter((p) => p.fy).map((p) => p.year).sort((a, b) => a - b);
    if (fyYears.some((y, k) => k && y - fyYears[k - 1] !== 1)) return;
    if (fyYears.length && fyYears[fyYears.length - 1] < new Date().getFullYear() - 2) return;
    if (st.out.totalIncome?.some((v) => v !== null && v < 0)) return;
    const f = st.out._unit ?? unitFactorToCrore(t);
    let score = periods.filter((p) => p.fy).length * 2;
    if (/restated/i.test(t)) score += 2;
    if (/statement of profit|profit (and|&) loss/i.test(t)) score += 3;
    if (summaryAt !== -1 && i >= summaryAt && i <= summaryAt + 6) score += 4;
    let agree = null;
    if (reference?.revenue) {
      let ok = 0, bad = 0;
      periods.forEach((p, k) => {
        const ref = reference.revenue['fy' + String(p.year).slice(2)];
        if (!p.fy || !ref || rev[k] == null) return;
        const diff = Math.abs(rev[k] * f - ref) / ref;
        if (diff < 0.05) ok++; else if (diff > 0.2) bad++;
      });
      score += ok * 4 - bad * 4; agree = { ok, bad };
    }
    cands.push({ i, st, n, periods, f, score, agree });
  });
  if (!cands.length) return null;
  cands.sort((a, b) => b.score - a.score || a.i - b.i);
  const { i: plIdx, st: pl, n, periods, f, agree } = cands[0];

  // Balance sheet: nearest page to the P&L with total assets + equity rows of the same width.
  let bs = null, bsIdx = -1;
  const near = [...pages.keys()].filter((k) => Math.abs(k - plIdx) <= 15).sort((a, b) => Math.abs(a - plIdx) - Math.abs(b - plIdx));
  for (const k of near) {
    if (!/^total assets/im.test(pages[k]) || !/^(total equity|net ?worth)/im.test(pages[k])) continue;
    const r = parseStatement(pages[k], ['netWorth', 'totalAssets', 'borrowings']);
    if (r.out.netWorth?.length === n && r.out.totalAssets?.length === n) { bs = r; bsIdx = k; break; }
  }
  const fb = bs ? (bs.out._unit ?? unitFactorToCrore(pages[bsIdx])) : f;

  const rows = periods.map((p) => ({ period: p.label, fy: p.fy, year: p.year }));
  const put = (key, arr, factor) => arr?.forEach((v, k) => { if (rows[k] && v !== null && v !== undefined && arr.length === n) rows[k][key] = +(v * factor).toFixed(2); });
  put('revenue', pl.out.revenue, f); put('totalIncome', pl.out.totalIncome, f); put('pat', pl.out.pat, f); put('ebitda', pl.out.ebitda, f);
  put('netWorth', pl.out.netWorth, f); put('borrowings', pl.out.borrowings, f);
  if (bs) { put('netWorth', bs.out.netWorth, fb); put('totalAssets', bs.out.totalAssets, fb); put('borrowings', bs.out.borrowings, fb); }
  rows.sort((a, b) => (a.fy === b.fy ? a.year - b.year : a.fy ? -1 : 1));
  return { unit: '₹ crore', pages: [plIdx + 1, bsIdx + 1].filter((x) => x > 0), periods: rows, crossCheck: agree };
}

// ---------- shareholders ----------
export function parseShareholders(pages) {
  const idx = pages.findIndex((t) => /holding (1|one) ?(%|per ?cent) or more/i.test(t) && /\|\s*[\d,]{5,}\s*\|/.test(t));
  if (idx === -1) return null;
  const text = pages[idx] + '\n' + (pages[idx + 1] || '');
  const start = text.search(/holding (1|one) ?(%|per ?cent) or more/i);
  const body = text.slice(start).split('\n');
  const holders = [];
  let pending = null;
  for (let i = 1; i < body.length; i++) {
    const line = body[i];
    if (holders.length && /^\(b\)|holding (1|one) ?(%|per ?cent) or more|^total\b/i.test(line)) break;
    const c = cells(line);
    const m = line.match(/^(\d{1,2})\.?\s*\|?\s*(.*)$/);
    if (m && c.length >= 3) {
      // Name = leading text; then (shares, %) pairs. Some tables show pre- and post-offer pairs, and
      // numbers can be fused into the name cell ("Hyun Chul Sim 2,91,79,332 8.25"). Use the first
      // pair whose % is at least 1 (this is the >=1% holders table), else the first pair.
      const flat = (/^\d{1,2}\.?$/.test(c[0]) ? c.slice(1) : [c[0].replace(/^\d{1,2}\.?\s*/, ''), ...c.slice(1)]).join(' ');
      const nm = flat.match(/^(.*?[A-Za-z.)\]])\s+(?=(?:[\d,().]+|nil|–|-|—)(?:\s|$))/i);
      let name = nm ? nm[1] : '', shares = null, pct = null;
      if (name) {
        const toks = flat.slice(nm[0].length).trim().split(/\s+/).map((x) => (/^(nil|–|-|—)$/i.test(x) ? null : parseNum(x)));
        const pairs = [];
        for (let k = 0; k + 1 < toks.length; k += 2) pairs.push([toks[k], toks[k + 1]]);
        const pick = pairs.find(([sh, pc]) => sh !== null && pc !== null && pc >= 1 && pc <= 100) || pairs.find(([sh, pc]) => sh !== null && pc !== null);
        if (pick) [shares, pct] = pick;
      }
      name = name.replace(/\(\d\)|[*^#†‡]+/g, '').replace(/\s+/g, ' ').trim();
      if (pct !== null && pct <= 100 && shares !== null && name) {
        pending = { name, shares, pct };
        holders.push(pending);
        continue;
      }
    }
    // Name continuation line (wrapped long names): plain text, no numbers.
    if (pending && c.length === 1 && !/\d/.test(line) && line.length < 60 && !/^\(|includes|note|^sr\.|^no\./i.test(line)) {
      pending.name += ' ' + line.trim();
    } else pending = null;
  }
  if (!holders.length) return null;
  holders.sort((a, b) => b.pct - a.pct);
  return { page: idx + 1, asOf: 'pre-offer, as on date of offer document', holders: holders.slice(0, 25) };
}

export function parsePromoters(pages) {
  const nameOk = (x) => /^[A-Z][A-Za-z.&'’ ()-]{2,70}$/.test(x) && x.split(' ').length <= 9 && !/\b(our|the|is|are|company|business|engaged)\b/.test(x);
  for (const t of pages) {
    const flat = t.replace(/\s*\|\s*/g, ' ').replace(/\s+/g, ' ');
    for (const m of flat.matchAll(/Our Promoters? (?:is|are) ([^.]{4,400}?)\.(?:\s|$)/g)) {
      const names = m[1].replace(/\s*\([^)]*\)/g, '').split(/,\s*|\s+and\s+/).map((x) => x.trim()).filter(Boolean);
      if (names.length && names.every(nameOk)) return names;
    }
  }
  return null;
}

export function parseObjects(pages) {
  const i = pages.findIndex((t, k) => k > 3 && /^objects of the (offer|issue)/im.test(t) && /net proceeds/i.test(t));
  if (i === -1) return null;
  const lines = pages[i].split('\n').filter((l) => /^\d\.|^(i{1,3}|iv|v|vi)\)|^\([a-z]\)/i.test(l) && l.length > 20).slice(0, 8);
  return lines.length ? lines.map((l) => l.replace(/\s*\|\s*/g, ' ').replace(/^\S+\s*/, '').slice(0, 220)) : null;
}

// ---------- optional Claude extraction ----------
const AI_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['promoters', 'shareholders', 'financials'],
  properties: {
    promoters: { type: 'array', items: { type: 'string' } },
    shareholders: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'shares', 'pct'], properties: { name: { type: 'string' }, shares: { type: 'number' }, pct: { type: 'number' } } } },
    financials: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['period', 'fy', 'revenue', 'pat', 'netWorth', 'borrowings'],
      properties: { period: { type: 'string', description: 'FY24 style for fiscal years ending March, else e.g. "Sep 2026"' }, fy: { type: 'boolean' }, revenue: { type: ['number', 'null'] }, pat: { type: ['number', 'null'] }, netWorth: { type: ['number', 'null'] }, borrowings: { type: ['number', 'null'] } } } },
  },
};

async function aiExtract(pages, hints) {
  if (process.env.DRHP_AI !== '1') return null;
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic();
  const pick = new Set();
  for (const p of hints) for (let k = p - 1; k <= p + 1; k++) if (k >= 0 && k < pages.length) pick.add(k);
  pages.forEach((t, i) => { if (/holding (1|one) ?(%|per ?cent) or more|our promoters? (is|are)/i.test(t)) pick.add(i); });
  const excerpt = [...pick].sort((a, b) => a - b).slice(0, 24).map((i) => `--- page ${i + 1} ---\n${pages[i]}`).join('\n\n');
  const res = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: AI_SCHEMA } },
    system: 'You extract data from Indian IPO offer documents (DRHP/RHP). Use only figures printed in the excerpt. Convert all money to ₹ crore (1 crore = 10 million = 100 lakh). Shareholders: the table of shareholders holding 1% or more of pre-offer capital, as on the date of the document. Financials: restated figures, one row per period column.',
    messages: [{ role: 'user', content: `Pages from the offer document (columns separated by "|"):\n\n${excerpt}` }],
  });
  if (res.stop_reason === 'refusal') return null;
  const text = res.content.find((b) => b.type === 'text')?.text;
  return text ? JSON.parse(text) : null;
}

// ---------- pipeline ----------
export async function loadDocument(slug, url) {
  const pdfPath = path.join(PDF_DIR, `${slug}.pdf`);
  const pagesPath = path.join(PDF_DIR, `${slug}.pages.json`);
  const metaPath = path.join(PDF_DIR, `${slug}.meta.json`);
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
  if (meta.url === url && fs.existsSync(pagesPath)) return JSON.parse(fs.readFileSync(pagesPath, 'utf8'));
  const buf = await get(url, { as: 'buffer', timeoutMs: 300_000 });
  if (buf.subarray(0, 5).toString() !== '%PDF-') throw new Error('offer document URL did not return a PDF');
  fs.writeFileSync(pdfPath, buf);
  const pages = await pdfPagesInWorker(buf);
  fs.writeFileSync(pagesPath, JSON.stringify(pages));
  fs.writeFileSync(metaPath, JSON.stringify({ url, fetchedAt: new Date().toISOString(), pages: pages.length }));
  fs.rmSync(pdfPath, { force: true }); // keep the text only; PDFs are large
  return pages;
}

export async function analyzeDocument(slug, url, docType, reference = null) {
  const pages = await loadDocument(slug, url);
  const result = {
    url, docType, pageCount: pages.length, parsedAt: new Date().toISOString(), method: 'parser',
    financials: parseFinancials(pages, reference),
    shareholders: parseShareholders(pages),
    promoters: parsePromoters(pages),
    objects: parseObjects(pages),
  };
  result.doubts = sanityCheck(result);
  const needAi = !result.financials || !result.shareholders;
  if (needAi || process.env.DRHP_AI_ALWAYS === '1') {
    try {
      const hints = [...(result.financials?.pages || []), result.shareholders?.page].filter(Boolean).map((p) => p - 1);
      if (!hints.length) pages.forEach((t, i) => { if (/summary of (the )?restated/i.test(t)) hints.push(i, i + 1, i + 2, i + 3); });
      const ai = await aiExtract(pages, hints);
      if (ai) {
        result.method = needAi ? 'parser+claude' : 'claude';
        if (!result.shareholders && ai.shareholders?.length) result.shareholders = { asOf: 'pre-offer', holders: ai.shareholders.sort((a, b) => b.pct - a.pct) };
        if (!result.financials && ai.financials?.length) result.financials = { unit: '₹ crore', periods: ai.financials.map((r) => ({ ...r, year: +('20' + (r.period.match(/\d{2}$/) || ['0'])[0]) })) };
        if (!result.promoters && ai.promoters?.length) result.promoters = ai.promoters;
      }
    } catch (e) {
      result.aiError = String(e.message || e);
    }
  }
  return result;
}

// Flag values that are probably mis-read so the UI can mark them "check" instead of stating them as fact.
export function sanityCheck(doc) {
  const out = [];
  const fy = (doc.financials?.periods || []).filter((p) => p.fy).sort((a, b) => a.year - b.year);
  for (const p of fy) {
    if (p.revenue && p.pat != null && Math.abs(p.pat / p.revenue) > 0.6) out.push({ field: 'financials', note: `${p.period} profit is ${Math.round((p.pat / p.revenue) * 100)}% of revenue` });
    if (p.netWorth != null && p.totalAssets != null && p.netWorth > p.totalAssets * 1.05) out.push({ field: 'financials', note: `${p.period} net worth exceeds total assets` });
  }
  for (let k = 1; k < fy.length; k++) {
    const a = fy[k - 1].revenue, b = fy[k].revenue;
    if (a && b && (b / a > 5 || b / a < 0.2)) out.push({ field: 'financials', note: `revenue jumps ${fy[k - 1].period}→${fy[k].period} (${Math.round(a)} → ${Math.round(b)} Cr)` });
  }
  const hs = doc.shareholders?.holders || [];
  if (hs.some((h) => /\d{2,}/.test(h.name))) out.push({ field: 'shareholders', note: 'a shareholder name contains numbers' });
  const sum = hs.reduce((a, h) => a + (h.pct || 0), 0);
  if (sum > 100.5) out.push({ field: 'shareholders', note: `listed holdings add up to ${sum.toFixed(1)}%` });
  return out;
}

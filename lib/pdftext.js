// Extract per-page text from a PDF buffer, reconstructing lines from text item positions.
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export async function pdfPages(buffer, { maxPages = 900 } = {}) {
  const doc = await getDocument({ data: new Uint8Array(buffer), disableFontFace: true, isEvalSupported: false, verbosity: 0 }).promise;
  const pages = [];
  const n = Math.min(doc.numPages, maxPages);
  for (let p = 1; p <= n; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const rows = new Map();
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 3) * 3;
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push({ x: it.transform[4], s: it.str, w: it.width });
    }
    const lines = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, items]) => {
      items.sort((a, b) => a.x - b.x);
      let out = '', lastEnd = null;
      for (const i of items) {
        if (lastEnd !== null) out += i.x - lastEnd > 12 ? '  |  ' : (i.x - lastEnd > 1 ? ' ' : '');
        out += i.s; lastEnd = i.x + (i.w || 0);
      }
      return out.replace(/\s+/g, ' ').trim();
    });
    pages.push(lines.join('\n'));
    page.cleanup();
  }
  await doc.destroy();
  return pages;
}

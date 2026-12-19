// SEBI "Public Issues" filings (DRHP / RHP / addenda). Used to find an offer document when the
// market source has no link, and to show recently filed DRHPs (the upcoming pipeline).
import { get } from '../http.js';

const LIST = 'https://www.sebi.gov.in/sebiweb/home/HomeAction.do?doListing=yes&sid=3&ssid=15&smid=10';

const clean = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#\d+;|�/g, ' ').replace(/\s+/g, ' ').trim();

export async function listFilings() {
  const html = await get(LIST);
  const out = [];
  const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  for (const row of html.match(/<tr[\s\S]*?<\/tr>/g) || []) {
    const date = row.match(/<td[^>]*>\s*([A-Z][a-z]{2}) (\d{2}), (\d{4})\s*<\/td>/);
    const links = [...row.matchAll(/href=['"](https:\/\/www\.sebi\.gov\.in\/filings\/public-issues\/[^'"]+)['"][^>]*?title="([^"<]+)/g)]
      .map((m) => ({ page: m[1], title: clean(m[2]) }));
    if (!date || !links.length) continue;
    // A row can carry both the abridged prospectus and the DRHP itself; prefer the main document.
    const link = links.find((l) => /(^|\W)(U?DRHP|RHP)(\W|$)|red herring/i.test(l.title) && !/abridged/i.test(l.title)) || links[0];
    const m = link.title.match(/^(.*)\s+[-\u2013]\s+(.+)$/) || link.title.match(/^(.*?)\s*[-\u2013]\s*(.+)$/);
    out.push({
      date: `${date[3]}-${String(MON[date[1]]).padStart(2, '0')}-${date[2]}`,
      company: (m ? m[1] : link.title).trim(), docType: (m ? m[2] : '').trim(), title: link.title, page: link.page,
    });
  }
  return out;
}

export async function pdfUrlForFiling(pageUrl) {
  const html = await get(pageUrl);
  const m = html.match(/file=(https:\/\/www\.sebi\.gov\.in\/sebi_data\/attachdocs\/[^'"&]+\.pdf)/i);
  return m ? m[1] : null;
}

const norm = (s) => s.toLowerCase().replace(/\b(limited|ltd|private|pvt|india|the)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

export function matchFiling(filings, companyName) {
  const target = norm(companyName);
  if (!target) return null;
  const cands = filings.filter((f) => /DRHP|RHP|Red Herring/i.test(f.docType) && !/addendum|corrigendum|abridged/i.test(f.docType));
  return cands.find((f) => norm(f.company) === target) || cands.find((f) => norm(f.company).startsWith(target)) || null;
}

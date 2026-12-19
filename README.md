# IPO Desk

Self-updating tracker for Indian **mainboard** IPOs: grey-market premium (with history), category-wise
subscription, a transparent rule-based score, and shareholders + financial growth read automatically from
each company's DRHP/RHP. A DRHP pipeline view reads new SEBI filings too.

## Run

```
npm install
npm start          # http://localhost:3030
```

The server refreshes on its own, in Indian market time:

| What | When |
|---|---|
| IPO list, GMP, subscription | every 5 min Mon–Sat 9am–8pm IST, every 30 min otherwise |
| SEBI DRHP/RHP filings | every 30 min |
| Actual listing prices | 10:20, 11:20, 12:20 and 16:20 IST on weekdays |
| Offer-document analysis | right after either, for anything new or changed (runs in a child process, so the site stays responsive) |

Every refresh is diffed against what was stored. Meaningful changes become **news events**: a new IPO,
a price band or dates, opening or closing, GMP moves of 1% of the price or more, subscription updates,
new SEBI filings and finished DRHP analyses. Browsers hold a live connection (`/api/stream`, server-sent
events), so news appears instantly as a toast, in the ticker and in the feed, and the open page updates
in place. `npm run refresh` runs one cycle from the command line (`-- --force` re-parses all documents).

## Using the site

- **Dashboard**: live cards (or a sortable table) with GMP trend, subscription, countdown and score.
  Filter by status, sector or text; sort by GMP, subscription, score, growth or closing date.
- **★ Watchlist**: star any IPO; filter to your watchlist; its news is marked in the feed.
- **Compare**: tap *+ Compare* on up to three IPOs for a side-by-side table with the best value in each row highlighted.
- **IPO page**: dates timeline, GMP chart, category-wise subscription, listing-gain calculator,
  score breakdown, DRHP shareholders and financial growth, and that IPO's news.
- **Today**: sticky notes for what opens, closes, gets allotted or lists today (cards that need attention today get a saffron outline).
- **GMP vs listing scorecard**: for recent listings, the last GMP before listing day vs the actual listing price and day-one close.
- **Share card**: a 1080×1080 image of any IPO's key numbers, to download or share.
- **Check flags**: figures that look mis-read from a DRHP (implausible margins, jumps, names with numbers) are marked "check" instead of shown as fact.
- **Sector families**: Financials / Industrials / Consumer & services, colour-coded next to each sector name.
- **Phones**: bottom tab bar, compact header.
- **Keyboard**: `Ctrl/⌘ K` search everything · `/` filter · `g d` / `g n` / `g p` / `g c` go to a page · `t` theme · `?` help.
- Light and dark themes (follows your system; toggle with ◐).

## Data sources

| Data | Source |
|---|---|
| IPO list, dates, price band, lot, GMP, subscription, DRHP/RHP links | ipogyani.com public IPO pages (robots.txt allows them; a 10 s crawl delay is honoured) |
| Offer documents not linked there, and the DRHP pipeline | sebi.gov.in public-issue filings |
| Shareholders, promoters, objects, restated financials | parsed from the DRHP/RHP PDF itself (`lib/drhp.js`) |

NSE's own APIs block automated clients, so exchange data is not fetched directly. Check the market
source's terms before publishing this beyond personal use.

## Optional: Claude extraction

When the parser can't find a table (unusual layouts), Claude can extract it from the relevant pages:

```
ant auth login        # or set ANTHROPIC_API_KEY
set DRHP_AI=1         # PowerShell: $env:DRHP_AI = "1"
```

`DRHP_AI_ALWAYS=1` runs it on every document. Uses `claude-opus-5-5`.

## Layout

- `server.js` — Express API + cron schedule
- `lib/sources/market.js`, `lib/sources/sebi.js` — fetchers
- `lib/drhp.js`, `lib/pdftext.js` — PDF text extraction and parsing
- `lib/analysis.js` — growth metrics and score
- `public/` — the web UI
- `data/` — JSON store and parsed document text (git-ignored)

GMP is unofficial and unregulated. Scores are signals computed from public data, not investment advice.

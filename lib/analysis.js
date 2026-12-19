// Rule-based IPO scorecard. Transparent weights, every point explained. Not investment advice.
const r2 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function cagr(first, last, years) {
  if (!(first > 0) || !(last > 0) || years <= 0) return null;
  return (Math.pow(last / first, 1 / years) - 1) * 100;
}

export function growthMetrics(fin) {
  const fy = (fin?.periods || []).filter((p) => p.fy && p.revenue != null).sort((a, b) => a.year - b.year);
  if (fy.length < 2) return null;
  const a = fy[0], z = fy[fy.length - 1], yrs = z.year - a.year;
  const yoy = fy.slice(1).map((p, i) => ({
    period: p.period,
    revenue: fy[i].revenue ? r2(((p.revenue - fy[i].revenue) / Math.abs(fy[i].revenue)) * 100) : null,
    pat: fy[i].pat && p.pat != null ? r2(((p.pat - fy[i].pat) / Math.abs(fy[i].pat)) * 100) : null,
  }));
  return {
    from: a.period, to: z.period,
    revenueCagr: r2(cagr(a.revenue, z.revenue, yrs)),
    patCagr: r2(cagr(a.pat, z.pat, yrs)),
    patMargin: z.pat != null && z.revenue ? r2((z.pat / z.revenue) * 100) : null,
    roe: z.pat != null && z.netWorth ? r2((z.pat / z.netWorth) * 100) : null,
    debtToEquity: z.borrowings != null && z.netWorth ? r2(z.borrowings / z.netWorth) : null,
    latestRevenue: z.revenue, latestPat: z.pat, yoy,
    lossMaking: z.pat != null && z.pat < 0,
  };
}

export function analyze(ipo) {
  const g = growthMetrics(ipo.document?.financials || null);
  const reasons = [];
  const parts = [];
  const add = (name, weight, score, note) => { if (score === null) return; parts.push({ name, weight, score: Math.round(score) }); reasons.push({ name, tone: score >= 65 ? 'good' : score >= 40 ? 'neutral' : 'bad', note }); };

  // 1. Grey market premium (25)
  if (ipo.gmpPercent != null) {
    const s = clamp(40 + ipo.gmpPercent * 2.4, 0, 100);
    add('Grey market', 25, s, `GMP ${ipo.gmpPercent >= 0 ? '+' : ''}${ipo.gmpPercent}% over the upper band (unofficial, volatile).`);
  }
  // 2. Subscription demand (25) - QIB weighted
  const sub = ipo.subscription || {};
  if (sub.total != null && sub.total > 0) {
    const q = sub.qib ?? sub.total;
    const s = clamp(20 + Math.log10(1 + sub.total) * 28 + Math.log10(1 + q) * 22, 0, 100);
    add('Subscription', 25, s, `${sub.total}x overall${sub.qib != null ? `, QIB ${sub.qib}x` : ''}${sub.isFinal ? ' (final)' : sub.day ? ` (day ${sub.day})` : ''}. Institutional demand carries the most signal.`);
  }
  // 3. Growth (20)
  if (g && g.revenueCagr != null) {
    const s = clamp(35 + g.revenueCagr * 1.2 + (g.patCagr ?? 0) * 0.5, 0, 100);
    add('Growth', 20, s, `Revenue CAGR ${g.revenueCagr}% (${g.from}→${g.to})${g.patCagr != null ? `, PAT CAGR ${g.patCagr}%` : ''}.`);
  }
  // 4. Profitability & balance sheet (15)
  if (g && g.patMargin != null) {
    let s = g.lossMaking ? 10 : clamp(30 + g.patMargin * 2 + (g.roe ?? 10) * 1.2, 0, 100);
    if (g.debtToEquity != null && g.debtToEquity > 1) s -= 15;
    add('Profitability', 15, clamp(s, 0, 100), g.lossMaking ? 'Loss-making in the latest fiscal year.'
      : `PAT margin ${g.patMargin}%, ROE ${g.roe ?? '–'}%, debt/equity ${g.debtToEquity ?? '–'}.`);
  }
  // 5. Valuation (10)
  const pe = ipo.peRatio ?? (ipo.marketCapCr && g?.latestPat > 0 ? ipo.marketCapCr / g.latestPat : null);
  if (pe) {
    const s = clamp(100 - (pe - 15) * 1.4, 5, 100);
    add('Valuation', 10, s, `About ${r2(pe)}x earnings at the upper price band.`);
  }
  // 6. Issue structure (5): fresh capital vs promoter exit
  if (ipo.issueSizeCr && ipo.ofsCr != null) {
    const ofsShare = (ipo.ofsCr / ipo.issueSizeCr) * 100;
    add('Issue structure', 5, clamp(100 - ofsShare, 0, 100), ofsShare >= 99 ? 'Entire issue is an offer for sale; the company raises no new money.'
      : `${r2(ofsShare)}% offer for sale, ${r2(100 - ofsShare)}% fresh capital.`);
  }

  const w = parts.reduce((a, p) => a + p.weight, 0);
  const score = w ? Math.round(parts.reduce((a, p) => a + p.score * p.weight, 0) / w) : null;
  const signal = score === null ? 'Insufficient data' : score >= 70 ? 'Strong' : score >= 55 ? 'Positive' : score >= 40 ? 'Neutral' : 'Weak';
  const estListing = ipo.priceMax && ipo.gmp != null ? r2(ipo.priceMax + ipo.gmp) : null;
  return {
    score, signal, coverage: Math.round((w / 100) * 100), parts, reasons, growth: g, pe: r2(pe),
    estListing, gainPerLot: ipo.gmp != null && ipo.lotSize ? r2(ipo.gmp * ipo.lotSize) : null,
    minInvestment: ipo.priceMax && ipo.lotSize ? ipo.priceMax * ipo.lotSize : null,
  };
}

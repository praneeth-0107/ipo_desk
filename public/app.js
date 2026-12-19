// IPO Desk front end. Hash-routed views over the local JSON API, kept live by a server-sent event
// stream: every news event shows up as a toast + ticker item, and the open view re-renders in place.
// All text that comes from scraped sources goes through esc().

const $app = document.getElementById('app');
const $tip = document.getElementById('tip');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = (p) => fetch(p, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
const ok = (n) => n !== null && n !== undefined && Number.isFinite(+n);
const fmt = (n, d = 2) => (ok(n) ? (+n).toLocaleString('en-IN', { maximumFractionDigits: d }) : '–');
const inr = (n, d = 0) => (ok(n) ? '₹' + fmt(n, d) : '–');
const cr = (n) => (ok(n) ? `₹${fmt(n, n >= 100 ? 0 : 2)} Cr` : '–');
const pct = (n, sign = true) => (ok(n) ? `${sign && n > 0 ? '+' : ''}${fmt(n, 1)}%` : '–');
const xx = (n) => (ok(n) ? `${fmt(n, 2)}x` : '–');
const tone = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : '');
const d8 = (s) => (s ? new Date(s.length === 10 ? s + 'T00:00:00' : s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '–');
const ago = (iso) => { if (!iso) return 'never'; const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
const istTime = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// ---------- state ----------
const S = {
  ipos: [], news: [], status: {}, live: false, unread: 0,
  filter: localStorage.getItem('filter') || 'active', sort: localStorage.getItem('sort') || 'smart', view: localStorage.getItem('view') || 'cards', q: '',
  newsType: 'all', fin: 'revenue', gmpRange: 'all', calc: {}, sector: '',
  watch: new Set(JSON.parse(localStorage.getItem('watch') || '[]')),
  cmp: JSON.parse(localStorage.getItem('cmp') || '[]'),
  lastGmp: {},
};
const saveWatch = () => localStorage.setItem('watch', JSON.stringify([...S.watch]));
const saveCmp = () => localStorage.setItem('cmp', JSON.stringify(S.cmp));
const starBtn = (slug) => `<button class="star ${S.watch.has(slug) ? 'on' : ''}" data-star="${esc(slug)}" title="${S.watch.has(slug) ? 'Remove from' : 'Add to'} watchlist" aria-label="Toggle watchlist" aria-pressed="${S.watch.has(slug)}">${S.watch.has(slug) ? '★' : '☆'}</button>`;
const cmpBtn = (slug) => `<button class="cmp ${S.cmp.includes(slug) ? 'on' : ''}" data-cmp="${esc(slug)}" title="Compare side by side (up to 3)">${S.cmp.includes(slug) ? '✓ Comparing' : '+ Compare'}</button>`;
// Star and compare buttons work anywhere on the page (cards, rows, detail hero).
document.addEventListener('click', (e) => {
  const st = e.target.closest('[data-star]');
  if (st) {
    e.stopPropagation(); e.preventDefault();
    const slug = st.dataset.star;
    S.watch.has(slug) ? S.watch.delete(slug) : S.watch.add(slug); saveWatch();
    document.querySelectorAll(`[data-star="${CSS.escape(slug)}"]`).forEach((b) => { const on = S.watch.has(slug); b.classList.toggle('on', on); b.textContent = on ? '★' : '☆'; b.setAttribute('aria-pressed', on); });
    document.querySelectorAll(`.ipo[data-slug="${CSS.escape(slug)}"]`).forEach((c) => c.classList.toggle('watched', S.watch.has(slug)));
    if (S.filter === 'watch') renderGrid();
    renderControls();
    return;
  }
  const cb = e.target.closest('[data-cmp]');
  if (cb) {
    e.stopPropagation(); e.preventDefault();
    const slug = cb.dataset.cmp;
    if (S.cmp.includes(slug)) S.cmp = S.cmp.filter((x) => x !== slug);
    else { S.cmp.push(slug); if (S.cmp.length > 3) S.cmp.shift(); }
    saveCmp();
    document.querySelectorAll('[data-cmp]').forEach((b) => { const on = S.cmp.includes(b.dataset.cmp); b.classList.toggle('on', on); b.textContent = on ? '✓ Comparing' : '+ Compare'; });
    renderTray();
    if ((location.hash || '').startsWith('#/compare')) route();
  }
}, true);
let gen = 0; // render generation: a slow fetch from an old view must never overwrite the current one

// ---------- theme ----------
document.getElementById('theme').onclick = () => {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch {}
};

// ---------- tooltip ----------
function showTip(e, html) {
  $tip.innerHTML = html; $tip.hidden = false;
  const r = $tip.getBoundingClientRect();
  let l = e.clientX + 14, t = e.clientY + 14;
  if (l + r.width > innerWidth - 8) l = e.clientX - r.width - 14;
  if (t + r.height > innerHeight - 8) t = e.clientY - r.height - 14;
  $tip.style.left = l + 'px'; $tip.style.top = t + 'px';
}
const hideTip = () => { $tip.hidden = true; };
function wireTips(root) {
  root.querySelectorAll('[data-tip]').forEach((el) => {
    const h = (e) => showTip(e.clientX !== undefined ? e : { clientX: el.getBoundingClientRect().right, clientY: el.getBoundingClientRect().top }, el.dataset.tip);
    el.addEventListener('pointermove', h); el.addEventListener('focus', h);
    el.addEventListener('pointerleave', hideTip); el.addEventListener('blur', hideTip);
  });
}

// ---------- small components ----------
const SIG_COLOR = { Strong: 'var(--up)', Positive: 'var(--brand-ink)', Neutral: 'var(--saffron)', Weak: 'var(--down)' };
function ring(score, sig, size = 46) {
  if (!ok(score)) return `<div class="ring${size > 60 ? ' lg' : ''}"><b class="faint">–</b></div>`;
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  return `<div class="ring${size > 60 ? ' lg' : ''}" title="IPO Desk score ${score}/100 · ${esc(sig)}">
    <svg width="${size}" height="${size}"><circle class="bg" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke-width="${size > 60 ? 8 : 5}"/>
    <circle class="fg" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${SIG_COLOR[sig] || 'var(--brand)'}" stroke-width="${size > 60 ? 8 : 5}" stroke-dasharray="${c}" stroke-dashoffset="${c}" data-off="${c * (1 - score / 100)}"/></svg><b>${score}</b></div>`;
}
function animateIn(root) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    root.querySelectorAll('.ring .fg[data-off]').forEach((c) => c.setAttribute('stroke-dashoffset', c.dataset.off));
    root.querySelectorAll('[data-w]').forEach((el) => (el.style.width = el.dataset.w));
  }));
  root.querySelectorAll('[data-count]').forEach((el) => {
    const to = +el.dataset.count, dec = +(el.dataset.dec || 0), pre = el.dataset.pre || '', suf = el.dataset.suf || '';
    const t0 = performance.now(), dur = 900;
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = pre + fmt(to * e, dec) + suf; if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}
const logo = (i, cls = 'logo') => (i.logoUrl ? `<img class="${cls}" src="${esc(i.logoUrl)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'${cls} ph',textContent:'${esc((i.name || '?')[0])}'}))">` : `<span class="${cls} ph">${esc((i.name || '?')[0])}</span>`);
const phasePill = (p) => `<span class="pill ${esc(p)}">${p === 'open' ? '<i></i>Open' : { upcoming: 'Upcoming', closed: 'Closed', listed: 'Listed' }[p] || esc(p)}</span>`;

function countdown(i) {
  const at = (d, hh) => (d ? Date.parse(`${d}T${hh}:00+05:30`) : null);
  const target = i.phase === 'open' ? [at(i.closeDate, '17:00'), 'closes'] : i.phase === 'upcoming' ? [at(i.openDate, '10:00'), 'opens'] : i.phase === 'closed' ? [at(i.listDate, '10:00'), 'lists'] : [null];
  if (!target[0]) return '';
  const ms = target[0] - Date.now();
  if (ms <= 0) return `${target[1]} today`;
  const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), m = Math.floor((ms % 36e5) / 6e4);
  return `${target[1]} in ${d ? d + 'd ' : ''}${h}h${d ? '' : ' ' + m + 'm'}`;
}
setInterval(() => document.querySelectorAll('[data-cd]').forEach((el) => { const i = S.ipos.find((x) => x.slug === el.dataset.cd); if (i) el.textContent = countdown(i); }), 30_000);

function spark(vals) {
  const v = (vals || []).filter(ok);
  if (v.length < 2) return '<svg class="spark"></svg>';
  const mn = Math.min(...v), mx = Math.max(...v), W = 96, H = 30;
  const pts = v.map((n, i) => [(i / (v.length - 1)) * (W - 4) + 2, H - 3 - ((n - mn) / (mx - mn || 1)) * (H - 8)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path class="a" d="${d}L${last[0]},${H}L2,${H}Z"/><path class="l" d="${d}"/><circle cx="${last[0]}" cy="${last[1]}" r="2.5" fill="var(--chart)"/></svg>`;
}

// ---------- charts (single series per chart, one hue) ----------
function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= v); }
function vbars(data, { h = 200, unit = (v) => fmt(v), cls = '' } = {}) {
  const W = 560, pad = { l: 8, r: 8, t: 20, b: 26 };
  const vals = data.map((d) => d.v ?? 0);
  const mx = niceMax(Math.max(0, ...vals)), mn = Math.min(0, ...vals);
  const span = mx - (mn < 0 ? -niceMax(-mn) : 0);
  const y = (v) => pad.t + ((mx - v) / span) * (h - pad.t - pad.b);
  const step = (W - pad.l - pad.r) / Math.max(1, data.length), bw = Math.min(64, step - 18);
  let s = `<svg class="chart ${cls}" viewBox="0 0 ${W} ${h}" role="img">`;
  for (let k = 1; k <= 3; k++) { const gv = (mx * k) / 3; s += `<line class="gl" x1="${pad.l}" x2="${W - pad.r}" y1="${y(gv)}" y2="${y(gv)}"/>`; }
  s += `<line class="base" x1="${pad.l}" x2="${W - pad.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  data.forEach((d, i) => {
    const cx = pad.l + step * i + step / 2;
    s += `<text x="${cx}" y="${h - 8}" text-anchor="middle">${esc(d.label)}</text>`;
    if (!ok(d.v)) return;
    const y0 = y(0), y1 = y(d.v), top = Math.min(y0, y1), hh = Math.max(1, Math.abs(y1 - y0)), r = Math.min(4, hh / 2, bw / 2);
    const path = d.v >= 0 ? `M${cx - bw / 2},${y0}V${top + r}q0,-${r} ${r},-${r}h${bw - 2 * r}q${r},0 ${r},${r}V${y0}Z`
      : `M${cx - bw / 2},${y0}V${top + hh - r}q0,${r} ${r},${r}h${bw - 2 * r}q${r},0 ${r},-${r}V${y0}Z`;
    s += `<path class="bar${d.v < 0 ? ' neg' : ''}" style="animation-delay:${i * 70}ms" d="${path}" tabindex="0" data-tip="${esc(`<b>${esc(d.label)}</b>${esc(unit(d.v))}${d.extra ? '<br>' + esc(d.extra) : ''}`)}"/>`;
    s += `<text class="lbl" x="${cx}" y="${d.v >= 0 ? top - 6 : top + hh + 14}" text-anchor="middle">${esc(unit(d.v))}</text>`;
  });
  return s + '</svg>';
}
// Horizontal bars in HTML (not SVG) so labels stay readable at any card width.
function hbars(data, { unit = (v) => fmt(v), max } = {}) {
  const mx = max ?? niceMax(Math.max(...data.map((d) => d.v || 0), 0.01));
  return `<div class="hbars">${data.map((d, i) => `<div class="hrow">
    <span class="hl" title="${esc(d.label)}">${esc(d.label)}</span>
    <span class="htrack"><span class="hbar" tabindex="0" style="transition-delay:${i * 60}ms" data-w="${Math.max(d.v > 0 ? 1.5 : 0, Math.min(100, ((d.v || 0) / mx) * 100))}%" data-tip="${esc(`<b>${esc(d.label)}</b>${esc(unit(d.v))}${d.extra ? '<br>' + esc(d.extra) : ''}`)}"></span></span>
    <b class="hv">${esc(unit(d.v))}</b></div>`).join('')}</div>`;
}
let chartId = 0;
function lineChart(points, { h = 220, unit = (v) => fmt(v), sub = () => '' } = {}) {
  if (points.length < 2) return '<p class="muted small">Not enough history yet — a new point is recorded every time the GMP moves.</p>';
  const id = 'lc' + ++chartId, W = 460, pad = { l: 42, r: 14, t: 14, b: 26 };
  const ts = points.map((p) => p.t), vs = points.map((p) => p.v);
  const t0 = Math.min(...ts), t1 = Math.max(...ts);
  const lo0 = Math.min(0, ...vs), hi = niceMax(Math.max(...vs, 1)), lo = lo0 < 0 ? -niceMax(-lo0) : 0;
  const X = (t) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (W - pad.l - pad.r);
  const Y = (v) => pad.t + ((hi - v) / (hi - lo)) * (h - pad.t - pad.b);
  let s = `<svg class="chart" id="${id}" viewBox="0 0 ${W} ${h}" role="img"><defs><linearGradient id="${id}g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--chart)" stop-opacity=".22"/><stop offset="1" stop-color="var(--chart)" stop-opacity="0"/></linearGradient></defs>`;
  for (let k = 0; k <= 4; k++) { const v = lo + ((hi - lo) * k) / 4; s += `<line class="gl" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${pad.l - 7}" y="${Y(v) + 4}" text-anchor="end">${esc(fmt(v, 1))}</text>`; }
  s += `<line class="base" x1="${pad.l}" x2="${W - pad.r}" y1="${Y(0)}" y2="${Y(0)}"/>`;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
  s += `<path d="${d}L${X(t1)},${Y(lo)}L${X(t0)},${Y(lo)}Z" fill="url(#${id}g)"/><path class="line" d="${d}"/>`;
  const fmtT = (t) => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  [t0, (t0 + t1) / 2, t1].forEach((t, i) => { s += `<text x="${X(t)}" y="${h - 7}" text-anchor="${['start', 'middle', 'end'][i]}">${esc(fmtT(t))}</text>`; });
  const last = points[points.length - 1];
  s += `<circle class="pt" r="5" cx="${X(last.t)}" cy="${Y(last.v)}"/><text class="lbl" x="${X(last.t) - 8}" y="${Y(last.v) - 10}" text-anchor="end">${esc(unit(last.v))}</text>`;
  s += `<line class="xh" y1="${pad.t}" y2="${h - pad.b}" visibility="hidden"/><circle class="pt hov" r="5.5" visibility="hidden"/>`;
  s += `<rect x="${pad.l}" y="0" width="${W - pad.l - pad.r}" height="${h}" fill="transparent" class="hit" style="cursor:crosshair"/></svg>`;
  setTimeout(() => {
    const svg = document.getElementById(id); if (!svg) return;
    const hit = svg.querySelector('.hit'), xh = svg.querySelector('.xh'), dot = svg.querySelector('.hov');
    hit.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect(), sx = ((e.clientX - r.left) / r.width) * W;
      const p = points.reduce((a, b) => (Math.abs(X(b.t) - sx) < Math.abs(X(a.t) - sx) ? b : a));
      xh.setAttribute('x1', X(p.t)); xh.setAttribute('x2', X(p.t)); xh.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', X(p.t)); dot.setAttribute('cy', Y(p.v)); dot.setAttribute('visibility', 'visible');
      showTip(e, `<b>${esc(new Date(p.t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</b>${esc(unit(p.v))} ${esc(sub(p))}`);
    });
    hit.addEventListener('pointerleave', () => { hideTip(); xh.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); });
  });
  return s;
}

// ---------- news items ----------
const NEWS_ICON = { gmp: '₹', subscription: '▤', new_ipo: '★', price_band: '⌗', dates: '◷', status: '●', filing: '⎙', document: '✓' };
function newsItem(n, fresh = false) {
  const href = n.slug ? `#/ipo/${encodeURIComponent(n.slug)}` : n.url || (n.type === 'document' || n.type === 'filing' ? '#/pipeline' : '');
  return `<div data-id="${esc(n.id)}" class="news${fresh ? ' fresh' : ''}${n.slug && S.watch.has(n.slug) ? ' watched' : ''}" data-href="${esc(href)}" tabindex="0">
    <span class="ni ${esc(n.type)} ${esc(n.tone || '')}">${n.type === 'gmp' ? (n.tone === 'down' ? '▼' : '▲') : NEWS_ICON[n.type] || '•'}</span>
    <div class="tx"><div class="tt">${esc(n.title)}</div>${n.detail ? `<div class="dt">${esc(n.detail)}</div>` : ''}</div>
    <span class="tm" title="${esc(new Date(n.t).toLocaleString('en-IN'))}">${esc(ago(n.t))}</span></div>`;
}
function wireNews(root) {
  root.querySelectorAll('.news[data-href]').forEach((el) => {
    const go = () => { const h = el.dataset.href; if (!h) return; if (h.startsWith('#')) location.hash = h; else window.open(h, '_blank', 'noopener'); };
    el.onclick = go; el.onkeydown = (e) => e.key === 'Enter' && go();
  });
}
function renderTicker() {
  const items = S.news.slice(0, 18);
  const html = items.map((n) => `<span class="it" data-slug="${esc(n.slug || '')}"><span class="${n.tone === 'up' ? 'up' : n.tone === 'down' ? 'down' : ''}">${n.type === 'gmp' ? (n.tone === 'down' ? '▼' : '▲') : NEWS_ICON[n.type] || '•'}</span><b>${esc(n.title)}</b><span class="faint">${esc(ago(n.t))}</span></span>`).join('');
  const track = document.getElementById('track');
  track.innerHTML = items.length ? html + html : '<span class="it">Waiting for the first market update…</span>';
  track.querySelectorAll('.it[data-slug]').forEach((el) => (el.onclick = () => { if (el.dataset.slug) location.hash = '#/ipo/' + el.dataset.slug; else location.hash = '#/news'; }));
}
function toast(n) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${n.tone || ''}`;
  el.innerHTML = `<span class="ni ${esc(n.type)} ${esc(n.tone || '')}">${n.type === 'gmp' ? (n.tone === 'down' ? '▼' : '▲') : NEWS_ICON[n.type] || '•'}</span><div class="tx"><div class="tt" style="font-weight:700">${esc(n.title)}</div>${n.detail ? `<div class="dt small muted">${esc(n.detail)}</div>` : ''}</div>`;
  el.onclick = () => { if (n.slug) location.hash = '#/ipo/' + n.slug; else location.hash = '#/news'; el.remove(); };
  box.prepend(el);
  while (box.children.length > 4) box.lastChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, 7000);
}

// ---------- header status ----------
function renderSync() {
  const st = S.status || {};
  const busy = Object.values(st).some((s) => s && s.running);
  const tip = S.mode === 'push' ? 'Connected: updates appear the moment they happen' : 'Auto-updating: checks for new data every minute';
  document.getElementById('sync').innerHTML = `
    <span class="live ${!S.live ? 'off' : busy ? 'busy' : ''}" title="${tip}"><i></i>${!S.live ? 'RECONNECTING' : busy ? 'UPDATING' : 'LIVE'}</span>
    <span class="muted" title="Data refreshes itself; no need to reload">Updated ${esc(ago(st.market?.finishedAt))}</span>`;
}
function setBadge() { const b = document.getElementById('newsBadge'); b.hidden = !S.unread; b.textContent = S.unread > 99 ? '99+' : S.unread; }

// ======================================================================
// Dashboard
// ======================================================================
const SORTS = {
  smart: ['Smart (open first)', null],
  gmp: ['Highest GMP %', (a, b) => (b.gmpPercent ?? -1e9) - (a.gmpPercent ?? -1e9)],
  sub: ['Most subscribed', (a, b) => (b.subscription?.total ?? -1) - (a.subscription?.total ?? -1)],
  score: ['Best score', (a, b) => (b.score ?? -1) - (a.score ?? -1)],
  closing: ['Closing soon', (a, b) => (a.closeDate || '9').localeCompare(b.closeDate || '9')],
  size: ['Largest issue', (a, b) => (b.issueSizeCr ?? 0) - (a.issueSizeCr ?? 0)],
  growth: ['Fastest revenue growth', (a, b) => (b.revenueCagr ?? -1e9) - (a.revenueCagr ?? -1e9)],
};
function visibleIpos() {
  const q = S.q.trim().toLowerCase();
  let list = S.ipos.filter((i) => (S.filter === 'active' ? i.phase !== 'listed' : S.filter === 'watch' ? S.watch.has(i.slug) : S.filter === 'all' || i.phase === S.filter));
  if (S.sector) list = list.filter((i) => i.sector === S.sector);
  if (q) list = list.filter((i) => `${i.name} ${i.sector || ''}`.toLowerCase().includes(q));
  const cmp = SORTS[S.sort]?.[1];
  return cmp ? [...list].sort(cmp) : list;
}
const istDay = (offset = 0) => new Date(Date.now() + 5.5 * 36e5 + offset * 864e5).toISOString().slice(0, 10);
const weekday = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
// Sectors grouped into three families, each with a validated colour; the sector name is always shown too.
function family(sector = '') {
  if (/nbfc|bank|financ|microfin|insur|invit|reit|capital|fintech|broking|amc|lending/i.test(sector)) return ['fin', 'Financials'];
  if (/infra|construct|chemical|container|defen|manufactur|engineer|steel|metal|power|energy|cement|paper|auto|logistic|warehous|industrial|electric|textile|mining|coal/i.test(sector)) return ['ind', 'Industrials'];
  return ['con', 'Consumer & services'];
}
const sectorTag = (sector) => { const [k, l] = family(sector); return `<span class="sector"><i class="fam ${k}" title="${l}"></i>${esc(sector || 'Mainboard')}</span>`; };
function urgency(i) {
  const t = istDay(), tm = istDay(1);
  if (i.phase === 'open' && i.closeDate === t) return 'closes today';
  if (i.allotmentDate === t) return 'allotment today';
  if (i.listDate === t) return 'lists today';
  if (i.listDate === tm && i.phase !== 'listed') return 'lists tomorrow';
  if (i.openDate === t) return 'opens today';
  return '';
}
function hottestSlug() {
  const live = S.ipos.filter((i) => i.phase !== 'listed' && ok(i.gmpPercent) && i.gmpPercent > 0);
  return live.sort((a, b) => b.gmpPercent - a.gmpPercent)[0]?.slug;
}
function card(i, k) {
  const s = i.subscription || {};
  const fill = ok(s.total) ? Math.min(100, (Math.log10(1 + s.total) / Math.log10(101)) * 100) : 0;
  const prev = S.lastGmp[i.slug], tick = ok(prev) && ok(i.gmp) && prev !== i.gmp ? (i.gmp > prev ? 'tick-up' : 'tick-down') : '';
  const urg = urgency(i);
  return `<article class="ipo p-${esc(i.phase)}${S.watch.has(i.slug) ? ' watched' : ''}${urg ? ' urgent' : ''}" data-slug="${esc(i.slug)}" tabindex="0" style="animation-delay:${Math.min(k, 12) * 40}ms">
    <div class="head">${logo(i)}<div class="nm"><b>${esc(i.name)}</b>${sectorTag(i.sector)}</div>${starBtn(i.slug)}</div>
    ${urg ? `<span class="hot">${esc(urg)}!</span>` : i.slug === hottestSlug() ? '<span class="hot">hottest! ↘</span>' : ''}
    <div class="gm">
      <div><div class="lab">GMP</div><div class="big ${i.gmp === 0 ? 'faint' : tone(i.gmp)} ${tick}">${ok(i.gmp) ? inr(i.gmp, 1) : '–'}</div><div class="small ${i.gmpPercent === 0 ? 'faint' : tone(i.gmpPercent)}" style="font-weight:700">${i.gmpPercent === 0 ? 'no premium' : pct(i.gmpPercent)}${ok(i.estListing) ? `<span class="faint" style="font-weight:500"> · est. ${inr(i.estListing, 0)}</span>` : ''}</div></div>
      ${spark(i.gmpTrend)}
    </div>
    <div class="facts">
      <div><span>Price band</span><b>${ok(i.priceMin) && i.priceMin !== i.priceMax ? fmt(i.priceMin, 0) + '–' : ''}${inr(i.priceMax)}</b></div>
      <div><span>Issue size</span><b>${cr(i.issueSizeCr)}</b></div>
      <div><span>Gain / lot</span><b class="${tone(i.gainPerLot)}">${inr(i.gainPerLot)}</b></div>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px">${phasePill(i.phase)}${cmpBtn(i.slug)}</div>
    <div class="foot">
      ${i.phase === 'upcoming' || !ok(s.total)
        ? `<div class="subbar"><span class="scribble note-up">${i.openDate ? `bidding opens ${esc(weekday(i.openDate))} ✎` : 'dates to be announced ✎'}</span><div class="cd" data-cd="${esc(i.slug)}">${esc(countdown(i))}</div></div>`
        : `<div class="subbar"><div class="cd" data-cd="${esc(i.slug)}">${esc(countdown(i))}</div>
        <div class="row"><span>Subscribed <b style="color:var(--ink)">${xx(s.total)}</b></span><span>${s.isFinal ? 'final' : s.day ? `day ${s.day}` : ''}</span></div>
        <div class="track2" title="Overall subscription (log scale, 100x = full)"><span data-w="${fill}%"></span></div></div>`}
      ${ring(i.score, i.signal)}
    </div>
  </article>`;
}
function tableView(list) {
  const th = (k, l, cls = '') => `<th class="sortable ${cls}" data-sort="${k}">${l}${S.sort === k ? ' <span class="ar">▼</span>' : ''}</th>`;
  return `<div class="card tablewrap"><table><thead><tr><th>Company</th><th>Status</th>${th('closing', 'Dates')}<th class="r">Price</th>${th('size', 'Issue', 'r')}${th('gmp', 'GMP', 'r')}<th>Trend</th>${th('sub', 'Subscribed', 'r')}${th('growth', 'Rev. CAGR', 'r')}${th('score', 'Score')}</tr></thead><tbody>
    ${list.map((i) => `<tr class="link" data-slug="${esc(i.slug)}" tabindex="0">
      <td><div class="co">${starBtn(i.slug)}${logo(i)}<div><b>${esc(i.name)}</b>${sectorTag(i.sector)}</div></div></td>
      <td>${phasePill(i.phase)}<div class="cd" data-cd="${esc(i.slug)}">${esc(countdown(i))}</div></td>
      <td class="small num nw">${d8(i.openDate)} – ${d8(i.closeDate)}</td>
      <td class="r num nw">${inr(i.priceMax)}<div class="faint small">lot ${fmt(i.lotSize, 0)}</div></td>
      <td class="r num nw">${cr(i.issueSizeCr)}</td>
      <td class="r num nw"><b class="${tone(i.gmp)}">${ok(i.gmp) ? inr(i.gmp, 1) : '–'}</b><div class="small ${tone(i.gmpPercent)}">${pct(i.gmpPercent)}</div></td>
      <td>${spark(i.gmpTrend)}</td>
      <td class="r num">${xx(i.subscription?.total)}</td>
      <td class="r num ${tone(i.revenueCagr)}">${pct(i.revenueCagr)}</td>
      <td>${ok(i.score) ? `<span class="sig ${esc(i.signal)}">${i.score} · ${esc(i.signal)}</span>` : '–'}</td></tr>`).join('')}
  </tbody></table></div>`;
}
function renderGrid(flash = []) {
  const el = document.getElementById('grid'); if (!el) return;
  const list = visibleIpos();
  el.innerHTML = !list.length ? `<div class="card empty">${S.q ? `No IPO matches “${esc(S.q)}”.` : 'Nothing in this view right now.'}</div>`
    : S.view === 'table' ? tableView(list) : `<div class="cards">${list.map(card).join('')}</div>`;
  el.querySelectorAll('[data-slug]').forEach((c) => { const go = () => (location.hash = '#/ipo/' + c.dataset.slug); c.onclick = go; c.onkeydown = (e) => e.key === 'Enter' && go(); });
  el.querySelectorAll('th[data-sort]').forEach((h) => (h.onclick = () => { S.sort = h.dataset.sort; localStorage.setItem('sort', S.sort); renderControls(); renderGrid(); }));
  for (const s of flash) el.querySelector(`[data-slug="${CSS.escape(s)}"]`)?.classList.add('flash');
  // a warm spotlight that follows the pointer
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) el.querySelectorAll('.ipo').forEach((c) => {
    c.addEventListener('pointermove', (e) => {
      const r = c.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      c.style.setProperty('--mx', `${x * 100}%`); c.style.setProperty('--my', `${y * 100}%`);
    });
  });
  for (const i of S.ipos) S.lastGmp[i.slug] = i.gmp;
  animateIn(el);
}
function renderControls() {
  const el = document.getElementById('controls'); if (!el) return;
  const counts = S.ipos.reduce((a, i) => ((a[i.phase] = (a[i.phase] || 0) + 1), a), {});
  counts.watch = S.ipos.filter((i) => S.watch.has(i.slug)).length;
  const chips = [['active', 'Active'], ['open', 'Open'], ['upcoming', 'Upcoming'], ['closed', 'Awaiting listing'], ['listed', 'Listed'], ['watch', '★ Watchlist'], ['all', 'All']];
  const secSel = el.querySelector('#sector');
  if (secSel) { const secs = [...new Set(S.ipos.map((i) => i.sector).filter(Boolean))].sort(); secSel.innerHTML = `<option value="">All sectors</option>` + secs.map((x) => `<option ${S.sector === x ? 'selected' : ''}>${esc(x)}</option>`).join(''); }
  el.querySelector('.chips').innerHTML = chips.map(([k, l]) => `<button class="chip ${S.filter === k ? 'on' : ''}" data-f="${k}">${l}${counts[k] ? `<span class="n">${counts[k]}</span>` : ''}</button>`).join('');
  el.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { S.filter = b.dataset.f; localStorage.setItem('filter', S.filter); renderControls(); renderGrid(); }));
  el.querySelector('#sort').value = S.sort;
  el.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.view));
}
function heroKpis() {
  const live = S.ipos.filter((i) => i.phase !== 'listed');
  const open = live.filter((i) => i.phase === 'open');
  const best = [...live].filter((i) => ok(i.gmpPercent)).sort((a, b) => b.gmpPercent - a.gmpPercent)[0];
  const hot = [...live].filter((i) => ok(i.subscription?.total)).sort((a, b) => b.subscription.total - a.subscription.total)[0];
  const money = open.reduce((a, i) => a + (i.issueSizeCr || 0), 0);
  return `
    <div class="hk"><div class="l">Open for bidding</div><div class="v" data-count="${open.length}">${open.length}</div><div class="s">${live.filter((i) => i.phase === 'upcoming').length} upcoming · ${live.filter((i) => i.phase === 'closed').length} to list</div></div>
    <div class="hk click" data-go="#/ipo/${esc(best?.slug || '')}" title="Open ${esc(best?.name || '')}"><div class="l">Highest GMP ↗</div><div class="v" ${best ? `data-count="${best.gmpPercent}" data-dec="1" data-pre="${best.gmpPercent > 0 ? '+' : ''}" data-suf="%"` : ''}>${best ? pct(best.gmpPercent) : '–'}</div><div class="s">${esc(best?.name || '')}</div></div>
    <div class="hk click" data-go="#/ipo/${esc(hot?.slug || '')}" title="Open ${esc(hot?.name || '')}"><div class="l">Most subscribed ↗</div><div class="v" ${hot ? `data-count="${hot.subscription.total}" data-dec="2" data-suf="x"` : ''}>${hot ? xx(hot.subscription.total) : '–'}</div><div class="s">${esc(hot?.name || '')}</div></div>
    <div class="hk"><div class="l">Raising now</div><div class="v" data-count="${Math.round(money)}" data-pre="₹" data-suf=" Cr">${cr(money)}</div><div class="s">${S.ipos.filter((i) => i.docStatus === 'parsed').length} DRHPs read</div></div>`;
}
async function dashboardView(my) {
  const [{ ipos, status }, { news }, { listings }] = await Promise.all([api('/api/ipos'), api('/api/news?limit=60'), api('/api/listings').catch(() => ({ listings: [] }))]);
  if (my !== gen) return;
  S.ipos = ipos; S.status = status; S.news = news; S.listings = listings;
  $app.innerHTML = `
    <section class="hero-band">
      <span class="scribble">updates itself every 5 min ✎</span>
      <h1>Every mainboard IPO, <em>live.</em></h1>
      <p>Grey-market premium, subscription by investor category, and each company's shareholders and growth read straight from its DRHP — updated automatically as the market moves.</p>
      <div class="hero-kpis" id="kpis">${heroKpis()}</div>
    </section>
    <section class="today" id="today">${todayStrip()}</section>
    <div class="layout">
      <div>
        <div class="controls" id="controls">
          <div class="search"><input id="q" type="search" placeholder="Filter these cards…" value="${esc(S.q)}" aria-label="Filter IPO cards"></div>
          <select class="sel" id="sector" aria-label="Sector"></select>
          <select class="sel" id="sort" aria-label="Sort">${Object.entries(SORTS).map(([k, [l]]) => `<option value="${k}">${l}</option>`).join('')}</select>
          <div class="seg" role="group" aria-label="View"><button data-v="cards">▦ Cards</button><button data-v="table">☰ Table</button></div>
          <div class="chips" style="flex-basis:100%"></div>
        </div>
        <div id="grid"></div>
        <div id="scorewrap">${scorecard(S.listings || [])}</div>
      </div>
      <aside class="side"><div class="card"><h2 style="display:flex;justify-content:space-between;align-items:center">Live news <a class="small" href="#/news">All →</a></h2><div class="feed" id="sidefeed">${S.news.slice(0, 25).map((n) => newsItem(n)).join('') || '<p class="muted small">No events yet.</p>'}</div></div></aside>
    </div>`;
  const q = document.getElementById('q');
  q.oninput = debounce(() => { S.q = q.value; renderGrid(); }, 120);
  document.getElementById('sort').onchange = (e) => { S.sort = e.target.value; localStorage.setItem('sort', S.sort); renderGrid(); };
  document.getElementById('sector').onchange = (e) => { S.sector = e.target.value; renderGrid(); };
  document.getElementById('kpis').onclick = (e) => { const h = e.target.closest('[data-go]'); if (h) location.hash = h.dataset.go; };
  document.querySelectorAll('#controls .seg button').forEach((b) => (b.onclick = () => { S.view = b.dataset.v; localStorage.setItem('view', S.view); renderControls(); renderGrid(); }));
  renderControls(); renderGrid(); wireNews($app); animateIn(document.getElementById('kpis')); renderTray();
  document.querySelectorAll('#scorewrap tr[data-slug]').forEach((tr) => (tr.onclick = () => (location.hash = '#/ipo/' + tr.dataset.slug)));
}
async function refreshDashboard(slugs) {
  const my = gen;
  const { ipos, status } = await api('/api/ipos');
  if (my !== gen || !document.getElementById('grid')) return;
  S.ipos = ipos; S.status = status;
  document.getElementById('kpis').innerHTML = heroKpis();
  const td = document.getElementById('today'); if (td) td.innerHTML = todayStrip();
  renderControls(); renderGrid(slugs);
}


// ---------- Today strip: what happens today, as notes pinned to the page ----------
function todayStrip() {
  const t = istDay(), tm = istDay(1), ev = [];
  for (const i of S.ipos) {
    if (i.openDate === t) ev.push([i, 'opens for bidding', 'up']);
    if (i.closeDate === t && i.phase === 'open') ev.push([i, 'last day to bid', 'warn']);
    if (i.allotmentDate === t) ev.push([i, 'allotment out', 'info']);
    if (i.listDate === t) ev.push([i, 'lists today', 'up']);
    if (i.listDate === tm && i.phase !== 'listed') ev.push([i, 'lists tomorrow', 'info']);
  }
  let body;
  if (ev.length) body = ev.map(([i, what, k], n) => `<a class="sticky ${k}" href="#/ipo/${esc(i.slug)}" style="--tilt:${[-2, 1.5, -1, 2, -1.5][n % 5]}deg"><span class="what">${esc(what)}</span><b>${esc(i.name)}</b><span class="small">${ok(i.gmpPercent) && i.gmpPercent !== 0 ? `GMP ${pct(i.gmpPercent)}` : ok(i.priceMax) ? `₹${fmt(i.priceMin, 0)}–${fmt(i.priceMax, 0)}` : ''}</span></a>`).join('');
  else {
    const next = S.ipos.flatMap((i) => [[i.openDate, i, 'opens'], [i.closeDate, i, 'closes'], [i.listDate, i, 'lists']]).filter(([d]) => d && d > t).sort((a, b) => a[0].localeCompare(b[0]))[0];
    body = `<div class="sticky quiet"><span class="what">quiet day</span><b>${next ? `${esc(next[1].name)} ${next[2]} ${esc(weekday(next[0]))}` : 'Nothing scheduled'}</b><span class="small">we'll post it here the moment anything moves</span></div>`;
  }
  return `<div class="today-h"><h2>Today <span class="scribble">${esc(new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' }))}</span></h2></div><div class="stickies">${body}</div>`;
}

// ---------- GMP vs actual listing scorecard ----------
function scorecard(rows) {
  if (!rows.length) return '';
  const withGmp = rows.filter((r) => ok(r.lastGmp) && ok(r.price) && ok(r.issuePrice));
  // A positive GMP calls a gain, a negative one a loss, zero a roughly flat listing (within 3%).
  const called = (r) => { const g = (r.price - r.issuePrice) / r.issuePrice; return r.lastGmp > 0 ? g > 0 : r.lastGmp < 0 ? g < 0 : Math.abs(g) < 0.03; };
  const hits = withGmp.filter(called).length;
  const miss = withGmp.length ? withGmp.reduce((a, r) => a + Math.abs(r.price - r.impliedPrice) / r.issuePrice, 0) / withGmp.length * 100 : null;
  return `<div class="card section" id="scorecard"><h2 style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">How GMP called recent listings
      ${withGmp.length ? `<span class="scribble">right direction ${hits} of ${withGmp.length} · off by ${fmt(miss, 1)}% on average</span>` : ''}</h2>
    <div class="tablewrap" style="padding:0"><table class="num"><thead><tr><th>IPO</th><th>Listed</th><th class="r">Issue</th><th class="r">Last GMP</th><th class="r">GMP said</th><th class="r">Listed at</th><th class="r">Gap</th><th class="r">Day-1 close</th></tr></thead><tbody>
    ${rows.map((r) => { const gap = ok(r.impliedPrice) ? r.price - r.impliedPrice : null; return `<tr class="link" data-slug="${esc(r.slug)}"><td><div class="co">${logo(r)}<b>${esc(r.name)}</b></div></td><td class="small nw">${esc(d8(r.listedOn))}</td><td class="r">${inr(r.issuePrice)}</td><td class="r ${tone(r.lastGmp)}">${ok(r.lastGmp) ? inr(r.lastGmp, 1) : '–'}</td><td class="r">${inr(r.impliedPrice, 1)}</td><td class="r"><b>${inr(r.price, 1)}</b> <span class="small ${tone(r.gainPct)}">${pct(r.gainPct)}</span></td><td class="r ${tone(gap)}">${ok(gap) ? (gap > 0 ? '+' : '−') + inr(Math.abs(gap), 1) : '–'}</td><td class="r">${inr(r.close, 1)}</td></tr>`; }).join('')}
    </tbody></table></div><p class="note">"GMP said" = issue price + the last grey-market premium recorded before listing day. GMP is unofficial; this shows how well it has tracked reality.</p></div>`;
}

// ---------- shareable image card ----------
async function shareCard(ipo) {
  await document.fonts.ready;
  const W = 1080, H = 1080, c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#f7f2e8'; x.fillRect(0, 0, W, H);
  x.fillStyle = 'rgba(28,31,38,.07)'; for (let i = 20; i < W; i += 30) for (let j = 20; j < H; j += 30) { x.beginPath(); x.arc(i, j, 1.6, 0, 7); x.fill(); }
  const rr = (X, Y, w, h, r) => { x.beginPath(); x.roundRect(X, Y, w, h, r); };
  x.fillStyle = '#f2b134'; rr(76, 96, 940, 860, 36); x.fill();
  x.fillStyle = '#173f3a'; rr(60, 80, 940, 860, 36); x.fill();
  x.strokeStyle = 'rgba(245,239,226,.07)'; x.lineWidth = 1;
  for (let i = 60; i < 1000; i += 36) { x.beginPath(); x.moveTo(i, 80); x.lineTo(i, 940); x.stroke(); }
  for (let j = 80; j < 940; j += 36) { x.beginPath(); x.moveTo(60, j); x.lineTo(1000, j); x.stroke(); }
  const T = (txt, X, Y, font, col, align = 'left') => { x.font = font; x.fillStyle = col; x.textAlign = align; x.fillText(txt, X, Y); };
  T('IPO Desk', 110, 160, '40px "DM Serif Display", serif', '#f5efe2');
  T(new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }), 950, 160, '700 26px Manrope, sans-serif', 'rgba(245,239,226,.7)', 'right');
  let name = `${ipo.name} IPO`, fs = 78; x.font = `${fs}px "DM Serif Display", serif`; while (x.measureText(name).width > 840 && fs > 40) x.font = `${(fs -= 4)}px "DM Serif Display", serif`;
  T(name, 110, 290, `${fs}px "DM Serif Display", serif`, '#f5efe2');
  T(`${ipo.sector || 'Mainboard'} · ₹${fmt(ipo.priceMin, 0)}–${fmt(ipo.priceMax, 0)} · lot ${fmt(ipo.lotSize, 0)}`, 110, 345, '600 30px Manrope, sans-serif', 'rgba(245,239,226,.8)');
  const a = ipo.analysis, sub = ipo.subscription || {};
  const box = (X, label, val, sub2, col) => {
    x.strokeStyle = 'rgba(245,239,226,.3)'; x.setLineDash([8, 8]); x.lineWidth = 2; rr(X, 410, 260, 230, 22); x.stroke(); x.setLineDash([]);
    T(label, X + 28, 465, '700 26px Manrope, sans-serif', 'rgba(245,239,226,.75)');
    T(val, X + 28, 560, '72px "DM Serif Display", serif', col);
    T(sub2, X + 28, 610, '600 24px Manrope, sans-serif', 'rgba(245,239,226,.8)');
  };
  box(110, 'GMP', ok(ipo.gmp) ? `₹${fmt(ipo.gmp, 1)}` : '–', ok(ipo.gmpPercent) ? `${pct(ipo.gmpPercent)} · est. ₹${fmt(a.estListing, 0)}` : '', ipo.gmp > 0 ? '#6fe0a2' : '#f5efe2');
  box(400, 'Subscribed', ok(sub.total) ? `${fmt(sub.total, 2)}x` : '–', sub.isFinal ? 'final' : sub.day ? `day ${sub.day}` : 'not open yet', '#f5efe2');
  box(690, 'Score', ok(a.score) ? `${a.score}` : '–', a.signal || '', '#f2b134');
  T(`Bidding ${d8(ipo.openDate)} – ${d8(ipo.closeDate)} · lists ${d8(ipo.listDate)}`, 110, 720, '700 30px Manrope, sans-serif', '#f5efe2');
  const g = a.growth;
  if (g?.revenueCagr != null) T(`Revenue CAGR ${pct(g.revenueCagr)}${g.patMargin != null ? ` · PAT margin ${pct(g.patMargin, false)}` : ''} (from the ${ipo.document?.docType || 'DRHP'})`, 110, 775, '600 26px Manrope, sans-serif', 'rgba(245,239,226,.8)');
  x.save(); x.translate(700, 880); x.rotate(-0.05); T('GMP is unofficial — not advice ✎', 0, 0, '700 34px Kalam, cursive', '#f2b134', 'center'); x.restore();
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const file = new File([blob], `${ipo.slug}.png`, { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  document.getElementById('overlay').innerHTML = `<div class="overlay" id="ovbg"><div class="shortcuts" style="width:min(560px,92vw)"><h2>Share card</h2><img src="${url}" alt="Share card for ${esc(ipo.name)}" style="width:100%;border-radius:14px;border:1.5px solid var(--line)">
    <div style="display:flex;gap:10px;margin-top:14px;justify-content:flex-end">${navigator.canShare?.({ files: [file] }) ? '<button class="btn" id="shnative">Share…</button>' : ''}<a class="btn primary" href="${url}" download="${esc(ipo.slug)}.png">Download PNG</a></div></div></div>`;
  document.getElementById('ovbg').onclick = (e) => { if (e.target.id === 'ovbg') closeOverlay(); };
  document.getElementById('shnative')?.addEventListener('click', () => navigator.share({ files: [file], title: `${ipo.name} IPO`, text: `${ipo.name} IPO — GMP ${pct(ipo.gmpPercent)}, subscribed ${xx(sub.total)}` }).catch(() => {}));
}

// ======================================================================
// Detail
// ======================================================================
function calcHtml(ipo) {
  const c = S.calc[ipo.slug] || (S.calc[ipo.slug] = { cat: 'retail', lots: 1, price: null });
  const lotVal = (ipo.priceMax || 0) * (ipo.lotSize || 0);
  if (!lotVal) return '<p class="muted">Price band not announced yet.</p>';
  const lim = { retail: [1, Math.max(1, Math.floor(200000 / lotVal))], shni: [Math.floor(200000 / lotVal) + 1, Math.max(Math.floor(200000 / lotVal) + 1, Math.floor(1000000 / lotVal))], bhni: [Math.floor(1000000 / lotVal) + 1, Math.floor(1000000 / lotVal) + 200] }[c.cat];
  c.lots = Math.min(lim[1], Math.max(lim[0], c.lots));
  const est = ipo.priceMax + (ipo.gmp || 0);
  if (c.price === null) c.price = est;
  const inv = lotVal * c.lots, shares = ipo.lotSize * c.lots, value = shares * c.price, gain = value - inv;
  return `<div class="calc">
    <div>
      <label>Investor category</label>
      <div class="seg" id="ccat">${[['retail', 'Retail ≤₹2L'], ['shni', 'sHNI ₹2–10L'], ['bhni', 'bHNI >₹10L']].map(([k, l]) => `<button data-v="${k}" class="${c.cat === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <label style="margin-top:14px">Lots <span class="faint">(${lim[0]}–${lim[1]} · ${fmt(ipo.lotSize, 0)} shares each)</span></label>
      <div class="stepper"><button id="cminus" aria-label="Fewer lots">−</button><span id="clots">${c.lots}</span><button id="cplus" aria-label="More lots">+</button></div>
      <label style="margin-top:14px">Expected listing price: <b style="color:var(--ink)">${inr(c.price, 1)}</b> <span class="faint">(${pct(((c.price - ipo.priceMax) / ipo.priceMax) * 100)} vs issue)</span></label>
      <input type="range" id="cprice" min="${Math.round(ipo.priceMax * 0.5)}" max="${Math.round(ipo.priceMax * 2)}" step="0.5" value="${c.price}">
      <div class="small faint" style="display:flex;justify-content:space-between"><span>−50%</span><button class="btn" id="cgmp" style="padding:2px 8px">Reset to GMP (${inr(est, 1)})</button><span>+100%</span></div>
    </div>
    <div class="calc-out">
      <div class="small muted">Estimated listing ${gain >= 0 ? 'gain' : 'loss'}</div>
      <div class="big ${tone(gain)}">${gain >= 0 ? '+' : '−'}${inr(Math.abs(gain))}</div>
      <div class="line"><span class="muted">You invest</span><b>${inr(inv)}</b></div>
      <div class="line"><span class="muted">Shares</span><b>${fmt(shares, 0)}</b></div>
      <div class="line"><span class="muted">Value at listing</span><b>${inr(value)}</b></div>
      <div class="line"><span class="muted">Return</span><b class="${tone(gain)}">${pct((gain / inv) * 100)}</b></div>
      <div class="note">Allotment is not guaranteed; oversubscribed retail books allot by lottery, one lot per winner.</div>
    </div></div>`;
}
function wireCalc(ipo) {
  const box = document.getElementById('calcbox'); if (!box) return;
  const c = S.calc[ipo.slug];
  const re = () => { box.innerHTML = calcHtml(ipo); wireCalc(ipo); };
  box.querySelectorAll('#ccat button').forEach((b) => (b.onclick = () => { c.cat = b.dataset.v; c.lots = 1; re(); }));
  box.querySelector('#cminus')?.addEventListener('click', () => { c.lots--; re(); });
  box.querySelector('#cplus')?.addEventListener('click', () => { c.lots++; re(); });
  box.querySelector('#cprice')?.addEventListener('input', (e) => { c.price = +e.target.value; const p = document.activeElement === e.target; re(); if (p) box.querySelector('#cprice').focus(); });
  box.querySelector('#cgmp')?.addEventListener('click', () => { c.price = null; re(); });
}
function finChart(fin) {
  const M = { revenue: ['Revenue from operations', ''], pat: ['Profit after tax', 'amber'], netWorth: ['Net worth', ''], borrowings: ['Borrowings', ''] };
  const [, cls] = M[S.fin];
  return vbars(fin.map((p) => ({ label: p.period, v: p[S.fin], extra: p.fy ? 'fiscal year' : 'interim period, not annualised' })), { unit: (v) => '₹' + fmt(v, Math.abs(v) >= 100 ? 0 : 1) + ' Cr', cls });
}
async function detailView(slug, my, keepScroll = false) {
  const ipo = await api('/api/ipos/' + encodeURIComponent(slug));
  if (my !== gen) return;
  const y = scrollY;
  const a = ipo.analysis, g = a.growth, sub = ipo.subscription || {}, doc = ipo.document || {};
  const now = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
  const steps = [['Opens', ipo.openDate], ['Closes', ipo.closeDate], ['Allotment', ipo.allotmentDate], ['Listing', ipo.listDate]];
  const nowIdx = steps.reduce((k, s, i) => (s[1] && s[1] <= now ? i : k), -1);
  const cats = [['QIB', sub.qib, ipo.quota?.qib], ['NII', sub.nii, ipo.quota?.nii], ['Retail', sub.retail, ipo.quota?.retail]].filter((c) => ok(c[1]));
  const lastHist = (ipo.subscriptionHistory || []).slice(-1)[0];
  if (ok(lastHist?.bnii)) cats.splice(2, 0, ['bNII (>₹10L)', lastHist.bnii], ['sNII (₹2–10L)', lastHist.snii]);
  const fin = doc.financials?.periods || [];
  const holders = doc.shareholders?.holders || [];
  const doubtBox = (field) => { const d = (doc.doubts || []).filter((x) => x.field === field); return d.length ? `<div class="doubts"><b>check this ✎</b> Some figures look mis-read from the document: ${d.map((x) => esc(x.note)).join('; ')}. Verify against the PDF before relying on them.</div>` : ''; };
  const flag = (field) => ((doc.doubts || []).some((x) => x.field === field) ? ' <span class="checkflag" title="Some values may be mis-read">check ✎</span>' : '');
  const allG = (ipo.gmpHistory || []).map((h) => ({ t: Date.parse(h.t), v: h.gmp, pct: h.pct }));
  const cut = { all: 0, '7d': Date.now() - 7 * 864e5, '48h': Date.now() - 2 * 864e5 }[S.gmpRange];
  const gpts = allG.filter((p) => p.t >= cut);
  const sectionTabs = [['overview', 'Overview'], ['gmp', 'GMP'], ['subscription', 'Subscription'], ['calc', 'Calculator'], ['analysis', 'Analysis'], ['financials', 'Financials'], ['holders', 'Shareholders'], ['issue', 'Issue & sources'], ['inews', 'News']];

  $app.innerHTML = `
    <a class="back" href="#/">← All IPOs</a>
    <section class="hero-band anchor" id="overview">
      <div class="dhero">${logo(ipo)}<div class="meta"><h1 style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">${esc(ipo.name)} IPO ${starBtn(ipo.slug)} ${cmpBtn(ipo.slug)} <button class="cmp" id="sharebtn" title="Make a shareable image">⇪ Share card</button></h1>
        <div class="row">${phasePill(ipo.phase)}<span>${esc(ipo.sector || '')}</span><span>·</span><span>${inr(ipo.priceMin)}–${inr(ipo.priceMax)}</span><span>·</span><span>lot ${fmt(ipo.lotSize, 0)}</span><span>·</span><span>${cr(ipo.issueSizeCr)}</span></div></div>
        <div style="display:flex;gap:12px;align-items:center;position:relative;z-index:1">${ring(a.score, a.signal, 96)}<div><div class="small" style="opacity:.8">IPO Desk score</div><div style="font-weight:800;font-size:18px">${esc(a.signal)}</div><div class="small" style="opacity:.8">${a.coverage}% of factors</div></div></div></div>
      <div class="timeline">${steps.map(([l, d], i) => `<div class="${d && d <= now ? 'done' : ''} ${i === nowIdx ? 'now' : ''}"><b>${d8(d)}</b>${l}</div>`).join('')}</div>
    </section>
    <nav class="tabs" id="tabs">${sectionTabs.map(([id, l]) => `<a href="javascript:void 0" data-to="${id}">${l}</a>`).join('')}</nav>

    <div class="kpis section">
      <div class="kpi"><div class="l">GMP</div><div class="v ${tone(ipo.gmp)}">${ok(ipo.gmp) ? inr(ipo.gmp, 1) : '–'}</div><div class="s"><span class="${tone(ipo.gmpPercent)}">${pct(ipo.gmpPercent)}</span> · ${esc(ago(ipo.gmpUpdated))}</div></div>
      <div class="kpi"><div class="l">Est. listing price</div><div class="v">${inr(a.estListing, 1)}</div><div class="s">upper band + GMP</div></div>
      <div class="kpi"><div class="l">GMP gain per lot</div><div class="v ${tone(a.gainPerLot)}">${inr(a.gainPerLot)}</div><div class="s">min. investment ${inr(a.minInvestment)}</div></div>
      <div class="kpi"><div class="l">Subscribed</div><div class="v">${xx(sub.total)}</div><div class="s">${sub.isFinal ? 'final' : sub.day ? 'day ' + sub.day + ' · live' : 'not open yet'}</div></div>
      ${ipo.listing?.price ? `<div class="kpi"><div class="l">Listed at</div><div class="v ${tone(ipo.listing.gainPct)}">${inr(ipo.listing.price, 1)}</div><div class="s"><span class="${tone(ipo.listing.gainPct)}">${pct(ipo.listing.gainPct)}</span>${ok(ipo.listing.impliedPrice) ? ` · GMP said ${inr(ipo.listing.impliedPrice, 1)}` : ''}</div></div>` : ''}
      <div class="kpi"><div class="l">Countdown</div><div class="v" style="font-size:17px" data-cd="${esc(ipo.slug)}">${esc(countdown({ ...ipo }) || '–')}</div><div class="s">IST</div></div>
    </div>

    <div class="grid g2 section">
      <div class="card anchor" id="gmp"><h2 style="display:flex;justify-content:space-between;align-items:center">Grey market premium
        <span class="seg" id="grange">${[['all', 'All'], ['7d', '7D'], ['48h', '48H']].map(([k, l]) => `<button data-v="${k}" class="${S.gmpRange === k ? 'on' : ''}">${l}</button>`).join('')}</span></h2>
        ${lineChart(gpts, { unit: (v) => inr(v, 1), sub: (p) => (ok(p.pct) ? `(${pct(p.pct)})` : '') })}
        <details class="tbl"><summary>GMP history table (${allG.length} points)</summary><table><thead><tr><th>Time</th><th class="r">GMP</th><th class="r">%</th></tr></thead><tbody>
          ${[...(ipo.gmpHistory || [])].reverse().slice(0, 40).map((h) => `<tr><td class="small">${esc(new Date(h.t).toLocaleString('en-IN'))}</td><td class="r num">${inr(h.gmp, 1)}</td><td class="r num">${pct(h.pct)}</td></tr>`).join('')}
        </tbody></table></details>
      </div>
      <div class="card anchor" id="subscription"><h2>Subscription by category</h2>
        ${cats.length ? hbars(cats.map(([l, v, q]) => ({ label: l, v, extra: q ? `${q}% of issue reserved` : '' })), { unit: xx }) : '<p class="muted">Bidding has not started yet.</p>'}
        ${(ipo.subscriptionHistory || []).length ? `<details class="tbl" open><summary>Day-wise subscription</summary><table class="num"><thead><tr><th>Day</th><th class="r">QIB</th><th class="r">NII</th><th class="r">Retail</th><th class="r">Total</th></tr></thead><tbody>
          ${ipo.subscriptionHistory.map((h) => `<tr><td class="small nw">Day ${esc(h.day)} <span class="faint">${esc(d8(h.date))} ${esc(h.time || '')}</span></td><td class="r">${xx(h.qib)}</td><td class="r">${xx(h.nii)}</td><td class="r">${xx(h.retail)}</td><td class="r"><b>${xx(h.total)}</b></td></tr>`).join('')}
        </tbody></table></details>` : ''}
      </div>
    </div>

    <div class="card section anchor" id="calc"><h2>Listing-gain calculator</h2><div id="calcbox">${calcHtml(ipo)}</div></div>

    <div class="grid g2 section">
      <div class="card anchor" id="analysis"><h2>Analysis</h2>
        ${a.reasons.length ? a.reasons.map((r) => { const p = a.parts.find((q) => q.name === r.name); return `<div class="reason"><span class="ic ${r.tone}" aria-label="${r.tone}">${r.tone === 'good' ? '✓' : r.tone === 'bad' ? '!' : '–'}</span><div style="flex:1"><div style="display:flex;justify-content:space-between"><b>${esc(r.name)}</b><span class="muted small">${p.score}/100 · weight ${p.weight}</span></div><div class="small muted">${esc(r.note)}</div><div class="meter"><span data-w="${p.score}%"></span></div></div></div>`; }).join('') : '<p class="muted">Not enough data yet.</p>'}
        <p class="note">Weights: GMP 25 · subscription 25 · growth 20 · profitability 15 · valuation 10 · issue structure 5. Missing factors are skipped and the rest re-weighted. A signal, not a recommendation.</p>
      </div>
      <div class="card anchor" id="holders"><h2>Top shareholders <span class="muted small">(${esc(doc.docType || 'offer document')})</span>${flag('shareholders')}</h2>${doubtBox('shareholders')}
        ${holders.length ? hbars(holders.slice(0, 12).map((h) => ({ label: h.name, v: h.pct, extra: `${fmt(h.shares, 0)} shares` })), { unit: (v) => fmt(v, 2) + '%', max: Math.min(100, niceMax(holders[0].pct)) })
          + `<p class="note">Holders of ≥1% of pre-offer equity${doc.shareholders?.page ? ` · page ${doc.shareholders.page}` : ''}.</p>`
          : `<p class="muted">${doc.error ? 'Could not read the offer document: ' + esc(doc.error) : ipo.document ? 'Shareholder table not found in this document.' : 'Offer document is queued for automatic analysis.'}</p>`}
        ${doc.promoters?.length ? `<h3 class="section">Promoters</h3>${doc.promoters.map((p) => `<span class="tag">${esc(p)}</span>`).join('')}` : ''}
        ${ipo.anchorInvestors?.length ? `<h3 class="section">Anchor investors (${ipo.anchorInvestors.length})</h3>${ipo.anchorInvestors.slice(0, 40).map((p) => `<span class="tag">${esc(p)}</span>`).join('')}` : ''}
      </div>
    </div>

    <div class="card section anchor" id="financials"><h2 style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><span>Financial growth${flag('financials')}</span> <span class="muted small" style="font-weight:500">restated, ₹ crore${doc.financials?.pages ? ` · ${esc(doc.docType)} p.${doc.financials.pages.join(', ')}` : ''}</span></h2>
      ${doubtBox('financials')}
      ${fin.length ? `
        <div class="kpis">
          <div class="kpi"><div class="l">Revenue CAGR</div><div class="v ${tone(g?.revenueCagr)}">${pct(g?.revenueCagr)}</div><div class="s">${esc(g?.from || '')} → ${esc(g?.to || '')}</div></div>
          <div class="kpi"><div class="l">Profit CAGR</div><div class="v ${tone(g?.patCagr)}">${pct(g?.patCagr)}</div><div class="s">${g?.lossMaking ? 'loss-making' : 'PAT'}</div></div>
          <div class="kpi"><div class="l">PAT margin</div><div class="v">${pct(g?.patMargin, false)}</div><div class="s">latest fiscal</div></div>
          <div class="kpi"><div class="l">ROE</div><div class="v">${pct(g?.roe, false)}</div><div class="s">PAT / net worth</div></div>
          <div class="kpi"><div class="l">Debt / equity</div><div class="v">${fmt(g?.debtToEquity)}</div><div class="s">borrowings / net worth</div></div>
          <div class="kpi"><div class="l">P/E at upper band</div><div class="v">${a.pe ? fmt(a.pe, 1) + 'x' : '–'}</div><div class="s">${ipo.marketCapCr ? 'mkt cap ' + cr(ipo.marketCapCr) : ''}</div></div>
        </div>
        <div class="section" style="display:flex;justify-content:flex-end"><span class="seg" id="finm">${[['revenue', 'Revenue'], ['pat', 'Profit'], ['netWorth', 'Net worth'], ['borrowings', 'Borrowings']].map(([k, l]) => `<button data-v="${k}" class="${S.fin === k ? 'on' : ''}">${l}</button>`).join('')}</span></div>
        <div id="finchart">${finChart(fin)}</div>
        <details class="tbl"><summary>Financial table</summary><table class="num"><thead><tr><th>Period</th><th class="r">Revenue</th><th class="r">Total income</th><th class="r">PAT</th><th class="r">Margin</th><th class="r">Net worth</th><th class="r">Borrowings</th><th class="r">Assets</th></tr></thead><tbody>
          ${fin.map((p) => `<tr><td>${esc(p.period)}${p.fy ? '' : ' <span class="faint small">(interim)</span>'}</td><td class="r">${fmt(p.revenue)}</td><td class="r">${fmt(p.totalIncome)}</td><td class="r ${p.pat < 0 ? 'down' : ''}">${fmt(p.pat)}</td><td class="r">${ok(p.pat) && p.revenue ? pct((p.pat / p.revenue) * 100, false) : '–'}</td><td class="r">${fmt(p.netWorth)}</td><td class="r">${fmt(p.borrowings)}</td><td class="r">${fmt(p.totalAssets)}</td></tr>`).join('')}
        </tbody></table></details>
        ${g?.yoy?.length ? `<p class="note">Year-on-year: ${g.yoy.map((v) => `${esc(v.period)} revenue ${pct(v.revenue)}, PAT ${pct(v.pat)}`).join(' · ')}. Interim periods are not annualised.</p>` : ''}`
      : `<p class="muted">${doc.error ? 'Could not read the offer document: ' + esc(doc.error) : ipo.document ? 'Financial summary table not found in this document.' : 'Offer document is queued for automatic analysis.'}</p>`}
    </div>

    <div class="grid g2 section">
      <div class="card anchor" id="issue"><h2>Issue details</h2><table class="num"><tbody>
        <tr><td class="muted">Fresh issue</td><td class="r">${cr(ipo.freshIssueCr)}</td></tr>
        <tr><td class="muted">Offer for sale</td><td class="r">${cr(ipo.ofsCr)}</td></tr>
        <tr><td class="muted">Reservation</td><td class="r">QIB ${ipo.quota?.qib ?? '–'}% · NII ${ipo.quota?.nii ?? '–'}% · Retail ${ipo.quota?.retail ?? '–'}%</td></tr>
        <tr><td class="muted">Face value</td><td class="r">${inr(ipo.faceValue)}</td></tr>
        <tr><td class="muted">Lead managers</td><td class="r small">${esc(ipo.leadManager || '–')}</td></tr>
        <tr><td class="muted">Registrar</td><td class="r small">${esc(ipo.registrar || '–')}</td></tr>
      </tbody></table>
      ${doc.objects?.length ? `<h3 class="section">Objects of the issue</h3><ol class="small">${doc.objects.map((o) => `<li>${esc(o)}</li>`).join('')}</ol>` : ''}
      </div>
      <div class="card"><h2>About & sources</h2>
        ${ipo.about ? `<p class="small">${esc(ipo.about)}</p>` : ''}
        <div style="display:flex;flex-direction:column;gap:6px" class="small">
          ${ipo.rhpUrl ? `<a href="${esc(ipo.rhpUrl)}" target="_blank" rel="noopener">📄 Red Herring Prospectus (RHP)</a>` : ''}
          ${ipo.drhpUrl ? `<a href="${esc(ipo.drhpUrl)}" target="_blank" rel="noopener">📄 Draft Red Herring Prospectus (DRHP)</a>` : ''}
          ${doc.url && doc.url !== ipo.rhpUrl && doc.url !== ipo.drhpUrl ? `<a href="${esc(doc.url)}" target="_blank" rel="noopener">📄 Offer document (SEBI)</a>` : ''}
          ${ipo.anchorInvestorsUrl ? `<a href="${esc(ipo.anchorInvestorsUrl)}" target="_blank" rel="noopener">⚓ Anchor allocation (NSE)</a>` : ''}
          <a href="${esc(ipo.sourceUrl)}" target="_blank" rel="noopener">📈 Market data: ${esc(ipo.source)}</a>
        </div>
        <p class="note">${ipo.document ? `${esc(doc.docType || '')} analysed ${esc(ago(doc.parsedAt))} · ${doc.pageCount || '?'} pages · ${esc(doc.method || 'parser')}` : ''}</p>
      </div>
    </div>

    <div class="card section anchor" id="inews"><h2>${esc(ipo.name)} news</h2><div class="feed">${(ipo.news || []).map((n) => newsItem(n)).join('') || '<p class="muted small">No events recorded yet. They appear here as the IPO moves.</p>'}</div></div>`;

  // interactions
  document.querySelectorAll('#tabs a').forEach((t) => (t.onclick = () => document.getElementById(t.dataset.to)?.scrollIntoView({ behavior: 'smooth' })));
  const obs = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) document.querySelectorAll('#tabs a').forEach((t) => t.classList.toggle('on', t.dataset.to === e.target.id)); }), { rootMargin: '-160px 0px -60% 0px' });
  document.querySelectorAll('.anchor').forEach((s) => obs.observe(s));
  document.querySelectorAll('#grange button').forEach((b) => (b.onclick = () => { S.gmpRange = b.dataset.v; rerenderDetail(slug); }));
  document.querySelectorAll('#finm button').forEach((b) => (b.onclick = () => { S.fin = b.dataset.v; document.querySelectorAll('#finm button').forEach((x) => x.classList.toggle('on', x === b)); document.getElementById('finchart').innerHTML = finChart(fin); wireTips(document.getElementById('finchart')); }));
  wireCalc(ipo); wireTips($app); wireNews($app); animateIn($app);
  document.getElementById('sharebtn').onclick = () => shareCard(ipo);
  if (keepScroll) scrollTo({ top: y }); else scrollTo(0, 0);
}
const rerenderDetail = (slug) => detailView(slug, gen, true).catch(() => {});

// ======================================================================
// News
// ======================================================================
const NEWS_TYPES = [['all', 'All'], ['gmp', 'GMP moves'], ['subscription', 'Subscription'], ['new_ipo', 'New IPOs'], ['status', 'Open / close'], ['filing', 'SEBI filings'], ['document', 'DRHP analysis']];
function newsList() {
  const list = S.news.filter((n) => S.newsType === 'all' || n.type === S.newsType || (S.newsType === 'new_ipo' && ['price_band', 'dates'].includes(n.type)));
  let out = '', day = '';
  for (const n of list) {
    const d = new Date(n.t).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
    if (d !== day) { out += `<div class="daysep">${esc(d)}</div>`; day = d; }
    out += newsItem(n);
  }
  return out || '<div class="empty">No events of this kind yet.</div>';
}
async function newsView(my) {
  const { news } = await api('/api/news?limit=400');
  if (my !== gen) return;
  S.news = news; S.unread = 0; setBadge();
  $app.innerHTML = `<h1>IPO <em>news</em></h1>
    <p class="muted">Generated automatically from what the tracker sees: new IPOs, price bands, open/close, GMP moves, subscription updates, new SEBI filings and DRHP analysis. New items appear here instantly.</p>
    <div class="chips section" id="ntypes">${NEWS_TYPES.map(([k, l]) => `<button class="chip ${S.newsType === k ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}</div>
    <div class="card section"><div class="feed" id="newsfeed">${newsList()}</div></div>`;
  document.querySelectorAll('#ntypes button').forEach((b) => (b.onclick = () => { S.newsType = b.dataset.t; document.querySelectorAll('#ntypes button').forEach((x) => x.classList.toggle('on', x === b)); document.getElementById('newsfeed').innerHTML = newsList(); wireNews($app); }));
  wireNews($app);
}

// ======================================================================
// Pipeline
// ======================================================================
async function pipelineView(my) {
  const { filings } = await api('/api/pipeline');
  if (my !== gen) return;
  let q = '';
  const rows = () => filings.filter((f) => !q || f.company.toLowerCase().includes(q)).map((f) => {
    const g = f.growth, h = f.document?.shareholders?.holders || [];
    return `<tr>
      <td class="small num nw">${esc(d8(f.date))}</td><td><b>${esc(f.company)}</b></td>
      <td class="small"><a href="${esc(f.page)}" target="_blank" rel="noopener">${esc(f.docType || 'filing')}</a>${f.document?.error ? ' <span class="down">· unreadable</span>' : f.document?.doubts?.length ? ` <span class="checkflag" title="${esc(f.document.doubts.map((x) => x.note).join('; '))}">check ✎</span>` : f.document ? ' <span class="up">· analysed</span>' : /addendum|corrigendum/i.test(f.docType) ? '' : ' <span class="faint">· queued</span>'}</td>
      <td class="r num">${g ? cr(g.latestRevenue) : '–'}</td><td class="r num ${tone(g?.revenueCagr)}">${pct(g?.revenueCagr)}</td><td class="r num ${tone(g?.patCagr)}">${pct(g?.patCagr)}</td><td class="r num">${pct(g?.patMargin, false)}</td>
      <td class="small">${h.slice(0, 3).map((s) => `${esc(s.name)} <span class="faint">${fmt(s.pct, 1)}%</span>`).join('<br>') || '<span class="faint">–</span>'}</td></tr>`;
  }).join('');
  $app.innerHTML = `<h1>DRHP <em>pipeline</em></h1>
    <p class="muted">Offer documents filed with SEBI by companies heading to the mainboard. Checked every 30 minutes; each new DRHP is downloaded and analysed automatically, and announced in the news feed.</p>
    <div class="controls section"><div class="search"><input id="pq" type="search" placeholder="Search company…" aria-label="Search filings"></div></div>
    <div class="card tablewrap">${filings.length ? `<table><thead><tr><th>Filed</th><th>Company</th><th>Document</th><th class="r">Latest revenue</th><th class="r">Rev. CAGR</th><th class="r">PAT CAGR</th><th class="r">PAT margin</th><th>Largest shareholders</th></tr></thead><tbody id="prow">${rows()}</tbody></table>` : '<div class="empty">No filings loaded yet.</div>'}</div>`;
  const pq = document.getElementById('pq');
  if (pq && S.pq) { pq.value = S.pq; q = S.pq.toLowerCase(); document.getElementById('prow').innerHTML = rows(); S.pq = ''; }
  if (pq) pq.oninput = debounce(() => { q = pq.value.toLowerCase(); document.getElementById('prow').innerHTML = rows(); }, 120);
}

function methodView() {
  $app.innerHTML = `<h1>How it <em>works</em></h1><div class="grid g2 section">
    <div class="card small"><h2>Always up to date</h2><ol style="padding-left:18px;line-height:1.7">
      <li><b>Every 5 minutes during bidding hours</b> (Mon–Sat 9am–8pm IST, every 30 min otherwise) the server checks every live, upcoming and recently closed IPO and keeps mainboard issues only.</li>
      <li>Each refresh is compared with what was stored. New IPOs, price bands, dates, opening/closing, GMP moves and subscription updates become <b>news events</b>.</li>
      <li><b>Every 30 minutes</b> SEBI's public-issue filings are checked. A new DRHP or RHP becomes a news event and is <b>downloaded and analysed straight away</b>.</li>
      <li>Your browser holds a live connection to the server, so events show up instantly as toasts, in the ticker and in the feed. The page you're on updates in place.</li></ol></div>
    <div class="card small"><h2>Reading the DRHP</h2><p>The PDF is converted to text with column positions kept. The parser then finds:</p><ul style="padding-left:18px;line-height:1.7">
      <li>the ≥1% shareholders table</li><li>promoters and objects of the issue</li><li>the restated financial summary: revenue, PAT, net worth, borrowings, assets, converted to ₹ crore</li></ul>
      <p>Candidate tables are scored, and checked against published figures when available. Optionally set <code>DRHP_AI=1</code> with Anthropic credentials to let Claude extract tables the parser misses.</p>
      <h2 class="section">Score</h2><p>GMP 25 · subscription (QIB-weighted) 25 · revenue and profit growth 20 · margin, ROE and leverage 15 · P/E 10 · fresh issue vs OFS 5. A transparent summary of public data, not advice.</p></div></div>`;
}

// ======================================================================
// Compare (up to 3 IPOs side by side; best value per row highlighted)
// ======================================================================
function renderTray() {
  const el = document.getElementById('tray');
  if (!S.cmp.length || (location.hash || '').startsWith('#/compare')) { el.innerHTML = ''; return; }
  const items = S.cmp.map((slug) => S.ipos.find((i) => i.slug === slug) || { slug, name: slug });
  el.innerHTML = `<div class="tray"><b class="small">Compare</b>${items.map((i) => `<span class="slot">${logo(i)}${esc(i.name)}<button data-cmp="${esc(i.slug)}" aria-label="Remove">✕</button></span>`).join('')}
    <button class="btn primary" id="gocmp" ${items.length < 2 ? 'disabled title="Pick at least two"' : ''}>Compare ${items.length} →</button></div>`;
  document.getElementById('gocmp').onclick = () => (location.hash = '#/compare');
}
async function compareView(my) {
  const list = await Promise.all(S.cmp.map((s) => api('/api/ipos/' + encodeURIComponent(s)).catch(() => null)));
  if (my !== gen) return;
  const ipos = list.filter(Boolean);
  if (ipos.length < 2) {
    $app.innerHTML = `<h1>Compare <span class="grad">IPOs</span></h1><div class="card section empty">Pick two or three IPOs with <b>+ Compare</b> on the dashboard cards to see them side by side.<div class="section"><a class="btn primary" href="#/">Go to dashboard</a></div></div>`;
    return;
  }
  const g = (i) => i.analysis.growth || {};
  const rows = [
    ['Status', (i) => i.phase, null],
    ['Price band', (i) => `${inr(i.priceMin)}–${inr(i.priceMax)}`, null],
    ['Issue size', (i) => i.issueSizeCr, 'max', cr],
    ['GMP', (i) => i.gmp, 'max', (v) => inr(v, 1)],
    ['GMP %', (i) => i.gmpPercent, 'max', pct],
    ['Subscribed (total)', (i) => i.subscription?.total, 'max', xx],
    ['QIB subscription', (i) => i.subscription?.qib, 'max', xx],
    ['Retail subscription', (i) => i.subscription?.retail, 'max', xx],
    ['Gain per lot (GMP)', (i) => i.analysis.gainPerLot, 'max', inr],
    ['Min. investment', (i) => i.analysis.minInvestment, 'min', inr],
    ['Revenue CAGR', (i) => g(i).revenueCagr, 'max', pct],
    ['Profit CAGR', (i) => g(i).patCagr, 'max', pct],
    ['PAT margin', (i) => g(i).patMargin, 'max', (v) => pct(v, false)],
    ['ROE', (i) => g(i).roe, 'max', (v) => pct(v, false)],
    ['Debt / equity', (i) => g(i).debtToEquity, 'min', (v) => fmt(v)],
    ['P/E at upper band', (i) => i.analysis.pe, 'min', (v) => (ok(v) ? fmt(v, 1) + 'x' : '–')],
    ['Fresh issue share', (i) => (i.issueSizeCr && ok(i.freshIssueCr) ? (i.freshIssueCr / i.issueSizeCr) * 100 : null), 'max', (v) => pct(v, false)],
    ['Largest shareholder', (i) => { const h = i.document?.shareholders?.holders?.[0]; return h ? `${h.name} (${fmt(h.pct, 1)}%)` : '–'; }, null],
    ['IPO Desk score', (i) => i.analysis.score, 'max', (v) => (ok(v) ? String(v) : '–')],
  ];
  const cell = ([, get, best, f = (v) => esc(v ?? '–')], i, all) => {
    const v = get(i), vals = all.map(get).filter(ok);
    const isBest = best && ok(v) && vals.length > 1 && v === (best === 'max' ? Math.max(...vals) : Math.min(...vals));
    return `<td class="num ${isBest ? 'best' : ''}">${best ? f(v) : esc(v ?? '–')}${isBest ? ' ✓' : ''}</td>`;
  };
  $app.innerHTML = `<h1>Compare <span class="grad">IPOs</span></h1><p class="muted">Best value in each row is highlighted. Change the selection with + Compare on any card.</p>
    <div class="card section tablewrap"><table class="cmpgrid"><thead><tr><th></th>${ipos.map((i) => `<th class="cmphead">${logo(i)}<a href="#/ipo/${esc(i.slug)}">${esc(i.name)}</a><div class="section" style="margin-top:8px">${ring(i.analysis.score, i.analysis.signal)}</div><div style="margin-top:8px">${cmpBtn(i.slug)}</div></th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${esc(r[0])}</td>${ipos.map((i) => cell(r, i, ipos)).join('')}</tr>`).join('')}</tbody></table></div>
    <div class="grid g2 section">
      <div class="card"><h2>GMP %</h2>${hbars(ipos.map((i) => ({ label: i.name, v: i.gmpPercent })), { unit: pct })}</div>
      <div class="card"><h2>Total subscription</h2>${hbars(ipos.map((i) => ({ label: i.name, v: i.subscription?.total })), { unit: xx })}</div>
    </div>`;
  wireTips($app); animateIn($app);
}

// ======================================================================
// Keyboard shortcuts
// ======================================================================
// ======================================================================
// Global search (header): IPOs, sectors, SEBI filings and pages, with instant results
// ======================================================================
const PAGES = [['Dashboard', '#/', '⌂'], ['News', '#/news', '✦'], ['DRHP pipeline', '#/pipeline', '⎙'], ['Compare', '#/compare', '⇄'], ['How it works', '#/method', '?']];
const gq = document.getElementById('gq'), gres = document.getElementById('gres'), gclr = document.getElementById('gclr');
let gSel = 0, gOpts = [], gFilings = null;
const norm = (x) => String(x || '').toLowerCase().replace(/\b(limited|ltd|private|pvt|ipo|india)\b/g, ' ').replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();
function matchScore(text, q) {
  const t = norm(text); if (!q) return 0;
  if (t.startsWith(q)) return 3;
  if (t.split(' ').some((w) => w.startsWith(q))) return 2;
  if (t.includes(q)) return 1;
  // every query word matches the start of some word ("car ind" → Carlsberg India)
  const qs = q.split(' '), ws = t.split(' ');
  return qs.every((x) => ws.some((w) => w.startsWith(x))) ? 1.5 : 0;
}
function hl(text, raw) {
  const q = raw.trim(); if (!q) return esc(text);
  const parts = q.split(/\s+/).filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return esc(text).replace(new RegExp(`(${parts.map((p) => esc(p)).join('|')})`, 'ig'), '<mark>$1</mark>');
}
const recent = () => JSON.parse(localStorage.getItem('recent') || '[]');
function remember(slug) { localStorage.setItem('recent', JSON.stringify([slug, ...recent().filter((x) => x !== slug)].slice(0, 5))); }
async function ensureSearchData() {
  if (!S.ipos.length) { try { S.ipos = (await api('/api/ipos')).ipos; } catch {} }
  if (!gFilings) { gFilings = []; try { gFilings = (await api('/api/pipeline')).filings; } catch {} }
}
function ipoOpt(i, raw) {
  return { go: () => { remember(i.slug); location.hash = '#/ipo/' + i.slug; },
    html: `${logo(i)}<div class="gt"><b>${hl(i.name, raw)}</b><span>${hl(i.sector || 'Mainboard', raw)} · ${esc(i.phase)}</span></div><span class="gk ${i.gmpPercent ? tone(i.gmpPercent) : ''}">${ok(i.gmpPercent) ? 'GMP ' + pct(i.gmpPercent) : ''}</span>` };
}
function drawSearch() {
  const raw = gq.value, q = norm(raw);
  gclr.hidden = !raw;
  const groups = [];
  if (!q) {
    const rec = recent().map((s) => S.ipos.find((i) => i.slug === s)).filter(Boolean);
    if (rec.length) groups.push(['Recent', rec.map((i) => ipoOpt(i, ''))]);
    const open = S.ipos.filter((i) => i.phase === 'open' && !rec.includes(i)).sort((a, b) => (b.gmpPercent ?? -1e9) - (a.gmpPercent ?? -1e9)).slice(0, 5);
    if (open.length) groups.push(['Open now', open.map((i) => ipoOpt(i, ''))]);
  } else {
    const ipos = S.ipos.map((i) => [i, Math.max(matchScore(i.name, q) * 2, matchScore(i.sector, q))]).filter(([, sc]) => sc > 0)
      .sort((a, b) => b[1] - a[1] || (a[0].phase === 'listed') - (b[0].phase === 'listed')).slice(0, 6).map(([i]) => ipoOpt(i, raw));
    if (ipos.length) groups.push(['IPOs', ipos]);
    const secs = [...new Set(S.ipos.map((i) => i.sector).filter(Boolean))].filter((x) => matchScore(x, q) > 0).slice(0, 3)
      .map((sec) => ({ go: () => { S.sector = sec; S.filter = 'all'; location.hash = '#/'; route(); }, html: `<span class="gico">◎</span><div class="gt"><b>${hl(sec, raw)}</b><span>${S.ipos.filter((i) => i.sector === sec).length} IPO(s) · show on dashboard</span></div>` }));
    if (secs.length) groups.push(['Sectors', secs]);
    const fil = (gFilings || []).filter((f) => matchScore(f.company, q) > 0 && !S.ipos.some((i) => norm(i.name) === norm(f.company))).slice(0, 4)
      .map((f) => ({ go: () => { S.pq = f.company; location.hash = '#/pipeline'; }, html: `<span class="gico">⎙</span><div class="gt"><b>${hl(f.company, raw)}</b><span>${esc(f.docType || 'filing')} · filed ${esc(d8(f.date))}</span></div><span class="gk">${f.growth?.revenueCagr != null ? 'rev ' + pct(f.growth.revenueCagr) : ''}</span>` }));
    if (fil.length) groups.push(['SEBI filings', fil]);
    const pg = PAGES.filter(([l]) => matchScore(l, q) > 0).map(([l, h, ic]) => ({ go: () => (location.hash = h), html: `<span class="gico">${ic}</span><div class="gt"><b>${hl(l, raw)}</b><span>page</span></div>` }));
    if (pg.length) groups.push(['Pages', pg]);
  }
  gOpts = groups.flatMap(([, o]) => o);
  gSel = Math.min(gSel, Math.max(0, gOpts.length - 1));
  let k = 0;
  gres.innerHTML = groups.length ? groups.map(([g, opts]) => `<div class="ggrp">${g}</div>` + opts.map((o) => `<div class="gopt ${k === gSel ? 'sel' : ''}" role="option" aria-selected="${k === gSel}" data-k="${k++}">${o.html}</div>`).join('')).join('')
    : `<div class="gempty">No match for “${esc(raw)}”.<br><span class="faint">Try a company name, a sector like “pharma”, or a word like “news”.</span></div>`;
  gres.querySelectorAll('.gopt').forEach((o) => { o.onmousedown = (e) => { e.preventDefault(); pick(+o.dataset.k); }; o.onmousemove = () => { if (gSel !== +o.dataset.k) { gSel = +o.dataset.k; markSel(); } }; });
  openSearch(true);
}
function markSel() { gres.querySelectorAll('.gopt').forEach((o) => { const on = +o.dataset.k === gSel; o.classList.toggle('sel', on); o.setAttribute('aria-selected', on); if (on) o.scrollIntoView({ block: 'nearest' }); }); }
function openSearch(on) { gres.hidden = !on; gq.setAttribute('aria-expanded', on); document.getElementById('gsearch').classList.toggle('open', on); }
function pick(k) { const o = gOpts[k]; if (!o) return; o.go(); gq.value = ''; gclr.hidden = true; openSearch(false); gq.blur(); }
gq.addEventListener('focus', async () => { await ensureSearchData(); drawSearch(); });
gq.addEventListener('input', () => { gSel = 0; drawSearch(); });
gq.addEventListener('blur', () => setTimeout(() => openSearch(false), 120));
gq.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); gSel = Math.min(gOpts.length - 1, gSel + 1); markSel(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); gSel = Math.max(0, gSel - 1); markSel(); }
  else if (e.key === 'Enter') { e.preventDefault(); pick(gSel); }
  else if (e.key === 'Escape') { if (gq.value) { gq.value = ''; drawSearch(); } else { openSearch(false); gq.blur(); } }
});
gclr.addEventListener('mousedown', (e) => { e.preventDefault(); gq.value = ''; gSel = 0; drawSearch(); gq.focus(); });
function closeOverlay() { document.getElementById('overlay').innerHTML = ''; }
const openPalette = () => gq.focus();
function openShortcuts() {
  const keys = [['/', 'Search everything'], ['g then d', 'Dashboard'], ['g then n', 'News'], ['g then p', 'DRHP pipeline'], ['g then c', 'Compare'], ['t', 'Toggle light / dark'], ['?', 'This help'], ['Esc', 'Close']];
  document.getElementById('overlay').innerHTML = `<div class="overlay" id="ovbg"><div class="shortcuts" role="dialog" aria-label="Keyboard shortcuts"><h2>Keyboard shortcuts</h2>${keys.map(([k, l]) => `<div class="row"><span>${l}</span><span>${k.split(' ').map((x) => (['then', '+', '/'].includes(x) && k !== '/' ? `<span class="faint small"> ${x} </span>` : `<kbd>${esc(x)}</kbd>`)).join('')}</span></div>`).join('')}</div></div>`;
  document.getElementById('ovbg').onclick = (e) => { if (e.target.id === 'ovbg') closeOverlay(); };
}
let gPending = 0;
addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
  if (e.key === 'Escape') { closeOverlay(); if (typing) document.activeElement.blur(); return; }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); gq.focus(); return; }
  if (e.key === '?') { openShortcuts(); return; }
  if (e.key === 't') { document.getElementById('theme').click(); return; }
  if (e.key === 'g') { gPending = Date.now(); return; }
  if (Date.now() - gPending < 1200) {
    const to = { d: '#/', n: '#/news', p: '#/pipeline', c: '#/compare' }[e.key];
    if (to) { location.hash = to; gPending = 0; }
  }
});

// sliding indicator behind the active nav item + scroll progress
function movePill() {
  const on = document.querySelector('.top nav a.on'), pill = document.getElementById('pillbg');
  if (!on || !pill) return;
  pill.style.left = on.offsetLeft + 'px'; pill.style.width = on.offsetWidth + 'px';
}
addEventListener('scroll', () => {
  const h = document.documentElement, max = h.scrollHeight - h.clientHeight;
  document.getElementById('progress').style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + '%';
}, { passive: true });

// ---------- router ----------
async function route() {
  hideTip();
  const my = ++gen;
  const h = location.hash || '#/';
  const nav = h.startsWith('#/pipeline') ? 'pipeline' : h.startsWith('#/method') ? 'method' : h.startsWith('#/news') ? 'news' : h.startsWith('#/compare') ? 'compare' : 'list';
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === nav));
  document.body.dataset.page = h.startsWith('#/ipo/') ? 'ipo' : nav;
  movePill(); closeOverlay(); renderTray();
  try {
    if (h.startsWith('#/ipo/')) await detailView(decodeURIComponent(h.slice(6)), my);
    else if (nav === 'pipeline') await pipelineView(my);
    else if (nav === 'news') await newsView(my);
    else if (nav === 'compare') { await compareView(my); scrollTo(0, 0); }
    else if (nav === 'method') { methodView(); scrollTo(0, 0); }
    else { await dashboardView(my); scrollTo(0, 0); }
  } catch (e) { if (my === gen) $app.innerHTML = `<div class="card empty">Could not load data (${esc(e.message)}). Is the server running?</div>`; }
}
addEventListener('hashchange', route);

// ---------- live stream ----------
const pendingSlugs = new Set();
let pipelineDirty = false;
const applyUpdates = debounce(() => {
  const h = location.hash || '#/';
  const slugs = [...pendingSlugs]; pendingSlugs.clear();
  if (h.startsWith('#/ipo/')) { const s = decodeURIComponent(h.slice(6)); if (slugs.includes(s)) rerenderDetail(s); }
  else if (h.startsWith('#/pipeline')) { if (pipelineDirty) route(); }
  else if (!h.startsWith('#/news') && !h.startsWith('#/method')) refreshDashboard(slugs).catch(() => {});
  pipelineDirty = false;
}, 1200);

// One handler for every news item, whether it was pushed (local server) or found by polling (hosted).
function onNews(n, quiet = false) {
  const i = S.news.findIndex((x) => x.id === n.id);
  if (i >= 0) S.news.splice(i, 1);
  S.news.unshift(n);
  if (n.slug) pendingSlugs.add(n.slug);
  if (n.type === 'filing' || n.type === 'document') pipelineDirty = true;
  if (quiet) return;
  renderTicker(); toast(n);
  const h = location.hash || '#/';
  if (h.startsWith('#/news')) { const f = document.getElementById('newsfeed'); if (f) { f.innerHTML = newsList(); f.querySelector('.news')?.classList.add('fresh'); wireNews(f); } }
  else { S.unread++; setBadge(); }
  const side = document.getElementById('sidefeed');
  if (side) { side.querySelector(`[data-id="${CSS.escape(n.id)}"]`)?.remove(); side.insertAdjacentHTML('afterbegin', newsItem(n, true)); wireNews(side); }
}

// Live updates: a push stream when the full server is running (npm start); on static hosting
// (Vercel) there is no stream, so the page polls for fresh data every minute instead.
function connect() {
  let opened = false;
  const es = new EventSource('/api/stream');
  es.onopen = () => { opened = true; S.live = true; S.mode = 'push'; renderSync(); };
  es.onerror = () => { if (!opened) { es.close(); startPolling(); } else { S.live = false; renderSync(); } };
  es.addEventListener('status', (e) => { S.status = JSON.parse(e.data); renderSync(); });
  es.addEventListener('update', (e) => { const u = JSON.parse(e.data); if (u.slug) pendingSlugs.add(u.slug); if (u.pipeline) pipelineDirty = true; applyUpdates(); });
  es.addEventListener('news', (e) => onNews(JSON.parse(e.data)));
}
let polling = null;
function startPolling() {
  if (polling) return;
  S.mode = 'poll'; S.live = true; renderSync();
  const tick = async () => {
    try {
      const [{ news }, status] = await Promise.all([api('/api/news?limit=80'), api('/api/status')]);
      S.live = true; S.status = status;
      const seen = new Set(S.news.map((n) => n.id));
      const fresh = news.filter((n) => !seen.has(n.id)).reverse();
      for (const n of fresh) onNews(n, fresh.length > 6); // a big batch (e.g. after sleep) updates quietly
      if (fresh.length > 6) renderTicker();
      softRefresh();
    } catch { S.live = false; }
    renderSync();
  };
  polling = setInterval(tick, 60_000);
}
// Re-render whatever is on screen with fresh data, keeping scroll position and inputs.
function softRefresh() {
  const h = location.hash || '#/';
  if (h.startsWith('#/ipo/')) rerenderDetail(decodeURIComponent(h.slice(6)));
  else if (h.startsWith('#/pipeline')) { if (pipelineDirty) { pipelineDirty = false; route(); } }
  else if (h.startsWith('#/news') || h.startsWith('#/method') || h.startsWith('#/compare')) return;
  else { const slugs = [...pendingSlugs]; pendingSlugs.clear(); refreshDashboard(slugs).catch(() => {}); }
}

// ---------- sticky offsets follow the real header height (it wraps on narrow screens) ----------
const setHdr = () => document.documentElement.style.setProperty('--hdr', document.querySelector('.top').offsetHeight + 'px');
new ResizeObserver(() => { setHdr(); movePill(); }).observe(document.querySelector('.top')); setHdr();

// ---------- boot ----------
(async () => {
  try { const { news } = await api('/api/news?limit=60'); S.news = news; renderTicker(); } catch { renderTicker(); }
  try { S.status = await api('/api/status'); } catch {}
  renderSync(); connect(); route();
  // Even with the push stream, quietly re-render every 3 minutes so prices, countdowns and "x ago" stay fresh.
  setInterval(() => { renderSync(); if (S.mode === 'push' && document.visibilityState === 'visible') softRefresh(); }, 180_000);
  setInterval(renderSync, 60_000);
})();

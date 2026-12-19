// Polite HTTP client: browser-like UA, per-host minimum spacing (honours robots crawl-delay), retries.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const HOST_DELAY_MS = { 'ipogyani.com': 10_000, 'www.sebi.gov.in': 2_000 };
const lastHit = new Map();
const queues = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function schedule(host, fn) {
  const prev = queues.get(host) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const gap = HOST_DELAY_MS[host] ?? 1000;
    const wait = (lastHit.get(host) || 0) + gap - Date.now();
    if (wait > 0) await sleep(wait);
    try { return await fn(); } finally { lastHit.set(host, Date.now()); }
  });
  queues.set(host, next);
  return next;
}

export async function get(url, { as = 'text', timeoutMs = 60_000, retries = 2 } = {}) {
  const host = new URL(url).host;
  return schedule(host, async () => {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': UA, Accept: as === 'buffer' ? 'application/pdf,*/*' : 'text/html,application/json,*/*', 'Accept-Language': 'en-IN,en;q=0.9' },
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        return as === 'buffer' ? Buffer.from(await res.arrayBuffer()) : await res.text();
      } catch (e) {
        lastErr = e;
        if (attempt < retries) await sleep(3000 * (attempt + 1));
      }
    }
    throw lastErr;
  });
}

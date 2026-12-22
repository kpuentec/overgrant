/**
 * M5 phase 1: PyPI download counts for the credential-free PyPI-packaged
 * servers of the latest registry snapshot, from pypistats.org, a
 * third-party service over PyPI's own BigQuery download dataset (PyPI
 * publishes no download API itself). METHODOLOGY.md sections 3 and 5.
 *
 * One request per package, `/overall?mirrors=false`, which returns the
 * daily series; summed into the same two 30-day windows as npm. At most one
 * request per 1.2 seconds, under the site's IP limit of 60 a minute, and
 * slower whenever its rate-limit headers say the budget is low. The site
 * asks that results be cached: they are written once and committed.
 * Writes bench/data/pypi-downloads-<snapshot date>.jsonl.gz.
 */
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { REQUEST_TIMEOUT_MS, USER_AGENT } from './crawl.js';
import { responseState, type Row } from './rows.js';
import { credentialFree, DATA, launchPackage, locallyLaunchable, readSnapshot } from './classify.js';

const API = 'https://pypistats.org/api/packages';
const GAP_MS = 1200;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** PEP 503 normalisation, which is how PyPI and pypistats name a project. */
export const normalise = (n: string) => n.toLowerCase().replace(/[-_.]+/g, '-');


async function fetchOne(name: string, state: { last: number }): Promise<{ status: number; body: any }> {
  for (let attempt = 0; ; attempt++) {
    const wait = state.last + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    state.last = Date.now();
    try {
      const r = await fetch(`${API}/${encodeURIComponent(name)}/overall?mirrors=false`, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const remaining = Number(r.headers.get('x-ratelimit-remaining'));
      const reset = Number(r.headers.get('x-ratelimit-reset'));
      if (r.status === 429) {
        const after = Number(r.headers.get('retry-after')) || 60;
        await sleep(after * 1000 + 1000);
        throw new Error('HTTP 429');
      }
      // Leave headroom: when the budget is nearly spent, wait for the window to reset.
      if (Number.isFinite(remaining) && remaining <= 5 && Number.isFinite(reset)) await sleep(Math.max(0, reset * 1000 - Date.now()) + 1000);
      if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
      return { status: r.status, body: r.status === 200 ? await r.json() : null };
    } catch (e) {
      if (attempt >= 3) throw e;
      await sleep(5000 * 2 ** attempt);
    }
  }
}

async function main() {
  const snap = readSnapshot(process.argv[2]);
  const date = String(snap.header.finished).slice(0, 10);
  const end = addDays(date, -2);
  const start = addDays(end, -59);
  const mid = addDays(start, 29);
  const pkgs = [...new Set(snap.servers.filter(locallyLaunchable).map(launchPackage).filter((p) => p && p.registryType === 'pypi' && p.identifier && credentialFree(p)).map((p) => normalise(p!.identifier!)))].sort();
  console.error(`${pkgs.length} PyPI packages; window ${start}..${end}; about ${Math.round((pkgs.length * GAP_MS) / 60000)} minutes`);
  const state = { last: 0 };
  const rows: Row[] = [];
  const retrieved = new Date().toISOString();
  for (const [i, p] of pkgs.entries()) {
    try {
      const { status, body } = await fetchOne(p, state);
      const st = responseState(status, Array.isArray(body?.data));
      if (st === 'failed') rows.push({ package: p, found: false, early: null, late: null, days: 0, error: `HTTP ${status}` });
      else if (st === 'absent') rows.push({ package: p, found: false, early: null, late: null, days: 0 });
      else {
        const series = (body.data as { category: string; date: string; downloads: number }[]).filter((x) => x.category === 'without_mirrors');
        const sum = (a: string, b: string) => series.filter((x) => x.date >= a && x.date <= b).reduce((m, x) => m + x.downloads, 0);
        rows.push({ package: p, found: true, early: sum(start, mid), late: sum(addDays(mid, 1), end), days: series.filter((x) => x.date >= start && x.date <= end).length });
      }
    } catch (e) {
      rows.push({ package: p, found: false, early: null, late: null, days: 0, error: (e as Error).message });
    }
    if ((i + 1) % 250 === 0) console.error(`${i + 1} of ${pkgs.length}`);
  }
  const header = { kind: 'overgrant-pypi-downloads/0', source: 'pypistats.org, a third-party service over PyPI\'s BigQuery download dataset; PyPI publishes no download API', endpoint: `${API}/<package>/overall?mirrors=false`, snapshot: snap.file.split('/').pop(), windows: { early: [start, mid], late: [addDays(mid, 1), end] }, packages: pkgs.length, userAgent: USER_AGENT, retrieved, finished: new Date().toISOString() };
  const file = `${DATA}pypi-downloads-${date}.jsonl.gz`;
  writeFileSync(file, gzipSync([JSON.stringify(header), ...rows.map((r) => JSON.stringify(r))].join('\n') + '\n'));
  console.log(JSON.stringify({ ...header, file, found: rows.filter((r) => r.found).length, errors: rows.filter((r) => r.error).length }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();

/**
 * M5 phase 1: npm's public download counts for the credential-free
 * npm-packaged servers of the latest registry snapshot (METHODOLOGY.md
 * sections 3 and 5). Daily counts over the 60 days ending two days before
 * the snapshot date, summed into two consecutive 30-day windows. Unscoped
 * packages are asked 128 at a time; scoped packages one at a time, as the
 * API requires. npm publishes no rate limit, so at most one request a
 * second, and a 429 is waited out (crawl.ts) rather than skipped. Rows are
 * checkpointed to a .partial file as they arrive, so a stopped run
 * resumes without asking for them again.
 * Writes bench/data/npm-downloads-<snapshot date>.jsonl.gz.
 */
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { get, USER_AGENT } from './crawl.js';
import { responseState, type Row } from './rows.js';
import { credentialFree, DATA, locallyLaunchable, npmPackage, readSnapshot } from './classify.js';

const API = 'https://api.npmjs.org/downloads/range';
/**
 * A steady pace below npm's apparent ceiling, not a sprint into 429s
 * (METHODOLOGY.md section 5). Overridable for tuning from observation.
 */
const GAP_MS = Number(process.env.OVERGRANT_BENCH_NPM_GAP_MS) || 4000;
const day = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return day(d);
};


function sum(downloads: { day: string; downloads: number }[], from: string, to: string) {
  return downloads.filter((x) => x.day >= from && x.day <= to).reduce((m, x) => m + x.downloads, 0);
}

async function main() {
  const snap = readSnapshot(process.argv[2]);
  const date = String(snap.header.finished).slice(0, 10);
  const end = addDays(date, -2);
  const start = addDays(end, -59);
  const mid = addDays(start, 29);
  const pkgs = [...new Set(snap.servers.filter(locallyLaunchable).map(npmPackage).filter((p) => p && credentialFree(p)).map((p) => p!.identifier!))].sort();
  const state = { last: 0 };
  const partial = `${DATA}npm-downloads-${date}.partial.jsonl`;
  // Resume: rows already fetched without error are kept; errored ones are asked again.
  const rows: Row[] = existsSync(partial) ? readFileSync(partial, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r: Row) => !r.error) : [];
  const done = new Set(rows.map((r) => r.package));
  if (existsSync(partial)) writeFileSync(partial, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  const push = (r: Row) => {
    rows.push(r);
    appendFileSync(partial, JSON.stringify(r) + '\n');
  };
  const record = (name: string, body: any) => {
    if (!body || !Array.isArray(body.downloads)) return push({ package: name, found: false, early: null, late: null, days: 0 });
    push({ package: name, found: true, early: sum(body.downloads, start, mid), late: sum(body.downloads, addDays(mid, 1), end), days: body.downloads.length });
  };
  const unscoped = pkgs.filter((p) => !p.startsWith('@') && !done.has(p));
  const scoped = pkgs.filter((p) => p.startsWith('@') && !done.has(p));
  console.error(`${pkgs.length} packages, ${done.size} already fetched: ${unscoped.length} unscoped and ${scoped.length} scoped to ask; window ${start}..${end}; about ${Math.round((Math.ceil(unscoped.length / 128) + scoped.length) * GAP_MS / 60000)} minutes`);
  for (let i = 0; i < unscoped.length; i += 128) {
    const batch = unscoped.slice(i, i + 128);
    try {
      const { status, body } = await get(`${API}/${start}:${end}/${batch.map(encodeURIComponent).join(',')}`, GAP_MS, state);
      const of = (p: string) => (status !== 200 ? null : batch.length === 1 ? body : (body as Record<string, any>)[p]);
      for (const p of batch) {
        const st = responseState(status, Array.isArray(of(p)?.downloads));
        if (st === 'failed') push({ package: p, found: false, early: null, late: null, days: 0, error: `HTTP ${status}` });
        else record(p, st === 'counted' ? of(p) : null);
      }
    } catch (e) {
      for (const p of batch) push({ package: p, found: false, early: null, late: null, days: 0, error: (e as Error).message });
    }
  }
  console.error(`unscoped done`);
  let n = 0;
  for (const p of scoped) {
    try {
      const { status, body } = await get(`${API}/${start}:${end}/${p.replace('/', '%2F')}`, GAP_MS, state);
      const st = responseState(status, Array.isArray((body as any)?.downloads));
      if (st === 'failed') push({ package: p, found: false, early: null, late: null, days: 0, error: `HTTP ${status}` });
      else record(p, st === 'counted' ? body : null);
    } catch (e) {
      push({ package: p, found: false, early: null, late: null, days: 0, error: (e as Error).message });
    }
    if (++n % 100 === 0) console.error(`${new Date().toISOString()} scoped ${n} of ${scoped.length}`);
  }
  const header = { kind: 'overgrant-npm-downloads/0', snapshot: snap.file.split('/').pop(), api: API, windows: { early: [start, mid], late: [addDays(mid, 1), end] }, packages: pkgs.length, userAgent: USER_AGENT, finished: new Date().toISOString() };
  const file = `${DATA}npm-downloads-${date}.jsonl.gz`;
  writeFileSync(file, gzipSync([JSON.stringify(header), ...rows.sort((a, b) => (a.package < b.package ? -1 : 1)).map((r) => JSON.stringify(r))].join('\n') + '\n'));
  rmSync(partial);
  console.log(JSON.stringify({ ...header, file, found: rows.filter((r) => r.found).length, errors: rows.filter((r) => r.error).length }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();

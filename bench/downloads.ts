/**
 * M5 phase 1: npm's public download counts for the credential-free
 * npm-packaged servers of the latest registry snapshot (METHODOLOGY.md
 * sections 3 and 5). Daily counts over the 60 days ending two days before
 * the snapshot date, summed into two consecutive 30-day windows. Unscoped
 * packages are asked 128 at a time; scoped packages one at a time, as the
 * API requires. At most two requests per second.
 * Writes bench/data/npm-downloads-<snapshot date>.jsonl.gz.
 */
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { get } from './crawl.js';
import { credentialFree, DATA, locallyLaunchable, npmPackage, readSnapshot } from './classify.js';

const API = 'https://api.npmjs.org/downloads/range';
const day = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return day(d);
};

type Row = { package: string; found: boolean; early: number | null; late: number | null; days: number; error?: string };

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
  const rows: Row[] = [];
  const record = (name: string, body: any) => {
    if (!body || !Array.isArray(body.downloads)) return rows.push({ package: name, found: false, early: null, late: null, days: 0 });
    rows.push({ package: name, found: true, early: sum(body.downloads, start, mid), late: sum(body.downloads, addDays(mid, 1), end), days: body.downloads.length });
  };
  const unscoped = pkgs.filter((p) => !p.startsWith('@'));
  const scoped = pkgs.filter((p) => p.startsWith('@'));
  console.error(`${pkgs.length} packages: ${unscoped.length} unscoped, ${scoped.length} scoped; window ${start}..${end}`);
  for (let i = 0; i < unscoped.length; i += 128) {
    const batch = unscoped.slice(i, i + 128);
    try {
      const { status, body } = await get(`${API}/${start}:${end}/${batch.map(encodeURIComponent).join(',')}`, 500, state);
      if (status === 200 && batch.length === 1) record(batch[0]!, body);
      else for (const p of batch) record(p, status === 200 ? (body as Record<string, unknown>)[p] : null);
    } catch (e) {
      for (const p of batch) rows.push({ package: p, found: false, early: null, late: null, days: 0, error: (e as Error).message });
    }
  }
  let n = 0;
  for (const p of scoped) {
    try {
      const { status, body } = await get(`${API}/${start}:${end}/${p.replace('/', '%2F')}`, 500, state);
      record(p, status === 200 ? body : null);
    } catch (e) {
      rows.push({ package: p, found: false, early: null, late: null, days: 0, error: (e as Error).message });
    }
    if (++n % 500 === 0) console.error(`scoped ${n} of ${scoped.length}`);
  }
  const header = { kind: 'overgrant-npm-downloads/0', snapshot: snap.file.split('/').pop(), api: API, windows: { early: [start, mid], late: [addDays(mid, 1), end] }, packages: pkgs.length, finished: new Date().toISOString() };
  const file = `${DATA}npm-downloads-${date}.jsonl.gz`;
  writeFileSync(file, gzipSync([JSON.stringify(header), ...rows.sort((a, b) => (a.package < b.package ? -1 : 1)).map((r) => JSON.stringify(r))].join('\n') + '\n'));
  console.log(JSON.stringify({ ...header, file, found: rows.filter((r) => r.found).length, errors: rows.filter((r) => r.error).length }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();

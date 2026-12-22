/**
 * M5 phase 1: for every package a download service reported absent, ask the
 * package registry it is claimed to be published to whether it exists
 * (METHODOLOGY.md section 3). An absence then splits into "not on its
 * registry", a finding about the MCP registry's entries, and "published,
 * but the download service has no data", which is no data and never zero.
 *
 * npm: registry.npmjs.org abbreviated metadata. PyPI: pypi.org's JSON API.
 * One request a second, the shared conduct of crawl.ts. Run per ecosystem
 * once its download pass has finished: `node dist/bench/exists.js npm|pypi`.
 * Writes bench/data/exists-<ecosystem>-<snapshot date>.jsonl.gz.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { get, USER_AGENT } from './crawl.js';
import { DATA, readSnapshot } from './classify.js';
import { stateOf, type Row } from './rows.js';

const ENDPOINT = {
  npm: (p: string) => `https://registry.npmjs.org/${p.replace('/', '%2F')}`,
  pypi: (p: string) => `https://pypi.org/pypi/${encodeURIComponent(p)}/json`,
} as const;

async function main() {
  const only = process.argv[2] as keyof typeof ENDPOINT;
  if (!(only in ENDPOINT)) throw new Error('usage: node dist/bench/exists.js npm|pypi [snapshot]');
  const snap = readSnapshot(process.argv[3]);
  const date = String(snap.header.finished).slice(0, 10);
  const todo: { ecosystem: keyof typeof ENDPOINT; package: string }[] = [];
  for (const e of [only]) {
    const file = `${DATA}${e}-downloads-${date}.jsonl.gz`;
    if (!existsSync(file)) throw new Error(`${file} is missing: run the ${e} download pass first`);
    const rows: Row[] = gunzipSync(readFileSync(file)).toString('utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
    for (const r of rows) if (stateOf(r) === 'absent') todo.push({ ecosystem: e, package: r.package });
  }
  console.error(`${todo.length} absent packages to check; about ${Math.round(todo.length / 60)} minutes`);
  const state = { last: 0 };
  const out: { ecosystem: string; package: string; status: number | null; published: boolean | null; error?: string }[] = [];
  for (const t of todo) {
    try {
      const { status } = await get(ENDPOINT[t.ecosystem](t.package), 1000, state);
      out.push({ ...t, status, published: status === 200 ? true : status === 404 ? false : null });
    } catch (e) {
      out.push({ ...t, status: null, published: null, error: (e as Error).message });
    }
  }
  const header = { kind: 'overgrant-exists/0', ecosystem: only, snapshot: snap.file.split('/').pop(), endpoint: { npm: 'https://registry.npmjs.org/<package>', pypi: 'https://pypi.org/pypi/<package>/json' }[only], checked: todo.length, userAgent: USER_AGENT, finished: new Date().toISOString() };
  writeFileSync(`${DATA}exists-${only}-${date}.jsonl.gz`, gzipSync([JSON.stringify(header), ...out.map((r) => JSON.stringify(r))].join('\n') + '\n'));
  console.log(JSON.stringify({ ...header, notOnRegistry: out.filter((r) => r.published === false).length, published: out.filter((r) => r.published === true).length, unknown: out.filter((r) => r.published === null).length }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();

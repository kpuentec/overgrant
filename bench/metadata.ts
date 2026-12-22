/**
 * M5: the evidence for the MCP-primary rule (METHODOLOGY.md section 4c).
 * For the counted packages of one ecosystem, in download order from rank 1
 * to a depth, fetch the package registry's own metadata and keep what the
 * rule reads: the summary, the README's opening, and its first usage
 * section. One request a second, the shared conduct of crawl.ts.
 *
 *   node dist/bench/metadata.js pypi|npm <depth> [<from rank>]
 *
 * Appends to bench/data/metadata-<ecosystem>-<snapshot date>.jsonl.gz.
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
type Eco = keyof typeof ENDPOINT;

/** The README as prose: badges, images, HTML and link targets removed. */
export function prose(md: string): string {
  return md
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The first section whose heading names usage, quick start, getting started or installation. */
export function usageSection(md: string): string | null {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => /^#{1,4}\s.*\b(usage|quick ?start|getting started|install(ation)?|setup|configuration|how to use|run)\b/i.test(l));
  if (i < 0) return null;
  const end = lines.findIndex((l, j) => j > i && /^#{1,4}\s/.test(l) && !/^#{1,4}\s.*\b(install|config|claude|cursor|client|vs ?code)\b/i.test(l));
  return prose(lines.slice(i, end < 0 ? i + 40 : Math.min(end, i + 40)).join('\n')).slice(0, 900);
}

async function main() {
  const eco = process.argv[2] as Eco;
  const depth = Number(process.argv[3]);
  const from = Number(process.argv[4] ?? 1);
  if (!(eco in ENDPOINT) || !depth) throw new Error('usage: node dist/bench/metadata.js pypi|npm <depth> [<from rank>]');
  const snap = readSnapshot();
  const date = String(snap.header.finished).slice(0, 10);
  const rows: Row[] = gunzipSync(readFileSync(`${DATA}${eco}-downloads-${date}.jsonl.gz`)).toString('utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
  const ranked = rows.filter((r) => stateOf(r) === 'counted').sort((a, b) => b.late! - a.late! || (a.package < b.package ? -1 : 1));
  const file = `${DATA}metadata-${eco}-${date}.jsonl.gz`;
  const prior = existsSync(file) ? gunzipSync(readFileSync(file)).toString('utf8').trim().split('\n') : [JSON.stringify({ kind: 'overgrant-metadata/0', ecosystem: eco, snapshot: snap.file.split('/').pop(), endpoint: ENDPOINT[eco]('<package>'), userAgent: USER_AGENT })];
  const have = new Set(prior.slice(1).map((l) => JSON.parse(l).package));
  const state = { last: 0 };
  const out: string[] = [];
  for (let rank = from; rank <= Math.min(depth, ranked.length); rank++) {
    const r = ranked[rank - 1]!;
    if (have.has(r.package)) continue;
    const rec: Record<string, unknown> = { rank, package: r.package, late: r.late, retrieved: new Date().toISOString() };
    try {
      const { status, body } = await get(ENDPOINT[eco](r.package), 1000, state);
      const b = body as any;
      if (status !== 200) rec.error = `HTTP ${status}`;
      else if (eco === 'pypi') {
        const readme = String(b.info?.description ?? '');
        Object.assign(rec, { version: b.info?.version, summary: b.info?.summary ?? null, readmeOpening: prose(readme).slice(0, 700), usage: usageSection(readme), homepage: b.info?.home_page || b.info?.project_urls?.Homepage || b.info?.project_urls?.Repository || null });
      } else {
        const readme = String(b.readme ?? '');
        Object.assign(rec, { version: b['dist-tags']?.latest, summary: b.description ?? null, readmeOpening: prose(readme).slice(0, 700), usage: usageSection(readme), homepage: b.homepage ?? b.repository?.url ?? null, bin: b.versions?.[b['dist-tags']?.latest]?.bin ?? null });
      }
    } catch (e) {
      rec.error = (e as Error).message;
    }
    out.push(JSON.stringify(rec));
    if (out.length % 50 === 0) console.error(`${rank} of ${depth}`);
  }
  writeFileSync(file, gzipSync([...prior, ...out].join('\n') + '\n'));
  console.error(`${out.length} fetched; ${prior.length - 1 + out.length} in ${file}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();

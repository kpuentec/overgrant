/**
 * M5 phase 1: a complete snapshot of the official MCP registry, latest
 * versions only (bench/METHODOLOGY.md section 3). Follows the cursor until
 * the API returns none, at most one request per second, identified by the
 * user agent in section 5. Writes bench/data/registry-<date>.jsonl.gz: one
 * line per server, the fields the frame uses, and a header line with the
 * crawl's own record (start, end, pages, complete or not).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const USER_AGENT = 'overgrant-benchmark/0.1 (read-only research crawl; +https://github.com/kpuentec/overgrant)';
const BASE = 'https://registry.modelcontextprotocol.io/v0/servers';
const DATA = fileURLToPath(new URL('../../bench/data/', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A request that has not finished in this time is abandoned and retried. Without
 * a limit, a connection that died while the host slept hangs the crawl forever.
 */
export const REQUEST_TIMEOUT_MS = 60_000;

/** A 429 is the service's rate policy: wait at least this long, or its retry-after, and ask again. */
export const RATE_LIMIT_WAIT_MS = 60_000;
const MAX_RATE_LIMIT_WAITS = 10;

/**
 * GET with the published conduct: one user agent, at most three retries
 * with a growing pause for failures, and for a 429 a wait of at least a
 * minute before the same request is asked again, never a skip past it.
 */
export async function get(url: string, minGapMs: number, state: { last: number }): Promise<{ status: number; body: unknown }> {
  let limited = 0;
  for (let attempt = 0; ; attempt++) {
    const wait = state.last + minGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    state.last = Date.now();
    try {
      const r = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (r.status === 429) {
        if (++limited > MAX_RATE_LIMIT_WAITS) throw new Error('HTTP 429 persisted');
        const after = Number(r.headers.get('retry-after')) * 1000;
        process.stderr.write(`${new Date().toISOString()} 429; waiting before asking again\n`);
        await sleep(Math.max(RATE_LIMIT_WAIT_MS, Number.isFinite(after) ? after : 0));
        attempt--;
        continue;
      }
      if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
      return { status: r.status, body: r.status === 200 ? await r.json() : await r.text() };
    } catch (e) {
      if (attempt >= 3 || (e as Error).message === 'HTTP 429 persisted') throw e;
      await sleep(2000 * 2 ** attempt);
    }
  }
}

interface Arg { name?: string; type?: string; isRequired?: boolean; isSecret?: boolean }
interface Pkg { registryType?: string; identifier?: string; version?: string; transport?: { type?: string }; environmentVariables?: Arg[]; packageArguments?: Arg[]; runtimeArguments?: Arg[] }

/** The fields kept for one server: no argument values or defaults, only names and flags. */
function compact(entry: any) {
  const s = entry.server ?? {};
  const meta = entry._meta?.['io.modelcontextprotocol.registry/official'] ?? {};
  const flags = (xs: Arg[] | undefined) => (xs ?? []).map((a) => ({ name: a.name ?? null, type: a.type ?? null, isRequired: a.isRequired === true, isSecret: a.isSecret === true }));
  return {
    name: s.name,
    publisher: String(s.name ?? '').split('/')[0],
    version: s.version ?? null,
    description: s.description ?? null,
    status: meta.status ?? null,
    publishedAt: meta.publishedAt ?? null,
    updatedAt: meta.updatedAt ?? null,
    isLatest: meta.isLatest ?? null,
    remotes: (s.remotes ?? []).map((r: any) => r.type ?? null),
    packages: ((s.packages ?? []) as Pkg[]).map((p) => ({
      registryType: p.registryType ?? null,
      identifier: p.identifier ?? null,
      version: p.version ?? null,
      transport: p.transport?.type ?? null,
      environmentVariables: flags(p.environmentVariables),
      packageArguments: flags(p.packageArguments),
      runtimeArguments: flags(p.runtimeArguments),
    })),
  };
}

async function main() {
  const started = new Date().toISOString();
  const state = { last: 0 };
  const lines: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  let complete = false;
  let failure: string | null = null;
  try {
    for (;;) {
      const url = `${BASE}?limit=100&version=latest${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const { status, body } = await get(url, 1000, state);
      if (status !== 200) throw new Error(`HTTP ${status} at page ${pages + 1}: ${String(body).slice(0, 200)}`);
      const b = body as { servers?: unknown[]; metadata?: { nextCursor?: string } };
      pages++;
      for (const e of b.servers ?? []) lines.push(JSON.stringify(compact(e)));
      if (pages % 50 === 0) console.error(`page ${pages}, ${lines.length} servers`);
      cursor = b.metadata?.nextCursor ?? null;
      if (!cursor) {
        complete = true;
        break;
      }
    }
  } catch (e) {
    failure = (e as Error).message;
  }
  const finished = new Date().toISOString();
  const header = { kind: 'overgrant-registry-snapshot/0', source: BASE, query: 'limit=100&version=latest', userAgent: USER_AGENT, started, finished, pages, servers: lines.length, complete, failure, lastCursor: complete ? null : cursor };
  mkdirSync(DATA, { recursive: true });
  const file = `${DATA}registry-${finished.slice(0, 10)}.jsonl.gz`;
  writeFileSync(file, gzipSync([JSON.stringify(header), ...lines].join('\n') + '\n'));
  console.log(JSON.stringify({ ...header, file }));
  if (!complete) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();

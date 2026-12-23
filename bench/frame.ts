/**
 * M5 phase 1: open question 7, from the committed snapshot and download
 * counts (METHODOLOGY.md sections 4 and 4a). Writes
 * bench/data/phase1-<date>.json and prints it. Figures only; the decision
 * rule is the one fixed in the methodology before the data existed.
 *
 * Per ecosystem with a comparable recent-window signal (npm; PyPI through
 * pypistats.org), then the combined frame, then the servers outside it.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { credentialFree, credentialFreeStrict, DATA, launchPackage, locallyLaunchable, npmPackage, readSnapshot, type Package, type Server } from './classify.js';

import { stateOf, type Row } from './rows.js';
export type { Row };
/** Per ecosystem, package name to whether it exists on its own registry (bench/exists.ts). */
export type Published = Partial<Record<Ecosystem, Record<string, boolean | null>>>;

/** PEP 503 normalisation, as bench/pypi.ts names PyPI projects. */
const pep503 = (n: string) => n.toLowerCase().replace(/[-_.]+/g, '-');

/** Each ecosystem in the frame: how a server's package is chosen and named. */
export const ECOSYSTEMS = {
  npm: { pkg: (s: Server) => npmPackage(s), key: (p: Package) => p.identifier! },
  pypi: { pkg: (s: Server) => (launchPackage(s)?.registryType === 'pypi' ? launchPackage(s) : null), key: (p: Package) => pep503(p.identifier!) },
} as const;
export type Ecosystem = keyof typeof ECOSYSTEMS;

const quantile = (sorted: number[], q: number) => {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
};
const count = <T>(xs: T[], f: (x: T) => string) => {
  const m: Record<string, number> = {};
  for (const x of xs) m[f(x)] = (m[f(x)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
};

/** Distribution and the head's stability and concentration, over counted packages only. */
function signal(rows: Row[]) {
  const found = rows.filter((r) => stateOf(r) === 'counted');
  const late = found.map((r) => r.late!).sort((a, b) => a - b);
  const rank = (k: 'early' | 'late') => [...found].sort((a, b) => b[k]! - a[k]! || (a.package < b.package ? -1 : 1));
  const topLate = rank('late').slice(0, 100);
  const topEarly = new Set(rank('early').slice(0, 100).map((r) => r.package));
  const topSum = topLate.reduce((m, r) => m + r.late!, 0);
  const allSum = late.reduce((m, x) => m + x, 0);
  const share = (n: number) => (topSum ? topLate.slice(0, n).reduce((m, r) => m + r.late!, 0) / topSum : null);
  return {
    distribution: {
      unit: 'unique package, downloads in the later 30-day window',
      packages: late.length,
      zero: late.filter((x) => x === 0).length,
      over: Object.fromEntries([10, 100, 1000, 10000, 100000].map((t) => [t, late.filter((x) => x > t).length])),
      quantiles: Object.fromEntries([0.25, 0.5, 0.75, 0.9, 0.99].map((q) => [q, quantile(late, q)])),
      max: late[late.length - 1] ?? null,
      total: allSum,
    },
    head: {
      top100Overlap: topLate.filter((r) => topEarly.has(r.package)).length,
      top100ShareOfAllDownloads: allSum ? topSum / allSum : null,
      shareOfTop100HeldByTop5: share(5),
      shareOfTop100HeldByTop10: share(10),
      top100MinDownloads: topLate[topLate.length - 1]?.late ?? null,
      top100: topLate.map((r) => ({ package: r.package, late: r.late, early: r.early })),
    },
  };
}

export function phase1(servers: Server[], rows: Partial<Record<Ecosystem, Row[]>>, published: Published = {}) {
  const local = servers.filter(locallyLaunchable);
  const localCf = local.filter((s) => credentialFree(launchPackage(s)!));
  const pubs = Object.values(count(servers, (s) => s.publisher));
  const per = {} as Record<Ecosystem, ReturnType<typeof ecosystem>>;
  function ecosystem(e: Ecosystem) {
    const E = ECOSYSTEMS[e];
    const byPkg = new Map((rows[e] ?? []).map((r) => [r.package, r]));
    const all = local.filter((s) => E.pkg(s));
    const cf = all.filter((s) => credentialFree(E.pkg(s)!));
    const sig = (s: Server) => byPkg.get(E.key(E.pkg(s)!));
    // Each package, and each server, in exactly one state; no data is never zero.
    const tally = (keys: string[]) => {
      const t = { counted: 0, countedZero: 0, absent: 0, absentNotOnRegistry: 0, absentPublishedNoData: 0, absentUnchecked: 0, failed: 0, unattempted: 0 };
      for (const k of keys) {
        const r = byPkg.get(k);
        const st = stateOf(r);
        t[st]++;
        if (st === 'counted' && r!.late === 0) t.countedZero++;
        if (st === 'absent') {
          const p = published[e]?.[k];
          if (p === false) t.absentNotOnRegistry++;
          else if (p === true) t.absentPublishedNoData++;
          else t.absentUnchecked++;
        }
      }
      return t;
    };
    const cfKeys = cf.map((s) => E.key(E.pkg(s)!));
    const usable = cf.filter((s) => stateOf(sig(s)) === 'counted');
    const nonzero = usable.filter((s) => (sig(s)!.late ?? 0) > 0);
    return {
      servers: all.length,
      credentialFree: cf.length,
      credentialFreeStrict: all.filter((s) => credentialFreeStrict(E.pkg(s)!)).length,
      uniquePackagesQueried: (rows[e] ?? []).length,
      packagesFound: (rows[e] ?? []).filter((r) => stateOf(r) === 'counted').length,
      states: { packages: tally([...new Set(cfKeys)]), servers: tally(cfKeys) },
      queryErrors: (rows[e] ?? []).filter((r) => r.error).length,
      serversWithUsableSignal: usable.length,
      serversWithNonZeroSignal: nonzero.length,
      coverageOfCredentialFree: cf.length ? usable.length / cf.length : null,
      ...signal(rows[e] ?? []),
    };
  }
  for (const e of Object.keys(ECOSYSTEMS) as Ecosystem[]) per[e] = ecosystem(e);
  const inFrame = localCf.filter((s) => (Object.keys(ECOSYSTEMS) as Ecosystem[]).some((e) => ECOSYSTEMS[e].pkg(s)));
  const outside = localCf.filter((s) => !inFrame.includes(s));
  const combinedRows = (Object.keys(ECOSYSTEMS) as Ecosystem[]).flatMap((e) => (rows[e] ?? []).map((r) => ({ ...r, package: `${e}:${r.package}` })));
  const combined = signal(combinedRows);
  const nonZeroServers = (Object.values(per) as { serversWithNonZeroSignal: number }[]).reduce((m, x) => m + x.serversWithNonZeroSignal, 0);
  const usableServers = (Object.values(per) as { serversWithUsableSignal: number }[]).reduce((m, x) => m + x.serversWithUsableSignal, 0);
  const rule = { minNonZeroServers: 300, minTop100Overlap: 70 };
  return {
    registry: {
      servers: servers.length,
      status: count(servers, (s) => String(s.status)),
      publishers: pubs.length,
      largestPublisher: Math.max(...pubs),
      top10PublisherShare: pubs.slice(0, 10).reduce((m, x) => m + x, 0) / servers.length,
      singleServerPublishers: pubs.filter((x) => x === 1).length / pubs.length,
      namespaceGithub: servers.filter((s) => s.name.startsWith('io.github.')).length,
      descriptionsUnder40: servers.filter((s) => (s.description ?? '').length < 40).length,
      withRemotes: servers.filter((s) => s.remotes.length > 0).length,
    },
    locallyLaunchable: {
      servers: local.length,
      byRegistryType: count(local, (s) => String(launchPackage(s)!.registryType)),
      credentialFree: localCf.length,
      credentialFreeByRegistryType: count(localCf, (s) => String(launchPackage(s)!.registryType)),
    },
    ecosystems: per,
    frame: {
      definition: 'MCP servers attached to the most-installed packages, in the ecosystems that publish comparable recent-window download data (npm; PyPI through pypistats.org)',
      credentialFreeServersInFrame: inFrame.length,
      shareOfCredentialFreeLocal: localCf.length ? inFrame.length / localCf.length : null,
      serversWithUsableSignal: usableServers,
      serversWithNonZeroSignal: nonZeroServers,
      coverageOfCredentialFreeLocal: localCf.length ? usableServers / localCf.length : null,
      combined,
    },
    outsideFrame: {
      reason: 'their public signals are all-time totals, which cannot be ranked against a 30-day window',
      servers: outside.length,
      byRegistryType: count(outside, (s) => String(launchPackage(s)!.registryType)),
    },
    decision: {
      rule,
      nonZeroServers,
      top100Overlap: combined.head.top100Overlap,
      installSignal: nonZeroServers >= rule.minNonZeroServers && combined.head.top100Overlap >= rule.minTop100Overlap,
    },
  };
}

function readRows(file: string): { header: unknown; rows: Row[] } | null {
  if (!existsSync(file)) return null;
  const lines = gunzipSync(readFileSync(file)).toString('utf8').trim().split('\n');
  return { header: JSON.parse(lines[0]!), rows: lines.slice(1).map((l) => JSON.parse(l)) };
}

function main() {
  const snap = readSnapshot(process.argv[2]);
  const date = String(snap.header.finished).slice(0, 10);
  const npm = readRows(`${DATA}npm-downloads-${date}.jsonl.gz`);
  const pypi = readRows(`${DATA}pypi-downloads-${date}.jsonl.gz`);
  const existsFiles = (Object.keys(ECOSYSTEMS) as Ecosystem[]).map((e) => readRows(`${DATA}exists-${e}-${date}.jsonl.gz`) as { header: unknown; rows: unknown[] } | null);
  const exists = { header: existsFiles.map((x) => x?.header ?? null), rows: existsFiles.flatMap((x) => x?.rows ?? []) };
  const published: Published = {};
  for (const r of exists.rows as { ecosystem: Ecosystem; package: string; published: boolean | null }[]) (published[r.ecosystem] ??= {})[r.package] = r.published;
  const out = { snapshot: snap.header, downloads: { npm: npm?.header ?? null, pypi: pypi?.header ?? null, exists: exists.header }, ...phase1(snap.servers, { ...(npm ? { npm: npm.rows } : {}), ...(pypi ? { pypi: pypi.rows } : {}) }, published) };
  writeFileSync(`${DATA}phase1-${date}.json`, JSON.stringify(out, null, 2) + '\n');
  const brief = JSON.parse(JSON.stringify(out));
  for (const e of Object.keys(brief.ecosystems)) brief.ecosystems[e].head.top100 = `${out.ecosystems[e as Ecosystem].head.top100.length} entries (in the file)`;
  brief.frame.combined.head.top100 = `${out.frame.combined.head.top100.length} entries (in the file)`;
  console.log(JSON.stringify(brief, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

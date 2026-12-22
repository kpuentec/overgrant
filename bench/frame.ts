/**
 * M5 phase 1: open question 7, from the committed snapshot and download
 * counts (METHODOLOGY.md section 4). Writes bench/data/phase1-<date>.json
 * and prints it. Figures only; the decision rule is the one fixed in the
 * methodology before the data existed.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { credentialFree, credentialFreeStrict, DATA, launchPackage, locallyLaunchable, npmPackage, readSnapshot, type Server } from './classify.js';

type Row = { package: string; found: boolean; early: number | null; late: number | null; days: number; error?: string };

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

export function phase1(servers: Server[], rows: Row[]) {
  const byPkg = new Map(rows.map((r) => [r.package, r]));
  const local = servers.filter(locallyLaunchable);
  const localCf = local.filter((s) => credentialFree(launchPackage(s)!));
  const npm = local.filter((s) => npmPackage(s));
  const npmCf = npm.filter((s) => credentialFree(npmPackage(s)!));
  const npmCfStrict = npm.filter((s) => credentialFreeStrict(npmPackage(s)!));
  const signal = (s: Server) => {
    const p = npmPackage(s);
    return p ? byPkg.get(p.identifier!) : undefined;
  };
  const usable = npmCf.filter((s) => signal(s)?.found);
  const nonzero = usable.filter((s) => (signal(s)!.late ?? 0) > 0);
  const pubs = count(servers, (s) => s.publisher);
  const pubCounts = Object.values(pubs);
  const found = rows.filter((r) => r.found);
  const late = found.map((r) => r.late!).sort((a, b) => a - b);
  const rank = (k: 'early' | 'late') => [...found].sort((a, b) => b[k]! - a[k]! || (a.package < b.package ? -1 : 1));
  const topLate = rank('late').slice(0, 100);
  const topEarly = new Set(rank('early').slice(0, 100).map((r) => r.package));
  const topSum = topLate.reduce((m, r) => m + r.late!, 0);
  const allSum = late.reduce((m, x) => m + x, 0);
  const share = (n: number) => (topSum ? topLate.slice(0, n).reduce((m, r) => m + r.late!, 0) / topSum : null);
  const overlap = topLate.filter((r) => topEarly.has(r.package)).length;
  const rule = { minNonZeroServers: 300, minTop100Overlap: 70 };
  return {
    registry: {
      servers: servers.length,
      status: count(servers, (s) => String(s.status)),
      publishers: pubCounts.length,
      largestPublisher: Math.max(...pubCounts),
      top10PublisherShare: pubCounts.slice(0, 10).reduce((m, x) => m + x, 0) / servers.length,
      singleServerPublishers: pubCounts.filter((x) => x === 1).length / pubCounts.length,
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
    npm: {
      servers: npm.length,
      credentialFree: npmCf.length,
      credentialFreeStrict: npmCfStrict.length,
      uniquePackagesQueried: rows.length,
      packagesFound: found.length,
      packagesNotFound: rows.length - found.length,
      queryErrors: rows.filter((r) => r.error).length,
    },
    coverage: {
      ofCredentialFreeNpmServers: npmCf.length ? usable.length / npmCf.length : null,
      ofCredentialFreeLocalServers: localCf.length ? usable.length / localCf.length : null,
      serversWithUsableSignal: usable.length,
      serversWithNonZeroSignal: nonzero.length,
      serversWithUsableSignalStrict: usable.filter((s) => credentialFreeStrict(npmPackage(s)!)).length,
    },
    distribution: {
      unit: 'unique npm package, downloads in the later 30-day window',
      packages: late.length,
      zero: late.filter((x) => x === 0).length,
      over: Object.fromEntries([10, 100, 1000, 10000, 100000].map((t) => [t, late.filter((x) => x > t).length])),
      quantiles: Object.fromEntries([0.25, 0.5, 0.75, 0.9, 0.99].map((q) => [q, quantile(late, q)])),
      max: late[late.length - 1] ?? null,
      total: allSum,
    },
    head: {
      top100Overlap: overlap,
      top100ShareOfAllDownloads: allSum ? topSum / allSum : null,
      shareOfTop100HeldByTop5: share(5),
      shareOfTop100HeldByTop10: share(10),
      top100MinDownloads: topLate[topLate.length - 1]?.late ?? null,
      top100: topLate.map((r) => ({ package: r.package, late: r.late, early: r.early })),
    },
    decision: {
      rule,
      nonZeroServers: nonzero.length,
      top100Overlap: overlap,
      installSignal: nonzero.length >= rule.minNonZeroServers && overlap >= rule.minTop100Overlap,
    },
  };
}

function main() {
  const snap = readSnapshot(process.argv[2]);
  const date = String(snap.header.finished).slice(0, 10);
  const dl = readdirSync(DATA).filter((x) => x === `npm-downloads-${date}.jsonl.gz`)[0];
  const lines = dl ? gunzipSync(readFileSync(`${DATA}${dl}`)).toString('utf8').trim().split('\n') : [];
  const rows: Row[] = lines.slice(1).map((l) => JSON.parse(l));
  const out = { snapshot: snap.header, downloads: lines[0] ? JSON.parse(lines[0]) : null, ...phase1(snap.servers, rows) };
  writeFileSync(`${DATA}phase1-${date}.json`, JSON.stringify(out, null, 2) + '\n');
  console.log(JSON.stringify({ ...out, head: { ...out.head, top100: `${out.head.top100.length} entries (in the file)` } }, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

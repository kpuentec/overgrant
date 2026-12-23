/**
 * M5 phase 3: the harness's targets for a head (METHODOLOGY.md sections 4c
 * and 7). For each package in a head, the server entry is fetched whole
 * from the registry (the committed snapshot keeps only declaration names
 * and flags), and its command line is derived from what the entry fixes:
 *
 * - an argument with a `value` is passed as given (named: name, value);
 * - a required argument without a value uses its `default`, or `/tmp` when
 *   its format is filepath, the only directory the run phase has;
 * - a required environment variable uses its `default`;
 * - anything optional and unvalued is left out;
 * - a required secret is never filled, and an unfilled `{template}` is not
 *   a value.
 *
 * If a required declaration cannot be filled, the server is not launched,
 * and the reason is recorded at the funnel step "launch command derived".
 *
 *   node dist/bench/launch.js pypi|npm
 *
 * Writes bench/data/launch-<ecosystem>-<snapshot date>.jsonl.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { get } from './crawl.js';
import { credentialFree, DATA, launchPackage, locallyLaunchable, readSnapshot } from './classify.js';

type Decl = { type?: string; name?: string; value?: string; default?: string; isRequired?: boolean; isSecret?: boolean; format?: string; valueHint?: string };
export type FullPackage = { registryType: string; identifier: string; version: string; packageArguments?: Decl[]; environmentVariables?: Decl[]; runtimeArguments?: Decl[] };
/** filled: the arguments given the /tmp placeholder, by label; every other value is the registry's. */
export type Launch = { ok: true; args: string[]; env: Record<string, string>; filled?: string[] } | { ok: false; reason: string };

const template = (v: string) => /\{[^}]*\}|<[^>]*>/.test(v);

export function deriveLaunch(p: FullPackage): Launch {
  const args: string[] = [];
  const filled: string[] = [];
  for (const a of p.packageArguments ?? []) {
    const label = a.name ?? a.valueHint ?? 'positional';
    let v = a.value ?? (a.isRequired ? a.default : undefined);
    if (v === undefined && a.isRequired && a.format === 'filepath') {
      v = '/tmp';
      filled.push(label);
    }
    if (v === undefined) {
      if (a.isRequired) return { ok: false, reason: `required argument ${label} has no value or default` };
      continue;
    }
    if (a.isSecret) return { ok: false, reason: `argument ${label} is a secret` };
    if (template(v)) return { ok: false, reason: `argument ${label} is an unfilled template: ${v}` };
    if (a.type === 'named' && a.name) args.push(a.name, v);
    else args.push(v);
  }
  const env: Record<string, string> = {};
  for (const e of p.environmentVariables ?? []) {
    if (!e.isRequired) continue;
    if (e.isSecret) return { ok: false, reason: `required environment variable ${e.name} is a secret` };
    const v = e.value ?? e.default;
    if (v === undefined) return { ok: false, reason: `required environment variable ${e.name} has no default` };
    if (template(v)) return { ok: false, reason: `environment variable ${e.name} is an unfilled template: ${v}` };
    env[e.name!] = v;
  }
  return filled.length ? { ok: true, args, env, filled } : { ok: true, args, env };
}

const pep503 = (n: string) => n.toLowerCase().replace(/[-_.]+/g, '-');

export type Install = { requirements: string[]; python: string | null; command: string | null; leading: string[]; uninterpreted: string[] };

/**
 * The runner flags a registry entry gives for uvx (METHODOLOGY.md section 7).
 * Only unambiguous flags are applied: --from replaces the requirement (an
 * unversioned spec of the same package is pinned to the registry version),
 * --with adds one, --python or -p with an exact X.Y picks the interpreter,
 * and a positional is the command after --from, otherwise a leading
 * argument. Anything else is recorded as uninterpreted and not applied.
 */
export function interpretRuntime(eco: string, runtime: Decl[], identifier: string, version: string): Install {
  const out: Install = { requirements: [], python: null, command: null, leading: [], uninterpreted: [] };
  if (eco !== 'pypi') {
    out.requirements = [`${identifier}@${version}`];
    out.uninterpreted = runtime.map((a) => [a.name, a.value].filter(Boolean).join(' '));
    return out;
  }
  let main: string | null = null;
  const withs: string[] = [];
  for (const a of runtime) {
    const v = a.value ?? '';
    if (a.type === 'named' && a.name === '--from' && v) {
      const name = v.split(/[[=<>!~ ;]/)[0]!;
      main = pep503(name) === pep503(identifier) && !/[=<>!~]/.test(v) ? `${v}==${version}` : v;
    } else if (a.type === 'named' && a.name === '--with' && v) withs.push(v);
    else if (a.type === 'named' && (a.name === '--python' || a.name === '-p') && /^\d+\.\d+$/.test(v)) out.python = v;
    else if (a.type === 'positional' && v) {
      if (main && !out.command) out.command = v;
      else out.leading.push(v);
    } else out.uninterpreted.push([a.name, v].filter(Boolean).join(' '));
  }
  out.requirements = [main ?? `${identifier}==${version}`, ...withs];
  return out;
}

async function main() {
  const eco = process.argv[2] as 'pypi' | 'npm';
  if (eco !== 'pypi' && eco !== 'npm') throw new Error('usage: node dist/bench/launch.js pypi|npm');
  const snap = readSnapshot();
  const date = String(snap.header.finished).slice(0, 10);
  const key = (id: string) => (eco === 'pypi' ? pep503(id) : id);
  const P: { rank: number; package: string; verdict: string }[] = readFileSync(`${DATA}primary-${eco}-${date}.jsonl`, 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
  const mcp = P.filter((r) => r.verdict === 'mcp-primary').slice(0, 100);
  const heads = new Map<string, string[]>();
  for (const r of P.filter((r) => r.rank <= 100)) heads.set(r.package, ['primary']);
  for (const r of mcp) heads.set(r.package, [...(heads.get(r.package) ?? []), 'mcp-primary']);
  const servers = snap.servers.filter((s) => locallyLaunchable(s) && launchPackage(s)?.registryType === eco && credentialFree(launchPackage(s)!)).sort((a, b) => (a.name < b.name ? -1 : 1));
  const state = { last: 0 };
  const out: string[] = [];
  for (const [pkg, h] of heads) {
    const server = servers.find((s) => key(launchPackage(s)!.identifier!) === pkg);
    const rec: Record<string, unknown> = { package: pkg, heads: h, rank: P.find((r) => r.package === pkg)!.rank, server: server?.name ?? null };
    if (!server) rec.launch = { ok: false, reason: 'no credential-free local server entry in the snapshot' };
    else {
      const { status, body } = await get(`https://registry.modelcontextprotocol.io/v0/servers/${encodeURIComponent(server.name)}/versions/latest`, 1000, state);
      const full = ((body as any)?.server?.packages ?? []).find((p: FullPackage) => p.registryType === eco && key(p.identifier) === pkg) as FullPackage | undefined;
      if (status !== 200 || !full) rec.launch = { ok: false, reason: `registry entry not readable (HTTP ${status})` };
      else Object.assign(rec, { identifier: full.identifier, version: full.version, launch: deriveLaunch(full), runtimeArguments: full.runtimeArguments ?? [] });
    }
    out.push(JSON.stringify(rec));
  }
  writeFileSync(`${DATA}launch-${eco}-${date}.jsonl`, out.join('\n') + '\n');
  const L = out.map((l) => JSON.parse(l));
  console.log(JSON.stringify({ packages: L.length, launchable: L.filter((r) => r.launch.ok).length, reasons: L.filter((r) => !r.launch.ok).map((r) => r.launch.reason) }, null, 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();

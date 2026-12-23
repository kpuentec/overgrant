/**
 * M5 phase 3: the container harness (METHODOLOGY.md sections 6 and 7).
 * Per server: install with the network on and no package code run, commit
 * the result to a local image, then run it with no network, no mounts and
 * every limit, and speak initialize and tools/list only (bench/handshake.ts).
 * Reports the funnel per server.
 *
 * `node dist/bench/harness.js --dry-run` runs the hand-picked set of section 7.
 * `node dist/bench/harness.js --head pypi|npm` runs the targets of bench/launch.ts,
 * appending to bench/data/harness-<ecosystem>-<date>.jsonl and resuming from it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DATA, readSnapshot } from './classify.js';
import { handshake, type Result, type Tool } from './handshake.js';
import { interpretRuntime } from './launch.js';
import { STDERR_CAP, storedStderr } from './stderr.js';

export const IMAGES = {
  npm: 'node@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e',
  pypi: 'python@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2',
  /** python:3.13-slim-bookworm, for an entry that asks for 3.13 or a package that needs it. */
  'pypi-3.13': 'python@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7',
  /** python:3.14-slim-bookworm. */
  'pypi-3.14': 'python@sha256:4d84f2ac464feeb211ba2fdc3e8766446938404b01ab71b16171404119d20b85',
} as const;
const APP = '/var/tmp/og';

/**
 * The declared base (METHODOLOGY.md section 6): what any developer machine
 * has. Fixed; never extended because a specific server failed.
 */
export const BASE_TOOLS = ['ca-certificates', 'curl', 'git', 'openssh-client', 'procps', 'unzip', 'xz-utils'];

export function baseDockerfile(from: string): string {
  return `FROM ${from}\nRUN apt-get update && apt-get install -y --no-install-recommends ${BASE_TOOLS.join(' ')} && rm -rf /var/lib/apt/lists/*\n`;
}

/**
 * The architecture check (METHODOLOGY.md section 6, "Host architecture").
 * Unset, docker runs the host's native platform, as every head run did.
 * Set (OVERGRANT_BENCH_PLATFORM=linux/amd64), the same pinned bases and
 * packages run emulated, under tags of their own.
 */
export const PLATFORM: string | undefined = process.env.OVERGRANT_BENCH_PLATFORM || undefined;
const archSuffix = (platform?: string) => (platform ? `-${platform.split('/').pop()}` : '');
export const baseTag = (k: keyof typeof IMAGES, platform?: string) => `overgrant-bench-base/${k.replace('.', '')}${archSuffix(platform)}:1`;
export function platformArgs(platform: string | undefined): string[] {
  return platform ? ['--platform', platform] : [];
}
export function imageTag(slug: string, version: string, platform?: string): string {
  return `overgrant-bench/${slug}${archSuffix(platform)}:${version}`;
}

/** Build each declared base once (network on, apt only, no package code) and record exact versions. */
export function buildBases(file?: string): Record<string, { from: string; image: string; packages: Record<string, string> }> {
  const out: Record<string, { from: string; image: string; packages: Record<string, string> }> = {};
  for (const k of Object.keys(IMAGES) as (keyof typeof IMAGES)[]) {
    const tag = baseTag(k, PLATFORM);
    if (spawnSync('docker', ['image', 'inspect', tag], { stdio: 'ignore' }).status !== 0) {
      const b = spawnSync('docker', ['build', '-q', ...platformArgs(PLATFORM), '-t', tag, '-'], { input: baseDockerfile(IMAGES[k]), encoding: 'utf8' });
      if (b.status !== 0) throw new Error(`base ${k} failed to build: ${b.stderr.slice(-300)}`);
    }
    const id = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', tag], { encoding: 'utf8' }).stdout.trim();
    const v = spawnSync('docker', ['run', '--rm', ...platformArgs(PLATFORM), '--network', 'none', '--entrypoint', 'dpkg-query', tag, '-W', '-f', '${Package} ${Version}\\n', ...BASE_TOOLS], { encoding: 'utf8' }).stdout;
    out[k] = { from: IMAGES[k], image: id, packages: Object.fromEntries(v.trim().split('\n').map((l) => l.split(' ') as [string, string])) };
  }
  if (file) writeFileSync(file, JSON.stringify({ kind: 'overgrant-base-images/0', ...(PLATFORM ? { platform: PLATFORM } : {}), tools: BASE_TOOLS, built: new Date().toISOString(), bases: out }, null, 2) + '\n');
  return out;
}

/**
 * The system tool an error says was missing, when it says so; never a guess.
 * A missing Python module or a missing file is not a missing tool.
 */
export function missingTool(text: string): string | null {
  const pats = [
    /spawn ([\w.+-]+) ENOENT/,
    /(?:^|\n)(?:\/bin\/)?(?:sh|bash|zsh)(?:: \d+)?: ([\w.+-]+): (?:command )?not found/,
    /No such file or directory: '([\w.+-]+)'/,
    /\b([\w.+-]+) executable not found/,
    /executable ['"]?([\w.+-]+)['"]? (?:was )?not found/i,
    /which: no ([\w.+-]+) in/,
  ];
  for (const p of pats) {
    const m = p.exec(text);
    if (m && !m[1]!.includes('.json') && !/^\d+$/.test(m[1]!)) return m[1]!;
  }
  return null;
}
const INSTALL_TIMEOUT_MS = 300_000;
const RUN_TIMEOUT_MS = 60_000;

export type Target = {
  label: string; ecosystem: 'npm' | 'pypi'; package: string; version: string; args: string[]; env?: Record<string, string>;
  /** From the entry's runtime arguments (bench/launch.ts interpretRuntime). */
  requirements?: string[]; python?: string | null; command?: string | null; leading?: string[];
};

/** Section 7's dry run: the corpus's three servers and five picked by hand, at their registry versions. */
export const DRY_RUN: Target[] = [
  { label: 'filesystem (corpus)', ecosystem: 'npm', package: '@modelcontextprotocol/server-filesystem', version: '2.5.0', args: ['/tmp'] },
  { label: 'git (corpus)', ecosystem: 'pypi', package: 'mcp-server-git', version: '2026.12.18', args: [] },
  { label: 'fetch (corpus)', ecosystem: 'pypi', package: 'mcp-server-fetch', version: '2026.12.18', args: [] },
  { label: 'memory', ecosystem: 'npm', package: '@modelcontextprotocol/server-memory', version: '2.2.4', args: [] },
  { label: 'sequential-thinking', ecosystem: 'npm', package: '@modelcontextprotocol/server-sequential-thinking', version: '2.2.2', args: [] },
  { label: 'everything', ecosystem: 'npm', package: '@modelcontextprotocol/server-everything', version: '2.5.0', args: [] },
  { label: 'playwright', ecosystem: 'npm', package: '@playwright/mcp', version: '0.0.86', args: [] },
  { label: 'time', ecosystem: 'pypi', package: 'mcp-server-time', version: '2026.12.18', args: [] },
];

/** Controls common to both phases (section 6). */
const COMMON = ['--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'];

/** Run phase flags, exactly as section 6 prints them. */
export function runFlags(readOnly: boolean): string[] {
  return [
    '--network', 'none',
    ...(readOnly ? ['--read-only'] : []),
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=64m',
    '--tmpfs', '/home/app:rw,nosuid,nodev,size=16m',
    ...COMMON,
    '--env', 'HOME=/home/app',
    '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128', '--cpus', '1',
  ];
}

/** The install script: the package manager only, no package code, then name the entry point on the last line. */
export function installScript(t: Target): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  if (t.ecosystem === 'npm') {
    const pick = `const p=require(${JSON.stringify(`${APP}/node_modules/${t.package}/package.json`)});let b=p.bin;const base=p.name.split('/').pop();if(typeof b==='string')b={[base]:b};const ks=Object.keys(b||{});const k=ks.length===1?ks[0]:(ks.find(x=>x===base)??ks[0]);if(!k)process.exit(3);console.log('ENTRY ${APP}/node_modules/.bin/'+k)`;
    return [
      'set -e',
      `mkdir -p ${APP} && cd ${APP}`,
      `npm install --ignore-scripts --no-audit --no-fund --no-update-notifier --cache /var/tmp/npm-cache ${q(`${t.package}@${t.version}`)} > /var/tmp/install.log 2>&1 || { tail -c ${STDERR_CAP} /var/tmp/install.log; exit 1; }`,
      'rm -rf /var/tmp/npm-cache',
      `node -e ${q(pick)}`,
    ].join('\n');
  }
  const pick = `import importlib.metadata as m,re,sys,json\nn=lambda s:re.sub(r'[-_.]+','-',s.lower())\neps=[e for e in m.distribution(${JSON.stringify(t.package)}).entry_points if e.group=='console_scripts']\nprint('SCRIPTS '+json.dumps(sorted(e.name for e in eps)))\nk=eps[0] if len(eps)==1 else next((e for e in eps if n(e.name)==n(${JSON.stringify(t.package)})),eps[0] if eps else None)\nprint('ENTRY '+(k.name if k else '-'))`;
  return [
    'set -e',
    `python -m venv ${APP}/venv`,
    `${APP}/venv/bin/pip install --no-cache-dir --disable-pip-version-check --only-binary=:all: ${(t.requirements ?? [`${t.package}==${t.version}`]).map(q).join(' ')} > /var/tmp/install.log 2>&1 || { tail -c ${STDERR_CAP} /var/tmp/install.log; exit 1; }`,
    `${APP}/venv/bin/python -c ${q(pick)}`,
  ].join('\n');
}

function docker(args: string[], timeoutMs: number, name?: string): Promise<{ code: number | null; out: string; err: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const c = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let timedOut = false;
    c.stdout.on('data', (b: Buffer) => (out += b));
    c.stderr.on('data', (b: Buffer) => (err = (err + b).slice(-STDERR_CAP)));
    const t = setTimeout(() => {
      timedOut = true;
      if (name) spawnSync('docker', ['kill', name]);
      c.kill('SIGKILL');
    }, timeoutMs);
    c.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, out, err, timedOut });
    });
  });
}

const rmf = (name: string) => spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
const slug = (t: Target) => `${t.ecosystem}-${t.package}`.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 60);

export type Row = {
  label: string; ecosystem: string; package: string; version: string;
  built: boolean; started: boolean; initialized: boolean; listed: boolean; tools: number;
  rootfs: 'read-only' | 'writable' | null; python?: string | null; failedAt: string | null; failure: string | null;
  /** A system tool outside the declared base that the error names (section 6). */
  missing?: string | null;
  /** The writable retry, when it failed too: its failure and stderr, stored beside the read-only attempt's. */
  writableAttempt?: WritableAttempt;
  serverInfo?: unknown; protocolVersion?: string; toolList: Tool[]; stderrTail?: string; stderrRedactions?: number; stderrAtCap?: boolean; stderrRedactionNotes?: string[]; seconds: { install: number; run: number };
};

export type WritableAttempt = { failure: string | null; stderrTail?: string; stderrRedactions?: number; stderrAtCap?: boolean; stderrRedactionNotes?: string[] };

/** Install phase: network on, the package manager only, committed to a local image. */
type Installed = { image: string; entry: string; leading: string[]; python: string | null };

async function install(t: Target): Promise<Installed | { error: string }> {
  if (t.ecosystem === 'npm') return installWith(t, 'npm');
  const asked = t.python === '3.13' ? 'pypi-3.13' : t.python === '3.14' ? 'pypi-3.14' : 'pypi';
  const first = await installWith(t, asked);
  if (t.python || !('error' in first) || !/No matching distribution found for|requires a different Python/.test(first.error)) return first;
  // A release pip cannot satisfy on 3.12 is tried on 3.13, then 3.14, everything else unchanged.
  for (const k of ['pypi-3.13', 'pypi-3.14'] as const) {
    const again = await installWith(t, k);
    if (!('error' in again)) return again;
  }
  return first;
}

async function installWith(t: Target, imageKey: keyof typeof IMAGES): Promise<Installed | { error: string }> {
  const name = `og-install-${slug(t)}-${process.pid}`;
  rmf(name);
  const r = await docker(['run', '--name', name, '--network', 'bridge', ...COMMON, '--env', 'HOME=/var/tmp/home', '--memory', '1g', '--pids-limit', '256', ...platformArgs(PLATFORM), '--entrypoint', 'sh', baseTag(imageKey, PLATFORM), '-c', installScript(t)], INSTALL_TIMEOUT_MS, name);
  const fail = (error: string) => (rmf(name), { error });
  if (r.code !== 0) return fail(r.timedOut ? `install timed out after ${INSTALL_TIMEOUT_MS / 1000} s` : `install failed (${r.code}): ${storedStderr((r.out + r.err).trim()).text}`);
  let entry = /ENTRY (\S+)\s*$/m.exec(r.out)?.[1];
  let leading = [...(t.leading ?? [])];
  if (t.ecosystem === 'pypi') {
    const scripts: string[] = JSON.parse(/SCRIPTS (.*)$/m.exec(r.out)?.[1] ?? '[]');
    const bin = (s: string) => `${APP}/venv/bin/${s}`;
    if (t.command) {
      if (!scripts.includes(t.command)) return fail(`runtime command ${t.command} is not a console script of the package (${scripts.join(', ') || 'none'})`);
      entry = bin(t.command);
    } else if (leading[0] && scripts.includes(leading[0])) entry = bin(leading.shift()!);
    else entry = entry && entry !== '-' ? bin(entry) : undefined;
  }
  if (!entry) return fail('no entry point found');
  const image = imageTag(slug(t), t.version.replace(/[^a-z0-9._-]/gi, '_'), PLATFORM);
  const c = spawnSync('docker', ['commit', name, image], { encoding: 'utf8' });
  rmf(name);
  return c.status === 0 ? { image, entry, leading, python: imageKey === 'pypi-3.13' ? '3.13' : imageKey === 'pypi-3.14' ? '3.14' : imageKey === 'pypi' ? '3.12' : null } : { error: `commit failed: ${c.stderr.slice(-200)}` };
}

/** Run phase: no network, no mounts, every limit; initialize and tools/list only. */
async function runOnce(image: string, entry: string, args: string[], readOnly: boolean, env: Record<string, string> = {}) {
  const name = `og-run-${process.pid}-${Date.now()}`;
  const envFlags = Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
  const child = spawn('docker', ['run', '-i', '--rm', '--name', name, ...runFlags(readOnly), ...platformArgs(PLATFORM), ...envFlags, '--entrypoint', entry, image, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.on('error', () => {});
  const kill = setTimeout(() => spawnSync('docker', ['kill', name], { stdio: 'ignore' }), RUN_TIMEOUT_MS + 5000);
  try {
    return await handshake(child, RUN_TIMEOUT_MS);
  } finally {
    clearTimeout(kill);
    child.stdin.end();
    rmf(name);
    child.kill('SIGKILL');
  }
}

/**
 * Which attempt a row reports. The writable retry is used when it answers
 * initialize. When it fails too, the row reports the read-only attempt as
 * before, and the writable attempt's failure and stderr are kept beside it.
 */
export function settleAttempts(ro: Result, w?: Result): { used: Result; rootfs: 'read-only' | 'writable' | null; writable?: WritableAttempt } {
  if (ro.funnel.initialized) return { used: ro, rootfs: 'read-only' };
  if (w?.funnel.initialized) return { used: w, rootfs: 'writable' };
  if (!w) return { used: ro, rootfs: null };
  return { used: ro, rootfs: null, writable: { failure: w.error ?? null, stderrTail: w.stderrTail, stderrRedactions: w.stderrRedactions, stderrAtCap: w.stderrAtCap, stderrRedactionNotes: w.stderrRedactionNotes } };
}

export async function harness(t: Target, keepImage = false): Promise<Row> {
  const row: Row = { label: t.label, ecosystem: t.ecosystem, package: t.package, version: t.version, built: false, started: false, initialized: false, listed: false, tools: 0, rootfs: null, failedAt: null, failure: null, toolList: [], seconds: { install: 0, run: 0 } };
  let t0 = Date.now();
  const inst = await install(t);
  row.seconds.install = Math.round((Date.now() - t0) / 1000);
  if ('error' in inst) return { ...row, failedAt: 'container built', failure: inst.error, missing: missingTool(inst.error) };
  row.built = true;
  row.python = inst.python;
  const args = [...inst.leading, ...t.args];
  t0 = Date.now();
  try {
    const ro = await runOnce(inst.image, inst.entry, args, true, t.env);
    const w = ro.funnel.initialized ? undefined : await runOnce(inst.image, inst.entry, args, false, t.env);
    const settled = settleAttempts(ro, w);
    const r = settled.used;
    row.rootfs = settled.rootfs;
    if (settled.writable) row.writableAttempt = settled.writable;
    // Docker exits 125-127 when the entry point cannot be run at all.
    const notStarted = /exited \((125|126|127)\)/.test(r.error ?? '');
    Object.assign(row, {
      started: !notStarted,
      initialized: r.funnel.initialized,
      listed: r.funnel.listed,
      tools: r.funnel.tools,
      serverInfo: r.serverInfo,
      protocolVersion: r.protocolVersion,
      toolList: r.tools,
      stderrTail: r.stderrTail,
      stderrRedactions: r.stderrRedactions,
      stderrAtCap: r.stderrAtCap,
      stderrRedactionNotes: r.stderrRedactionNotes,
    });
    if (!r.funnel.initialized) row.rootfs = null;
    row.failedAt = notStarted ? 'process started' : !r.funnel.initialized ? 'responded to initialize' : !r.funnel.listed ? 'answered tools/list' : r.funnel.tools === 0 ? 'returned at least one tool' : null;
    row.failure = row.failedAt ? (r.error ?? 'no tools') : null;
    row.missing = row.failedAt ? missingTool(`${r.error ?? ''}\n${r.stderrTail ?? ''}`) : null;
  } finally {
    row.seconds.run = Math.round((Date.now() - t0) / 1000);
    if (!keepImage) spawnSync('docker', ['rmi', '-f', inst.image], { stdio: 'ignore' });
  }
  return row;
}

export function funnel(rows: Row[]) {
  return {
    sampled: rows.length,
    'launch command derived': rows.filter((r) => r.failedAt !== 'launch command derived').length,
    'container built': rows.filter((r) => r.built).length,
    'process started': rows.filter((r) => r.started).length,
    'responded to initialize': rows.filter((r) => r.initialized).length,
    'answered tools/list': rows.filter((r) => r.listed).length,
    'returned at least one tool': rows.filter((r) => r.tools > 0).length,
  };
}

async function head(eco: 'pypi' | 'npm') {
  const date = String(readSnapshot().header.finished).slice(0, 10);
  buildBases(`${DATA}base-images-${date}.json`);
  const targets = readFileSync(`${DATA}launch-${eco}-${date}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const file = `${DATA}harness-${eco}-${date}.jsonl`;
  const done = new Set(existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).package) : []);
  for (const t of targets) {
    if (done.has(t.package)) continue;
    const meta = { heads: t.heads, rank: t.rank, server: t.server, args: t.launch.args ?? null, envKeys: Object.keys(t.launch.env ?? {}), stderrCap: STDERR_CAP };
    let r: Row;
    if (!t.launch.ok) r = { label: t.package, ecosystem: eco, package: t.package, version: t.version ?? '', built: false, started: false, initialized: false, listed: false, tools: 0, rootfs: null, failedAt: 'launch command derived', failure: t.launch.reason, toolList: [], seconds: { install: 0, run: 0 } };
    else {
      const install = interpretRuntime(eco, t.runtimeArguments ?? [], t.identifier, t.version);
      Object.assign(meta, { install });
      r = await harness({ label: t.package, ecosystem: eco, package: t.identifier, version: t.version, args: t.launch.args, env: t.launch.env, ...install });
    }
    appendFileSync(file, JSON.stringify({ ...r, package: t.package, ...meta, ran: new Date().toISOString() }) + '\n');
    console.error(`${t.package}: ${r.failedAt ? `stopped at "${r.failedAt}"` : `${r.tools} tools`}`);
  }
  const rows: Row[] = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  console.log(JSON.stringify(funnel(rows), null, 2));
}

/** The first-pass stages a re-run repeats (METHODOLOGY.md section 8, "Stored stderr"). */
export const RERUN_STAGES = ['container built', 'responded to initialize'];

/**
 * Re-run only the rows of a head that failed at RERUN_STAGES, at the
 * current stderr cap, into harness-<eco>-rerun-<date>.jsonl. The first pass
 * is read, never written. Resumable: rows already re-run are skipped.
 */
async function rerun(eco: 'pypi' | 'npm') {
  const date = String(readSnapshot().header.finished).slice(0, 10);
  // Recorded apart from the first pass, so the two can be compared and the first record is never rewritten.
  buildBases(`${DATA}base-images-${eco}-rerun-${date}.json`);
  const first = readFileSync(`${DATA}harness-${eco}-${date}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const failed = new Set(first.filter((r) => RERUN_STAGES.includes(r.failedAt)).map((r) => r.package));
  const targets = readFileSync(`${DATA}launch-${eco}-${date}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => failed.has(t.package));
  const file = `${DATA}harness-${eco}-rerun-${date}.jsonl`;
  const done = new Set(existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).package) : []);
  console.error(`${failed.size} first-pass failures at ${RERUN_STAGES.join(' or ')}; ${done.size} already re-run`);
  for (const t of targets) {
    if (done.has(t.package)) continue;
    const install = interpretRuntime(eco, t.runtimeArguments ?? [], t.identifier, t.version);
    const meta = { heads: t.heads, rank: t.rank, server: t.server, args: t.launch.args ?? null, envKeys: Object.keys(t.launch.env ?? {}), install, stderrCap: STDERR_CAP };
    const r = await harness({ label: t.package, ecosystem: eco, package: t.identifier, version: t.version, args: t.launch.args, env: t.launch.env, ...install });
    appendFileSync(file, JSON.stringify({ ...r, package: t.package, ...meta, ran: new Date().toISOString() }) + '\n');
    console.error(`${t.package}: ${r.failedAt ? `stopped at "${r.failedAt}"` : `${r.tools} tools`}`);
  }
}

/**
 * Re-runs named packages from the committed launch file, unchanged, into a
 * separate file: the architecture check runs them with OVERGRANT_BENCH_PLATFORM
 * set. Rows record the platform; nothing is written to the head files.
 *   node dist/bench/harness.js --recheck npm <out name> <package>...
 */
async function recheck(eco: 'pypi' | 'npm', out: string, packages: string[]) {
  const date = String(readSnapshot().header.finished).slice(0, 10);
  const arch = PLATFORM ? PLATFORM.split('/').pop() : 'native';
  buildBases(`${DATA}base-images-${eco}-${arch}-${date}.json`);
  const targets = readFileSync(`${DATA}launch-${eco}-${date}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const file = `${DATA}${out}`;
  for (const pkg of packages) {
    const t = targets.find((x) => x.package === pkg);
    if (!t || !t.launch.ok) throw new Error(`${pkg}: not a launchable target in launch-${eco}-${date}.jsonl`);
    const install = interpretRuntime(eco, t.runtimeArguments ?? [], t.identifier, t.version);
    const r = await harness({ label: t.package, ecosystem: eco, package: t.identifier, version: t.version, args: t.launch.args, env: t.launch.env, ...install });
    appendFileSync(file, JSON.stringify({ ...r, package: t.package, heads: t.heads, rank: t.rank, platform: PLATFORM ?? 'native', stderrCap: STDERR_CAP, ran: new Date().toISOString() }) + '\n');
    console.error(`${t.package} [${PLATFORM ?? 'native'}]: ${r.failedAt ? `stopped at "${r.failedAt}"` : `${r.tools} tools`}`);
  }
}

async function main() {
  const h = process.argv.indexOf('--head');
  if (h > 0) return head(process.argv[h + 1] as 'pypi' | 'npm');
  const rc = process.argv.indexOf('--recheck');
  if (rc > 0) return recheck(process.argv[rc + 1] as 'pypi' | 'npm', process.argv[rc + 2]!, process.argv.slice(rc + 3));
  const rr = process.argv.indexOf('--rerun-failures');
  if (rr > 0) return rerun(process.argv[rr + 1] as 'pypi' | 'npm');
  if (!process.argv.includes('--dry-run')) {
    console.error('usage: node dist/bench/harness.js --dry-run | --head pypi|npm | --rerun-failures pypi|npm | --recheck pypi|npm <out> <package>...');
    process.exit(2);
  }
  buildBases();
  const rows: Row[] = [];
  for (const t of DRY_RUN) {
    const r = await harness(t);
    rows.push(r);
    console.error(`${t.label}: ${r.failedAt ? `stopped at "${r.failedAt}": ${r.failure}` : `${r.tools} tools, rootfs ${r.rootfs}`} (install ${r.seconds.install} s, run ${r.seconds.run} s)`);
  }
  const out = { kind: 'overgrant-harness-dry-run/0', note: 'A test of the harness on a hand-picked set (METHODOLOGY.md section 7). Not a benchmark result.', images: IMAGES, ran: new Date().toISOString(), funnel: funnel(rows), rows };
  writeFileSync(`${DATA}harness-dry-run-${out.ran.slice(0, 10)}.json`, JSON.stringify(out, null, 2) + '\n');
  console.log(JSON.stringify(out.funnel, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();

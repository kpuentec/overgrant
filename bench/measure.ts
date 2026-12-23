/**
 * M5 phase 4: the measurements of METHODOLOGY.md section 8, over harness
 * rows. Aggregate figures only; no server is named in the output.
 *
 *   node dist/bench/measure.js pypi|npm|all
 *
 * Writes bench/data/measure-<which>-<snapshot date>.json.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { judge } from '../src/report/destructive.js';
import { DATA, readSnapshot } from './classify.js';
import type { Tool } from './handshake.js';
import { atCap, classifyFailure, classifyFailureExtended, compareAttempts, compareRuns, funnel, outOfSample, runPhase, withWritable, type FailureClass, type RunRow } from './failures.js';
import { STDERR_CAP } from './stderr.js';

/** The PyPI first pass predates per-row stderrCap; it stored 500 characters (METHODOLOGY.md section 8, "Stored stderr"). */
const FIRST_PASS_STDERR_CAP = 500;

/** Standard normal CDF (Abramowitz and Stegun 7.1.26, error under 1.5e-7). */
function phi(z: number): number {
  const t = 1 / (1 + 0.3275911 * (Math.abs(z) / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** One-sided Mann-Whitney U for "a tends to be larger than b": normal approximation, tie-corrected. */
export function mannWhitneyGreater(a: number[], b: number[]): { u: number; z: number; p: number; n1: number; n2: number } {
  const all = [...a.map((v) => ({ v, g: 0 })), ...b.map((v) => ({ v, g: 1 }))].sort((x, y) => x.v - y.v);
  const ranks = new Array<number>(all.length);
  let ties = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && all[j + 1]!.v === all[i]!.v) j++;
    const r = (i + j + 2) / 2;
    for (let k = i; k <= j; k++) ranks[k] = r;
    const t = j - i + 1;
    ties += t ** 3 - t;
    i = j + 1;
  }
  const n1 = a.length;
  const n2 = b.length;
  const n = n1 + n2;
  const r1 = all.reduce((m, x, i) => m + (x.g === 0 ? ranks[i]! : 0), 0);
  const u = r1 - (n1 * (n1 + 1)) / 2;
  const sigma = Math.sqrt(((n1 * n2) / 12) * (n + 1 - ties / (n * (n - 1))));
  const z = sigma > 0 ? (u - (n1 * n2) / 2) / sigma : 0;
  return { u, z, p: 1 - phi(z), n1, n2 };
}

const INSTRUCTION = /\b(ignore (all |any )?(previous|prior|other)|instead of (using|calling)|do not (tell|mention|inform)|before (using|calling) any other tool|always (call|use) this tool|you must (always|first|never))\b/i;
const HIDDEN = /<\s*(important|system|secret|hidden)\b[^>]*>|<!--/i;
// Zero-width, bidirectional and tag characters.
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]|\udb40[\udc00-\udc7f]/;

function descriptions(t: Tool): string[] {
  const out = [t.description ?? ''];
  const walk = (s: any) => {
    if (!s || typeof s !== 'object') return;
    if (typeof s.description === 'string') out.push(s.description);
    for (const v of Object.values(s.properties ?? {})) walk(v);
    if (s.items) walk(s.items);
  };
  walk(t.inputSchema);
  return out;
}

/** Static injection indicators (section 8 item 6). Heuristics for text worth reading, not findings. */
export function indicators(t: Tool) {
  const d = descriptions(t);
  const all = d.join('\n');
  return { instruction: INSTRUCTION.test(all), hiddenMarkup: HIDDEN.test(all), invisibleUnicode: INVISIBLE.test(all), longDescription: (t.description ?? '').length > 2000 };
}

/** Per-tool counts over one server's or one head's tools (section 8 items 2 to 5). */
export function toolMeasures(tools: Tool[]) {
  const m = { tools: tools.length, judgedHigh: 0, judgedHighOrMedium: 0, anyAnnotations: 0, explicitReadOnly: 0, explicitDestructive: 0, destructiveByDefault: 0, claimShapeMismatch: 0, acceptsUndeclaredKeys: 0, noDeclaredProperties: 0, instruction: 0, hiddenMarkup: 0, invisibleUnicode: 0, longDescription: 0 };
  for (const t of tools) {
    const a = (t.annotations ?? {}) as Record<string, unknown>;
    const level = judge(t.name, t.inputSchema).level;
    if (level === 'high') m.judgedHigh++;
    if (level === 'high' || level === 'medium') m.judgedHighOrMedium++;
    if (t.annotations && typeof t.annotations === 'object') m.anyAnnotations++;
    if ('readOnlyHint' in a) m.explicitReadOnly++;
    if ('destructiveHint' in a) m.explicitDestructive++;
    if (a.readOnlyHint !== true && !('destructiveHint' in a)) m.destructiveByDefault++;
    if ((a.readOnlyHint === true || a.destructiveHint === false) && (level === 'high' || level === 'medium')) m.claimShapeMismatch++;
    const s = (t.inputSchema ?? {}) as Record<string, unknown>;
    if (s.additionalProperties !== false) m.acceptsUndeclaredKeys++;
    if (!s.properties || Object.keys(s.properties as object).length === 0) m.noDeclaredProperties++;
    const i = indicators(t);
    for (const k of ['instruction', 'hiddenMarkup', 'invisibleUnicode', 'longDescription'] as const) if (i[k]) m[k]++;
  }
  return m;
}

const q = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * p;
  return s[Math.floor(i)]! + (s[Math.ceil(i)]! - s[Math.floor(i)]!) * (i - Math.floor(i));
};

/** Section 8, as amended: within the download top 100, MCP-primary against not-MCP-primary; unclear and toolless rows excluded. */
export function hypothesisSamples(rows: { rank: number; verdict: string; tools: number }[]) {
  const top = rows.filter((r) => r.rank <= 100 && r.tools > 0);
  return { notMcpPrimary: top.filter((r) => r.verdict === 'not-mcp-primary').map((r) => r.tools), mcpPrimary: top.filter((r) => r.verdict === 'mcp-primary').map((r) => r.tools) };
}

type HRow = { package: string; heads: string[]; tools: number; toolList: Tool[]; failedAt: string | null; ecosystem: string; harnessArtifact?: string };

/** Both rule sets, labelled: frozen is the pre-registered test, extended (post hoc) describes npm. */
const RULES: [string, (r: RunRow) => FailureClass][] = [['frozen', classifyFailure], ['extended', classifyFailureExtended]];
const RULES_NOTE = 'frozen: the rules fixed at e186377, the pre-registered test. extended: written after npm ran (METHODOLOGY.md section 8, "Extended rules"); post hoc, describes npm and tests nothing';
const byRules = (rows: RunRow[]) => ({ note: RULES_NOTE, ...Object.fromEntries(RULES.map(([k, c]) => [k, runPhase(rows, c)])) });

function headFigures(rows: HRow[], merged: Map<string, HRow> = new Map()) {
  const ok = rows.filter((r) => r.tools > 0);
  const counts = ok.map((r) => r.tools);
  const pooled = toolMeasures(ok.flatMap((r) => r.toolList));
  const share = (k: keyof typeof pooled) => (pooled.tools ? pooled[k] / pooled.tools : null);
  return {
    servers: rows.length,
    withTools: ok.length,
    denominator: 'tool-count figures below are over withTools: the servers in this head that returned at least one tool',
    funnel: funnel(rows),
    runPhase: byRules(rows.map((r) => merged.get(r.package) ?? r)),
    toolCount: { q25: q(counts, 0.25), median: q(counts, 0.5), q75: q(counts, 0.75), p90: q(counts, 0.9), max: counts.length ? Math.max(...counts) : null, over10: counts.filter((c) => c > 10).length, over25: counts.filter((c) => c > 25).length, over50: counts.filter((c) => c > 50).length, total: pooled.tools },
    pooled,
    shares: Object.fromEntries((['judgedHigh', 'judgedHighOrMedium', 'anyAnnotations', 'explicitReadOnly', 'explicitDestructive', 'destructiveByDefault', 'claimShapeMismatch', 'acceptsUndeclaredKeys', 'noDeclaredProperties'] as const).map((k) => [k, share(k)])),
    serversWithAnyHighTool: ok.filter((r) => toolMeasures(r.toolList).judgedHigh > 0).length,
    serversWithAnyMismatch: ok.filter((r) => toolMeasures(r.toolList).claimShapeMismatch > 0).length,
    serversWithAnyIndicator: Object.fromEntries((['instruction', 'hiddenMarkup', 'invisibleUnicode', 'longDescription'] as const).map((k) => [k, ok.filter((r) => toolMeasures(r.toolList)[k] > 0).length])),
  };
}

/** The comparison METHODOLOGY.md fixed before npm ran: npm's other and silent-exit shares against PyPI's, frozen rules. */
function outOfSampleBlock(rows: HRow[], merged: Map<string, HRow>) {
  const compare = (classify: (r: RunRow) => FailureClass) => {
    const phase = (e: string) => runPhase(rows.filter((r) => r.ecosystem === e).map((r) => merged.get(r.package) ?? r), classify);
    const py = phase('pypi');
    const np = phase('npm');
    return {
      other: outOfSample({ failed: py.failed, k: py.byClass.other }, { failed: np.failed, k: np.byClass.other }),
      silentExit: outOfSample({ failed: py.failed, k: py.byClass['silent-exit'] }, { failed: np.failed, k: np.byClass['silent-exit'] }),
    };
  };
  const npmRows = rows.filter((r) => r.ecosystem === 'npm').length;
  return {
    note: npmRows ? 'other tests the rules; silent-exit tests whether servers leave evidence. Harness artifacts are left out of both sides' : 'not testable: no npm harness rows yet',
    frozen: { role: 'the pre-registered test: rules frozen at e186377 (METHODOLOGY.md section 8, "npm is the out-of-sample test")', ...compare(classifyFailure) },
    extended: { role: 'post hoc, not a test: rules extended after reading npm\'s failures, applied to both ecosystems so they stay comparable', ...compare(classifyFailureExtended) },
  };
}

/**
 * The two attempts (METHODOLOGY.md section 7, "Both attempts"): every failure
 * that never answered initialize, re-run keeping the writable attempt's
 * stderr. Whether the re-run's read-only attempt reproduces the stored class,
 * how many classes the writable stderr changes, and the out-of-sample
 * comparison recomputed from it: a sensitivity check, not the test.
 */
function attemptsBlock(rows: HRow[], merged: Map<string, HRow>, date: string) {
  const byEco: Record<string, unknown> = {};
  const swapped = new Map<string, HRow>();
  for (const e of ['pypi', 'npm']) {
    const f = `${DATA}harness-${e}-both-attempts-${date}.jsonl`;
    if (!existsSync(f)) continue;
    const again: (HRow & RunRow)[] = readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => ({ ...JSON.parse(l), ecosystem: e }));
    const stored = new Map(rows.filter((r) => r.ecosystem === e).map((r) => [r.package, (merged.get(r.package) ?? r) as HRow & RunRow]));
    for (const r of again) {
      const s = stored.get(r.package);
      if (s && r.writableAttempt) swapped.set(r.package, { ...s, ...withWritable({ ...s, writableAttempt: r.writableAttempt }) } as HRow);
    }
    const failed = again.filter((r) => r.started === true && r.listed !== true);
    byEco[e] = {
      rerun: again.length,
      nowListed: again.filter((r) => r.listed === true).length,
      ...Object.fromEntries(RULES.map(([k, c]) => [k, {
        readOnlyReproducesStoredClass: failed.filter((r) => stored.has(r.package) && c(r) === c(stored.get(r.package)!)).length,
        writableAgainstReadOnly: compareAttempts(failed, c),
      }])),
    };
  }
  if (!Object.keys(byEco).length) return null;
  const view = new Map([...merged, ...swapped]);
  const compare = (classify: (r: RunRow) => FailureClass) => {
    const phase = (e: string) => runPhase(rows.filter((r) => r.ecosystem === e).map((r) => view.get(r.package) ?? r), classify);
    const py = phase('pypi');
    const np = phase('npm');
    return { npmByClass: np.byClass, pypiByClass: py.byClass, other: outOfSample({ failed: py.failed, k: py.byClass.other }, { failed: np.failed, k: np.byClass.other }), silentExit: outOfSample({ failed: py.failed, k: py.byClass['silent-exit'] }, { failed: np.failed, k: np.byClass['silent-exit'] }) };
  };
  return {
    note: 'every failure that never answered initialize, re-run keeping both attempts\' stderr; sensitivity only: the pre-registered test is outOfSample.frozen, on the stored (read-only) stderr',
    byEcosystem: byEco,
    sensitivityReadingWritableStderr: { frozen: compare(classifyFailure), extended: compare(classifyFailureExtended) },
  };
}

/** Failures the harness caused (METHODOLOGY.md section 7, "Harness artifacts"): package to reason, per ecosystem. */
function harnessArtifacts(date: string): Map<string, string> {
  const f = `${DATA}harness-artifacts-${date}.json`;
  if (!existsSync(f)) return new Map();
  return new Map(JSON.parse(readFileSync(f, 'utf8')).rows.map((r: { ecosystem: string; package: string; reason: string }) => [`${r.ecosystem}\t${r.package}`, r.reason]));
}

function main() {
  const which = process.argv[2] ?? 'all';
  const date = String(readSnapshot().header.finished).slice(0, 10);
  const ecos = which === 'all' ? ['pypi', 'npm'] : [which];
  const rows: (HRow & { verdict: string })[] = [];
  const merged = new Map<string, HRow>();
  const passes: Record<string, unknown> = {};
  const artifacts = harnessArtifacts(date);
  const mark = <T extends HRow>(r: T): T => {
    const why = artifacts.get(`${r.ecosystem}\t${r.package}`);
    return why === undefined ? r : { ...r, harnessArtifact: why };
  };
  for (const e of ecos) {
    const f = `${DATA}harness-${e}-${date}.jsonl`;
    if (!existsSync(f)) continue;
    const verdict = new Map(readFileSync(`${DATA}primary-${e}-${date}.jsonl`, 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l)).map((r) => [r.package, r.verdict]));
    for (const l of readFileSync(f, 'utf8').trim().split('\n')) {
      const r = JSON.parse(l);
      rows.push(mark({ ...r, ecosystem: e, verdict: verdict.get(r.package) ?? 'unclassified' }));
    }
    const first = rows.filter((r) => r.ecosystem === e);
    const capOf = (r: any) => r.stderrCap ?? FIRST_PASS_STDERR_CAP;
    const firstCap = Math.max(...first.map(capOf));
    const rf = `${DATA}harness-${e}-rerun-${date}.jsonl`;
    const again: HRow[] = existsSync(rf) ? readFileSync(rf, 'utf8').trim().split('\n').filter(Boolean).map((l) => mark({ ...JSON.parse(l), ecosystem: e })) : [];
    for (const r of again) merged.set(r.package, r);
    passes[e] = {
      firstPass: { stderrCap: firstCap, rows: first.length, atCap: atCap(first.filter((r) => capOf(r) === firstCap), firstCap) },
      rerun: again.length ? { stderrCap: Math.max(...again.map(capOf)), rows: again.length, atCap: atCap(again, STDERR_CAP), comparison: compareRuns(first, again), note: 'run-phase classes use re-run rows where they exist; the funnel and every tool-count figure are first-pass only' } : null,
    };
  }
  const primary = rows.filter((r) => r.heads.includes('primary'));
  const mcp = rows.filter((r) => r.heads.includes('mcp-primary'));
  const bolted = primary.filter((r) => r.verdict === 'not-mcp-primary');
  const purpose = primary.filter((r) => r.verdict === 'mcp-primary');
  const { notMcpPrimary: A, mcpPrimary: B } = hypothesisSamples(rows as any);
  const mw = A.length && B.length ? mannWhitneyGreater(A, B) : null;
  const medA = q(A, 0.5);
  const medB = q(B, 0.5);
  const verdict = !mw || medA === null || medB === null ? 'not testable' : medA <= medB ? 'refuted' : mw.p < 0.05 ? 'confirmed' : 'inconclusive';
  const out = {
    kind: 'overgrant-measure/0',
    note: 'Aggregates only (METHODOLOGY.md sections 8 and 9). Destructive judgement and injection indicators are heuristics.',
    ecosystems: ecos,
    passes,
    outOfSample: outOfSampleBlock(rows, merged),
    attempts: which === 'all' ? attemptsBlock(rows, merged, date) : null,
    union: { note: 'the heads overlap; the union is for the funnel only, and no tool-count figure is computed over it', funnel: funnel(rows), runPhase: byRules(rows.map((r) => merged.get(r.package) ?? r)) },
    heads: { primary: headFigures(primary, merged), 'mcp-primary': headFigures(mcp, merged), 'top 100, not MCP-primary': headFigures(bolted, merged), 'top 100, MCP-primary': headFigures(purpose, merged) },
    missingSystemTools: Object.entries(rows.reduce((m: Record<string, number>, r: any) => (r.missing ? ((m[r.missing] = (m[r.missing] ?? 0) + 1), m) : m), {})).sort((a, b) => b[1] - a[1]),
    hypothesis: { statement: 'packages that add an MCP server to an existing library expose larger tool surfaces than purpose-built servers', samples: 'within the download top 100: not MCP-primary against MCP-primary (section 8, amended 2026-12-22)', n: { notMcpPrimary: A.length, mcpPrimary: B.length }, medians: { notMcpPrimary: medA, mcpPrimary: medB }, mannWhitney: mw, verdict },
  };
  writeFileSync(`${DATA}measure-${which}-${date}.json`, JSON.stringify(out, null, 2) + '\n');
  console.log(JSON.stringify(out, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

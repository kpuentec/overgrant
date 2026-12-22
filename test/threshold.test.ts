/**
 * M4 phase 3: the prefix evidence threshold as a measured experiment.
 * Two estimators (docs/DESIGN.md A2): raw counts with a coarse tier, and the
 * Good-Turing missing mass with session-days as the unit. Both are swept
 * against the scorer, and the predicted chance of breakage is checked
 * against observed held-out breakage.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Capturer } from '../src/record/capture.js';
import { derive, missingMass, type SessionInput } from '../src/policy/derive.js';
import { calibrate, optimum, sweep } from '../src/score/sweep.js';
import { listCases, loadCase, scoringCase } from '../src/score/corpus.js';
import { loadPolicy } from '../src/score/policy.js';
import { scoreCase } from '../src/score/score.js';
import { runCli } from './helpers.js';

const CORPUS = fileURLToPath(new URL('../../corpus', import.meta.url));
const cap = new Capturer(Buffer.alloc(32, 7));
const close = (a: number | null | undefined, b: number | null | undefined, what: string) => assert.ok(a != null && b != null && Math.abs(a - b) < 1e-9, `${what}: ${a} != ${b}`);

function session(day: string, calls: [string, Record<string, unknown>][]): SessionInput {
  const tools = [...new Set(calls.map(([t]) => t))];
  const events: any[] = [
    { ts: `${day}T10:00:00.000Z`, type: 'session_start' },
    { ts: `${day}T10:00:00.000Z`, type: 'tools_list', direction: 'server->client', id: 50, tools: tools.map((name) => ({ name, inputSchema: { type: 'object' }, fingerprint: name })), serverOrder: tools, fingerprint: tools.join(','), pages: 1 },
  ];
  calls.forEach(([tool, args], i) => {
    events.push({ ts: `${day}T10:00:0${i + 1}.000Z`, type: 'tool_call', direction: 'client->server', id: 100 + i, tool, arguments: cap.capture(args) });
    events.push({ ts: `${day}T10:00:0${i + 1}.000Z`, type: 'tool_result', direction: 'server->client', id: 100 + i, tool, final: true, outcome: 'succeeded' });
  });
  return { events };
}
const read = (path: string): [string, Record<string, unknown>] => ['read', { path }];

test('missing mass: species seen in exactly one session-day over (session-day, species) incidences, repeats within a day counted once', () => {
  close(missingMass([['d1', 'a'], ['d2', 'b']]).estimate, 1, 'each child once');
  close(missingMass([['d1', 'a'], ['d1', 'b'], ['d2', 'a'], ['d2', 'b']]).estimate, 0, 'the same two every day');
  close(missingMass([['d1', 'a'], ['d2', 'a'], ['d2', 'b']]).estimate, 1 / 3, 'one new of three');
  close(missingMass([['d1', 'a'], ['d1', 'a'], ['d1', 'a'], ['d2', 'b']]).estimate, 1, 'forty reads in one day are one');
  assert.equal(missingMass([]).estimate, null);
});

test('good-turing: a directory whose children are re-read every day looks closed, one with new children each day looks open', () => {
  const rereads = [session('2026-01-01', [read('/c/app.toml'), read('/c/log.toml')]), session('2026-01-02', [read('/c/log.toml'), read('/c/app.toml')])];
  const newEach = [session('2026-01-01', [read('/s/a.ts')]), session('2026-01-02', [read('/s/b.ts')])];
  const pref = (s: SessionInput[], tau: number) => derive(s, { phase: 'prefix', prefixRule: { estimator: 'good-turing', minMissingMass: tau } }).tools[0]!.slots[0]!;
  assert.deepEqual(pref(rereads, 0).prefixes!.map((p) => [p.prefix, p.missingMass]), [['/c', 0]], 'tau 0 is the gates alone');
  assert.equal(pref(rereads, 0.5).prefixes, undefined, 'closed: stays a literal set');
  assert.deepEqual(pref(newEach, 0.5).prefixes!.map((p) => [p.prefix, p.missingMass]), [['/s', 1]]);
  // The fixed gates hold under any threshold.
  assert.equal(pref([session('2026-01-01', [read('/s/a.ts'), read('/s/b.ts')])], 0).prefixes, undefined, 'one session-day');
});

test('counts: children and session-days thresholds, never below the fixed gates', () => {
  const s = [session('2026-01-01', [read('/s/a.ts'), read('/s/b.ts')]), session('2026-01-02', [read('/s/c.ts')])];
  const pref = (k: number, m: number) => derive(s, { phase: 'prefix', prefixRule: { estimator: 'counts', minChildren: k, minSessionDays: m } }).tools[0]!.slots[0]!.prefixes;
  assert.equal(pref(3, 2)![0]!.prefix, '/s');
  assert.equal(pref(4, 2), undefined);
  assert.equal(pref(3, 3), undefined);
  assert.throws(() => pref(1, 2), /gate/);
  assert.throws(() => pref(2, 1), /gate/);
});

test('confidence: every constrained slot reports a novelty rank, not a probability, and a coarse tier', () => {
  const s = [session('2026-01-01', [['log', { n: 10 }]]), session('2026-01-02', [['log', { n: 20 }]]), session('2026-01-03', [['log', { n: 10 }]])];
  const slot = derive(s).tools[0]!.slots[0]!;
  // 10 on two days, 20 on one: one singleton over three incidences.
  close(slot.confidence!.novelty, 1 / 3, 'novelty');
  assert.equal(slot.confidence!.rank, 'mixed');
  assert.equal(slot.confidence!.tier, 'moderate');
  assert.equal((slot.confidence as unknown as Record<string, unknown>).predictedBreakage, undefined, 'not presented as a probability');
  // Under a prefix, the prefix is the unit the rule admits.
  const p = derive([session('2026-01-01', [read('/s/a.ts')]), session('2026-01-02', [read('/s/b.ts')])], { phase: 'prefix' }).tools[0]!.slots[0]!;
  close(p.confidence!.novelty, 0, 'both reads fall under the one prefix, seen on two days');
  assert.equal(p.confidence!.rank, 'settled');
  // One session-day: every value is a singleton, so the estimate is always 1 and means nothing. Unrated.
  const one = derive([session('2026-01-01', [['log', { n: 10 }]])]).tools[0]!.slots[0]!;
  assert.equal(one.confidence!.rank, 'unrated');
});

test('known brittle: a literal set whose values keep changing is constrained, reported as brittle, never unconstrained', () => {
  const s = [session('2026-01-01', [['log', { n: 10 }]]), session('2026-01-02', [['log', { n: 20 }]])];
  const d = derive(s);
  const slot = d.tools[0]!.slots[0]!;
  assert.equal(slot.constraint, 'literal');
  assert.equal(slot.confidence!.rank, 'all-new');
  assert.equal(slot.confidence!.brittle, true);
  assert.deepEqual(d.brittle, ['log.n']);
  // The same value on both days is settled, not brittle.
  const settled = derive([session('2026-01-01', [['log', { n: 10 }]]), session('2026-01-02', [['log', { n: 10 }]])]);
  assert.equal(settled.tools[0]!.slots[0]!.confidence!.brittle, false);
  assert.deepEqual(settled.brittle, []);
});

test('optimum: the best point on a sweep, and whether it sits at the minimum threshold', () => {
  const pts = (bs: number[], os: number[]) => bs.map((b, i) => ({ threshold: String(i), breakageHeldOut: b, overGrantValue: os[i]! }));
  assert.deepEqual(optimum(pts([0.2, 0.3, 0.6], [0, 0, 0])), { index: 0, atMinimum: true });
  assert.deepEqual(optimum(pts([0.2, 0.2, 0.6], [0.1, 0, 0])), { index: 1, atMinimum: false });
  // A tie goes to the higher (more conservative) threshold.
  assert.deepEqual(optimum(pts([0.2, 0.2], [0, 0])), { index: 1, atMinimum: false });
});

const cases = listCases(CORPUS).map((n) => loadCase(join(CORPUS, 'cases', n))).filter((c) => !c.meta.fixture);

test('sweep on the corpus: the threshold gates prefixes and ranges together, so the sweep runs in phase tuned; the minimum is the fixed gates, the top is the floor', () => {
  const s = sweep(cases);
  assert.equal(s.phase, 'tuned');
  // The ports case earns a range at every threshold up to its novelty, 1.
  assert.ok(s.goodTuring.points.every((p) => (p.threshold.startsWith('missing mass > 1') ? p.ranges === 0 : p.ranges! > 0)), JSON.stringify(s.goodTuring.points.map((p) => p.ranges)));
  for (const e of [s.counts, s.goodTuring]) {
    const lo = e.points[0]!;
    const hi = e.points[e.points.length - 1]!;
    close(lo.recall, s.gates!.recall, `${e.estimator} minimum: recall`);
    close(lo.breakageHeldOut, s.gates!.breakageHeldOut, `${e.estimator} minimum: held-out`);
    assert.ok(lo.overGrantValue! >= 0.03 - 1e-9, `${e.estimator} minimum sees the wrong range: ${lo.overGrantValue}`);
    close(hi.recall, s.floor.recall, `${e.estimator} top: recall`);
    close(hi.breakageHeldOut, s.floor.breakageHeldOut, `${e.estimator} top: held-out`);
  }
});

test('ranking check on the corpus: observed held-out novelty by novelty rank, not a calibration', () => {
  const c = calibrate(cases, { estimator: 'good-turing', minMissingMass: 0 });
  assert.ok(c.slots.length > 0);
  for (const s of c.slots) {
    assert.ok(s.novelty >= 0 && s.novelty <= 1);
    assert.ok(s.observed >= 0 && s.observed <= 1);
  }
  assert.deepEqual(c.ranks.map((r) => r.rank), ['settled', 'mixed', 'all-new', 'unrated']);
  assert.equal(c.ranks.reduce((m, r) => m + r.slots, 0), c.slots.length);
  assert.equal((c as unknown as Record<string, unknown>).brier, undefined, 'no probability score for a rank');
});

test('overgrant score --sweep: both curves, the optimum and its diagnostic, and calibration', async () => {
  const r = await runCli(['score', '--sweep']);
  assert.equal(r.code, 0, r.stderr.toString());
  const t = r.stdout.toString();
  assert.match(t, /counts/);
  assert.match(t, /good-turing/);
  assert.match(t, /optimum/);
  assert.match(t, /ranking check/);
  assert.doesNotMatch(t, /predicted breakage|calibration/);
  const j = JSON.parse((await runCli(['score', '--sweep', '--json'])).stdout.toString());
  assert.equal(typeof j.counts.optimum.atMinimum, 'boolean');
  assert.equal(typeof j.goodTuring.optimum.atMinimum, 'boolean');
});

test('overgrant policy: the default phase is tuned; --phase picks the floor or phase 2; prefixes are rendered with their evidence', async () => {
  const { cpSync, mkdirSync } = await import('node:fs');
  const { tempDir } = await import('./helpers.js');
  const home = tempDir('overgrant-policy-phase-');
  mkdirSync(join(home, 'sessions'), { recursive: true });
  for (const n of ['1', '2']) cpSync(join(CORPUS, 'cases', 'named-files-not-a-prefix', 'sessions', `${n}.jsonl`), join(home, 'sessions', `named-${n}.jsonl`));
  const env = { OVERGRANT_HOME: home };
  const tuned = (await runCli(['policy'], { env })).stdout.toString();
  assert.match(tuned, /phase tuned: .*Good-Turing/);
  // The two config files are re-read on both days: missing mass 0, so the tuned rule keeps the literal set.
  assert.match(tuned, /path {2}one of 2: .*app\.toml.*logging\.toml/);
  assert.doesNotMatch(tuned, /^ {4}path {2}under /m, 'the pick is the literal set; the directory is only its looser alternative');
  const phase2 = (await runCli(['policy', '--phase', 'prefix'], { env })).stdout.toString();
  assert.match(phase2, /path {2}under \/private\/tmp\/ogc\/named-files-not-a-prefix\/w\/app\/config \(trace-only: 2 distinct children across 2 session-days, missing mass 0\.00\)/);
  const floor = (await runCli(['policy', '--phase', 'literal'], { env })).stdout.toString();
  assert.match(floor, /phase literal: literal sets only/);
  const bad = await runCli(['policy', '--phase', 'nope'], { env });
  assert.notEqual(bad.code, 0);
});

test('overgrant policy: constrained-but-brittle slots are listed as such, with their rank', async () => {
  const { cpSync, mkdirSync } = await import('node:fs');
  const { tempDir } = await import('./helpers.js');
  const home = tempDir('overgrant-policy-brittle-');
  mkdirSync(join(home, 'sessions'), { recursive: true });
  for (const n of ['1', '2']) cpSync(join(CORPUS, 'cases', 'branch-misclassification', 'sessions', `${n}.jsonl`), join(home, 'sessions', `b-${n}.jsonl`));
  const t = (await runCli(['policy'], { env: { OVERGRANT_HOME: home } })).stdout.toString();
  // Branch names: main, then feature/login and dev. New every session-day, and no structure helps an arbitrary string.
  assert.match(t, /CONSTRAINED, KNOWN BRITTLE  1 slot[\s\S]*\n  git_checkout\.branch_name\n/);
  assert.match(t, /branch_name {2}one of 3: "dev", "feature\/login", "main" {2}\[novelty all new; KNOWN BRITTLE; evidence thin\]/);
  // max_count was 10, then 20: tuned gives it its observed range instead.
  assert.match(t, /max_count {2}an integer from 10 to 20 \(observed range: 2 distinct values across 2 session-days, novelty 1\.00\)/);
  // Phase 2 has no ranges, so there max_count is brittle too.
  const p2 = (await runCli(['policy', '--phase', 'prefix'], { env: { OVERGRANT_HOME: home } })).stdout.toString();
  assert.match(p2, /max_count {2}one of 2: 10, 20 {2}\[novelty all new; KNOWN BRITTLE; evidence thin\]/);
});

// ---------------------------------------------------------------- numeric ranges (phase 3 amendment)

const logs = (pairs: [string, number, string?][]) =>
  pairs.map(([day, n, outcome]) => {
    const s = session(day, [['log', { n }]]);
    if (outcome) for (const e of s.events as any[]) if (e.type === 'tool_result') e.outcome = outcome;
    return s;
  });

test('range: a number slot whose values keep changing across two session-days becomes the observed range, never wider', () => {
  const d = derive(logs([['2026-01-01', 10], ['2026-01-02', 20]]), { phase: 'tuned' });
  const slot = d.tools[0]!.slots[0]!;
  assert.equal(slot.constraint, 'range');
  assert.deepEqual([slot.range!.minimum, slot.range!.maximum], [10, 20]);
  const p = loadPolicy(d.policy);
  const ok = (n: number) => p.decide({ tool: 'log', arguments: { n } }) === 'allow';
  assert.deepEqual([9, 10, 15, 20, 21].map(ok), [false, true, true, true, false], 'interpolates, never extrapolates');
  assert.equal(p.decide({ tool: 'log', arguments: { n: 15.5 } }), 'deny', 'integers stay integers');
  assert.equal(slot.confidence!.brittle, false, 'the range is the structure: no longer brittle');
  assert.deepEqual(d.brittle, []);
});

test('range gates: one session-day, one value, or values that recur stay a literal set; a failed call never contributes', () => {
  const kind = (ss: SessionInput[]) => derive(ss, { phase: 'tuned' }).tools[0]?.slots[0]?.constraint;
  assert.equal(kind([session('2026-01-01', [['log', { n: 10 }], ['log', { n: 20 }]])]), 'literal', 'one session-day');
  assert.equal(kind(logs([['2026-01-01', 10], ['2026-01-02', 10]])), 'literal', 'one value');
  const both = (day: string) => session(day, [['log', { n: 10 }], ['log', { n: 20 }]]);
  assert.equal(kind([both('2026-01-01'), both('2026-01-02')]), 'literal', 'the same two values on both days: settled');
  assert.equal(kind(logs([['2026-01-01', 10], ['2026-01-02', 20, 'tool_error']])), 'literal', 'the failed 20 grants nothing');
  // Ranges are phase 3: phase 2 keeps the literal set.
  assert.equal(derive(logs([['2026-01-01', 10], ['2026-01-02', 20]]), { phase: 'prefix' }).tools[0]!.slots[0]!.constraint, 'literal');
});

test('range on the corpus: the held-out max_count of 15 in branch-misclassification is admitted; in-sample breakage stays zero', () => {
  for (const c of cases) {
    const d = derive(c.meta.sessions.train.map((n) => ({ events: c.sessions.get(n)!.events })), { phase: 'tuned' });
    const s = scoreCase(scoringCase(c), 'tuned', loadPolicy(d.policy));
    assert.equal(s.breakageInSample.rate, 0, c.meta.name);
  }
  const c = cases.find((x) => x.meta.name === 'branch-misclassification')!;
  const p = loadPolicy(derive(c.meta.sessions.train.map((n) => ({ events: c.sessions.get(n)!.events })), { phase: 'tuned' }).policy);
  assert.equal(p.decide({ tool: 'git_log', arguments: { repo_path: `${c.meta.root}/w/repo`, max_count: 15 } }), 'allow');
});

test('case checker: a generalised slot with no deny probe fails the case (fetch.start_index typed identifier)', async () => {
  const { checkCase, buildProbes, generalisedSlots } = await import('../src/score/corpus.js');
  const { catalogue } = await import('../src/score/catalogue.js');
  const c = cases.find((x) => x.meta.name === 'fetch-paged')!;
  assert.deepEqual(checkCase(c), []);
  assert.ok(generalisedSlots(c).has('fetch.start_index'));
  const meta = structuredClone(c.meta);
  meta.slots['fetch.start_index'] = { type: 'identifier' };
  const x = { ...c, meta };
  x.probes = buildProbes(x, catalogue);
  assert.ok(checkCase(x).some((m) => /fetch\.start_index is generalised \(range in expected only; range derived in phase tuned\) but has no deny probe/.test(m)), checkCase(x).join('\n'));
});

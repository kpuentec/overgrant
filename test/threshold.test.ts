/**
 * M4 phase 3: the prefix evidence threshold as a measured experiment.
 * Two estimators (DESIGN.md A2): raw counts with a coarse tier, and the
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
import { listCases, loadCase } from '../src/score/corpus.js';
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

test('confidence: every constrained slot reports a predicted chance of breakage and a coarse tier', () => {
  const s = [session('2026-01-01', [['log', { n: 10 }]]), session('2026-01-02', [['log', { n: 20 }]]), session('2026-01-03', [['log', { n: 10 }]])];
  const slot = derive(s).tools[0]!.slots[0]!;
  // 10 on two days, 20 on one: one singleton over three incidences.
  close(slot.confidence!.predictedBreakage, 1 / 3, 'predicted breakage');
  assert.equal(slot.confidence!.tier, 'moderate');
  // Under a prefix, the prefix is the unit the rule admits.
  const p = derive([session('2026-01-01', [read('/s/a.ts')]), session('2026-01-02', [read('/s/b.ts')])], { phase: 'prefix' }).tools[0]!.slots[0]!;
  close(p.confidence!.predictedBreakage, 0, 'both reads fall under the one prefix, seen on two days');
});

test('optimum: the best point on a sweep, and whether it sits at the minimum threshold', () => {
  const pts = (bs: number[], os: number[]) => bs.map((b, i) => ({ threshold: String(i), breakageHeldOut: b, overGrantValue: os[i]! }));
  assert.deepEqual(optimum(pts([0.2, 0.3, 0.6], [0, 0, 0])), { index: 0, atMinimum: true });
  assert.deepEqual(optimum(pts([0.2, 0.2, 0.6], [0.1, 0, 0])), { index: 1, atMinimum: false });
  // A tie goes to the higher (more conservative) threshold.
  assert.deepEqual(optimum(pts([0.2, 0.2], [0, 0])), { index: 1, atMinimum: false });
});

const cases = listCases(CORPUS).map((n) => loadCase(join(CORPUS, 'cases', n))).filter((c) => !c.meta.fixture);

test('sweep on the corpus: the minimum threshold of each estimator is the phase 2 generator; the top is the floor', () => {
  const s = sweep(cases);
  for (const e of [s.counts, s.goodTuring]) {
    const lo = e.points[0]!;
    const hi = e.points[e.points.length - 1]!;
    close(lo.recall, s.phase2.recall, `${e.estimator} minimum: recall`);
    close(lo.breakageHeldOut, s.phase2.breakageHeldOut, `${e.estimator} minimum: held-out`);
    close(hi.recall, s.floor.recall, `${e.estimator} top: recall`);
    close(hi.breakageHeldOut, s.floor.breakageHeldOut, `${e.estimator} top: held-out`);
  }
});

test('calibration on the corpus: predicted against observed held-out breakage, per slot, binned', () => {
  const c = calibrate(cases, { estimator: 'good-turing', minMissingMass: 0 });
  assert.ok(c.slots.length > 0);
  for (const s of c.slots) {
    assert.ok(s.predicted >= 0 && s.predicted <= 1);
    assert.ok(s.observed >= 0 && s.observed <= 1);
  }
  assert.equal(c.bins.reduce((m, b) => m + b.slots, 0), c.slots.length);
});

test('overgrant score --sweep: both curves, the optimum and its diagnostic, and calibration', async () => {
  const r = await runCli(['score', '--sweep']);
  assert.equal(r.code, 0, r.stderr.toString());
  const t = r.stdout.toString();
  assert.match(t, /counts/);
  assert.match(t, /good-turing/);
  assert.match(t, /optimum/);
  assert.match(t, /calibration/);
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
  assert.doesNotMatch(tuned, /under /);
  const phase2 = (await runCli(['policy', '--phase', 'prefix'], { env })).stdout.toString();
  assert.match(phase2, /path {2}under \/private\/tmp\/ogc\/named-files-not-a-prefix\/w\/app\/config \(trace-only: 2 distinct children across 2 session-days, missing mass 0\.00\)/);
  const floor = (await runCli(['policy', '--phase', 'literal'], { env })).stdout.toString();
  assert.match(floor, /phase literal: literal sets only/);
  const bad = await runCli(['policy', '--phase', 'nope'], { env });
  assert.notEqual(bad.code, 0);
});

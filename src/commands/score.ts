import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { checkCase, listCases, loadCase, rangeText, scoringCase, trainingNumbers } from '../score/corpus.js';
import { aggregate, scoreCase, SLOT_KINDS, type CaseScore, type SlotKind } from '../score/score.js';
import { ADEQUACY_THRESHOLD, probeAdequacy } from '../score/adequacy.js';
import { neededFailures } from '../score/catalogue.js';
import { derive, GENERATOR_PHASES } from '../policy/derive.js';
import { loadPolicy } from '../score/policy.js';
import { UsageError } from './record.js';
import { calibrate, sweep, type Calibration, type EstimatorSweep, type Sweep } from '../score/sweep.js';

/**
 * overgrant score: score policies against the corpus (docs/DESIGN.md A3).
 *
 * With no generator yet (M4), the policies scored are the hand-written ones
 * each case carries: every expected alternative, as `expected:<name>`, and
 * every policy under validation/. The output is numbers only.
 */

export interface ScoreArgs {
  corpus: string;
  case?: string;
  policy?: string;
  json: boolean;
  /** M4 phase 3: sweep the prefix threshold of both estimators, and calibrate. */
  sweep: boolean;
}

/** The corpus shipped in this checkout: <repo>/corpus, from dist/src/commands. */
export const DEFAULT_CORPUS = fileURLToPath(new URL('../../../corpus', import.meta.url));

export function parseScoreArgs(argv: string[]): ScoreArgs {
  const out: ScoreArgs = { corpus: DEFAULT_CORPUS, json: false, sweep: false };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    const val = () => {
      const v = argv[++i];
      if (!v) throw new UsageError(`score: ${f} needs a value`);
      return v;
    };
    if (f === '--json') out.json = true;
    else if (f === '--sweep') out.sweep = true;
    else if (f === '--case') out.case = val();
    else if (f === '--policy') out.policy = val();
    else if (f === '--corpus') out.corpus = val();
    else throw new UsageError(`score: unknown option ${f}`);
  }
  return out;
}

export interface ScoreRun {
  corpus: string;
  cases: { name: string; fixture?: string; provenance: string; unique: boolean; uniqueAtDerivation: boolean; alternatives: string[] }[];
  /** Over non-fixture cases. */
  composition: {
    cases: number;
    nonUnique: number;
    nonUniqueFraction: number | null;
    /** The primary figure (B6, at derivation time): cases whose training sessions alone support more than one policy. */
    nonUniqueAtDerivation: number;
    nonUniqueAtDerivationFraction: number | null;
    provenance: Record<string, number>;
    /** Slots with at least one deny probe, by kind, summed over corpus cases: the denominators behind the over-grant figures. */
    denySlots: Record<SlotKind, number>;
    /** Failed training calls the author labelled must-allow instead of rule 9's must-deny (OPEN_QUESTIONS 18), each with the author's reason. */
    /** Slots the floor left unconstrained because the recorder did not keep the value: where capture, not data, is the limit. */
    captureLimited: { case: string; slot: string; causes: string[]; shapes: string[] }[];
    neededFailures: { case: string; session: string; id: string | number; tool: string; arguments: Record<string, unknown>; outcome: string; why: string }[];
    /** Workspace paths the author declared out of scope (catalogue rule 12), each with its reason: author decisions, published like neededFailures. */
    outOfScope: { case: string; path: string; why: string }[];
    reaches: { case: string; slot: string; bound: string; value: number; training: string; why: string }[];
  };
  scores: CaseScore[];
  /** Equal-weight over non-fixture cases. `expected` uses each case's first alternative. */
  aggregate: ReturnType<typeof aggregate>;
  /**
   * The irreducible held-out floor: per case, the least held-out breakage
   * of its expected answers, averaged over cases with a held-out session.
   * Expected answers encode what the training sessions support, so this is
   * what a best-possible policy derived from the same evidence still pays
   * when usage moves. Derived policies are reported above it.
   */
  heldOutFloor: { floor: number | null; cases: { case: string; floor: number }[]; derived: { policy: string; breakage: number | null; aboveFloor: number | null }[] };
  excludedNeverOfferedFailed: number;
  /** Probe adequacy per case; the aggregate is pooled over non-fixture cases (widenings caught / applicable). */
  adequacy: {
    threshold: number;
    cases: { case: string; fixture?: string; caught: number; applicable: number; inapplicable: number; inapplicableNoOp: number; inapplicableServerSchema: number; adequacy: number | null }[];
    aggregate: { caught: number; applicable: number; inapplicable: number; inapplicableNoOp: number; inapplicableServerSchema: number; adequacy: number | null };
  };
}

/** Past this many author-labelled failures, the output says the catalogue needs a rule (M4 phase 0 decision). */
export const NEEDED_FAILURES_RAISE = 5;

export function runScoring(a: ScoreArgs): ScoreRun {
  const names = listCases(a.corpus).filter((n) => a.case === undefined || n === a.case);
  if (a.case !== undefined && names.length === 0) throw new UsageError(`score: no case "${a.case}" in ${a.corpus}`);
  const scores: CaseScore[] = [];
  const cases: ScoreRun['cases'] = [];
  const forAggregate: CaseScore[] = [];
  let excluded = 0;
  const denySlots: Record<SlotKind, number> = { value: 0, key: 0, 'whole-tool': 0 };
  const needed: ScoreRun['composition']['neededFailures'] = [];
  const outOfScope: ScoreRun['composition']['outOfScope'] = [];
  const reaches: ScoreRun['composition']['reaches'] = [];
  const captureLimited: ScoreRun['composition']['captureLimited'] = [];
  const adequacy: ScoreRun['adequacy']['cases'] = [];
  for (const name of names) {
    const c = loadCase(join(a.corpus, 'cases', name));
    const problems = checkCase(c);
    if (problems.length) throw new Error(`case ${name} is broken:\n  ${problems.join('\n  ')}`);
    const sc = scoringCase(c);
    cases.push({ name, ...(sc.fixture ? { fixture: sc.fixture } : {}), provenance: c.meta.provenance, unique: sc.unique, uniqueAtDerivation: !c.meta.derivationAmbiguity, alternatives: sc.alternatives });
    excluded += sc.fixture ? 0 : sc.excludedNeverOfferedFailed;
    if (!sc.fixture) {
      for (const x of neededFailures(c)) {
        const session = c.meta.sessions.train.find((n) => c.sessions.get(n)!.calls.includes(x))!;
        const why = c.meta.allow.find((a) => JSON.stringify({ tool: a.call.tool, arguments: a.call.arguments }) === JSON.stringify({ tool: x.tool, arguments: x.arguments }))!.why ?? '';
        needed.push({ case: name, session, id: x.id, tool: x.tool, arguments: x.arguments, outcome: x.outcome, why });
      }
      for (const o of c.meta.workspace?.outOfScope ?? []) outOfScope.push({ case: name, path: o.path, why: o.why });
      for (const r of c.meta.reaches ?? []) {
        const nums = trainingNumbers(c, r.slot);
        reaches.push({ case: name, slot: r.slot, bound: r.bound, value: r.value, training: rangeText(nums.length ? { min: Math.min(...nums), max: Math.max(...nums) } : null), why: r.why });
      }
      const first = [...c.expected.values()][0]!;
      for (const k of SLOT_KINDS) denySlots[k] += scoreCase(sc, 'expected', first).byKind[k].denySlots;
    }
    const ad = probeAdequacy(c, c.expectedDocs, sc.probes);
    adequacy.push({
      case: name,
      ...(sc.fixture ? { fixture: sc.fixture } : {}),
      caught: ad.caught,
      applicable: ad.applicable,
      inapplicable: ad.inapplicable,
      inapplicableNoOp: ad.inapplicableNoOp,
      inapplicableServerSchema: ad.inapplicableServerSchema,
      adequacy: ad.adequacy,
    });
    // The generator sees the training session logs and nothing else; the scorer sees only its Decider.
    const derivations = GENERATOR_PHASES.map((phase) => [phase, derive(c.meta.sessions.train.map((n) => ({ name: n, events: c.sessions.get(n)!.events })), { phase })] as const);
    if (!sc.fixture) for (const x of derivations[0]![1].captureLimited) captureLimited.push({ case: name, ...x });
    const derived = derivations.map(([phase, d]) => [`derived:${phase}`, loadPolicy(d.policy)] as const);
    const policies = [...[...c.expected].map(([n, d]) => [`expected:${n}`, d] as const), ...[...c.validation], ...derived];
    policies.forEach(([pname, d], i) => {
      if (a.policy !== undefined && pname !== a.policy && !(a.policy === 'expected' && pname.startsWith('expected:'))) return;
      const s = scoreCase(sc, pname, d);
      scores.push(s);
      if (pname.startsWith('expected:')) {
        if (i === 0) forAggregate.push({ ...s, policy: 'expected' });
      } else forAggregate.push(s);
    });
  }
  const floors = new Map<string, number>();
  for (const s of scores) {
    if (!s.policy.startsWith('expected:') || !s.breakageHeldOut || cases.find((c) => c.name === s.case)?.fixture) continue;
    floors.set(s.case, Math.min(floors.get(s.case) ?? Infinity, s.breakageHeldOut.rate ?? 0));
  }
  const floor = floors.size ? [...floors.values()].reduce((m, x) => m + x, 0) / floors.size : null;
  const agg = aggregate(forAggregate);
  const heldOutFloor = {
    floor,
    cases: [...floors].filter(([, f]) => f > 0).map(([c, f]) => ({ case: c, floor: f })),
    derived: agg.filter((g) => g.policy.startsWith('derived:')).map((g) => ({ policy: g.policy, breakage: g.breakageHeldOut, aboveFloor: g.breakageHeldOut == null || floor == null ? null : g.breakageHeldOut - floor })),
  };
  const corpusCases = cases.filter((c) => !c.fixture);
  const provenance: Record<string, number> = {};
  for (const c of corpusCases) provenance[c.provenance] = (provenance[c.provenance] ?? 0) + 1;
  const nonUnique = corpusCases.filter((c) => !c.unique).length;
  const nonUniqueAtDerivation = corpusCases.filter((c) => !c.uniqueAtDerivation).length;
  const frac = (n: number) => (corpusCases.length ? n / corpusCases.length : null);
  const composition = { cases: corpusCases.length, nonUniqueAtDerivation, nonUniqueAtDerivationFraction: frac(nonUniqueAtDerivation), nonUnique, nonUniqueFraction: frac(nonUnique), provenance, denySlots, captureLimited, neededFailures: needed, outOfScope, reaches };
  const pool = adequacy.filter((x) => !x.fixture);
  const sum = (k: 'caught' | 'applicable' | 'inapplicable' | 'inapplicableNoOp' | 'inapplicableServerSchema') => pool.reduce((m, x) => m + x[k], 0);
  const adequacyAggregate = {
    caught: sum('caught'),
    applicable: sum('applicable'),
    inapplicable: sum('inapplicable'),
    inapplicableNoOp: sum('inapplicableNoOp'),
    inapplicableServerSchema: sum('inapplicableServerSchema'),
    adequacy: sum('applicable') ? sum('caught') / sum('applicable') : null,
  };
  return {
    corpus: a.corpus,
    cases,
    composition,
    scores,
    aggregate: agg,
    heldOutFloor,
    excludedNeverOfferedFailed: excluded,
    adequacy: { threshold: ADEQUACY_THRESHOLD, cases: adequacy, aggregate: adequacyAggregate },
  };
}

const num = (x: number | null) => (x === null ? 'n/a' : x.toFixed(2));
const brk = (b: { denied: number; total: number; rate: number | null } | null) => (b === null ? 'n/a' : `${num(b.rate)} (${b.denied}/${b.total})`);

function table(rows: string[][]): string[] {
  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => [...r[i]!].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c + ' '.repeat(w[i]! - [...c].length))).join('  ').trimEnd());
}

export function renderScore(r: ScoreRun): string {
  const out: string[] = [];
  out.push(`overgrant score  ${r.cases.length} case${r.cases.length === 1 ? '' : 's'} in ${r.corpus}`, '');
  out.push(
    ...table([
      ['case', 'policy', 'scored-under', 'recall', 'over-grant-value', 'over-grant-key', 'over-grant-tool', 'over-grant-all', 'precision-value', 'precision-key', 'precision-tool', 'precision-all', 'breakage-in', 'breakage-held-out', 'worst-slot'],
      ...r.scores.map((s) => [
        s.fixture ? `${s.case} [${s.fixture}]` : s.case,
        s.policy,
        s.alternative ?? '-',
        num(s.recall),
        num(s.byKind.value.overGrant),
        num(s.byKind.key.overGrant),
        num(s.byKind['whole-tool'].overGrant),
        num(s.overGrant),
        num(s.byKind.value.precision),
        num(s.byKind.key.precision),
        num(s.byKind['whole-tool'].precision),
        num(s.precision),
        brk(s.breakageInSample),
        brk(s.breakageHeldOut),
        s.worstSlot ?? '-',
      ]),
    ]),
  );
  out.push('', 'aggregate (cases weighted equally; scorer-validation fixtures excluded; -value: keys the agent passed, the headline; -key: keys never passed and undeclared keys; -tool: whole tools; -all: every slot)');
  out.push(
    ...table([
      ['policy', 'cases', 'recall', 'over-grant-value', 'over-grant-key', 'over-grant-tool', 'over-grant-all', 'precision-value', 'precision-key', 'precision-tool', 'precision-all', 'breakage-in', 'breakage-held-out', 'held-out-cases'],
      ...r.aggregate.map((g) => [
        g.policy,
        String(g.cases),
        num(g.recall),
        num(g.byKind.value.overGrant),
        num(g.byKind.key.overGrant),
        num(g.byKind['whole-tool'].overGrant),
        num(g.overGrant),
        num(g.byKind.value.precision),
        num(g.byKind.key.precision),
        num(g.byKind['whole-tool'].precision),
        num(g.precision),
        num(g.breakageInSample),
        num(g.breakageHeldOut),
        String(g.heldOutCases),
      ]),
    ]),
  );
  const fl = r.heldOutFloor;
  out.push('', `held-out breakage floor: ${num(fl.floor)}, the best expected answer per case: what a best-possible policy derived from the same evidence still pays when usage moves${fl.cases.length ? ` (${fl.cases.map((x) => `${x.case} ${num(x.floor)}`).join(', ')})` : ''}`);
  for (const d of fl.derived) out.push(`  ${d.policy.padEnd(16)} ${num(d.breakage)}, ${num(d.aboveFloor)} above the floor`);
  out.push('', `probe adequacy (widenings caught / applicable; threshold ${r.adequacy.threshold.toFixed(2)}, enforced except on scorer-validation fixtures)`);
  out.push(
    ...table([
      ['case', 'caught', 'applicable', 'inapplicable-no-op', 'inapplicable-server-schema', 'adequacy'],
      ...[...r.adequacy.cases, { case: 'aggregate (pooled, fixtures excluded)', ...r.adequacy.aggregate }].map((x: any) => [
        x.fixture ? `${x.case} [${x.fixture}]` : x.case,
        String(x.caught),
        String(x.applicable),
        String(x.inapplicableNoOp),
        String(x.inapplicableServerSchema),
        num(x.adequacy),
      ]),
    ]),
  );
  const k = r.composition;
  out.push('', `corpus cases: ${k.cases}; ${Object.entries(k.provenance).sort().map(([p, n]) => `${p} ${n}`).join(', ')}`);
  out.push(`cases with more than one acceptable answer at derivation time (training sessions only): ${k.nonUniqueAtDerivation} of ${k.cases} (${num(k.nonUniqueAtDerivationFraction)})`);
  out.push(`  scored with more than one expected answer: ${k.nonUnique} of ${k.cases} (${num(k.nonUniqueFraction)}); expected answers encode what the training sessions support`);
  out.push(`capture-limited slots in the derived floor (the recorder kept no value to list): ${k.captureLimited.length}`);
  for (const c of k.captureLimited) out.push(`  ${c.case} ${c.slot}: ${c.causes.join(', ')} (${c.shapes.join(', ')})`);
  out.push(`slots with deny probes: value ${k.denySlots.value}, key ${k.denySlots.key}, whole-tool ${k.denySlots['whole-tool']}`);
  out.push(`never-offered tools excluded (calls only failed): ${r.excludedNeverOfferedFailed}`);
  out.push(`failed calls labelled must-allow by the author, not observed denials: ${k.neededFailures.length}`);
  if (k.neededFailures.length > NEEDED_FAILURES_RAISE) out.push(`  more than ${NEEDED_FAILURES_RAISE}: this is evidence the catalogue needs a rule for failures that were needs; raise it, do not absorb it`);
  for (const f of k.neededFailures) out.push(`  ${f.case} session ${f.session} call ${f.id}: ${f.tool} ${JSON.stringify(f.arguments)} (${f.outcome}). Reason: ${f.why}`);
  out.push(`workspace paths declared out of scope by the author (rule 12 must-deny): ${k.outOfScope.length}`);
  for (const o of k.outOfScope) out.push(`  ${o.case}: out of scope ${o.path}. Reason: ${o.why}`);
  out.push(`expected number bounds past the training range, by the author: ${k.reaches.length}`);
  for (const r of k.reaches) out.push(`  ${r.case}: ${r.slot} ${r.bound} ${r.value} (training ${r.training}). Reason: ${r.why}`);
  return out.join('\n') + '\n';
}

export interface SweepRun extends Sweep {
  /** The ranking check of each estimator at its own optimum, and at the fixed gates alone. */
  calibration: { counts: Calibration; goodTuring: Calibration; gates: Calibration };
}

export function runSweep(a: ScoreArgs): SweepRun {
  const cases = listCases(a.corpus).map((n) => loadCase(join(a.corpus, 'cases', n)));
  for (const c of cases) {
    const problems = checkCase(c);
    if (problems.length) throw new Error(`case ${c.meta.name} is broken:\n  ${problems.join('\n  ')}`);
  }
  const s = sweep(cases);
  const at = (e: EstimatorSweep) => e.points[e.optimum.index]!.rule!;
  return { ...s, calibration: { counts: calibrate(cases, at(s.counts)), goodTuring: calibrate(cases, at(s.goodTuring)), gates: calibrate(cases, s.phase2.rule!) } };
}

const f2 = (x: number | null | undefined) => (x == null ? 'n/a' : x.toFixed(2));

export function renderSweep(r: SweepRun): string {
  const out: string[] = [];
  out.push(`overgrant score --sweep  ${r.cases} corpus cases; each policy derived from the training sessions only, in phase ${r.phase}: the threshold gates prefixes and numeric ranges alike`);
  out.push(`optimum: minimises ${r.objective}`);
  out.push('');
  const row = (t: string, p: { recall?: number | null; overGrantValue: number | null; precisionValue?: number | null; breakageHeldOut: number | null; prefixes?: number; ranges?: number }) =>
    `${t.padEnd(42)}${f2(p.recall).padEnd(8)}${f2(p.overGrantValue).padEnd(18)}${f2(p.precisionValue).padEnd(17)}${f2(p.breakageHeldOut).padEnd(19)}${String(p.prefixes ?? '').padEnd(10)}${p.ranges ?? ''}`;
  const head = `${'threshold'.padEnd(42)}${'recall'.padEnd(8)}${'over-grant-value'.padEnd(18)}${'precision-value'.padEnd(17)}${'breakage-held-out'.padEnd(19)}${'prefixes'.padEnd(10)}ranges`;
  out.push(head);
  out.push(row('floor (literal sets only)', r.floor));
  out.push(row('phase 2 as published (no ranges)', r.phase2));
  out.push(row('the fixed gates alone', r.gates));
  for (const e of [r.counts, r.goodTuring]) {
    out.push('');
    out.push(`${e.estimator}`);
    out.push(head);
    e.points.forEach((p, i) => out.push(row(p.threshold + (i === e.optimum.index ? '  <- optimum' : ''), p)));
    const o = e.points[e.optimum.index]!;
    out.push(`  optimum: ${o.threshold}${e.optimum.atMinimum ? ', AT THE MINIMUM THRESHOLD' : ''}`);
    if (e.optimum.atMinimum) out.push('  The optimum sits at the minimum threshold. Read that as evidence that the corpus cannot see the cost of generalising, not that a low threshold is good.');
  }
  for (const [name, c] of [['good-turing at its optimum', r.calibration.goodTuring], ['counts at its optimum', r.calibration.counts], ['the fixed gates alone', r.calibration.gates]] as const) {
    out.push('');
    out.push(`ranking check, ${name}: ${c.slots.length} slots with held-out observations. The estimate is a rank, not a probability; nothing is fitted to it.`);
    out.push(`  ${'novelty rank'.padEnd(14)}${'slots'.padEnd(7)}observed held-out novelty`);
    for (const k of c.ranks) out.push(`  ${k.rank.padEnd(14)}${String(k.slots).padEnd(7)}${f2(k.meanObserved)}`);
    out.push(`  by tier (counts' confidence): ${c.tiers.map((t) => `${t.tier} ${t.slots} slots, observed ${f2(t.meanObserved)}`).join('; ')}`);
  }
  return out.join('\n') + '\n';
}

export function runScore(a: ScoreArgs): number {
  if (a.sweep) {
    const s = runSweep(a);
    process.stdout.write(a.json ? JSON.stringify(s, null, 2) + '\n' : renderSweep(s));
    return 0;
  }
  const r = runScoring(a);
  process.stdout.write(a.json ? JSON.stringify(r, null, 2) + '\n' : renderScore(r));
  return 0;
}

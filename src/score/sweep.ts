import { scoringCase, type LoadedCase } from './corpus.js';
import { loadPolicy, normalizePath, pathUnder } from './policy.js';
import { aggregate, scoreCase } from './score.js';
import { derive, GATES_ONLY, observeGranting, type Derivation, type DerivedSlot, type NoveltyRank, type PrefixRule, type Tier } from '../policy/derive.js';
import type { SlotRecord } from '../record/capture.js';

/**
 * M4 phase 3: the prefix evidence threshold as a measured experiment.
 *
 * The sweep derives a policy per case at each threshold of each estimator,
 * from the training sessions only, and scores it through its Decider like
 * any other policy. The ranking check compares each derived slot's novelty
 * rank, which the generator reports, with what the held-out session did; it
 * reads the derivation, not the scorer, so the adapter boundary is untouched.
 */

export interface SweepPoint {
  threshold: string;
  rule?: PrefixRule;
  recall?: number | null;
  overGrantValue: number | null;
  precisionValue?: number | null;
  breakageHeldOut: number | null;
  /** Prefixes earned over the corpus at this threshold. */
  prefixes?: number;
  /** Numeric ranges earned over the corpus at this threshold: the same rule gates them. */
  ranges?: number;
}

export interface EstimatorSweep {
  estimator: 'counts' | 'good-turing';
  /** From the most permissive threshold (the fixed gates alone) to the least (no prefix: the floor). */
  points: SweepPoint[];
  optimum: { index: number; atMinimum: boolean };
}

export interface Sweep {
  cases: number;
  /** The generator phase swept: tuned, where the rule gates prefixes and ranges alike. */
  phase: 'tuned';
  floor: SweepPoint;
  /** M4 phase 2 as published: prefixes at the fixed gates, no ranges. */
  phase2: SweepPoint;
  /** The swept phase at the fixed gates alone: every curve's minimum threshold. */
  gates: SweepPoint;
  counts: EstimatorSweep;
  goodTuring: EstimatorSweep;
  /** The objective the optimum minimises, stated. */
  objective: string;
}

export const OBJECTIVE = 'held-out breakage + value over-grant, equal weight; a tie goes to the higher threshold';

/** The point minimising held-out breakage plus value over-grant; a tie goes to the later, more conservative point. */
export function optimum(points: SweepPoint[]): { index: number; atMinimum: boolean } {
  const cost = (p: SweepPoint) => (p.breakageHeldOut ?? 0) + (p.overGrantValue ?? 0);
  let best = 0;
  points.forEach((p, i) => {
    if (cost(p) <= cost(points[best]!) + 1e-12) best = i;
  });
  return { index: best, atMinimum: best === 0 };
}

const train = (c: LoadedCase) => c.meta.sessions.train.map((n) => ({ name: n, events: c.sessions.get(n)!.events }));

function point(cases: LoadedCase[], threshold: string, d: (c: LoadedCase) => Derivation, rule?: PrefixRule): SweepPoint {
  const scores = [];
  let prefixes = 0;
  let ranges = 0;
  for (const c of cases) {
    const x = d(c);
    prefixes += x.tools.flatMap((t) => t.slots).reduce((m, s) => m + (s.prefixes?.length ?? 0), 0);
    ranges += x.tools.flatMap((t) => t.slots).filter((s) => s.range).length;
    scores.push(scoreCase(scoringCase(c), 'derived', loadPolicy(x.policy)));
  }
  const a = aggregate(scores)[0]!;
  return { threshold, ...(rule ? { rule } : {}), recall: a.recall, overGrantValue: a.byKind.value.overGrant, precisionValue: a.byKind.value.precision, breakageHeldOut: a.breakageHeldOut, prefixes, ranges };
}

export const COUNTS_GRID: { minChildren: number; minSessionDays: number }[] = [];
for (const k of [2, 3, 4]) for (const m of [2, 3, 4]) COUNTS_GRID.push({ minChildren: k, minSessionDays: m });
COUNTS_GRID.sort((a, b) => a.minChildren + a.minSessionDays - (b.minChildren + b.minSessionDays) || a.minSessionDays - b.minSessionDays);
/** Missing-mass thresholds; the last is above any estimate, so it admits no prefix. */
export const GOOD_TURING_GRID = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.01];

export function sweep(cases: LoadedCase[]): Sweep {
  const corpus = cases.filter((c) => !c.meta.fixture);
  // Phase tuned: the rule gates prefixes and numeric ranges alike, so a
  // threshold swept without ranges would never see what a wrong range costs.
  const run = (rule: PrefixRule) => (c: LoadedCase) => derive(train(c), { phase: 'tuned', prefixRule: rule });
  const counts = COUNTS_GRID.map((g) => {
    const rule: PrefixRule = { estimator: 'counts', ...g };
    return point(corpus, `children>=${g.minChildren}, session-days>=${g.minSessionDays}`, run(rule), rule);
  });
  const gt = GOOD_TURING_GRID.map((t) => {
    const rule: PrefixRule = { estimator: 'good-turing', minMissingMass: t };
    return point(corpus, t > 1 ? 'missing mass > 1 (none)' : `missing mass >= ${t}`, run(rule), rule);
  });
  return {
    cases: corpus.length,
    phase: 'tuned',
    floor: point(corpus, 'floor', (c) => derive(train(c), { phase: 'literal' })),
    phase2: point(corpus, 'phase 2', (c) => derive(train(c), { phase: 'prefix', prefixRule: GATES_ONLY }), GATES_ONLY),
    gates: point(corpus, 'fixed gates', run(GATES_ONLY), GATES_ONLY),
    counts: { estimator: 'counts', points: counts, optimum: optimum(counts) },
    goodTuring: { estimator: 'good-turing', points: gt, optimum: optimum(gt) },
    objective: OBJECTIVE,
  };
}

// ---------------------------------------------------------------- the ranking check

/**
 * Not a calibration. The Good-Turing estimate is read as a rank (M4 phase 3
 * decision): this checks only whether a higher rank goes with more held-out
 * novelty. Nothing is fitted to it.
 */
export interface CalibrationSlot {
  case: string;
  slot: string;
  novelty: number;
  rank: NoveltyRank;
  tier: Tier;
  /** Held-out session: distinct units the slot saw, and how many the derived rule does not admit. */
  units: number;
  denied: number;
  observed: number;
}

export interface Calibration {
  rule: PrefixRule;
  slots: CalibrationSlot[];
  /** Observed held-out novelty by rank. */
  ranks: { rank: NoveltyRank; slots: number; meanObserved: number | null }[];
  /** The counts estimator's confidence is the tier: observed held-out novelty by tier. */
  tiers: { tier: Tier; slots: number; meanObserved: number | null }[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** The unit a held-out record falls in under the derived slot, and whether the slot admits it. */
function admits(s: DerivedSlot, r: SlotRecord): { unit: string; admitted: boolean } {
  if (s.over === 'scheme-and-host') {
    const u = r.url ? `${r.url.scheme}://${r.url.host.toLowerCase()}` : `hash ${r.h}`;
    return { unit: u, admitted: (s.values ?? []).includes(u) };
  }
  if (!('value' in r) || r.redacted !== undefined) return { unit: `hash ${r.h}`, admitted: false };
  if (s.range && typeof r.value === 'number') {
    const ok = r.value >= s.range.minimum && r.value <= s.range.maximum && (!s.range.integer || Number.isInteger(r.value));
    return ok ? { unit: 'range', admitted: true } : { unit: `value ${JSON.stringify(r.value)}`, admitted: false };
  }
  const v = typeof r.value === 'string' ? normalizePath(r.value) : null;
  const p = v === null ? undefined : s.prefixes?.find((x) => pathUnder(v, x.prefix));
  if (p) return { unit: `prefix ${p.prefix}`, admitted: true };
  const k = JSON.stringify(r.value);
  return { unit: `value ${k}`, admitted: (s.values ?? []).some((x) => JSON.stringify(x) === k) };
}

export function calibrate(cases: LoadedCase[], rule: PrefixRule): Calibration {
  const slots: CalibrationSlot[] = [];
  for (const c of cases.filter((x) => !x.meta.fixture && x.meta.sessions.heldout)) {
    const d = derive(train(c), { phase: 'tuned', prefixRule: rule });
    const derived = new Map(d.tools.flatMap((t) => t.slots).map((s) => [s.slot, s]));
    const held = observeGranting([{ events: c.sessions.get(c.meta.sessions.heldout!)!.events }]);
    const seen = new Map<string, Map<string, boolean>>();
    for (const { slot, record } of held) {
      const s = derived.get(slot);
      if (!s?.confidence || s.confidence.novelty === null) continue;
      const { unit, admitted } = admits(s, record);
      const m = seen.get(slot) ?? new Map();
      m.set(unit, admitted);
      seen.set(slot, m);
    }
    for (const [slot, units] of [...seen].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const s = derived.get(slot)!;
      const denied = [...units.values()].filter((a) => !a).length;
      slots.push({ case: c.meta.name, slot, novelty: s.confidence!.novelty!, rank: s.confidence!.rank, tier: s.confidence!.tier, units: units.size, denied, observed: denied / units.size });
    }
  }
  const ranks = (['settled', 'mixed', 'all-new', 'unrated'] as NoveltyRank[]).map((rank) => {
    const xs = slots.filter((s) => s.rank === rank);
    return { rank, slots: xs.length, meanObserved: mean(xs.map((s) => s.observed)) };
  });
  const tiers = (['single-session-day', 'thin', 'moderate', 'strong'] as Tier[]).map((tier) => {
    const xs = slots.filter((s) => s.tier === tier);
    return { tier, slots: xs.length, meanObserved: mean(xs.map((s) => s.observed)) };
  });
  return { rule, slots, ranks, tiers };
}

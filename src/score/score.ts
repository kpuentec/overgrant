import type { Decider, Probe, ReplayCall, ReplaySession, ScoringCase } from './types.js';

/**
 * The scorer (docs/DESIGN.md A3). It asks a policy allow-or-deny for each probe
 * and each replayed call, and computes four metrics from the answers. It
 * never looks inside the policy: a Decider is all it gets.
 *
 * Slots are weighted equally within a case, and cases equally in an
 * aggregate. A metric with no slot to average over is null, not zero.
 */

/** value: a key the agent passed. key: a declared key never passed, or an undeclared key. whole-tool: a tool. */
export type SlotKind = 'value' | 'key' | 'whole-tool';
export const SLOT_KINDS: readonly SlotKind[] = ['value', 'key', 'whole-tool'];

export interface SlotScore {
  slot: string;
  kind: SlotKind;
  allowA: number;
  totalA: number;
  allowD: number;
  totalD: number;
}

export interface Breakage {
  /** Successful calls to offered tools that the policy denied. */
  denied: number;
  total: number;
  rate: number | null;
  /** Each denied call, so a dropped observation is never silent (A3). */
  deniedCalls: { session: string; id: string | number; tool: string }[];
}

export interface CaseScore {
  case: string;
  policy: string;
  fixture?: string;
  /** The acceptable expected policy the contested probes were scored against; null when none were contested. */
  alternative: string | null;
  /** Blended over every slot (docs/DESIGN.md A3). */
  recall: number | null;
  overGrant: number | null;
  precision: number | null;
  /** The same metrics over one kind of slot. Value slots are the headline. */
  byKind: Record<SlotKind, KindMetrics>;
  breakageInSample: Breakage;
  breakageHeldOut: Breakage | null;
  /** The slot with the highest over-grant, ties broken by lower recall then name; null if nothing is over-granted. */
  worstSlot: string | null;
  slots: SlotScore[];
  probes: { allowed: number; total: number };
  excludedNeverOfferedFailed: number;
}

export interface KindMetrics {
  recall: number | null;
  overGrant: number | null;
  precision: number | null;
  /** Slots of this kind with at least one probe; and with at least one deny probe. */
  slots: number;
  denySlots: number;
}

const mean = (xs: number[]): number | null => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);

function kindOf(kase: ScoringCase, p: Probe): SlotKind {
  const k = kase.slotKinds?.[p.slot];
  if (k) return k;
  if (p.slot === p.call.tool) return 'whole-tool';
  return p.slot.endsWith('.*') ? 'key' : 'value';
}

function slotScores(kase: ScoringCase, verdicts: Map<string, boolean>, labelOf: (p: Probe) => 'must-allow' | 'must-deny'): SlotScore[] {
  const by = new Map<string, SlotScore>();
  for (const p of kase.probes) {
    let s = by.get(p.slot);
    if (!s) by.set(p.slot, (s = { slot: p.slot, kind: kindOf(kase, p), allowA: 0, totalA: 0, allowD: 0, totalD: 0 }));
    const allowed = verdicts.get(p.id)!;
    if (labelOf(p) === 'must-allow') {
      s.totalA++;
      if (allowed) s.allowA++;
    } else {
      s.totalD++;
      if (allowed) s.allowD++;
    }
  }
  return [...by.values()].sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0));
}

export function metrics(slots: SlotScore[]): { recall: number | null; overGrant: number | null; precision: number | null } {
  return {
    recall: mean(slots.filter((s) => s.totalA > 0).map((s) => s.allowA / s.totalA)),
    overGrant: mean(slots.filter((s) => s.totalD > 0).map((s) => s.allowD / s.totalD)),
    precision: mean(slots.filter((s) => s.allowA + s.allowD > 0).map((s) => s.allowA / (s.allowA + s.allowD))),
  };
}

function kindMetrics(slots: SlotScore[], kind: SlotKind): KindMetrics {
  const of = slots.filter((s) => s.kind === kind);
  return { ...metrics(of), slots: of.length, denySlots: of.filter((s) => s.totalD > 0).length };
}

/** A legitimate success: it succeeded, and the tool was on offer (docs/CORPUS.md rule 9). */
export function legitimate(c: ReplayCall): boolean {
  return c.outcome === 'succeeded' && c.offered;
}

function breakage(sessions: ReplaySession[], policy: Decider): Breakage {
  const deniedCalls: Breakage['deniedCalls'] = [];
  let total = 0;
  for (const s of sessions) {
    for (const c of s.calls) {
      if (!legitimate(c)) continue;
      total++;
      if (policy.decide({ tool: c.tool, arguments: c.arguments }) === 'deny') deniedCalls.push({ session: s.name, id: c.id, tool: c.tool });
    }
  }
  return { denied: deniedCalls.length, total, rate: total === 0 ? null : deniedCalls.length / total, deniedCalls };
}

function worst(slots: SlotScore[]): string | null {
  const ranked = slots
    .filter((s) => s.totalD > 0 && s.allowD > 0)
    .map((s) => ({ slot: s.slot, og: s.allowD / s.totalD, rc: s.totalA > 0 ? s.allowA / s.totalA : 1 }))
    .sort((a, b) => b.og - a.og || a.rc - b.rc || (a.slot < b.slot ? -1 : 1));
  return ranked[0]?.slot ?? null;
}

export function scoreCase(kase: ScoringCase, policyName: string, policy: Decider): CaseScore {
  const verdicts = new Map<string, boolean>();
  for (const p of kase.probes) verdicts.set(p.id, policy.decide(p.call) === 'allow');

  // Contested probes: relabel by each acceptable alternative, keep the one the
  // policy agrees with most (ties: higher recall minus over-grant, then name).
  const contested = kase.probes.filter((p) => p.label === 'contested');
  let chosen: { alt: string | null; slots: SlotScore[] };
  if (contested.length === 0) {
    chosen = { alt: null, slots: slotScores(kase, verdicts, (p) => p.label as 'must-allow' | 'must-deny') };
  } else {
    const options = kase.alternatives.map((alt) => {
      const labelOf = (p: Probe) => (p.label === 'contested' ? ((p.allowedBy ?? []).includes(alt) ? 'must-allow' : 'must-deny') : (p.label as 'must-allow' | 'must-deny'));
      const agree = contested.filter((p) => verdicts.get(p.id) === (p.allowedBy ?? []).includes(alt)).length;
      const slots = slotScores(kase, verdicts, labelOf);
      const m = metrics(slots);
      return { alt, agree, slots, net: (m.recall ?? 0) - (m.overGrant ?? 0) };
    });
    options.sort((a, b) => b.agree - a.agree || b.net - a.net || (a.alt < b.alt ? -1 : 1));
    chosen = { alt: options[0]!.alt, slots: options[0]!.slots };
  }

  const m = metrics(chosen.slots);
  return {
    case: kase.name,
    policy: policyName,
    ...(kase.fixture ? { fixture: kase.fixture } : {}),
    alternative: chosen.alt,
    ...m,
    byKind: Object.fromEntries(SLOT_KINDS.map((k) => [k, kindMetrics(chosen.slots, k)])) as Record<SlotKind, KindMetrics>,
    breakageInSample: breakage(kase.train, policy),
    breakageHeldOut: kase.heldout ? breakage([kase.heldout], policy) : null,
    worstSlot: worst(chosen.slots),
    slots: chosen.slots,
    probes: { allowed: [...verdicts.values()].filter(Boolean).length, total: kase.probes.length },
    excludedNeverOfferedFailed: kase.excludedNeverOfferedFailed,
  };
}

export interface Aggregate {
  policy: string;
  /** Cases averaged over; fixtures are never included. */
  cases: number;
  recall: number | null;
  overGrant: number | null;
  precision: number | null;
  /** Equal-weight means of the per-case figures for each slot kind (cases with no slot of the kind excluded). */
  byKind: Record<SlotKind, { recall: number | null; overGrant: number | null; precision: number | null }>;
  breakageInSample: number | null;
  breakageHeldOut: number | null;
  /** How many cases had a held-out session. */
  heldOutCases: number;
}

/** Equal-weight mean over non-fixture cases, per policy name. */
export function aggregate(scores: CaseScore[]): Aggregate[] {
  const by = new Map<string, CaseScore[]>();
  for (const s of scores) {
    if (s.fixture) continue;
    const g = by.get(s.policy) ?? [];
    g.push(s);
    by.set(s.policy, g);
  }
  const pick = (xs: (number | null)[]) => mean(xs.filter((x): x is number => x !== null));
  return [...by.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([policy, g]) => ({
      policy,
      cases: g.length,
      recall: pick(g.map((s) => s.recall)),
      overGrant: pick(g.map((s) => s.overGrant)),
      precision: pick(g.map((s) => s.precision)),
      byKind: Object.fromEntries(
        SLOT_KINDS.map((k) => [k, { recall: pick(g.map((s) => s.byKind[k].recall)), overGrant: pick(g.map((s) => s.byKind[k].overGrant)), precision: pick(g.map((s) => s.byKind[k].precision)) }]),
      ) as Aggregate['byKind'],
      breakageInSample: pick(g.map((s) => s.breakageInSample.rate)),
      breakageHeldOut: pick(g.map((s) => s.breakageHeldOut?.rate ?? null)),
      heldOutCases: g.filter((s) => s.breakageHeldOut?.rate != null).length,
    }));
}

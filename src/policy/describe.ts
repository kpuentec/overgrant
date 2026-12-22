import { sanitize } from '../text.js';
import type { DerivedSlot, DerivedTool, Derivation } from './derive.js';

/**
 * Words for a derivation, shared by `overgrant policy` and the trace
 * viewer so that both describe a slot's rule, its confidence rank and its
 * alternatives identically. Every string a server or a trace supplied
 * passes through sanitize.
 */

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export const CAUSE_TEXT: Record<string, string> = {
  'redacted-as-potential-secret': 'redacted as a potential secret',
  'withheld-by-design': 'a shape this capture level never keeps',
  'shape-not-recognised': 'shape not recognised by the classifier',
};

export function phaseText(d: Derivation): string {
  const rule = (d.policy.generator as { prefixRule?: { estimator: string; minMissingMass?: number; minChildren?: number; minSessionDays?: number } }).prefixRule;
  return d.phase === 'literal'
    ? 'literal sets only, no generalisation'
    : rule?.estimator === 'good-turing'
      ? `literal sets, and path prefixes where the Good-Turing estimate of reaching a new child is at least ${rule.minMissingMass} (trace-only)`
      : `literal sets, and path prefixes on at least ${rule?.minChildren} children across ${rule?.minSessionDays} session-days (trace-only)`;
}

export interface SlotText {
  /** The slot's position within its tool. */
  name: string;
  /** The rule, in words, without the confidence. */
  what: string;
  /** The confidence rank and evidence tier, in words; empty for an unconstrained slot. */
  confidence: string;
  tighter?: string;
  looser?: string;
}

export function slotText(t: DerivedTool, s: DerivedSlot): SlotText {
  const u = s.unconstrained;
  const prefixes = (s.prefixes ?? []).map((p) => `under ${sanitize(p.prefix)} (trace-only: ${`${p.children.length} distinct ${p.children.length === 1 ? 'child' : 'children'}`} across ${plural(p.sessionDays, 'session-day')}, missing mass ${(p.missingMass ?? 0).toFixed(2)})`);
  const literal = s.values?.length ? [`${s.over === 'scheme-and-host' ? 'scheme and host one of' : 'one of'} ${s.values.length}: ${s.values.map((v) => sanitize(JSON.stringify(v))).join(', ')}`] : [];
  const c = s.confidence;
  const confidence = !c || s.constraint === 'unconstrained' ? '' : c.rank === 'unrated' ? 'novelty unrated: one session-day' : `novelty ${c.rank === 'all-new' ? 'all new' : c.rank}${c.brittle ? '; KNOWN BRITTLE' : ''}; evidence ${c.tier}`;
  const what =
    s.constraint === 'range'
      ? `${s.range!.integer ? 'an integer' : 'a number'} from ${s.range!.minimum} to ${s.range!.maximum} (observed range: ${s.range!.distinct} distinct values across ${plural(s.range!.sessionDays, 'session-day')}, novelty ${s.range!.novelty.toFixed(2)})`
      : s.constraint === 'literal'
        ? [...prefixes, ...literal].join('; or ')
        : u!.class === 'intrinsic'
          ? `any value: unconstrained, intrinsic (${u!.reason})`
          : `any value: unconstrained, CAPTURE-LIMITED (${u!.reason})`;
  const out: SlotText = { name: sanitize(s.slot.slice(t.tool.length + 1)), what, confidence };
  // M4 phase 4: the slot's chain beside the pick, so the approver can move along it by hand.
  const a = s.alternatives;
  if (a) {
    const side = (c: typeof a.tighter, none: string | undefined) =>
      c ? `${sanitize(c.summary)} (${c.gated ? (c.gate === 'always available' ? 'always available' : 'passes the gates') : `not earned: ${sanitize(c.gate)}`})${c.admits.length ? `; admits beyond: ${c.admits.map(sanitize).join(', ')}` : ''}` : `none (${none})`;
    out.tighter = side(a.tighter, a.tighterNone);
    out.looser = side(a.looser, a.looserNone);
  }
  return out;
}

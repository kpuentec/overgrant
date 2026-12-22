/**
 * M4 phase 4 (docs/DESIGN.md B6): ordered alternatives.
 *
 * Each slot type has exactly one generalisation axis: a path generalises
 * by directory, a number by range, a URL by host. So the candidates for a
 * slot form a chain, each containing the one before: the literal set, then
 * looser and looser constraints along that axis. No two candidates are
 * incomparable, so no slot is ever pending (B6's antichain case needs a
 * second axis, such as a format class, which the grammar does not have;
 * docs/OPEN_QUESTIONS.md 6 and 25).
 *
 * The generator picks by threshold, as before. This lists the next tighter
 * and the next looser candidate beside the pick, each with the observed
 * calls it covers, examples of what else it admits beyond its tighter
 * neighbour, its evidence, and whether it passes the gates. The approver
 * moves along the chain by hand. Everything is built from the trace and
 * the server's schema; nothing here reaches the scorer, which sees only the
 * policy's decisions.
 */
import type { SlotRecord } from '../record/capture.js';
import { normalizePath, pathUnder } from '../score/policy.js';

export interface Candidate {
  constraint: 'literal' | 'prefix' | 'range' | 'scheme-and-host' | 'any-host' | 'schema-bounds' | 'any';
  /** One line, for the approver. */
  summary: string;
  /** Literal values; beside prefixes, the values that stay literal. */
  values?: unknown[];
  prefixes?: string[];
  minimum?: number;
  maximum?: number;
  /** The observed granting calls of the slot the candidate admits: all of them, by construction. */
  covers: { calls: number; of: number };
  /** Examples of what the candidate admits beyond its next tighter neighbour on the chain. */
  admits: string[];
  evidence: Record<string, unknown>;
  /** Whether the generator's gates and rule, in this phase, would choose it. */
  gated: boolean;
  gate: string;
}

export interface Alternatives {
  pick: Candidate;
  tighter: Candidate | null;
  /** Why there is no tighter candidate. */
  tighterNone?: string;
  looser: Candidate | null;
  /** Why there is no looser candidate. */
  looserNone?: string;
}

export interface ChainInput {
  phase: 'literal' | 'prefix' | 'tuned';
  /** The derived slot, as constrain() made it. */
  derived: {
    constraint: 'literal' | 'range' | 'unconstrained';
    over?: 'value' | 'scheme-and-host';
    values?: unknown[];
    prefixes?: { prefix: string }[];
    range?: { minimum: number; maximum: number; integer: boolean };
    unconstrained?: { class: string; reason: string };
  };
  /** Each granting observation of the slot, with its session-day. */
  records: { r: SlotRecord; day: string }[];
  /** The server's schema for this argument, when it is a top-level key. */
  schema?: Record<string, unknown>;
  /** Every path value in the trace, any slot, any outcome: for examples. */
  pathsSeen: string[];
  /** The prefix gate and rule: children, session-days, missing mass. */
  prefixPasses: (children: number, sessionDays: number, missingMass: number) => boolean;
  /** The range gate and rule over the slot's values. */
  rangePasses: () => boolean;
  /** The Good-Turing estimate over (session-day, species) incidences. */
  mass: (incidences: [string, string][]) => number;
  /** The rule's thresholds, for the gate text. */
  rule: { estimator: 'counts'; minChildren: number; minSessionDays: number } | { estimator: 'good-turing'; minMissingMass: number };
}

const LITERAL_FLOOR = 'the literal set is the smallest policy consistent with the trace, always available, and the fallback for any choice (B6)';
const key = (v: unknown) => JSON.stringify(v);
const parentOf = (p: string) => (p === '/' ? null : p.slice(0, p.lastIndexOf('/')) || '/');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const f2 = (x: number) => x.toFixed(2);

export function alternativesFor(x: ChainInput): Alternatives {
  const d = x.derived;
  const rs = x.records.map((r) => r.r);
  const of = rs.length;
  if (d.constraint === 'unconstrained') {
    const u = d.unconstrained!;
    return {
      pick: { constraint: 'any', summary: `unconstrained (${u.reason})`, covers: { calls: of, of }, admits: [], evidence: { class: u.class, reason: u.reason }, gated: true, gate: 'nothing to constrain' },
      tighter: null,
      tighterNone: u.class === 'intrinsic' ? 'free text has no structure to list or generalise (docs/DESIGN.md A2)' : 'the recorder kept no value to list, so no tighter candidate can be built',
      looser: null,
      looserNone: 'nothing is looser than unconstrained',
    };
  }
  if (d.over === 'scheme-and-host') return urlChain(x, of);
  if (rs.every((r) => typeof r.value === 'number')) return numberChain(x, of);
  if (rs.every((r) => r.shape === 'path' && typeof r.value === 'string' && normalizePath(r.value) !== null)) return pathChain(x, of);
  return otherChain(x, of);
}

// ---------------------------------------------------------------- paths

interface PathCand {
  values: string[];
  prefixes: string[];
}

const admitsPath = (c: PathCand, v: string) => {
  const n = normalizePath(v);
  return n !== null && (c.values.some((x) => normalizePath(x) === n) || c.prefixes.some((p) => pathUnder(n, p)));
};
/** Whether a admits everything b admits. */
const containsPath = (a: PathCand, b: PathCand) => b.values.every((v) => admitsPath(a, v)) && b.prefixes.every((p) => a.prefixes.some((q) => pathUnder(p, q)));
const minimal = (dirs: string[]) => [...new Set(dirs)].filter((p, _, all) => !all.some((q) => q !== p && pathUnder(p, q))).sort();

function pathChain(x: ChainInput, of: number): Alternatives {
  const recs = x.records.map(({ r, day }) => ({ v: normalizePath(r.value as string)!, day }));
  const values = [...new Set(recs.map((r) => r.v))].sort();
  const chain: PathCand[] = [{ values, prefixes: [] }];
  let level = minimal(values.map((v) => parentOf(v)).filter((p): p is string => p !== null));
  while (level.length) {
    chain.push({ values: [], prefixes: level });
    if (level.length === 1) {
      const up = parentOf(level[0]!);
      if (up !== null) chain.push({ values: [], prefixes: [up] });
      break;
    }
    level = minimal(level.map((p) => parentOf(p)).filter((p): p is string => p !== null));
  }
  const pick: PathCand = x.derived.prefixes?.length
    ? { values: ((x.derived.values ?? []) as string[]).map((v) => normalizePath(v)!).sort(), prefixes: x.derived.prefixes.map((p) => p.prefix).sort() }
    : { values, prefixes: [] };
  const strictly = (a: PathCand, b: PathCand) => containsPath(a, b) && !containsPath(b, a);
  const tighter = [...chain].reverse().find((c) => strictly(pick, c)) ?? null;
  const looser = chain.find((c) => strictly(c, pick)) ?? null;

  const dirEvidence = (dir: string) => {
    const direct = recs.filter((r) => parentOf(r.v) === dir);
    if (direct.length) {
      const children = new Set(direct.map((r) => r.v)).size;
      const sessionDays = new Set(direct.map((r) => r.day)).size;
      const missingMass = x.mass(direct.map((r) => [r.day, r.v]));
      return { dir, direct: true, children, sessionDays, missingMass };
    }
    const under = recs.filter((r) => pathUnder(r.v, dir));
    const child = (v: string) => `${dir === '/' ? '' : dir}/${v.slice(dir === '/' ? 1 : dir.length + 1).split('/')[0]}`;
    return { dir, direct: false, children: new Set(under.map((r) => child(r.v))).size, sessionDays: new Set(under.map((r) => r.day)).size, missingMass: x.mass(under.map((r) => [r.day, child(r.v)])) };
  };
  const why = (e: ReturnType<typeof dirEvidence>): string | null => {
    if (!e.direct) return `${e.dir} is above the directories holding the values; the generator never generalises past the directory itself (docs/DESIGN.md A2)`;
    if (x.phase === 'literal') return 'prefixes apply in phase prefix and tuned only';
    if (x.prefixPasses(e.children, e.sessionDays, e.missingMass)) return null;
    const out: string[] = [];
    const k = x.rule.estimator === 'counts' ? x.rule.minChildren : 2;
    const m = x.rule.estimator === 'counts' ? x.rule.minSessionDays : 2;
    if (e.children < k) out.push(`${plural(e.children, 'child', 'children')}, fewer than ${k}`);
    if (e.sessionDays < m) out.push(`${plural(e.sessionDays, 'session-day', 'session-days')}, fewer than ${m}`);
    if (x.rule.estimator === 'good-turing' && e.missingMass < x.rule.minMissingMass) out.push(`missing mass ${f2(e.missingMass)} below ${x.rule.minMissingMass}`);
    return `${e.dir}: ${out.join('; ')}`;
  };
  const toCand = (c: PathCand, prev: PathCand | null): Candidate => {
    const ev = c.prefixes.map(dirEvidence);
    const fails = ev.map(why).filter((w): w is string => w !== null);
    const admits: string[] = [];
    if (prev) {
      for (const p of c.prefixes) {
        const seen = x.pathsSeen.filter((v) => admitsPath({ values: [], prefixes: [p] }, v) && !admitsPath(prev, v));
        admits.push(...[...new Set(seen)].sort().slice(0, 2));
        if (!prev.prefixes.includes(p)) admits.push(`${p}/<anything else under it>`);
      }
    }
    const literal = c.prefixes.length === 0;
    const summary = literal
      ? `one of ${c.values.length}: ${c.values.join(', ')}`
      : `under ${c.prefixes.join(', ')}${c.values.length ? `, or one of ${c.values.length}: ${c.values.join(', ')}` : ''}`;
    return {
      constraint: literal ? 'literal' : 'prefix',
      summary,
      ...(c.values.length || literal ? { values: c.values } : {}),
      ...(literal ? {} : { prefixes: c.prefixes }),
      covers: { calls: recs.filter((r) => admitsPath(c, r.v)).length, of },
      admits: [...new Set(admits)],
      evidence: literal
        ? { distinct: values.length, sessionDays: new Set(recs.map((r) => r.day)).size }
        : { directories: ev.map(({ dir, children, sessionDays, missingMass }) => ({ dir, children, sessionDays, missingMass })) },
      gated: literal || fails.length === 0,
      gate: literal ? 'always available' : fails.length ? fails.join('; ') : `earned: ${ev.map((e) => `${e.dir} (${plural(e.children, 'child', 'children')} across ${plural(e.sessionDays, 'session-day', 'session-days')}, missing mass ${f2(e.missingMass)})`).join('; ')}`,
    };
  };
  const pickCand = toCand(pick, tighter);
  return {
    pick: pickCand,
    tighter: tighter ? toCand(tighter, [...chain].reverse().find((c) => strictly(tighter, c)) ?? null) : null,
    ...(tighter ? {} : { tighterNone: LITERAL_FLOOR }),
    looser: looser ? toCand(looser, pick) : null,
    ...(looser ? {} : { looserNone: 'the chain ends at the filesystem root' }),
  };
}

// ---------------------------------------------------------------- numbers

function numberChain(x: ChainInput, of: number): Alternatives {
  const recs = x.records.map(({ r, day }) => ({ v: r.value as number, day }));
  const values = [...new Set(recs.map((r) => r.v))].sort((a, b) => a - b);
  const min = values[0]!;
  const max = values[values.length - 1]!;
  const integer = values.every((v) => Number.isInteger(v)) || x.schema?.type === 'integer';
  const sMin = typeof x.schema?.minimum === 'number' ? x.schema.minimum : undefined;
  const sMax = typeof x.schema?.maximum === 'number' ? x.schema.maximum : undefined;
  const sessionDays = new Set(recs.map((r) => r.day)).size;
  const novelty = x.mass(recs.map((r) => [r.day, key(r.v)]));
  const kind = integer ? 'integer' : 'number';
  const literal: Candidate = { constraint: 'literal', summary: `one of ${values.length}: ${values.join(', ')}`, values, covers: { calls: of, of }, admits: [], evidence: { distinct: values.length, sessionDays }, gated: true, gate: 'always available' };
  let range: Candidate | null = null;
  if (values.length >= 2) {
    let lo = 0;
    for (let i = 1; i + 1 < values.length; i++) if (values[i + 1]! - values[i]! > values[lo + 1]! - values[lo]!) lo = i;
    const mid = integer ? Math.floor((values[lo]! + values[lo + 1]!) / 2) : (values[lo]! + values[lo + 1]!) / 2;
    const passes = x.phase === 'tuned' && x.rangePasses();
    const fails: string[] = [];
    if (x.phase !== 'tuned') fails.push('ranges apply in phase tuned only');
    else if (!passes) {
      if (sessionDays < 2) fails.push(`${plural(sessionDays, 'session-day', 'session-days')}, fewer than 2`);
      if (x.rule.estimator === 'counts' && (values.length < x.rule.minChildren || sessionDays < x.rule.minSessionDays)) fails.push(`${values.length} distinct values across ${plural(sessionDays, 'session-day', 'session-days')}, below the counts rule`);
      if (x.rule.estimator === 'good-turing' && novelty < x.rule.minMissingMass) fails.push(`novelty ${f2(novelty)} below ${x.rule.minMissingMass}`);
    }
    range = {
      constraint: 'range',
      summary: `an ${kind} from ${min} to ${max}`,
      minimum: min,
      maximum: max,
      covers: { calls: of, of },
      admits: values.includes(mid) ? [] : [String(mid)],
      evidence: { distinct: values.length, sessionDays, novelty },
      gated: passes,
      gate: passes ? `earned: ${values.length} distinct values across ${plural(sessionDays, 'session-day', 'session-days')}, novelty ${f2(novelty)}` : fails.join('; '),
    };
  }
  const step = Math.max(1, max - min);
  const beyond: string[] = [];
  if (sMax === undefined || max + step <= sMax) beyond.push(String(max + step));
  if (sMin !== undefined && sMin < min) beyond.push(String(sMin));
  if (sMin === undefined) beyond.push(String(min - step));
  const bounded = sMin !== undefined || sMax !== undefined;
  const bounds: Candidate = {
    constraint: bounded ? 'schema-bounds' : 'any',
    summary: bounded ? `any ${kind} the server's schema accepts${sMin !== undefined ? `, at least ${sMin}` : ''}${sMax !== undefined ? `, at most ${sMax}` : ''}` : `any ${kind}`,
    ...(sMin !== undefined ? { minimum: sMin } : {}),
    ...(sMax !== undefined ? { maximum: sMax } : {}),
    covers: { calls: of, of },
    admits: beyond,
    evidence: { schema: { ...(sMin !== undefined ? { minimum: sMin } : {}), ...(sMax !== undefined ? { maximum: sMax } : {}) } },
    gated: false,
    gate: "the server's own bounds: no evidence in the trace reaches them; an approver's choice",
  };
  const chain = [literal, ...(range ? [range] : []), bounds];
  const i = x.derived.range ? 1 : 0;
  const inside = (c: Candidate) => recs.filter((r) => (c.values ? (c.values as number[]).includes(r.v) : (c.minimum === undefined || r.v >= c.minimum) && (c.maximum === undefined || r.v <= c.maximum))).length;
  for (const c of chain) c.covers = { calls: inside(c), of };
  return {
    pick: chain[i]!,
    tighter: i > 0 ? chain[i - 1]! : null,
    ...(i > 0 ? {} : { tighterNone: LITERAL_FLOOR }),
    looser: chain[i + 1] ?? null,
    ...(chain[i + 1] ? {} : { looserNone: 'nothing is looser than any number' }),
  };
}

// ---------------------------------------------------------------- URLs and other literals

function urlChain(x: ChainInput, of: number): Alternatives {
  const values = (x.derived.values ?? []) as string[];
  const schemes = [...new Set(x.records.map(({ r }) => r.url!.scheme))].sort();
  return {
    pick: { constraint: 'scheme-and-host', summary: `scheme and host one of ${values.length}: ${values.join(', ')}`, values, covers: { calls: of, of }, admits: [], evidence: { distinct: values.length, sessionDays: new Set(x.records.map((r) => r.day)).size }, gated: true, gate: 'always available' },
    tighter: null,
    tighterNone: "the recorder keeps a URL's scheme and host only, so no tighter candidate can be listed",
    looser: { constraint: 'any-host', summary: `scheme ${schemes.join(' or ')}, any host`, values: schemes, covers: { calls: of, of }, admits: schemes.map((s) => `${s}://<another host>/`), evidence: { schemes }, gated: false, gate: 'no rule generalises a host; an approver\'s choice' },
  };
}

function otherChain(x: ChainInput, of: number): Alternatives {
  const values = x.derived.values ?? [];
  const bools = values.length > 0 && values.every((v) => typeof v === 'boolean');
  const pick: Candidate = { constraint: 'literal', summary: `one of ${values.length}: ${values.map((v) => (typeof v === 'string' ? v : key(v))).join(', ')}`, values, covers: { calls: of, of }, admits: [], evidence: { distinct: values.length, sessionDays: new Set(x.records.map((r) => r.day)).size }, gated: true, gate: 'always available' };
  if (bools && values.length === 2) return { pick, tighter: null, tighterNone: LITERAL_FLOOR, looser: null, looserNone: 'both boolean values are already listed' };
  const type = bools ? 'boolean' : values.every((v) => typeof v === 'string') ? 'string' : 'value';
  return {
    pick,
    tighter: null,
    tighterNone: LITERAL_FLOOR,
    looser: {
      constraint: 'any',
      summary: `any ${type}`,
      covers: { calls: of, of },
      admits: bools ? [String(!values[0])] : [`<a ${type} not in the trace>`],
      evidence: {},
      gated: false,
      gate: 'no structure to generalise to: a format class is deferred (docs/OPEN_QUESTIONS.md 25); an approver\'s choice',
    },
  };
}

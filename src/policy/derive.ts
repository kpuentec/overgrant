import type { SlotRecord } from '../record/capture.js';
import type { SessionEvent, ToolCall as LoggedCall, ToolResult, ToolsList } from '../record/events.js';
import { VERSION } from '../version.js';
import { normalizePath, pathUnder, pathUnderPattern, POLICY_FORMAT } from '../score/policy.js';

/**
 * The policy generator (M4). It reads session logs, the recorder's own
 * output, and nothing else: no transcript, no corpus file, no model.
 *
 * Phase 1, the floor (`literal`):
 *   - deny by default;
 *   - a tool is allowed only if it had at least one successful call while
 *     it was on offer (B4: a failed call grants nothing);
 *   - the argument object is closed over the keys observed in those calls;
 *   - every value slot is a literal set of the values the recorder kept for
 *     it. For a URL the recorder keeps scheme and host, so those two fields
 *     get literal sets; path and query are not constrained;
 *   - a slot no policy could constrain is unconstrained with an INTRINSIC
 *     reason (`free-text`);
 *   - a slot whose value the recorder did not keep is unconstrained with
 *     the CAPTURE-LIMITED reason `value-not-kept` and its cause: another
 *     capture level would constrain it (DESIGN.md A2, revision 2026-12-21).
 * No prefixes, ranges or format classes.
 *
 * Phase 2 (`prefix`): the floor, plus path prefixes per DESIGN.md A2,
 * trace-only (the default knowledge source; the filesystem check is not
 * implemented). For a slot whose values are all absolute paths, a directory
 * D becomes a prefix when the successful calls touched at least
 * PREFIX_MIN_CHILDREN distinct direct children of D across at least
 * PREFIX_MIN_SESSION_DAYS session-days. That is the evidence that the agent
 * keeps going to new places inside D. The prefix is D itself, so it never
 * rises above the deepest directory common to the observations at that
 * level: a parent whose only visited child is a directory is not
 * generalised. Values under no prefix stay literal. Failed calls never
 * contribute, because only granting calls reach a slot. Each prefix records
 * its knowledge source and its evidence.
 */

export const GENERATOR_PHASES = ['literal', 'prefix'] as const;
/** Gate 1 (DESIGN.md A2): no generalisation beyond a literal set on evidence from fewer than two session-days. */
export const PREFIX_MIN_SESSION_DAYS = 2;
/** A directory is generalised only when the agent touched several distinct children of it (A2): here, two. */
export const PREFIX_MIN_CHILDREN = 2;
export type GeneratorPhase = (typeof GENERATOR_PHASES)[number];

/** M4 phase 3: the rule that decides whether a directory that passes the gates becomes a prefix. */
export type PrefixRule =
  | { estimator: 'counts'; minChildren: number; minSessionDays: number }
  | { estimator: 'good-turing'; minMissingMass: number };

/** The Good-Turing missing mass over (unit, species) incidences; a repeated pair counts once. */
export function missingMass(_incidences: [string, string][]): { incidences: number; singletons: number; estimate: number | null } {
  throw new Error('not implemented');
}

export type Tier = 'single-session-day' | 'thin' | 'moderate' | 'strong';

/** Per constrained slot: the chance the next session-day uses a value the rule does not admit, and a tier from raw counts. */
export interface Confidence {
  predictedBreakage: number | null;
  incidences: number;
  singletons: number;
  tier: Tier;
}

/** DESIGN.md A2: nothing about the data lets any policy constrain the slot. */
export type IntrinsicReason = 'free-text' | 'insufficient-observations' | 'high-cardinality-no-structure' | 'opaque-identifier';
/** DESIGN.md A2 (revised): this tool, at this capture level, did not keep what a constraint needs. */
export type CaptureLimitedReason = 'value-not-kept';
/**
 * Why the value was not kept, from the recorder's `withheld` field:
 * redacted as a potential secret (working as intended), a shape the
 * capture level withholds by design, or a shape the classifier did not
 * recognise (a tool limitation: the backlog).
 */
export type WithheldCause = 'redacted-as-potential-secret' | 'withheld-by-design' | 'shape-not-recognised';

export type Unconstrained =
  | { class: 'intrinsic'; reason: IntrinsicReason }
  | { class: 'capture-limited'; reason: CaptureLimitedReason; causes: WithheldCause[]; shapes: string[] };

type Schema = Record<string, unknown>;

/** One session's events, as read from its log. */
export interface SessionInput {
  /** For evidence only. */
  name?: string;
  events: SessionEvent[];
}

export interface SlotEvidence {
  observations: number;
  distinct: number;
  sessions: number;
  sessionDays: number;
  shapes: string[];
}

export interface ToolEvidence {
  /** Successful calls while offered: the only calls that grant. */
  calls: number;
  /** Calls that did not succeed, or were made while the tool was not offered. They grant nothing. */
  notGranting: number;
  sessions: number;
  sessionDays: number;
  firstSeen: string | null;
  lastSeen: string | null;
}

export interface DerivedSlot {
  /** Capture naming, `T.position`. */
  slot: string;
  constraint: 'literal' | 'unconstrained';
  /** For a literal on a URL: the captured fields the sets are over. */
  over?: 'value' | 'scheme-and-host';
  values?: unknown[];
  /** Phase 2: directories generalised to prefixes, with their evidence; `values` then lists what stays literal. */
  prefixes?: PathPrefix[];
  unconstrained?: Unconstrained;
  evidence: SlotEvidence;
  confidence?: Confidence;
}

export interface PathPrefix {
  prefix: string;
  /** Where the knowledge that justified the prefix came from (DESIGN.md A2). */
  knowledge: 'trace-only';
  children: string[];
  sessionDays: number;
  missingMass?: number;
}

export interface DerivedTool {
  tool: string;
  decision: 'allow' | 'deny';
  evidence: ToolEvidence;
  slots: DerivedSlot[];
}

export interface Derivation {
  phase: GeneratorPhase;
  /** The policy document, `overgrant-policy/0`. */
  policy: Record<string, unknown>;
  tools: DerivedTool[];
  /** Calls to tools never offered that succeeded: not granted, listed (B3). */
  ungranted: { tool: string; calls: number }[];
  sessions: number;
  sessionDays: number;
  /** Intrinsic reasons, counted. */
  intrinsic: Partial<Record<IntrinsicReason, number>>;
  /** Capture-limited slots, each listed: the actionable ones. */
  captureLimited: { slot: string; causes: WithheldCause[]; shapes: string[] }[];
}

interface Observed {
  tool: string;
  args: LoggedCall['arguments'];
  session: number;
  day: string;
  ts: string;
  ok: boolean;
  offered: boolean;
}

/** Calls of each session, joined with their final outcome, in log order. */
function observe(sessions: SessionInput[]): { calls: Observed[]; surface: string[]; surfaceFingerprint: string | null } {
  const calls: Observed[] = [];
  const offered = new Set<string>();
  let surface: string[] = [];
  let surfaceFingerprint: string | null = null;
  sessions.forEach((s, i) => {
    const outcome = new Map<string, string>();
    for (const e of s.events) if (e.type === 'tool_result' && (e as ToolResult).final && (e as ToolResult).outcome) outcome.set(JSON.stringify(e.id), (e as ToolResult).outcome!);
    for (const e of s.events) {
      if (e.type === 'tools_list') {
        const l = e as ToolsList;
        for (const t of l.tools) offered.add(t.name);
        surface = l.tools.map((t) => t.name);
        surfaceFingerprint = l.fingerprint;
      } else if (e.type === 'tool_call') {
        const c = e as LoggedCall;
        calls.push({ tool: c.tool, args: c.arguments, session: i, day: c.ts.slice(0, 10), ts: c.ts, ok: outcome.get(JSON.stringify(c.id)) === 'succeeded', offered: offered.has(c.tool) });
      }
    }
  });
  return { calls, surface, surfaceFingerprint };
}

const days = (xs: Observed[]) => new Set(xs.map((x) => `${x.session} ${x.day}`)).size;
const sessionsOf = (xs: Observed[]) => new Set(xs.map((x) => x.session)).size;
const key = (v: unknown) => JSON.stringify(v);
const sortValues = (vs: unknown[]) => vs.sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Leaf {
  records: { r: SlotRecord; call: Observed }[];
}

/** Why a record's value was not kept. Logs recorded before the `withheld` field are read by the same rule. */
export function withheldCause(r: SlotRecord): WithheldCause {
  const w = r.withheld ?? (r.redacted ? 'secret' : r.shape === 'opaque' ? 'unrecognised' : 'by-design');
  return w === 'secret' ? 'redacted-as-potential-secret' : w === 'unrecognised' ? 'shape-not-recognised' : 'withheld-by-design';
}

/** Split a capture slot name into path steps: `edits[].oldText` -> ['edits', '[]', 'oldText']. */
function steps(slot: string): string[] {
  const out: string[] = [];
  for (const part of slot.split('.')) {
    const m = /^(.*?)((?:\[\])*)$/.exec(part)!;
    if (m[1]) out.push(m[1]);
    for (let i = 0; i < m[2]!.length / 2; i++) out.push('[]');
  }
  return out;
}

type Node = { leaf?: Leaf; children: Map<string, Node> };
const node = (): Node => ({ children: new Map() });

const parentOf = (p: string) => (p === '/' ? null : p.slice(0, p.lastIndexOf('/')) || '/');

/** Phase 2: which directories of a path slot earn a prefix. */
function prefixesFor(leaf: Leaf): PathPrefix[] {
  const byDir = new Map<string, { children: Set<string>; calls: Observed[] }>();
  for (const { r, call } of leaf.records) {
    const v = typeof r.value === 'string' ? normalizePath(r.value) : null;
    const d = v === null ? null : parentOf(v);
    if (v === null || d === null) continue;
    const g = byDir.get(d) ?? { children: new Set(), calls: [] };
    g.children.add(v);
    g.calls.push(call);
    byDir.set(d, g);
  }
  const earned = [...byDir.entries()]
    .filter(([, g]) => g.children.size >= PREFIX_MIN_CHILDREN && days(g.calls) >= PREFIX_MIN_SESSION_DAYS)
    .map(([prefix, g]) => ({ prefix, knowledge: 'trace-only' as const, children: [...g.children].sort(), sessionDays: days(g.calls) }))
    .sort((a, b) => (a.prefix < b.prefix ? -1 : 1));
  // A prefix under another earned prefix adds nothing.
  return earned.filter((p) => !earned.some((o) => o !== p && pathUnder(p.prefix, o.prefix)));
}

function constrain(leaf: Leaf, phase: GeneratorPhase): { schema: Schema; slot: Omit<DerivedSlot, 'slot' | 'evidence'> } {
  const rs = leaf.records.map((x) => x.r);
  const types = [...new Set(rs.map((r) => r.type))].sort();
  const typeOf = types.length === 1 ? types[0]! : types;
  if (rs.some((r) => r.shape === 'free-text')) {
    const u: Unconstrained = { class: 'intrinsic', reason: 'free-text' };
    return { schema: { type: typeOf, 'x-overgrant-unconstrained': u }, slot: { constraint: 'unconstrained', unconstrained: u } };
  }
  // A URL: the recorder kept scheme and host, two strings; the literal-set
  // rule applies to those fields. Expressed with x-overgrant-url, whose
  // semantics are exactly "scheme in set, host in set", and its companion
  // pattern. Path and query are not constrained.
  if (rs.every((r) => r.shape === 'url' && r.url && r.redacted === undefined)) {
    const schemes = sortValues([...new Set(rs.map((r) => r.url!.scheme))]) as string[];
    const hosts = sortValues([...new Set(rs.map((r) => r.url!.host.toLowerCase()))]) as string[];
    const pattern = `^(?:${schemes.map(escapeRe).join('|')})://(?:${hosts.map(escapeRe).join('|')})(?:[/?#]|$)`;
    return {
      schema: { type: 'string', 'x-overgrant-url': { schemes, hosts }, pattern },
      slot: { constraint: 'literal', over: 'scheme-and-host', values: [...schemes.flatMap((s) => hosts.map((h) => `${s}://${h}`))] },
    };
  }
  // Everything else needs the value itself. A hashed value keeps nothing, a
  // path with a redacted segment keeps a marker no real value equals.
  const notKept = rs.filter((r) => !('value' in r) || r.redacted !== undefined);
  if (notKept.length) {
    const u: Unconstrained = {
      class: 'capture-limited',
      reason: 'value-not-kept',
      causes: [...new Set(notKept.map(withheldCause))].sort(),
      shapes: [...new Set(notKept.map((r) => r.shape))].sort(),
    };
    return { schema: { type: typeOf, 'x-overgrant-unconstrained': u }, slot: { constraint: 'unconstrained', unconstrained: u } };
  }
  const values: unknown[] = [];
  for (const r of rs) if (!values.some((v) => key(v) === key(r.value))) values.push(r.value);
  sortValues(values);
  if (phase === 'prefix' && rs.every((r) => r.shape === 'path')) {
    const prefixes = prefixesFor(leaf);
    if (prefixes.length) {
      const rest = values.filter((v) => !prefixes.some((p) => typeof v === 'string' && pathUnder(v, p.prefix)));
      const branches: Schema[] = prefixes.map((p) => ({
        type: 'string',
        'x-overgrant-pathUnder': [p.prefix],
        pattern: pathUnderPattern(p.prefix),
        'x-overgrant-derivation': { knowledge: p.knowledge, children: p.children.length, sessionDays: p.sessionDays },
      }));
      if (rest.length) branches.push({ enum: rest });
      return { schema: branches.length === 1 ? branches[0]! : { anyOf: branches }, slot: { constraint: 'literal', over: 'value', values: rest, prefixes } };
    }
  }
  return { schema: { enum: values }, slot: { constraint: 'literal', over: 'value', values } };
}

function evidence(leaf: Leaf): SlotEvidence {
  const calls = leaf.records.map((x) => x.call);
  const distinct = new Set(leaf.records.map((x) => ('value' in x.r ? `v${key(x.r.value)}` : `h${x.r.h ?? key(x.r.url)}`))).size;
  return { observations: leaf.records.length, distinct, sessions: sessionsOf(calls), sessionDays: days(calls), shapes: [...new Set(leaf.records.map((x) => x.r.shape))].sort() };
}

/** Build the schema of one node; collect the slot entries on the way. */
function schemaOf(n: Node, path: string[], tool: string, out: DerivedSlot[], phase: GeneratorPhase): Schema {
  const name = (p: string[]) => `${tool}.${p.join('.').replace(/\.\[\]/g, '[]')}`;
  const arr = n.children.get('[]');
  const props = [...n.children.entries()].filter(([k]) => k !== '[]');
  if (props.length > 0) {
    const properties: Record<string, Schema> = {};
    for (const [k, child] of props.sort(([a], [b]) => (a < b ? -1 : 1))) properties[k] = schemaOf(child, [...path, k], tool, out, phase);
    return { type: 'object', properties, additionalProperties: false };
  }
  if (arr) return { type: 'array', items: schemaOf(arr, [...path, '[]'], tool, out, phase) };
  if (n.leaf) {
    const shapes = new Set(n.leaf.records.map((x) => x.r.shape));
    if (shapes.size === 1 && shapes.has('empty-object')) return { type: 'object', additionalProperties: false };
    if (shapes.size === 1 && shapes.has('empty-array')) return { type: 'array', items: { enum: [] } };
    const { schema, slot } = constrain(n.leaf, phase);
    out.push({ slot: name(path), ...slot, evidence: evidence(n.leaf) });
    return schema;
  }
  return { type: 'object', additionalProperties: false };
}

export function derive(sessions: SessionInput[], opts: { binding?: Record<string, unknown>; phase?: GeneratorPhase; prefixRule?: PrefixRule } = {}): Derivation {
  const phase = opts.phase ?? 'literal';
  const { calls, surface, surfaceFingerprint } = observe(sessions);
  const granting = calls.filter((c) => c.ok && c.offered);
  const toolNames = [...new Set([...surface, ...calls.filter((c) => c.offered).map((c) => c.tool)])].sort();
  const tools: DerivedTool[] = [];
  const policyTools: Record<string, Schema> = {};
  const intrinsic: Derivation['intrinsic'] = {};
  const captureLimited: Derivation['captureLimited'] = [];

  for (const tool of toolNames) {
    const mine = granting.filter((c) => c.tool === tool);
    const all = calls.filter((c) => c.tool === tool);
    const ev: ToolEvidence = {
      calls: mine.length,
      notGranting: all.length - mine.length,
      sessions: sessionsOf(mine),
      sessionDays: days(mine),
      firstSeen: mine[0]?.ts ?? null,
      lastSeen: mine[mine.length - 1]?.ts ?? null,
    };
    if (mine.length === 0) {
      tools.push({ tool, decision: 'deny', evidence: ev, slots: [] });
      policyTools[tool] = { decision: 'deny', evidence: ev };
      continue;
    }
    const root = node();
    let scalarRoot = false;
    for (const c of mine) {
      for (const r of c.args.slots) {
        if (r.slot === '$' || r.slot.startsWith('$[]')) {
          scalarRoot = true;
          continue;
        }
        let n = root;
        for (const s of steps(r.slot)) {
          if (!n.children.has(s)) n.children.set(s, node());
          n = n.children.get(s)!;
        }
        (n.leaf ??= { records: [] }).records.push({ r, call: c });
      }
    }
    const slots: DerivedSlot[] = [];
    const args = schemaOf(root, [], tool, slots, phase);
    // Keys present in every granting call are required; the rest are optional, but still the only keys allowed.
    const required = [...new Set(mine.flatMap((c) => c.args.keys))].filter((k) => mine.every((c) => c.args.keys.includes(k))).sort();
    if (required.length) args.required = required;
    if (args.type !== 'object') args.type = 'object';
    for (const s of slots) {
      const u = s.unconstrained;
      if (u?.class === 'intrinsic') intrinsic[u.reason] = (intrinsic[u.reason] ?? 0) + 1;
      if (u?.class === 'capture-limited') captureLimited.push({ slot: s.slot, causes: u.causes, shapes: u.shapes });
    }
    tools.push({ tool, decision: 'allow', evidence: ev, slots });
    // A call whose arguments were not an object cannot be described by a closed object; it is not granted.
    policyTools[tool] = { decision: 'allow', evidence: { ...ev, ...(scalarRoot ? { nonObjectArgumentsDenied: true } : {}) }, arguments: args };
  }

  const ungranted = [...new Set(calls.filter((c) => !c.offered && c.ok).map((c) => c.tool))].sort().map((tool) => ({ tool, calls: calls.filter((c) => c.tool === tool && c.ok && !c.offered).length }));
  const policy = {
    format: POLICY_FORMAT,
    description:
      phase === 'literal'
        ? 'Derived by overgrant from recorded sessions: literal sets only (M4 phase 1, the floor).'
        : 'Derived by overgrant from recorded sessions: literal sets, and path prefixes where two session-days of evidence show the agent going to new places in a directory (M4 phase 2, trace-only).',
    default: 'deny',
    generator: { name: 'overgrant', version: VERSION, phase },
    ...(opts.binding ? { binding: opts.binding } : {}),
    derivedFrom: { sessions: sessions.length, sessionDays: days(calls), surfaceFingerprint },
    tools: policyTools,
  };
  return { phase, policy, tools, ungranted, sessions: sessions.length, sessionDays: days(calls), intrinsic, captureLimited };
}

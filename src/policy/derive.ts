import type { SlotRecord } from '../record/capture.js';
import type { SessionEvent, ToolCall as LoggedCall, ToolResult, ToolsList } from '../record/events.js';
import { VERSION } from '../version.js';
import { POLICY_FORMAT } from '../score/policy.js';

/**
 * The policy generator (M4). It reads session logs, the recorder's own
 * output, and nothing else: no transcript, no corpus file, no model.
 *
 * Phase 1, the floor (`literal`):
 *   - deny by default;
 *   - a tool is allowed only if it had at least one successful call while
 *     it was on offer (B4: a failed call grants nothing);
 *   - the argument object is closed over the keys observed in those calls;
 *   - every value slot is a literal set of the values observed in them;
 *   - free text is unconstrained, with reason `free-text`;
 *   - a value the recorder did not keep cannot form a literal set: the slot
 *     is unconstrained with reason `value-not-kept`, and counted.
 * No prefixes, ranges, format classes or URL constraints.
 */

export const GENERATOR_PHASES = ['literal'] as const;
export type GeneratorPhase = (typeof GENERATOR_PHASES)[number];

export type UnconstrainedReason = 'free-text' | 'value-not-kept';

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
  reason?: UnconstrainedReason;
  values?: unknown[];
  evidence: SlotEvidence;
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
  unconstrained: Record<UnconstrainedReason, number>;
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

interface Leaf {
  records: { r: SlotRecord; call: Observed }[];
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

function literalOrUnconstrained(leaf: Leaf): { schema: Schema; slot: Omit<DerivedSlot, 'slot' | 'evidence'> } {
  const rs = leaf.records.map((x) => x.r);
  const types = [...new Set(rs.map((r) => r.type))].sort();
  const typeOf = types.length === 1 ? types[0]! : types;
  if (rs.some((r) => r.shape === 'free-text')) {
    return { schema: { type: typeOf, 'x-overgrant-unconstrained': { reason: 'free-text' } }, slot: { constraint: 'unconstrained', reason: 'free-text' } };
  }
  // A literal set needs the value itself. A URL keeps only scheme and host,
  // a hashed value keeps nothing, and a path with a redacted segment keeps a
  // marker that no real value equals.
  const kept = rs.every((r) => 'value' in r && r.redacted === undefined);
  if (!kept) {
    return { schema: { type: typeOf, 'x-overgrant-unconstrained': { reason: 'value-not-kept' } }, slot: { constraint: 'unconstrained', reason: 'value-not-kept' } };
  }
  const values: unknown[] = [];
  for (const r of rs) if (!values.some((v) => key(v) === key(r.value))) values.push(r.value);
  values.sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return { schema: { enum: values }, slot: { constraint: 'literal', values } };
}

function evidence(leaf: Leaf): SlotEvidence {
  const calls = leaf.records.map((x) => x.call);
  const distinct = new Set(leaf.records.map((x) => ('value' in x.r ? `v${key(x.r.value)}` : `h${x.r.h ?? key(x.r.url)}`))).size;
  return { observations: leaf.records.length, distinct, sessions: sessionsOf(calls), sessionDays: days(calls), shapes: [...new Set(leaf.records.map((x) => x.r.shape))].sort() };
}

/** Build the schema of one node; collect the slot entries on the way. */
function schemaOf(n: Node, path: string[], tool: string, out: DerivedSlot[]): Schema {
  const name = (p: string[]) => `${tool}.${p.join('.').replace(/\.\[\]/g, '[]')}`;
  const arr = n.children.get('[]');
  const props = [...n.children.entries()].filter(([k]) => k !== '[]');
  if (props.length > 0) {
    const properties: Record<string, Schema> = {};
    for (const [k, child] of props.sort(([a], [b]) => (a < b ? -1 : 1))) properties[k] = schemaOf(child, [...path, k], tool, out);
    return { type: 'object', properties, additionalProperties: false };
  }
  if (arr) return { type: 'array', items: schemaOf(arr, [...path, '[]'], tool, out) };
  if (n.leaf) {
    const shapes = new Set(n.leaf.records.map((x) => x.r.shape));
    if (shapes.size === 1 && shapes.has('empty-object')) return { type: 'object', additionalProperties: false };
    if (shapes.size === 1 && shapes.has('empty-array')) return { type: 'array', items: { enum: [] } };
    const { schema, slot } = literalOrUnconstrained(n.leaf);
    out.push({ slot: name(path), ...slot, evidence: evidence(n.leaf) });
    return schema;
  }
  return { type: 'object', additionalProperties: false };
}

export function derive(sessions: SessionInput[], opts: { binding?: Record<string, unknown> } = {}): Derivation {
  const { calls, surface, surfaceFingerprint } = observe(sessions);
  const granting = calls.filter((c) => c.ok && c.offered);
  const toolNames = [...new Set([...surface, ...calls.filter((c) => c.offered).map((c) => c.tool)])].sort();
  const tools: DerivedTool[] = [];
  const policyTools: Record<string, Schema> = {};
  const unconstrained: Record<UnconstrainedReason, number> = { 'free-text': 0, 'value-not-kept': 0 };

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
    const args = schemaOf(root, [], tool, slots);
    // Keys present in every granting call are required; the rest are optional, but still the only keys allowed.
    const required = [...new Set(mine.flatMap((c) => c.args.keys))].filter((k) => mine.every((c) => c.args.keys.includes(k))).sort();
    if (required.length) args.required = required;
    if (args.type !== 'object') args.type = 'object';
    for (const s of slots) if (s.reason) unconstrained[s.reason]++;
    tools.push({ tool, decision: 'allow', evidence: ev, slots });
    // A call whose arguments were not an object cannot be described by a closed object; it is not granted.
    policyTools[tool] = { decision: 'allow', evidence: { ...ev, ...(scalarRoot ? { nonObjectArgumentsDenied: true } : {}) }, arguments: args };
  }

  const ungranted = [...new Set(calls.filter((c) => !c.offered && c.ok).map((c) => c.tool))].sort().map((tool) => ({ tool, calls: calls.filter((c) => c.tool === tool && c.ok && !c.offered).length }));
  const policy = {
    format: POLICY_FORMAT,
    description: 'Derived by overgrant from recorded sessions: literal sets only (M4 phase 1, the floor).',
    default: 'deny',
    generator: { name: 'overgrant', version: VERSION, phase: 'literal' },
    ...(opts.binding ? { binding: opts.binding } : {}),
    derivedFrom: { sessions: sessions.length, sessionDays: days(calls), surfaceFingerprint },
    tools: policyTools,
  };
  return { phase: 'literal', policy, tools, ungranted, sessions: sessions.length, sessionDays: days(calls), unconstrained };
}

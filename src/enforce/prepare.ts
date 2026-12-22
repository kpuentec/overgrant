import { createHash } from 'node:crypto';
import { judge } from '../report/destructive.js';
import { loadPolicy, PolicyError } from '../score/policy.js';
import type { Decider } from '../score/types.js';

/**
 * Turning a policy document into something enforce can run, and refusing
 * to start when the document is not ready to be enforced:
 *
 *  - not an overgrant policy the scorer's adapter can evaluate
 *  - a pending slot (docs/DESIGN.md B6), unless every pending slot is resolved
 *    to its literal set, the always-available smallest candidate
 *  - an allowed tool judged destructive from its name and schema
 *    (docs/DESIGN.md D2), unless approved: a destructive grant learned from a
 *    recording may be an attack the recording captured
 *
 * Calls are decided by the scorer's own adapter, so enforce and the scorer
 * cannot disagree about a call.
 */

export class EnforceSetupError extends Error {}

export interface PrepareOptions {
  approveDestructive?: boolean;
  resolvePendingToLiteral?: boolean;
}

export interface AllowedTool {
  /** The derived constraint on the arguments, when there is one. */
  arguments?: Record<string, unknown>;
  /** The tool's definition fingerprint at derivation (docs/DESIGN.md B3). */
  fingerprint?: string;
}

export interface Prepared {
  policy: Record<string, unknown>;
  decider: Decider;
  allowed: Map<string, AllowedTool>;
  /** sha256 of the policy as enforced. */
  digest: string;
  notes: string[];
}

type Obj = Record<string, any>;

function pendingSlots(rule: Obj): string[] {
  const ev = rule.evidence ?? {};
  const listed = Array.isArray(ev.pending) ? (ev.pending as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  const marked = Object.entries((ev.alternatives ?? {}) as Obj)
    .filter(([, a]) => a && typeof a === 'object' && a.pending === true)
    .map(([slot]) => slot);
  return [...new Set([...listed, ...marked])];
}

function literalFor(rule: Obj, slot: string): unknown[] | null {
  const a = rule.evidence?.alternatives?.[slot] as Obj | undefined;
  for (const c of [a?.pick, a?.tighter, a?.looser]) if (c && c.constraint === 'literal' && Array.isArray(c.values)) return c.values;
  return null;
}

export function preparePolicy(doc: unknown, opts: PrepareOptions = {}): Prepared {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new EnforceSetupError('the policy is not a JSON object');
  const policy = structuredClone(doc) as Obj;
  const tools = (policy.tools ?? {}) as Obj;
  const notes: string[] = [];

  // B6: pending slots.
  const pending = Object.entries(tools).flatMap(([name, r]) => (r && r.decision === 'allow' ? pendingSlots(r).map((slot) => ({ name, slot })) : []));
  if (pending.length && !opts.resolvePendingToLiteral) {
    throw new EnforceSetupError(
      `the policy has ${pending.length} pending slot${pending.length === 1 ? '' : 's'} (${pending.map((p) => `${p.name}.${p.slot}`).join(', ')}): ` +
        'the evidence supports more than one constraint there and none has been chosen. Choose one in the policy, or pass ' +
        '--resolve-pending-to-literal to resolve every pending slot to its literal set, the smallest candidate, which is always available. ' +
        'Its cost is breakage, which you will see as refusals.',
    );
  }
  for (const { name, slot } of pending) {
    const values = literalFor(tools[name], slot);
    if (!values) throw new EnforceSetupError(`pending slot ${name}.${slot} lists no literal set to resolve to; choose its constraint in the policy`);
    const props = (tools[name].arguments ??= { type: 'object', properties: {} }).properties ??= {};
    const prev = props[slot] && typeof props[slot] === 'object' ? props[slot] : {};
    props[slot] = { ...(prev.type ? { type: prev.type } : {}), ...(prev.description ? { description: prev.description } : {}), enum: values };
    const ev = tools[name].evidence;
    if (Array.isArray(ev?.pending)) ev.pending = ev.pending.filter((x: unknown) => x !== slot);
    if (ev?.alternatives?.[slot]?.pending) ev.alternatives[slot].pending = false;
    notes.push(`${name}.${slot}: pending, resolved to its literal set of ${values.length}`);
  }

  let decider: Decider;
  try {
    decider = loadPolicy(policy);
  } catch (e) {
    throw new EnforceSetupError(`the policy cannot be enforced: ${e instanceof PolicyError || e instanceof Error ? e.message : String(e)}`);
  }

  const allowed = new Map<string, AllowedTool>();
  for (const [name, r] of Object.entries(tools)) {
    if (!r || r.decision !== 'allow') continue;
    const fp = r.evidence?.fingerprint;
    if (typeof fp !== 'string') notes.push(`${name}: no definition fingerprint in the policy, so a change to its definition cannot be detected`);
    allowed.set(name, { ...(r.arguments ? { arguments: r.arguments } : {}), ...(typeof fp === 'string' ? { fingerprint: fp } : {}) });
  }
  if (policy.default === 'allow') notes.push('the policy allows by default: tools it does not list are not hidden from tools/list, but every call is still decided');

  // D2: destructive grants need approval.
  const destructive = [...allowed.entries()].filter(([name, t]) => judge(name, t.arguments ?? null).level === 'high').map(([name]) => name);
  if (destructive.length && !opts.approveDestructive) {
    throw new EnforceSetupError(
      `the policy allows ${destructive.length} tool${destructive.length === 1 ? '' : 's'} judged destructive from name and schema (${destructive.join(', ')}). ` +
        'A destructive grant learned from a recording may be an attack the recording captured (docs/DESIGN.md D2), so it is not enforced without approval. ' +
        'Review the evidence for each, then pass --approve-destructive.',
    );
  }
  if (destructive.length) notes.push(`approved destructive grants: ${destructive.join(', ')}`);

  const digest = createHash('sha256').update(JSON.stringify(policy)).digest('hex');
  return { policy, decider, allowed, digest, notes };
}

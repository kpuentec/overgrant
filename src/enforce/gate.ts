import { parseFrame } from '../record/json.js';
import { toolFingerprint } from '../record/recorder.js';
import { satisfies } from '../score/policy.js';
import type { Direction, Refusal, RefusalKind } from '../record/events.js';
import type { Prepared } from './prepare.js';

export type { Refusal, RefusalKind } from '../record/events.js';

/**
 * The enforcer's decision for one frame. Pure: no I/O, so it is tested
 * frame by frame, and run.ts wires it to the streams.
 *
 * Forward-first does not apply here. An enforcer must parse a frame before
 * it can decide whether to forward it. What carries over from the recorder
 * is narrower and still matters: a permitted frame is forwarded as its
 * ORIGINAL BYTES, never as bytes rebuilt from what the parser understood.
 * The only frames enforce writes itself are tools/list results (filtered
 * and narrowed) and its own replies to refused requests.
 *
 * Parser differentials (docs/DESIGN.md D3): a frame that cannot be parsed
 * unambiguously (invalid UTF-8 or JSON, a duplicate key, a batch, an
 * oversized frame) is refused, not forwarded. Tool names are compared as
 * the exact decoded string, never normalised, so a look-alike character is
 * a different tool.
 */

export type GateEvent =
  | { kind: 'refused-call'; id: unknown; tool: string; refusal: Refusal }
  | { kind: 'would-refuse'; id: unknown; tool: string; refusal: Refusal }
  | { kind: 'frame-refused'; direction: Direction; reason: string; dryRun?: boolean }
  | { kind: 'tools-filtered'; id: unknown; hidden: string[]; narrowed: string[]; changed: string[]; dryRun: boolean };

export interface GateResult {
  /** Bytes for the other side, newline included; null when nothing is forwarded. */
  forward: Buffer | null;
  /** Bytes back to the sender (only ever to the client): enforce's own answer to a refused request. */
  reply: Buffer | null;
  events: GateEvent[];
}

type Obj = Record<string, any>;

const NL = Buffer.from('\n');
const original = (f: Buffer) => Buffer.concat([f, NL]);
const idKey = (id: unknown) => JSON.stringify(id);

/** JSON-RPC: invalid request. Used for every refusal, with enforce's reason in the message. */
export const REFUSED_CODE = -32600;

function errorReply(id: unknown, code: number, message: string): Buffer {
  return Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }) + '\n');
}

function isObject(v: unknown): v is Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The narrowed schema, keeping the server's descriptions and titles for the properties it keeps. Descriptions widen nothing. */
function narrow(server: unknown, constraint: Obj): Obj {
  const out = structuredClone(constraint);
  const sp = isObject(server) && isObject(server.properties) ? (server.properties as Obj) : {};
  if (isObject(out.properties)) {
    for (const [k, v] of Object.entries(out.properties as Obj)) {
      if (!isObject(v) || !isObject(sp[k])) continue;
      for (const f of ['description', 'title']) if (v[f] === undefined && typeof sp[k][f] === 'string') v[f] = sp[k][f];
    }
  }
  if (isObject(server) && typeof server.$schema === 'string' && out.$schema === undefined) out.$schema = server.$schema;
  return out;
}

export class Gate {
  private readonly dryRun: boolean;
  /** Client requests awaiting a response: method, and the cursor for tools/list. */
  private pending = new Map<string, { method: string; cursor?: unknown }>();
  /** Allowed tools as the server last listed them: current, or changed since derivation. Null until a tools/list has been seen. */
  private listed: Map<string, 'current' | 'changed'> | null = null;

  constructor(private readonly p: Prepared, opts: { dryRun?: boolean } = {}) {
    this.dryRun = opts.dryRun === true;
  }

  // ------------------------------------------------------------ client -> server

  client(f: Buffer): GateResult {
    const parsed = parseFrame(f);
    if (!parsed.ok) return parsed.reason === 'empty' ? { forward: null, reply: null, events: [] } : this.refuseFrame(f, 'client->server', parsed.reason, -32700);
    const m = parsed.value;
    if (Array.isArray(m)) return this.refuseFrame(f, 'client->server', 'batch', REFUSED_CODE);
    if (!isObject(m)) return this.refuseFrame(f, 'client->server', 'not-jsonrpc', REFUSED_CODE);
    if (typeof m.method === 'string' && 'id' in m) {
      this.pending.set(idKey(m.id), { method: m.method, ...(isObject(m.params) && 'cursor' in m.params ? { cursor: m.params.cursor } : {}) });
      if (m.method === 'tools/call') return this.call(f, m);
    }
    return { forward: original(f), reply: null, events: [] };
  }

  private call(f: Buffer, m: Obj): GateResult {
    const params = isObject(m.params) ? m.params : {};
    const tool = typeof params.name === 'string' ? params.name : String(params.name);
    const args = params.arguments === undefined ? {} : params.arguments;
    const refusal = this.decide(tool, args);
    if (!refusal) return { forward: original(f), reply: null, events: [] };
    if (this.dryRun) return { forward: original(f), reply: null, events: [{ kind: 'would-refuse', id: m.id, tool, refusal }] };
    this.pending.delete(idKey(m.id));
    return {
      forward: null,
      reply: errorReply(m.id, REFUSED_CODE, `overgrant refused this call (${refusal.rule}): ${refusal.reason}`),
      events: [{ kind: 'refused-call', id: m.id, tool, refusal }],
    };
  }

  /** Null when the call is permitted; otherwise why not, the rule, and the smallest change that would admit it. */
  private decide(tool: string, args: unknown): Refusal | null {
    const rules = (this.p.policy.tools ?? {}) as Obj;
    const rule = Object.prototype.hasOwnProperty.call(rules, tool) ? (rules[tool] as Obj) : undefined;
    const admitTool = `allow ${tool}, with its arguments closed over the keys and values of this call`;
    if (!rule && this.p.policy.default !== 'allow') return { kind: 'tool-not-in-policy', rule: 'default: deny', reason: `${tool} is not in the policy`, admitWith: admitTool };
    if (rule && rule.decision === 'deny') return { kind: 'tool-denied', rule: `tools.${tool}.decision: deny`, reason: `the policy denies ${tool}`, admitWith: admitTool };
    if (this.listed === null) return { kind: 'surface-unverified', rule: 'surface', reason: 'no tools/list has been seen in this session, so the tool\u2019s definition cannot be checked', admitWith: 'none in the policy: the client lists tools before calling them' };
    if (rule) {
      const state = this.listed.get(tool);
      if (state === 'changed') return { kind: 'definition-changed', rule: `tools.${tool}.evidence.fingerprint`, reason: `${tool}'s definition has changed since the policy was derived (docs/DESIGN.md B3)`, admitWith: `review the changed definition of ${tool}, then re-derive from sessions recorded against it` };
      if (state === undefined) return { kind: 'surface-unverified', rule: 'surface', reason: `${tool} is not in the server's latest tools/list`, admitWith: `none in the policy: the server does not offer ${tool} now` };
    }
    if (this.p.decider.decide({ tool, arguments: (isObject(args) ? args : (args as Record<string, unknown>)) }) === 'allow') return null;
    return explain(tool, rule?.arguments, args);
  }

  // ------------------------------------------------------------ server -> client

  server(f: Buffer): GateResult {
    const parsed = parseFrame(f);
    if (!parsed.ok) return parsed.reason === 'empty' ? { forward: null, reply: null, events: [] } : this.refuseFrame(f, 'server->client', parsed.reason, null);
    const m = parsed.value;
    if (Array.isArray(m)) return this.refuseFrame(f, 'server->client', 'batch', null);
    if (!isObject(m)) return this.refuseFrame(f, 'server->client', 'not-jsonrpc', null);
    if (!('method' in m) && 'id' in m) {
      const req = this.pending.get(idKey(m.id));
      this.pending.delete(idKey(m.id));
      if (req?.method === 'tools/list' && isObject(m.result) && Array.isArray(m.result.tools)) return this.filter(f, m, req.cursor);
    }
    return { forward: original(f), reply: null, events: [] };
  }

  private filter(f: Buffer, m: Obj, cursor: unknown): GateResult {
    const tools = m.result.tools as unknown[];
    const names = tools.map((t) => (isObject(t) && typeof t.name === 'string' ? t.name : null));
    if (names.some((n) => n === null) || new Set(names).size !== names.length) {
      const reason = 'ambiguous tools/list: a tool without a name, or two tools with the same name';
      if (this.dryRun) return { forward: original(f), reply: null, events: [{ kind: 'frame-refused', direction: 'server->client', reason, dryRun: true }] };
      return { forward: null, reply: errorReply(m.id, -32603, `overgrant refused the server's tools/list: ${reason}`), events: [{ kind: 'frame-refused', direction: 'server->client', reason }] };
    }
    // A list requested without a cursor is a fresh surface; later pages add to it.
    if (this.listed === null || cursor === undefined) this.listed = new Map();
    const kept: Obj[] = [];
    const hidden: string[] = [];
    const narrowed: string[] = [];
    const changed: string[] = [];
    const listAll = this.p.policy.default === 'allow';
    for (const t of tools as Obj[]) {
      const a = this.p.allowed.get(t.name);
      if (!a) {
        const rules = (this.p.policy.tools ?? {}) as Obj;
        if (listAll && !Object.prototype.hasOwnProperty.call(rules, t.name)) kept.push(t);
        else hidden.push(t.name);
        continue;
      }
      if (a.fingerprint !== undefined && toolFingerprint(t) !== a.fingerprint) {
        changed.push(t.name);
        hidden.push(t.name);
        this.listed.set(t.name, 'changed');
        continue;
      }
      this.listed.set(t.name, 'current');
      if (a.arguments) {
        kept.push({ ...t, inputSchema: narrow(t.inputSchema, a.arguments) });
        narrowed.push(t.name);
      } else kept.push(t);
    }
    const event: GateEvent = { kind: 'tools-filtered', id: m.id, hidden, narrowed, changed, dryRun: this.dryRun };
    if (this.dryRun) return { forward: original(f), reply: null, events: [event] };
    const rebuilt = Buffer.from(JSON.stringify({ ...m, result: { ...m.result, tools: kept } }) + '\n');
    return { forward: rebuilt, reply: null, events: [event] };
  }

  // ------------------------------------------------------------ refusing a frame

  private refuseFrame(f: Buffer, direction: Direction, reason: string, code: number | null): GateResult {
    if (this.dryRun) return { forward: original(f), reply: null, events: [{ kind: 'frame-refused', direction, reason, dryRun: true }] };
    const reply = code === null ? null : errorReply(null, code, `overgrant refused a frame it cannot parse unambiguously: ${reason}`);
    return { forward: null, reply, events: [{ kind: 'frame-refused', direction, reason }] };
  }
}

/** Which part of the constraint the arguments fail, as a refusal. Never includes a value. */
export function explain(tool: string, schema: unknown, args: unknown): Refusal {
  const base = `tools.${tool}.arguments`;
  if (!isObject(args)) return { kind: 'arguments-not-object', rule: base, reason: 'the arguments are not an object', admitWith: `none short of a policy change: ${tool}'s constraint is on an object` };
  const s = isObject(schema) ? schema : {};
  const props = isObject(s.properties) ? (s.properties as Obj) : {};
  for (const k of Object.keys(args)) {
    if (!(k in props) && s.additionalProperties === false) {
      return { kind: 'unknown-key', rule: `${base}.additionalProperties`, slot: k, reason: `"${k}" was never passed while the policy was derived`, admitWith: `allow the key "${k}" on ${tool}, constrained to the value in this call` };
    }
  }
  for (const k of Array.isArray(s.required) ? (s.required as string[]) : []) {
    if (!(k in args)) return { kind: 'missing-key', rule: `${base}.required`, slot: k, reason: `"${k}" is required by the policy and missing`, admitWith: `make "${k}" optional on ${tool}` };
  }
  for (const [k, v] of Object.entries(args)) {
    if (isObject(props[k]) && !satisfies(v, props[k] as Obj)) {
      return { kind: 'argument', rule: `${base}.properties.${k}`, slot: k, reason: `the value of "${k}" is outside its constraint`, admitWith: `add this call's value of "${k}" to ${tool}.${k}'s allowed values, as a literal` };
    }
  }
  return { kind: 'argument', rule: base, reason: 'the arguments fail the constraint', admitWith: `widen ${tool}'s argument constraint to include this call` };
}

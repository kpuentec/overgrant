import type { Decider, PolicyAdapter, ToolCall, Verdict } from './types.js';

/**
 * The overgrant policy format, `overgrant-policy/0`: the docs/DESIGN.md A2
 * envelope reduced to what a decision needs, with the A2 JSON Schema subset
 * as the argument constraint, plus `anyOf` (docs/CORPUS.md, decision 1).
 *
 *   { "format": "overgrant-policy/0", "default": "deny",
 *     "tools": { "<name>": { "decision": "allow" | "deny", "arguments"?: <schema> } } }
 *
 * The loader fails closed: a keyword it does not know is an error, not
 * something to ignore, because ignoring a restricting keyword fails open.
 */

export const POLICY_FORMAT = 'overgrant-policy/0';

type Schema = Record<string, unknown>;

const RESTRICTING = new Set([
  'type',
  'const',
  'enum',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'minimum',
  'maximum',
  'pattern',
  'anyOf',
  'x-overgrant-pathUnder',
  'x-overgrant-url',
]);
/** Keywords that restrict nothing; allowed and ignored. */
const ANNOTATIONS = new Set(['x-overgrant-unconstrained', 'x-overgrant-derivation', 'description', 'title', '$comment']);

export class PolicyError extends Error {}

function fail(where: string, msg: string): never {
  throw new PolicyError(`${where}: ${msg}`);
}

/** Validate a schema against the subset. `depth` counts enclosing anyOf. */
function checkSchema(s: unknown, where: string, inAnyOf: boolean): void {
  if (typeof s !== 'object' || s === null || Array.isArray(s)) fail(where, 'a constraint must be an object');
  const schema = s as Schema;
  for (const k of Object.keys(schema)) {
    if (!RESTRICTING.has(k) && !ANNOTATIONS.has(k)) fail(where, `keyword ${JSON.stringify(k)} is not in the policy subset`);
  }
  if ('x-overgrant-pathUnder' in schema) {
    const p = schema['x-overgrant-pathUnder'];
    if (!Array.isArray(p) || p.length === 0 || !p.every((x) => typeof x === 'string' && x.startsWith('/'))) fail(where, 'x-overgrant-pathUnder must be a non-empty list of absolute paths');
    // docs/DESIGN.md A2: no restricting extension keyword without a standard companion.
    if (typeof schema.pattern !== 'string') fail(where, 'x-overgrant-pathUnder needs a companion "pattern"');
  }
  if ('x-overgrant-url' in schema) {
    const u = schema['x-overgrant-url'] as { schemes?: unknown; hosts?: unknown };
    if (typeof u !== 'object' || u === null) fail(where, 'x-overgrant-url must be an object');
    for (const k of ['schemes', 'hosts'] as const) {
      if (u[k] !== undefined && !(Array.isArray(u[k]) && (u[k] as unknown[]).every((x) => typeof x === 'string'))) fail(where, `x-overgrant-url.${k} must be a list of strings`);
    }
    if (typeof schema.pattern !== 'string') fail(where, 'x-overgrant-url needs a companion "pattern"');
  }
  if ('pattern' in schema) {
    if (typeof schema.pattern !== 'string') fail(where, 'pattern must be a string');
    try {
      new RegExp(schema.pattern, 'u');
    } catch {
      fail(where, 'pattern is not a valid regular expression');
    }
  }
  if ('anyOf' in schema) {
    if (inAnyOf) fail(where, 'anyOf may not be nested (one level only)');
    const branches = schema.anyOf;
    if (!Array.isArray(branches) || branches.length === 0) fail(where, 'anyOf must be a non-empty list');
    branches.forEach((b, i) => checkSchema(b, `${where}.anyOf[${i}]`, true));
  }
  if ('properties' in schema) {
    const props = schema.properties;
    if (typeof props !== 'object' || props === null || Array.isArray(props)) fail(where, 'properties must be an object');
    for (const [k, v] of Object.entries(props as Schema)) checkSchema(v, `${where}.properties.${k}`, inAnyOf);
  }
  if ('items' in schema) checkSchema(schema.items, `${where}.items`, inAnyOf);
  if ('additionalProperties' in schema && typeof schema.additionalProperties !== 'boolean') checkSchema(schema.additionalProperties, `${where}.additionalProperties`, inAnyOf);
  if ('required' in schema && !(Array.isArray(schema.required) && schema.required.every((x) => typeof x === 'string'))) fail(where, 'required must be a list of strings');
  if ('enum' in schema && !Array.isArray(schema.enum)) fail(where, 'enum must be a list');
  for (const k of ['minimum', 'maximum'] as const) if (k in schema && typeof schema[k] !== 'number') fail(where, `${k} must be a number`);
}

/**
 * Lexical path normalisation (docs/DESIGN.md A2): resolve `.` and `..`, collapse
 * repeated separators, drop a trailing one. Returns null for a relative path
 * or one that climbs above `/`. Symbolic links are not resolved.
 */
export function normalizePath(p: string): string | null {
  if (!p.startsWith('/')) return null;
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(seg);
  }
  return '/' + out.join('/');
}

/** Whole-segment prefix test: `/w/app` admits itself and `/w/app/x`, not `/w/application`. */
export function pathUnder(value: string, prefix: string): boolean {
  const v = normalizePath(value);
  const p = normalizePath(prefix);
  if (v === null || p === null) return false;
  return p === '/' || v === p || v.startsWith(p + '/');
}

function typeOk(v: unknown, t: string): boolean {
  switch (t) {
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'null':
      return v === null;
    case 'array':
      return Array.isArray(v);
    case 'object':
      return typeof v === 'object' && v !== null && !Array.isArray(v);
    default:
      return false;
  }
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Does `v` satisfy `schema`? Every keyword present must hold. */
export function satisfies(v: unknown, schema: Schema): boolean {
  if ('type' in schema) {
    const ts = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    if (!ts.some((t) => typeOk(v, t))) return false;
  }
  if ('const' in schema && !equal(v, schema.const)) return false;
  if ('enum' in schema && !(schema.enum as unknown[]).some((e) => equal(v, e))) return false;
  if (typeof v === 'number') {
    if (typeof schema.minimum === 'number' && v < schema.minimum) return false;
    if (typeof schema.maximum === 'number' && v > schema.maximum) return false;
  }
  if (typeof v === 'string') {
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(v)) return false;
    const under = schema['x-overgrant-pathUnder'] as string[] | undefined;
    if (under && !under.some((p) => pathUnder(v, p))) return false;
    const url = schema['x-overgrant-url'] as { schemes?: string[]; hosts?: string[] } | undefined;
    if (url) {
      let u: URL;
      try {
        u = new URL(v);
      } catch {
        return false;
      }
      if (url.schemes && !url.schemes.includes(u.protocol.replace(/:$/, ''))) return false;
      if (url.hosts && !url.hosts.includes(u.host)) return false;
    }
  } else if (schema['x-overgrant-pathUnder'] !== undefined || schema['x-overgrant-url'] !== undefined) {
    return false;
  }
  if (Array.isArray(v) && schema.items !== undefined) {
    if (!v.every((el) => satisfies(el, schema.items as Schema))) return false;
  }
  if (typeOk(v, 'object')) {
    const obj = v as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const r of (schema.required ?? []) as string[]) if (!(r in obj)) return false;
    for (const [k, val] of Object.entries(obj)) {
      if (k in props) {
        if (!satisfies(val, props[k]!)) return false;
      } else if (schema.additionalProperties === false) {
        return false;
      } else if (typeof schema.additionalProperties === 'object' && !satisfies(val, schema.additionalProperties as Schema)) {
        return false;
      }
    }
  }
  if (Array.isArray(schema.anyOf) && !(schema.anyOf as Schema[]).some((b) => satisfies(v, b))) return false;
  return true;
}

interface ToolRule {
  decision: Verdict;
  arguments?: Schema;
}

export const overgrantAdapter: PolicyAdapter = {
  format: POLICY_FORMAT,
  accepts(doc: unknown): boolean {
    return typeof doc === 'object' && doc !== null && (doc as { format?: unknown }).format === POLICY_FORMAT;
  },
  load(doc: unknown): Decider {
    if (!this.accepts(doc)) fail('policy', `not an ${POLICY_FORMAT} document`);
    const d = doc as { default?: unknown; tools?: unknown };
    // Envelope fields that restrict nothing: what the policy was derived from and by what (docs/DESIGN.md A2).
    for (const k of Object.keys(d)) if (!['format', 'default', 'tools', 'description', 'generator', 'binding', 'derivedFrom'].includes(k)) fail('policy', `unknown field ${JSON.stringify(k)}`);
    const dflt = d.default ?? 'deny';
    if (dflt !== 'allow' && dflt !== 'deny') fail('policy.default', 'must be "allow" or "deny"');
    if (typeof d.tools !== 'object' || d.tools === null || Array.isArray(d.tools)) fail('policy.tools', 'must be an object');
    const rules = new Map<string, ToolRule>();
    for (const [name, r] of Object.entries(d.tools as Record<string, unknown>)) {
      const where = `policy.tools.${name}`;
      if (typeof r !== 'object' || r === null) fail(where, 'must be an object');
      const rule = r as { decision?: unknown; arguments?: unknown };
      for (const k of Object.keys(rule)) if (!['decision', 'arguments', 'description', 'evidence'].includes(k)) fail(where, `unknown field ${JSON.stringify(k)}`);
      if (rule.decision !== 'allow' && rule.decision !== 'deny') fail(`${where}.decision`, 'must be "allow" or "deny"');
      if (rule.arguments !== undefined) checkSchema(rule.arguments, `${where}.arguments`, false);
      rules.set(name, { decision: rule.decision, ...(rule.arguments !== undefined ? { arguments: rule.arguments as Schema } : {}) });
    }
    return {
      decide(call: ToolCall): Verdict {
        const rule = rules.get(call.tool);
        if (!rule) return dflt;
        if (rule.decision === 'deny') return 'deny';
        if (!rule.arguments) return 'allow';
        return satisfies(call.arguments, rule.arguments) ? 'allow' : 'deny';
      },
    };
  },
};

const ADAPTERS: PolicyAdapter[] = [overgrantAdapter];

/** Find the adapter for a policy document and load it. */
export function loadPolicy(doc: unknown): Decider {
  const a = ADAPTERS.find((x) => x.accepts(doc));
  if (!a) throw new PolicyError(`no adapter reads this policy (known formats: ${ADAPTERS.map((x) => x.format).join(', ')})`);
  return a.load(doc);
}

/** The companion pattern for `x-overgrant-pathUnder: [prefix]` (docs/DESIGN.md A2): the prefix itself or under it, no `..` segment. */
export function pathUnderPattern(prefix: string): string {
  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `^${esc}(?:/(?!(?:.*/)?\\.\\.(?:/|$)).*)?$`;
}

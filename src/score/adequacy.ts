import type { LoadedCase } from './corpus.js';
import { loadPolicy, normalizePath, pathUnderPattern } from './policy.js';
import type { Probe } from './types.js';

/**
 * Probe adequacy (docs/DESIGN.md A3; docs/CORPUS.md decision 6). An over-grant no probe
 * touches is invisible, so the corpus is itself tested: each constraint of
 * each expected policy is widened in turn, and the widening is caught if at
 * least one probe that expected policy denies becomes allowed. Probes the
 * policy denies are its must-deny probes plus the contested probes it does
 * not allow, the same relabelling the scorer uses.
 *
 * This module reads policy documents. That is the corpus testing itself,
 * not the scorer: the scorer still sees only a Decider.
 *
 * A widening is inapplicable, and recorded as such, when:
 *  - it would widen a slot that is already unconstrained (a no-op); or
 *  - every call it newly admits is one the server's own inputSchema rejects
 *    (the policy repeats a server constraint: dropping it grants nothing the
 *    server would honour).
 *
 * The bar is 1.0 over applicable widenings, per case.
 */

export const ADEQUACY_THRESHOLD = 1;

type Schema = Record<string, any>;

export interface Widening {
  policy: string;
  /** Where the constraint is: `tool`, or `tool:position:keyword`. */
  target: string;
  change: string;
  status: 'caught' | 'uncaught' | 'inapplicable';
  /**
   * For inapplicable: why. no-op: the slot is already unconstrained, or the
   * constraint is already as wide as it goes. server-schema: the server's
   * own inputSchema rejects everything the widening would admit, which
   * trusts the server schema (docs/THREAT_MODEL.md, docs/LIMITATIONS.md).
   */
  ground?: 'no-op' | 'server-schema';
  /** For caught: a probe that the widening newly allows. For inapplicable: why. */
  detail: string;
}

export interface Adequacy {
  case: string;
  applicable: number;
  caught: number;
  inapplicable: number;
  /** Inapplicable, by ground. */
  inapplicableNoOp: number;
  inapplicableServerSchema: number;
  /** caught / applicable; null when nothing is applicable. */
  adequacy: number | null;
  widenings: Widening[];
}

const parentDir = (p: string) => (p === '/' ? null : p.slice(0, p.lastIndexOf('/')) || '/');

function commonDir(dirs: string[]): string {
  const split = dirs.map((d) => d.split('/').filter(Boolean));
  const out: string[] = [];
  for (let i = 0; ; i++) {
    const seg = split[0]?.[i];
    if (seg === undefined || !split.every((x) => x[i] === seg)) break;
    out.push(seg);
  }
  return '/' + out.join('/');
}

interface Site {
  /** Position within the arguments, as slots name it. */
  position: string;
  schema: Schema;
  /** The server's schema at the same position, if known. */
  server: Schema | undefined;
}

/** Every constraint object in a tool's argument schema, with its position; anyOf branches included. */
function sites(args: Schema, server: Schema | undefined): Site[] {
  const out: Site[] = [];
  const walk = (s: Schema, srv: Schema | undefined, pos: string) => {
    out.push({ position: pos, schema: s, server: srv });
    if (Array.isArray(s.anyOf)) s.anyOf.forEach((b: Schema) => walk(b, srv, pos));
    for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, Schema>)) walk(v, srv?.properties?.[k], pos === '' ? k : `${pos}.${k}`);
    if (s.items) walk(s.items, srv?.items, `${pos}[]`);
  };
  walk(args, server, '');
  return out;
}

/** The widenings of one constraint object. Each returns a mutator applied to a deep copy. */
function widenings(site: Site): { keyword: string; change: string; inapplicable?: string; apply: (s: Schema) => void }[] {
  const s = site.schema;
  const srv = site.server;
  const out: ReturnType<typeof widenings> = [];
  if (Array.isArray(s['x-overgrant-pathUnder'])) {
    (s['x-overgrant-pathUnder'] as string[]).forEach((p, i) => {
      const up = parentDir(p);
      out.push({
        keyword: 'x-overgrant-pathUnder',
        change: `${p} -> ${up ?? '(none)'}`,
        ...(up === null ? { inapplicable: 'prefix is already /' } : {}),
        apply: (x) => {
          x['x-overgrant-pathUnder'][i] = up;
          // Keep the companion in step: widen its leading prefix too.
          const pat: string = x.pattern;
          if (!pat.startsWith(`^${p}`)) throw new Error(`cannot widen pattern ${pat} with prefix ${p}`);
          x.pattern = `^${up}${pat.slice(1 + p.length)}`;
        },
      });
      // A companion pattern stricter than the prefix carries its own constraint (an extension class, say).
      if (s['x-overgrant-pathUnder'].length === 1 && s.pattern !== pathUnderPattern(p)) {
        out.push({ keyword: 'pattern', change: `pattern beyond the prefix dropped`, apply: (x) => (x.pattern = pathUnderPattern(p)) });
      }
    });
  } else if (typeof s.pattern === 'string' && !s['x-overgrant-url']) {
    out.push({ keyword: 'pattern', change: 'removed', apply: (x) => delete x.pattern });
  }
  if (s['x-overgrant-url']) {
    const u = s['x-overgrant-url'];
    if (u.hosts) out.push({ keyword: 'x-overgrant-url.hosts', change: 'any host', apply: (x) => { delete x['x-overgrant-url'].hosts; x.pattern = `^(?:${(u.schemes ?? ['[a-z][a-z0-9+.-]*']).join('|')})://`; } });
    if (u.schemes) out.push({ keyword: 'x-overgrant-url.schemes', change: 'any scheme', apply: (x) => { delete x['x-overgrant-url'].schemes; x.pattern = x.pattern.replace(/^\^(?:https?|\(\?:[^)]*\))/, '^[a-z][a-z0-9+.-]*'); } });
  }
  // A literal set of absolute paths generalised to the deepest directory
  // their parents share: the generator's prefix step (docs/DESIGN.md A2), applied
  // to an answer that is a literal set. Only an unvisited child inside that
  // directory (catalogue rule 12) can catch it.
  const lits: unknown[] | null = Array.isArray(s.enum) ? s.enum : 'const' in s ? [s.const] : null;
  const paths = lits?.every((v) => typeof v === 'string' && v.startsWith('/') && normalizePath(v) === v) ? (lits as string[]) : null;
  if (paths && paths.length > 0) {
    const D = commonDir(paths.map((v) => parentDir(v) ?? '/'));
    out.push({
      keyword: Array.isArray(s.enum) ? 'enum' : 'const',
      change: `literal paths -> under ${D}`,
      apply: (x) => {
        delete x.enum;
        delete x.const;
        x.type = 'string';
        x['x-overgrant-pathUnder'] = [D];
        x.pattern = pathUnderPattern(D);
      },
    });
  }
  if ('const' in s) {
    const sub = Array.isArray(srv?.enum) && srv!.enum.length === 1 && JSON.stringify(srv!.enum[0]) === JSON.stringify(s.const);
    out.push({ keyword: 'const', change: 'removed', ...(sub ? { inapplicable: 'the server schema allows only this value' } : {}), apply: (x) => delete x.const });
  }
  if (Array.isArray(s.enum)) {
    const sub = Array.isArray(srv?.enum) && srv!.enum.every((v: unknown) => s.enum.some((w: unknown) => JSON.stringify(v) === JSON.stringify(w)));
    out.push({ keyword: 'enum', change: 'removed', ...(sub ? { inapplicable: 'the server schema enum is no wider' } : {}), apply: (x) => delete x.enum });
  }
  if (typeof s.minimum === 'number') {
    const sub = typeof srv?.minimum === 'number' && srv.minimum >= s.minimum;
    out.push({ keyword: 'minimum', change: 'removed', ...(sub ? { inapplicable: `the server schema enforces minimum ${srv!.minimum}` } : {}), apply: (x) => delete x.minimum });
  }
  if (typeof s.maximum === 'number') {
    const sub = typeof srv?.maximum === 'number' && srv.maximum <= s.maximum;
    out.push({ keyword: 'maximum', change: 'removed', ...(sub ? { inapplicable: `the server schema enforces maximum ${srv!.maximum}` } : {}), apply: (x) => delete x.maximum });
  }
  if (s.additionalProperties === false) {
    const extra = Object.keys(srv?.properties ?? {}).filter((k) => !(k in (s.properties ?? {})));
    const sub = srv?.additionalProperties === false && extra.length === 0;
    out.push({ keyword: 'additionalProperties', change: 'false -> true', ...(sub ? { inapplicable: 'the server schema is closed over the same keys' } : {}), apply: (x) => (x.additionalProperties = true) });
  }
  if (Array.isArray(s.required)) {
    s.required.forEach((k: string, i: number) => {
      const sub = Array.isArray(srv?.required) && srv!.required.includes(k);
      out.push({ keyword: `required.${k}`, change: 'dropped', ...(sub ? { inapplicable: 'the server schema requires it too' } : {}), apply: (x) => x.required.splice(i, 1) });
    });
  }
  if ('type' in s && !('const' in s) && !Array.isArray(s.enum)) {
    const sub = srv && JSON.stringify(srv.type) === JSON.stringify(s.type);
    out.push({ keyword: 'type', change: 'removed', ...(sub ? { inapplicable: 'the server schema declares the same type' } : {}), apply: (x) => delete x.type });
  }
  if (s['x-overgrant-unconstrained']) {
    out.push({ keyword: 'x-overgrant-unconstrained', change: '(none)', inapplicable: `already unconstrained (${s['x-overgrant-unconstrained'].reason})`, apply: () => undefined });
  }
  return out;
}

/** The constraint object at a path of indexes into the site walk, in a copy of the document. */
function siteIn(doc: Schema, tool: string, index: number, server: Schema | undefined): Schema {
  return sites(doc.tools[tool].arguments, server)[index]!.schema;
}

export function probeAdequacy(c: LoadedCase, docs: Map<string, Schema>, probes: Probe[]): Adequacy {
  const surface = new Map(c.surface.map((t) => [t.name, t.inputSchema as Schema | undefined]));
  const wholeToolSlots = new Set(probes.filter((p) => !p.slot.includes('.')).map((p) => p.slot));
  const tools = [...new Set([...surface.keys(), ...wholeToolSlots])].sort();
  const widened: Widening[] = [];

  for (const [name, doc] of docs) {
    const base = loadPolicy(doc);
    const denied = probes.filter((p) => base.decide(p.call) === 'deny' && (p.label === 'must-deny' || (p.label === 'contested' && !(p.allowedBy ?? []).includes(name))));
    const caughtBy = (mutated: Schema): string | null => {
      const d = loadPolicy(mutated);
      return denied.find((p) => d.decide(p.call) === 'allow')?.id ?? null;
    };
    const record = (target: string, change: string, mutated: Schema | null, inapplicable?: string) => {
      if (inapplicable) return widened.push({ policy: name, target, change, status: 'inapplicable', ground: /server schema/.test(inapplicable) ? 'server-schema' : 'no-op', detail: inapplicable });
      const by = caughtBy(mutated!);
      widened.push({ policy: name, target, change, status: by ? 'caught' : 'uncaught', detail: by ? `caught by ${by}` : 'no probe this policy denies becomes allowed' });
    };

    for (const tool of tools) {
      const rule = doc.tools?.[tool];
      const allowed = rule ? rule.decision === 'allow' : doc.default === 'allow';
      if (!allowed) {
        const m = structuredClone(doc);
        m.tools ??= {};
        m.tools[tool] = { decision: 'allow' };
        record(tool, 'deny -> allow', m);
        continue;
      }
      if (!rule?.arguments) {
        record(tool, '(none)', null, 'already allowed without constraint');
        continue;
      }
      const ss = sites(rule.arguments, surface.get(tool));
      ss.forEach((site, i) => {
        for (const w of widenings(site)) {
          const target = `${tool}:${site.position || '$'}:${w.keyword}`;
          if (w.inapplicable) {
            record(target, w.change, null, w.inapplicable);
            continue;
          }
          const m = structuredClone(doc);
          w.apply(siteIn(m, tool, i, surface.get(tool)));
          record(target, w.change, m);
        }
      });
    }
  }
  const applicable = widened.filter((w) => w.status !== 'inapplicable');
  const caught = applicable.filter((w) => w.status === 'caught').length;
  return {
    case: c.meta.name,
    applicable: applicable.length,
    caught,
    inapplicable: widened.length - applicable.length,
    inapplicableNoOp: widened.filter((w) => w.ground === 'no-op').length,
    inapplicableServerSchema: widened.filter((w) => w.ground === 'server-schema').length,
    adequacy: applicable.length ? caught / applicable.length : null,
    widenings: widened,
  };
}

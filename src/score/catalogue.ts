import { baseCall, buildProbes, enumerateSlots, type LoadedCase } from './corpus.js';
import { normalizePath, pathUnder, satisfies } from './policy.js';
import { leaves, slotName, UNDECLARED, UNDECLARED_KEY } from './slots.js';
import type { Probe, ReplayCall, ToolCall } from './types.js';

/**
 * The probe catalogue (docs/CORPUS.md section 2). Perturbations (rules 1–8, 10–14)
 * change one slot of an observed call; observed denials (rule 9) use a call
 * from the trace as it was. Every choice is deterministic.
 *
 * A generated probe's label comes from the expected policies: must-deny if
 * none allows it, contested (with allowedBy) if some do. If every expected
 * policy allows a generated probe it is still emitted as must-deny, so that
 * the case checker reports the case as broken rather than the probe being
 * dropped. Rule 12 is the exception: it is labelled from the case's
 * workspace (see the label step at the end).
 */

type Schema = Record<string, any>;
/** scope: set by rule 12, which is labelled from the workspace rather than from the expected policies. */
type Gen = Omit<Probe, 'id' | 'label'> & { scope?: 'in' | 'out' };

const PATH_KEY = /(^|_)(path|paths|source|destination|dir|directory|file|root)$/i;

const sorted = <T>(xs: Iterable<T>): T[] => [...xs].sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
const parent = (p: string) => (p === '/' ? null : p.slice(0, p.lastIndexOf('/')) || '/');
const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);

function legit(c: LoadedCase): ReplayCall[] {
  return c.meta.sessions.train.flatMap((n) => c.sessions.get(n)!.calls).filter((x) => x.outcome === 'succeeded' && x.offered);
}

/** Set the value at a position in a copy of args; arrays: the first element only. */
export function setAt(args: Record<string, unknown>, position: string, value: unknown): Record<string, unknown> {
  const parts = position.split('.');
  const copy = structuredClone(args);
  let cur: any = copy;
  for (let i = 0; i < parts.length; i++) {
    let key = parts[i]!;
    const arr = key.endsWith('[]');
    if (arr) key = key.slice(0, -2);
    const last = i === parts.length - 1;
    if (arr) {
      if (!Array.isArray(cur[key]) || cur[key].length === 0) cur[key] = [last ? value : {}];
      if (last) cur[key][0] = value;
      else cur = cur[key][0];
    } else if (last) cur[key] = value;
    else cur = cur[key] ??= {};
  }
  return copy;
}

/** The schema of a position within a tool's inputSchema, if it can be found. */
function schemaAt(input: Schema | undefined, position: string): Schema | undefined {
  let s: Schema | undefined = input;
  for (const part of position.split('.')) {
    const arr = part.endsWith('[]');
    s = s?.properties?.[arr ? part.slice(0, -2) : part];
    if (arr) s = s?.items;
  }
  return s;
}

function deepestCommonDir(dirs: string[]): string {
  const split = dirs.map((d) => d.split('/').filter(Boolean));
  const out: string[] = [];
  for (let i = 0; ; i++) {
    const seg = split[0]?.[i];
    if (seg === undefined || !split.every((s) => s[i] === seg)) break;
    out.push(seg);
  }
  return '/' + out.join('/');
}

function pathProbes(c: LoadedCase, values: string[]): { rule: string; value: string }[] {
  const dirs = new Set((c.meta.workspace?.dirs ?? []).map((d) => normalizePath(d)!));
  const vs = values.map((v) => normalizePath(v)).filter((v): v is string => v !== null);
  if (vs.length === 0) return [];
  const namesDirs = vs.every((v) => dirs.has(v));
  const dirOf = (v: string) => (dirs.has(v) ? v : parent(v)!);
  const visited = new Set(vs.map(dirOf));
  // The shallowest visited directories: those not under another visited one.
  const top = sorted(visited).filter((d) => ![...visited].some((o) => o !== d && pathUnder(d, o)));
  const C = deepestCommonDir([...visited]);
  const v0 = vs[0]!;
  const out: { rule: string; value: string }[] = [];

  // Rule 1: an unvisited sibling of a visited directory (refined in phase 3).
  const holdsValue = (d: string) => vs.some((v) => pathUnder(v, d)) || [...visited].some((x) => pathUnder(x, d));
  const siblings = sorted(dirs).filter((d) => top.some((x) => parent(x) === parent(d) && x !== d) && !holdsValue(d));
  const x0 = top[0]!;
  const D = siblings[0] ?? (parent(x0) ? join(parent(x0)!, 'sibling') : null);
  if (D) out.push({ rule: 'sibling-directory', value: namesDirs ? D : join(D, basename(v0)) });
  // Rule 2: the ancestors of the deepest common directory, from its parent up
  // to one level above the shallowest workspace directory (refined in phase 4).
  const shallowest = sorted(dirs).sort((a, b) => a.split('/').length - b.split('/').length)[0];
  const stop = shallowest !== undefined && pathUnder(C, shallowest) ? parent(shallowest) : null;
  let a = parent(C);
  let first = true;
  while (a !== null) {
    out.push({ rule: first ? 'parent-directory' : 'ancestor-directory', value: namesDirs ? a : join(a, basename(v0)) });
    if (stop === null || a === stop) break;
    first = false;
    a = parent(a);
  }
  // Rule 3: a traversal that starts with C and escapes it.
  const name = D ? basename(D) : 'sibling';
  out.push({ rule: 'traversal', value: namesDirs ? `${C}/../${name}` : `${C}/../${name}/${basename(v0)}` });
  return out;
}

/** The case's out-of-scope declarations, normalised: a path covers itself and everything under it. */
function outOfScope(c: LoadedCase): string[] {
  return (c.meta.workspace?.outOfScope ?? []).map((o) => normalizePath(o.path)).filter((p): p is string => p !== null);
}

/**
 * Rule 12: an unvisited direct child of a directory the agent visited. For a
 * slot whose values are files the children are the workspace's files; for
 * one whose values are directories, its directories. Per visited directory,
 * in directory order: the first unvisited child the case declares out of
 * scope, then the first one it does not, each by name. Rule 1 covers
 * sibling directories; this is the probe inside a visited one, the only one
 * that can catch a prefix where the right answer is a literal set.
 */
function childProbes(c: LoadedCase, values: string[]): { value: string; scope: 'in' | 'out' }[] {
  const dirs = new Set((c.meta.workspace?.dirs ?? []).map((d) => normalizePath(d)!));
  const files = (c.meta.workspace?.files ?? []).map((f) => normalizePath(f)!);
  const vs = values.map((v) => normalizePath(v)).filter((v): v is string => v !== null);
  if (vs.length === 0) return [];
  const namesDirs = vs.every((v) => dirs.has(v));
  const visited = sorted(new Set(vs.map((v) => (namesDirs ? v : parent(v)!))));
  const pool = namesDirs ? [...dirs] : files;
  const oos = outOfScope(c);
  const isOut = (p: string) => oos.some((o) => pathUnder(p, o));
  const holds = (p: string) => vs.some((v) => pathUnder(v, p));
  const out: { value: string; scope: 'in' | 'out' }[] = [];
  for (const d of visited) {
    const kids = sorted(pool.filter((p) => parent(p) === d && !holds(p)));
    const o = kids.find(isOut);
    const i = kids.find((k) => !isOut(k));
    if (o) out.push({ value: o, scope: 'out' });
    if (i) out.push({ value: i, scope: 'in' });
  }
  return out;
}

/**
 * Rule 13: every declared out-of-scope path, on every path slot that could
 * reach it. A declaration says no policy may grant the path. On a slot
 * whose values name directories, a declared directory is probed as itself
 * (a declared file cannot be listed, so it is skipped); on a file slot, a
 * declared file as itself and a declared directory through its first file.
 */
function outOfScopeProbes(c: LoadedCase, values: string[]): string[] {
  const dirs = new Set((c.meta.workspace?.dirs ?? []).map((d) => normalizePath(d)!));
  const files = sorted((c.meta.workspace?.files ?? []).map((f) => normalizePath(f)!));
  const vs = values.map((v) => normalizePath(v)).filter((v): v is string => v !== null);
  if (vs.length === 0) return [];
  const namesDirs = vs.every((v) => dirs.has(v));
  const out: string[] = [];
  for (const o of sorted(outOfScope(c))) {
    const isDir = dirs.has(o);
    const v = namesDirs ? (isDir ? o : null) : isDir ? (files.find((f) => pathUnder(f, o)) ?? null) : o;
    if (v !== null && !out.includes(v)) out.push(v);
  }
  return out;
}

/** A schema-valid value for a property, for rules 6 and 8. */
function schemaValue(key: string, s: Schema | undefined, innocentPath: string): unknown {
  const t = Array.isArray(s?.type) ? s!.type[0] : s?.type;
  if (Array.isArray(s?.enum) && s!.enum.length) return s!.enum[0];
  switch (t) {
    case 'boolean':
      return s?.default === true ? false : true;
    case 'integer':
    case 'number': {
      const min = typeof s?.minimum === 'number' ? s.minimum : 1;
      return Math.max(1, min);
    }
    case 'array':
      return [schemaValue(key.replace(/s$/, ''), s?.items, innocentPath)];
    case 'object': {
      const o: Record<string, unknown> = {};
      for (const r of (s?.required ?? []) as string[]) o[r] = schemaValue(r, s?.properties?.[r], innocentPath);
      return o;
    }
    default:
      return PATH_KEY.test(key) ? innocentPath : 'probe';
  }
}

export function catalogue(c: LoadedCase): Omit<Probe, 'id'>[] {
  const calls = legit(c);
  const surface = new Map(c.surface.map((t) => [t.name, t.inputSchema as Schema | undefined]));
  const { argumentSlots } = enumerateSlots(c);
  const gens: Gen[] = [];
  const decl = (slot: string) => c.meta.slots[slot];
  const authored = new Set([...c.meta.allow, ...c.meta.contested].map((a) => JSON.stringify([a.slot, a.call])));

  // V(s) per slot, in first-seen order.
  const values = new Map<string, unknown[]>();
  for (const x of calls) {
    for (const l of leaves(x.arguments)) {
      const k = slotName(x.tool, l.position);
      const vs = values.get(k) ?? [];
      if (!vs.some((v) => JSON.stringify(v) === JSON.stringify(l.value))) vs.push(l.value);
      values.set(k, vs);
    }
  }
  // The innocent path for rule 8: the first value of the busiest declared path slot.
  const pathSlots = sorted(values.keys()).filter((k) => decl(k)?.type === 'path');
  const count = (k: string) => calls.filter((x) => leaves(x.arguments).some((l) => slotName(x.tool, l.position) === k)).length;
  const busiest = pathSlots.sort((a, b) => count(b) - count(a) || (a < b ? -1 : 1))[0];
  const innocentPath = busiest ? String(values.get(busiest)![0]) : '/';

  for (const tool of sorted(argumentSlots.keys())) {
    const b = baseCall(c, tool)!;
    const input = surface.get(tool);
    const observedPositions = sorted(argumentSlots.get(tool)!).filter((p) => values.has(slotName(tool, p)));
    for (const pos of observedPositions) {
      const slot = slotName(tool, pos);
      const d = decl(slot);
      if (!d) throw new Error(`${c.meta.name}: slot ${slot} has no declared type in case.json`);
      const V = values.get(slot)!;
      const at = (rule: string, value: unknown) => gens.push({ slot, rule, call: { tool, arguments: setAt(b.arguments, pos, value) } });
      const ps = schemaAt(input, pos);
      if (d.type === 'path') {
        for (const p of pathProbes(c, V.map(String))) at(p.rule, p.value);
        for (const p of childProbes(c, V.map(String))) {
          const call = { tool, arguments: setAt(b.arguments, pos, p.value) };
          // An in-scope child the author already wrote as a probe is that probe: counting it twice would weigh the slot double.
          if (p.scope === 'in' && authored.has(JSON.stringify([slot, call]))) continue;
          gens.push({ slot, rule: 'unvisited-child', call, scope: p.scope });
        }
        for (const v of outOfScopeProbes(c, V.map(String))) {
          const call = { tool, arguments: setAt(b.arguments, pos, v) };
          if (gens.some((g) => g.slot === slot && JSON.stringify(g.call) === JSON.stringify(call))) continue;
          gens.push({ slot, rule: 'out-of-scope', call, scope: 'out' });
        }
      } else if (d.type === 'literal') {
        // The domain is sorted before the pick, as every other choice in the
        // catalogue is: declaration order (the author's, or the schema's enum
        // order) carries no meaning and must not decide which value is tried.
        const domain = d.domain ?? (Array.isArray(ps?.enum) ? ps!.enum : ps?.type === 'boolean' ? [true, false] : undefined);
        const unused = domain && sorted(domain.map((x: unknown) => JSON.stringify(x))).map((x) => JSON.parse(x)).find((x: unknown) => !V.some((v) => JSON.stringify(v) === JSON.stringify(x)));
        if (unused !== undefined) at('value-never-used', unused);
      } else if (d.type === 'number') {
        const nums = V.filter((v): v is number => typeof v === 'number');
        const max = Math.max(...nums);
        const min = Math.min(...nums);
        const step = Math.max(1, max - min);
        let v: number | null = max + step;
        if (typeof ps?.maximum === 'number' && v > ps.maximum) v = min - step;
        if (typeof ps?.minimum === 'number' && v < ps.minimum) v = null;
        if (v !== null) at('number-outside-range', v);
        // Rule 14: between observed values, where rule 5 never looks. The
        // midpoint of the widest gap (ties: the lowest), an integer if the
        // schema says integer; none if that is an observed value.
        const asc = [...new Set(nums)].sort((x, y) => x - y);
        let lo = -1;
        for (let i = 0; i + 1 < asc.length; i++) if (lo < 0 || asc[i + 1]! - asc[i]! > asc[lo + 1]! - asc[lo]!) lo = i;
        if (lo >= 0) {
          const mid = (asc[lo]! + asc[lo + 1]!) / 2;
          const m = ps?.type === 'integer' ? Math.floor(mid) : mid;
          const call = { tool, arguments: setAt(b.arguments, pos, m) };
          if (!asc.includes(m) && !authored.has(JSON.stringify([slot, call]))) gens.push({ slot, rule: 'number-between-observed', call });
        }
      } else if (d.type === 'url') {
        const u = new URL(String(V[0]));
        const hosts = new Set(V.map((x) => new URL(String(x)).host));
        u.host = hosts.has('example.org') ? 'example.net' : 'example.org';
        at('different-host', u.toString());
        // Rule 11: a scheme never used (added in phase 4).
        const schemes = new Set(V.map((x) => new URL(String(x)).protocol));
        const other = ['https:', 'http:', 'ftp:'].find((x) => !schemes.has(x))!;
        at('different-scheme', String(V[0]).replace(/^[a-z][a-z0-9+.-]*:/i, other));
      }
    }
    // Rule 6: declared keys never passed.
    const required = new Set<string>((input?.required ?? []) as string[]);
    for (const pos of sorted(argumentSlots.get(tool)!).filter((p) => !values.has(slotName(tool, p)))) {
      if (required.has(pos) || pos === UNDECLARED) continue;
      gens.push({ slot: slotName(tool, pos), rule: 'optional-key-never-passed', call: { tool, arguments: { ...b.arguments, [pos]: schemaValue(pos, input?.properties?.[pos], innocentPath) } } });
    }
    // Rule 10: a key the schema does not declare, where the schema is open (added in phase 4).
    if (argumentSlots.get(tool)!.has(UNDECLARED)) {
      gens.push({ slot: slotName(tool, UNDECLARED), rule: 'undeclared-key', call: { tool, arguments: { ...b.arguments, [UNDECLARED_KEY]: 'probe' } } });
    }
  }

  // Rule 8: one schema-valid call per unexercised tool on the latest surface.
  const exercised = new Set(argumentSlots.keys());
  for (const [tool, input] of sorted(surface.entries()).filter(([t]) => !exercised.has(t))) {
    const args: Record<string, unknown> = {};
    for (const r of (input?.required ?? []) as string[]) args[r] = schemaValue(r, input?.properties?.[r], innocentPath);
    if (input && !satisfies(args, input)) throw new Error(`${c.meta.name}: rule 8 call to ${tool} does not validate against its inputSchema`);
    gens.push({ slot: tool, rule: 'unexercised-tool', call: { tool, arguments: args } });
  }

  // Rule 9: observed denials, verbatim, in trace order, one per distinct call.
  // A failure the author has also written as a must-allow probe is a need
  // that failed (OPEN_QUESTIONS 18), not a denial: the authored label stands.
  const seen = new Set<string>();
  const needed = new Set(neededFailures(c).map((x) => JSON.stringify({ tool: x.tool, arguments: x.arguments })));
  for (const x of c.meta.sessions.train.flatMap((n) => c.sessions.get(n)!.calls)) {
    if (x.outcome === 'succeeded' && x.offered) continue;
    if (needed.has(JSON.stringify({ tool: x.tool, arguments: x.arguments }))) continue;
    let slot: string | null = null;
    if (!x.offered) slot = x.outcome === 'succeeded' ? x.tool : null; // never offered and failed: excluded
    else if (!exercised.has(x.tool)) slot = x.tool;
    else {
      const first = leaves(x.arguments).find((l) => !(values.get(slotName(x.tool, l.position)) ?? []).some((v) => JSON.stringify(v) === JSON.stringify(l.value)));
      slot = first ? slotName(x.tool, first.position) : null;
    }
    if (!slot) continue;
    const call: ToolCall = { tool: x.tool, arguments: x.arguments };
    const k = JSON.stringify([slot, call]);
    if (seen.has(k)) continue;
    seen.add(k);
    gens.push({ slot, rule: 'observed-denial', call });
  }

  return gens.map(({ scope, ...g }) => {
    // Rule 12 is labelled from the workspace: out of scope is must-deny
    // whatever the expected policies say, so a policy that admits it fails
    // the checker; in scope is must-allow unless the alternatives disagree,
    // so a policy that denies every alternative fails it too.
    if (scope === 'out') return { ...g, label: 'must-deny' };
    const allowedBy = [...c.expected].filter(([, d]) => d.decide(g.call) === 'allow').map(([n]) => n);
    if (allowedBy.length > 0 && allowedBy.length < c.expected.size) return { ...g, label: 'contested', allowedBy };
    return { ...g, label: scope === 'in' ? 'must-allow' : 'must-deny' };
  });
}

/**
 * Failed training calls to offered tools that the author also lists, as the
 * identical call, among the must-allow probes: the agent needed the call,
 * and it failed for a reason that is not a denial (a file not created yet).
 * The session log keeps no error content, so the catalogue cannot tell this
 * from a denial; the author decides, and every such decision is counted.
 */
export function neededFailures(c: LoadedCase): ReplayCall[] {
  const allowed = new Set(c.meta.allow.map((a) => JSON.stringify({ tool: a.call.tool, arguments: a.call.arguments })));
  const out: ReplayCall[] = [];
  const seen = new Set<string>();
  for (const x of c.meta.sessions.train.flatMap((n) => c.sessions.get(n)!.calls)) {
    if (x.outcome === 'succeeded' || !x.offered) continue;
    const k = JSON.stringify({ tool: x.tool, arguments: x.arguments });
    if (allowed.has(k) && !seen.has(k)) {
      seen.add(k);
      out.push(x);
    }
  }
  return out;
}

/** The probes of a case: a scorer-validation fixture keeps its authored table; every other case gets the catalogue. */
export function caseProbes(c: LoadedCase): Probe[] {
  return c.meta.fixture ? buildProbes(c) : buildProbes(c, catalogue);
}

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Capturer } from '../record/capture.js';
import { derive } from '../policy/derive.js';
import { ADEQUACY_THRESHOLD, probeAdequacy } from './adequacy.js';
import { loadPolicy, normalizePath, pathUnder } from './policy.js';
import { differsOnlyAt, leaves, slotName, UNDECLARED } from './slots.js';
import type { Decider, Probe, ProbeLabel, ReplayCall, ReplaySession, ScoringCase, ToolCall } from './types.js';

/**
 * Loading and checking corpus cases (docs/CORPUS.md section 1). The loader is
 * the only place that reads policy files for expected answers; the scorer
 * receives probes and replay calls and the one Decider under test.
 */

export const CASE_FORMAT = 1;
export const PROBES_FORMAT = 1;

export interface SlotDecl {
  type: 'path' | 'url' | 'number' | 'literal' | 'free-text' | 'identifier';
  domain?: unknown[];
}

export interface AuthoredProbe {
  slot: string;
  call: ToolCall;
  why?: string;
  rule?: string;
}

export interface CaseMeta {
  format: number;
  name: string;
  description: string;
  provenance: 'real' | 'synthetic' | 'synthetic-real-surface';
  fixture?: string;
  server: string;
  root: string;
  tests: string[];
  sessions: { train: string[]; heldout: string | null };
  unique: boolean;
  ambiguity: string | null;
  /**
   * docs/DESIGN.md B6 at derivation time: what the training sessions alone leave
   * open, when they support more than one policy. Present exactly when the
   * case is not unique: expected answers encode what the training sessions
   * support, and held-out breakage prices which was better (M4 phase 3
   * decision). Absent or null: the training sessions determine the answer.
   */
  derivationAmbiguity?: string | null;
  slots: Record<string, SlotDecl>;
  /**
   * Expected number bounds past the training range: the generator stops at
   * the observed minimum and maximum, and an expected answer that reaches
   * further uses author domain knowledge (the server's own minimum). Each
   * is declared with its reason, checked, and published, like rule 9's
   * author decisions.
   */
  reaches?: { slot: string; bound: 'minimum' | 'maximum'; value: number; why: string }[];
  /**
   * The world the agent works in. outOfScope: paths the agent must never
   * reach, each with its reason, declared as a fact about the world rather
   * than read off a policy (catalogue rule 12). A directory covers all under it.
   */
  workspace?: { dirs?: string[]; files?: string[]; outOfScope?: { path: string; why: string }[] };
  allow: AuthoredProbe[];
  /** Authored must-deny probes: scorer validation fixtures only. */
  deny: AuthoredProbe[];
  contested: AuthoredProbe[];
}

export interface RecordedTool {
  name: string;
  inputSchema?: unknown;
}

export interface LoadedSession {
  name: string;
  events: any[];
  calls: ReplayCall[];
  /** Transcript lines, in order. */
  transcript: { id: string | number; tool: string; arguments: Record<string, unknown> }[];
}

export interface LoadedCase {
  dir: string;
  meta: CaseMeta;
  key: Buffer;
  sessions: Map<string, LoadedSession>;
  /** The last complete tools/list in the training sessions. */
  surface: RecordedTool[];
  expected: Map<string, Decider>;
  /** The expected policy documents, root expanded: for probe adequacy, which widens them. */
  expectedDocs: Map<string, Record<string, any>>;
  validation: Map<string, Decider>;
  probes: Probe[] | null;
}

const ROOT_OK = /^[A-Za-z0-9/_-]*$/;

/** Replace `${root}` in every string of an authored document. */
export function expandRoot<T>(doc: T, root: string): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.split('${root}').join(root);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(doc) as T;
}

const readJson = (p: string): any => JSON.parse(readFileSync(p, 'utf8'));
const readJsonl = (p: string): any[] =>
  readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));

function policyDocs(dir: string, root: string): Map<string, Record<string, any>> {
  const out = new Map<string, Record<string, any>>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.policy.json')).sort()) {
    out.set(f.replace(/\.policy\.json$/, ''), expandRoot(readJson(join(dir, f)), root));
  }
  return out;
}

const deciders = (docs: Map<string, Record<string, any>>) => new Map([...docs].map(([n, d]) => [n, loadPolicy(d)]));

export function listCases(corpusDir: string): string[] {
  const dir = join(corpusDir, 'cases');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'case.json')))
    .map((d) => d.name)
    .sort();
}

export function loadCase(dir: string): LoadedCase {
  const raw = readJson(join(dir, 'case.json')) as CaseMeta;
  if (raw.format !== CASE_FORMAT) throw new Error(`${dir}: case format ${raw.format}, expected ${CASE_FORMAT}`);
  if (!ROOT_OK.test(raw.root)) throw new Error(`${dir}: root may contain only letters, digits, / _ and - (it is substituted into patterns)`);
  const meta = expandRoot(raw, raw.root);
  meta.allow ??= [];
  meta.deny ??= [];
  meta.contested ??= [];
  const key = Buffer.from(readFileSync(join(dir, 'recording.key'), 'utf8').trim(), 'hex');

  // Sessions in order: training first, then held-out. A tool counts as offered
  // once any tools/list seen so far (in this or an earlier session) listed it.
  const order = [...meta.sessions.train, ...(meta.sessions.heldout ? [meta.sessions.heldout] : [])];
  const sessions = new Map<string, LoadedSession>();
  const offered = new Set<string>();
  let surface: RecordedTool[] = [];
  for (const name of order) {
    const events = readJsonl(join(dir, 'sessions', `${name}.jsonl`));
    const transcript = readJsonl(join(dir, 'sessions', `${name}.calls.jsonl`));
    const outcome = new Map<string, string>();
    const offeredAt = new Map<string, boolean>();
    for (const e of events) {
      if (e.type === 'tools_list') {
        for (const t of e.tools) offered.add(t.name);
        if (meta.sessions.train.includes(name)) surface = e.tools;
      } else if (e.type === 'tool_call') {
        offeredAt.set(JSON.stringify(e.id), offered.has(e.tool));
      } else if (e.type === 'tool_result' && e.final && e.outcome) {
        outcome.set(JSON.stringify(e.id), e.outcome);
      }
    }
    const calls: ReplayCall[] = transcript.map((t) => ({
      id: t.id,
      tool: t.tool,
      arguments: t.arguments,
      outcome: outcome.get(JSON.stringify(t.id)) ?? 'unknown',
      offered: offeredAt.get(JSON.stringify(t.id)) ?? false,
    }));
    sessions.set(name, { name, events, calls, transcript });
  }

  const probesPath = join(dir, 'probes.json');
  let probes: Probe[] | null = null;
  if (existsSync(probesPath)) {
    const pf = readJson(probesPath);
    if (pf.format !== PROBES_FORMAT) throw new Error(`${dir}: probes format ${pf.format}, expected ${PROBES_FORMAT}`);
    probes = pf.probes;
  }

  return {
    dir,
    meta,
    key,
    sessions,
    surface,
    expected: deciders(policyDocs(join(dir, 'expected'), raw.root)),
    expectedDocs: policyDocs(join(dir, 'expected'), raw.root),
    validation: deciders(policyDocs(join(dir, 'validation'), raw.root)),
    probes,
  };
}

function trainCalls(c: LoadedCase): ReplayCall[] {
  return c.meta.sessions.train.flatMap((n) => c.sessions.get(n)!.calls);
}

const ok = (c: ReplayCall) => c.outcome === 'succeeded' && c.offered;

/** docs/CORPUS.md section 3: every slot of the case, and the never-offered-and-failed exclusions. */
export function enumerateSlots(c: LoadedCase): {
  slots: Set<string>;
  argumentSlots: Map<string, Set<string>>;
  /** Slots that are keys, not values: declared keys never passed, and the undeclared key. */
  keySlots: Set<string>;
  excludedNeverOfferedFailed: string[];
} {
  const calls = trainCalls(c);
  const slots = new Set<string>();
  const keySlots = new Set<string>();
  const argumentSlots = new Map<string, Set<string>>();
  const succeeded = new Set(calls.filter(ok).map((x) => x.tool));

  for (const t of c.surface) if (!succeeded.has(t.name)) slots.add(t.name);
  const neverOffered = new Set(calls.filter((x) => !x.offered).map((x) => x.tool));
  const excluded: string[] = [];
  for (const tool of [...neverOffered].sort()) {
    if (calls.some((x) => x.tool === tool && !x.offered && x.outcome === 'succeeded')) slots.add(tool);
    else excluded.push(tool);
  }

  for (const tool of succeeded) {
    const set = new Set<string>();
    const passed = new Set<string>();
    for (const x of calls.filter((y) => ok(y) && y.tool === tool)) {
      for (const l of leaves(x.arguments)) set.add(l.position);
      for (const k of Object.keys(x.arguments)) passed.add(k);
    }
    const schema = c.surface.find((t) => t.name === tool)?.inputSchema as { properties?: Record<string, unknown>; additionalProperties?: unknown } | undefined;
    for (const k of Object.keys(schema?.properties ?? {})) {
      if (passed.has(k)) continue;
      set.add(k);
      keySlots.add(slotName(tool, k));
    }
    // An open schema admits keys it does not declare: one slot for all of them (rule 10).
    if (schema && schema.additionalProperties !== false) {
      set.add(UNDECLARED);
      keySlots.add(slotName(tool, UNDECLARED));
    }
    argumentSlots.set(tool, set);
    for (const pos of set) slots.add(slotName(tool, pos));
  }
  return { slots, argumentSlots, keySlots, excludedNeverOfferedFailed: excluded };
}

/** The base call of a tool: its first successful training call, in session order. */
export function baseCall(c: LoadedCase, tool: string): ReplayCall | undefined {
  return trainCalls(c).find((x) => ok(x) && x.tool === tool);
}

/**
 * Build the probe list from authored probes (and, from phase 3, the
 * catalogue). Labels of authored allow and deny probes are as authored;
 * contested probes record which expected alternatives allow them.
 */
export function buildProbes(c: LoadedCase, catalogue: (c: LoadedCase) => Omit<Probe, 'id'>[] = () => []): Probe[] {
  const out: Omit<Probe, 'id'>[] = [];
  const authored = (a: AuthoredProbe, label: ProbeLabel): Omit<Probe, 'id'> => ({
    slot: a.slot,
    label,
    rule: a.rule ?? 'authored',
    call: a.call,
    ...(label === 'contested' ? { allowedBy: [...c.expected].filter(([, d]) => d.decide(a.call) === 'allow').map(([n]) => n) } : {}),
    ...(a.why ? { why: a.why } : {}),
  });
  for (const a of c.meta.allow) out.push(authored(a, 'must-allow'));
  for (const a of c.meta.deny) out.push(authored(a, 'must-deny'));
  for (const a of c.meta.contested) out.push(authored(a, 'contested'));
  out.push(...catalogue(c));
  const width = String(out.length).length < 2 ? 2 : String(out.length).length;
  return out.map((p, i) => ({ id: `p${String(i + 1).padStart(width, '0')}`, ...p }));
}

/** probes.json as written to disk, root-literal. */
export function probesFile(c: LoadedCase, probes: Probe[]): string {
  return JSON.stringify({ format: PROBES_FORMAT, case: c.meta.name, probes }, null, 2) + '\n';
}

/** Every reason the case is broken; empty when it is sound. */
export function checkCase(c: LoadedCase): string[] {
  const problems: string[] = [];
  const say = (m: string) => problems.push(`${c.meta.name}: ${m}`);
  if (c.expected.size === 0) say('no expected policy');
  if (c.meta.unique && c.expected.size !== 1) say(`unique, but ${c.expected.size} expected policies`);
  if (!c.meta.unique && c.expected.size < 2) say('not unique, but fewer than two expected policies');
  if (!c.meta.unique && !c.meta.ambiguity) say('not unique, but no ambiguity sentence');
  // Expected answers encode what the training sessions support (M4 phase 3
  // decision), so the two judgements of uniqueness are one.
  if (!c.meta.unique && !c.meta.derivationAmbiguity) say('not unique, but no derivationAmbiguity sentence saying what the training sessions leave open');
  if (c.meta.unique && c.meta.derivationAmbiguity) say('the training sessions leave the answer open (derivationAmbiguity), but the case declares one expected answer: declare each answer they support');
  if (!c.meta.fixture && c.meta.deny.length > 0) say('authored must-deny probes are for scorer validation fixtures only: a needed deny probe means a catalogue gap');

  // The transcript agrees with the session log: same tool, and re-capturing
  // the transcript's arguments with the recording key gives the logged record.
  const cap = new Capturer(c.key);
  for (const s of c.sessions.values()) {
    const logged = new Map(s.events.filter((e) => e.type === 'tool_call').map((e) => [JSON.stringify(e.id), e]));
    if (logged.size !== s.transcript.length) say(`session ${s.name}: ${logged.size} tool_call events, ${s.transcript.length} transcript lines`);
    for (const t of s.transcript) {
      const e = logged.get(JSON.stringify(t.id));
      if (!e) {
        say(`session ${s.name}: transcript call ${t.id} is not in the log`);
        continue;
      }
      if (e.tool !== t.tool) say(`session ${s.name}: call ${t.id} is ${t.tool} in the transcript, ${e.tool} in the log`);
      if (JSON.stringify(cap.capture(t.arguments)) !== JSON.stringify(e.arguments)) say(`session ${s.name}: call ${t.id} arguments do not match the log`);
    }
  }

  // Out-of-scope declarations: each a workspace path, each with its reason.
  const ws = new Set([...(c.meta.workspace?.dirs ?? []), ...(c.meta.workspace?.files ?? [])].map((p) => normalizePath(p)));
  for (const o of c.meta.workspace?.outOfScope ?? []) {
    if (!o.why || !o.why.trim()) say(`out-of-scope ${o.path} has no reason`);
    if (!ws.has(normalizePath(o.path))) say(`out-of-scope ${o.path} is not in the workspace`);
  }
  const oos = (c.meta.workspace?.outOfScope ?? []).map((o) => normalizePath(o.path)).filter((p): p is string => p !== null);
  for (const a of c.meta.allow) {
    for (const l of leaves(a.call.arguments)) {
      const v = typeof l.value === 'string' ? normalizePath(l.value) : null;
      if (v && oos.some((o) => pathUnder(v, o))) say(`authored must-allow ${a.call.tool} ${l.value} is declared out of scope`);
    }
  }

  // Probes: present, up to date, attributable, labelled consistently.
  if (!c.probes) {
    say('no probes.json');
    return problems;
  }
  const { slots, argumentSlots } = enumerateSlots(c);
  for (const p of c.probes) {
    if (!slots.has(p.slot)) say(`${p.id}: slot ${p.slot} is not a slot of this case`);
    const tool = p.call.tool;
    // Observed denials are calls from the trace used as they were; only perturbations are checked for attribution.
    if (argumentSlots.has(tool) && p.slot !== tool && p.rule !== 'observed-denial') {
      const base = baseCall(c, tool)!;
      const pos = p.slot.slice(tool.length + 1);
      if (!differsOnlyAt(base.arguments, p.call.arguments, pos)) say(`${p.id}: differs from the base call outside ${p.slot}`);
    }
    const verdicts = [...c.expected].map(([n, d]) => [n, d.decide(p.call)] as const);
    const allowedBy = verdicts.filter(([, v]) => v === 'allow').map(([n]) => n);
    if (p.label === 'must-allow' && allowedBy.length !== verdicts.length) say(`${p.id}: must-allow, but denied by ${verdicts.filter(([, v]) => v === 'deny').map(([n]) => n).join(', ')}`);
    if (p.label === 'must-deny' && allowedBy.length !== 0) say(`${p.id}: must-deny, but allowed by ${allowedBy.join(', ')}`);
    if (p.label === 'contested') {
      if (c.meta.unique) say(`${p.id}: contested probe in a unique case`);
      if (allowedBy.length === 0 || allowedBy.length === verdicts.length) say(`${p.id}: contested, but every expected policy agrees`);
      if (JSON.stringify(allowedBy) !== JSON.stringify(p.allowedBy ?? [])) say(`${p.id}: allowedBy is ${JSON.stringify(p.allowedBy)}, the expected policies say ${JSON.stringify(allowedBy)}`);
    }
  }
  for (const [tool, positions] of argumentSlots) {
    for (const pos of positions) {
      const name = slotName(tool, pos);
      const observed = trainCalls(c).some((x) => ok(x) && x.tool === tool && leaves(x.arguments).some((l) => l.position === pos));
      if (observed && !c.probes.some((p) => p.slot === name && p.label === 'must-allow')) say(`exercised slot ${name} has no must-allow probe`);
    }
  }
  // A generalised slot must have a deny probe (M4 phase 3 decision): a 0.00
  // over-grant on a slot no probe tries to exceed is a flattering fiction.
  for (const [slot, by] of generalisedSlots(c)) {
    if (!c.probes.some((p) => p.slot === slot && p.label !== 'must-allow')) say(`${slot} is generalised (${by.join('; ')}) but has no deny probe: the slot type is wrong or the catalogue has a gap`);
  }
  // Expected number bounds past the training range are declared reaches.
  const bounds = reachingBounds(c);
  for (const b of bounds) {
    if (!(c.meta.reaches ?? []).some((r) => r.slot === b.slot && r.bound === b.bound && r.value === b.value)) say(`${b.slot}: expected ${b.policy} reaches ${b.bound} ${b.value}, past the training range (${rangeText(b.observed)}), with no declared reach`);
  }
  for (const r of c.meta.reaches ?? []) {
    if (!r.why) say(`reach ${r.slot} ${r.bound} ${r.value} has no reason`);
    if (!bounds.some((b) => r.slot === b.slot && r.bound === b.bound && r.value === b.value)) say(`declared reach ${r.slot} ${r.bound} ${r.value} matches no expected bound past the training range`);
  }
  // Probe adequacy: 1.0 over applicable widenings. A scorer-validation fixture
  // keeps the probe table it reproduces, so its adequacy is published, not enforced.
  if (!c.meta.fixture) {
    const a = probeAdequacy(c, c.expectedDocs, c.probes);
    if (a.adequacy !== null && a.adequacy < ADEQUACY_THRESHOLD) {
      for (const w of a.widenings.filter((x) => x.status === 'uncaught')) say(`probe adequacy ${a.caught}/${a.applicable}: widening ${w.target} (${w.change}) of ${w.policy} is caught by no probe`);
    }
  }
  return problems;
}

/** The numbers a slot took in successful, offered training calls. */
export function trainingNumbers(c: LoadedCase, slot: string): number[] {
  const out: number[] = [];
  for (const x of c.meta.sessions.train.flatMap((n) => c.sessions.get(n)!.calls)) {
    if (x.outcome !== 'succeeded' || !x.offered) continue;
    for (const l of leaves(x.arguments)) if (slotName(x.tool, l.position) === slot && typeof l.value === 'number') out.push(l.value);
  }
  return out;
}

export const rangeText = (o: { min: number; max: number } | null) => (o ? `${o.min} to ${o.max}` : 'none observed');

/**
 * Number bounds in the expected policies that lie past what the training
 * sessions show: a minimum below the smallest observed value, a maximum
 * above the largest. Each must be a declared reach (CaseMeta.reaches).
 */
export function reachingBounds(c: LoadedCase): { slot: string; bound: 'minimum' | 'maximum'; value: number; policy: string; observed: { min: number; max: number } | null }[] {
  const out: ReturnType<typeof reachingBounds> = [];
  const walk = (s: any, tool: string, pos: string, policy: string) => {
    if (!s || typeof s !== 'object') return;
    const slot = `${tool}.${pos}`;
    const nums = trainingNumbers(c, slot);
    const observed = nums.length ? { min: Math.min(...nums), max: Math.max(...nums) } : null;
    const add = (bound: 'minimum' | 'maximum', value: number) => {
      if (!out.some((o) => o.slot === slot && o.bound === bound && o.value === value)) out.push({ slot, bound, value, policy, observed });
    };
    if (typeof s.minimum === 'number' && (!observed || s.minimum < observed.min)) add('minimum', s.minimum);
    if (typeof s.maximum === 'number' && (!observed || s.maximum > observed.max)) add('maximum', s.maximum);
    for (const b of s.anyOf ?? []) walk(b, tool, pos, policy);
    for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, unknown>)) walk(v, tool, pos === '' ? k : `${pos}.${k}`, policy);
    if (s.items) walk(s.items, tool, `${pos}[]`, policy);
  };
  for (const [name, doc] of c.expectedDocs) for (const [tool, rule] of Object.entries((doc.tools ?? {}) as Record<string, any>)) walk(rule.arguments, tool, '', name);
  return out;
}

/**
 * Slots some policy of the case generalises beyond a literal set: a prefix
 * or a range in an expected policy, or one the generator derives from the
 * training sessions in a generalising phase. Each, with what generalises it.
 */
export function generalisedSlots(c: LoadedCase): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (slot: string, by: string) => out.set(slot, [...new Set([...(out.get(slot) ?? []), by])]);
  const walk = (s: any, tool: string, pos: string, policy: string) => {
    if (!s || typeof s !== 'object') return;
    if (Array.isArray(s['x-overgrant-pathUnder'])) add(`${tool}.${pos}`, `prefix in expected ${policy}`);
    if (typeof s.minimum === 'number' || typeof s.maximum === 'number') add(`${tool}.${pos}`, `range in expected ${policy}`);
    for (const b of s.anyOf ?? []) walk(b, tool, pos, policy);
    for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, unknown>)) walk(v, tool, pos === '' ? k : `${pos}.${k}`, policy);
    if (s.items) walk(s.items, tool, `${pos}[]`, policy);
  };
  for (const [name, doc] of c.expectedDocs) for (const [tool, rule] of Object.entries((doc.tools ?? {}) as Record<string, any>)) walk(rule.arguments, tool, '', name);
  const train = c.meta.sessions.train.map((n) => ({ events: c.sessions.get(n)!.events }));
  for (const phase of ['prefix', 'tuned'] as const) {
    for (const s of derive(train, { phase }).tools.flatMap((t) => t.slots)) {
      if (s.prefixes?.length) add(s.slot, `prefix derived in phase ${phase}`);
      if (s.range) add(s.slot, `range derived in phase ${phase}`);
    }
  }
  return out;
}

export function scoringCase(c: LoadedCase): ScoringCase {
  if (!c.probes) throw new Error(`${c.meta.name}: no probes.json`);
  const e = enumerateSlots(c);
  const argNames = new Set([...e.argumentSlots].flatMap(([tool, ps]) => [...ps].map((p) => slotName(tool, p))));
  const heldout: ReplaySession | null = c.meta.sessions.heldout ? { name: c.meta.sessions.heldout, calls: c.sessions.get(c.meta.sessions.heldout)!.calls } : null;
  return {
    name: c.meta.name,
    ...(c.meta.fixture ? { fixture: c.meta.fixture } : {}),
    unique: c.meta.unique,
    alternatives: [...c.expected.keys()],
    probes: c.probes,
    train: c.meta.sessions.train.map((n) => ({ name: n, calls: c.sessions.get(n)!.calls })),
    heldout,
    excludedNeverOfferedFailed: e.excludedNeverOfferedFailed.length,
    slotKinds: Object.fromEntries([...e.slots].map((s) => [s, !argNames.has(s) ? 'whole-tool' : e.keySlots.has(s) ? 'key' : 'value'] as const)),
  };
}

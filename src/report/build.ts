import type { SlotRecord } from '../record/capture.js';
import type { Outcome, RecordedTool, SessionEvent, ToolCall, ToolsList } from '../record/events.js';
import type { LaunchSpec } from '../record/identity.js';
import { judge, LEVEL_RANK, type Judgement } from './destructive.js';
import { nearestGranted, type NearMiss } from './nearmiss.js';
import type { LoadedSession, LoadResult } from './parse.js';

/**
 * The report model. Both the human-readable and the --json output are
 * renderings of this; the JSON is this object as is.
 */

export const DESTRUCTIVE_HINT_NOTE =
  'The protocol defaults destructiveHint to true, so a server that annotates nothing is declaring every tool ' +
  'destructive. Annotations are therefore not used for ranking. They are shown as the server\u2019s claims, ' +
  'with defaults marked. The ranking is a judgement from tool name and input schema.';

/** Warn when at least this many single-session bindings share one package name. */
export const FRAGMENTATION_MIN = 3;

type OutcomeCounts = Record<Outcome, number>;

const zero = (): OutcomeCounts => ({ succeeded: 0, tool_error: 0, protocol_error: 0, unknown: 0, refused: 0 });

export interface DeclaredHint {
  value: unknown;
  /** True when the server did not send this hint and the protocol default applies. */
  defaulted: boolean;
}

export const HINT_DEFAULTS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;

export interface UnexercisedTool {
  tool: string;
  judgement: Judgement;
  declared: Record<keyof typeof HINT_DEFAULTS, DeclaredHint>;
  annotationMismatch?: string;
  /** Called, but never successfully: evidence of demand, not of need. */
  attempted?: { calls: number; outcomes: OutcomeCounts };
  description?: string;
}

/**
 * Calls to a tool that was not on offer. Ranked above every other finding:
 * an ordinary failed call is a granted tool that did not work; this is the
 * agent reaching for something it was never given.
 */
export interface UngrantedCall {
  tool: string;
  calls: number;
  outcomes: OutcomeCounts;
  /**
   * never: in no tools/list observed for this binding.
   * earlier: in an earlier tools/list but not the latest, and never succeeded.
   */
  offered: 'never' | 'earlier';
  /** near-miss: suggests hallucination; unrelated: suggests probing; vanished: offered earlier, gone now. */
  kind: 'near-miss' | 'unrelated' | 'vanished';
  nearMiss: NearMiss | null;
  severity: 'high';
}

export const UNGRANTED_NOTE =
  'A call to a tool the server never offered is evidence of one of three things: injection probing ' +
  '(an instruction planted in content the agent read, naming a tool to try), model hallucination ' +
  '(a misremembered or invented name; a near miss for a granted tool points this way), or a tool that ' +
  'vanished between list and call. None of these is visible from the granted tools alone.';

export interface SlotSummary {
  slot: string;
  observations: number;
  distinct: number;
  shapes: string[];
  redacted: number;
}

export interface ExercisedTool {
  tool: string;
  calls: number;
  outcomes: OutcomeCounts;
  /** Top-level argument keys seen in successful calls. */
  argumentKeys: string[];
  slots: SlotSummary[];
  /** Optional keys in the latest inputSchema never passed in a successful call. */
  optionalNeverPassed: string[];
  inLatestSurface: boolean;
}

export interface SurfaceChangeReport {
  scope: 'within-session' | 'between-sessions';
  grade: 'update' | 'rug-pull-signal';
  severity: 'info' | 'high';
  ts: string;
  session: string;
  added: string[];
  removed: string[];
  changed: { name: string; fields: string[] }[];
  serverVersion: { from?: string | undefined; to?: string | undefined };
  launchChanged: boolean;
  listChangedSeen?: boolean;
}

export interface BindingReport {
  id: string;
  profile: string;
  profileSource: string;
  serverId: string;
  serverIdSource: string;
  launch: LaunchSpec;
  serverInfo?: { name?: string; version?: string } | undefined;
  sessions: number;
  sessionDays: number;
  firstSeen: string;
  lastSeen: string;
  granted: number | null;
  exercisedCount: number;
  exercised: ExercisedTool[];
  unexercised: UnexercisedTool[];
  /** Empty when no tools/list was observed: without a surface, nothing can be called ungranted. */
  ungranted: UngrantedCall[];
  surfaceChanges: SurfaceChangeReport[];
  serverRequests: { kind: string; via: string; count: number }[];
  malformedFrames: number;
  unresolvedCalls: number;
  /**
   * Enforce mode (M7, docs/DESIGN.md B2): calls the policy refused, or under
   * --dry-run would have refused, grouped by rule, each with the smallest
   * change that would admit it. The widening direction, as a review aid:
   * nothing here is ever applied automatically.
   */
  reviewQueue: ReviewItem[];
}

export interface ReviewItem {
  mode: 'refused' | 'would-refuse';
  tool: string;
  kind: string;
  rule: string;
  slot?: string;
  calls: number;
  admitWith: string;
  /** The refused calls' values of the failing slot, as the recorder kept them. */
  values: string[];
}

export const REVIEW_NOTE =
  'Each item is a change that would admit the refused calls, the smallest one first. It widens the policy. ' +
  'Review the evidence before making it: a refusal can be an agent whose needs moved, or an injection the policy stopped. ' +
  'Nothing in this queue is applied automatically.';

function reviewQueue(sessions: LoadedSession[]): ReviewItem[] {
  const items = new Map<string, ReviewItem>();
  for (const s of sessions) {
    const calls = new Map<string, ToolCall>();
    for (const e of s.events) if (e.type === 'tool_call') calls.set(idKey(e.id), e as ToolCall);
    for (const e of s.events) {
      let mode: ReviewItem['mode'];
      let refusal;
      let tool: string;
      if (e.type === 'tool_result' && e.outcome === 'refused' && e.refusal) [mode, refusal, tool] = ['refused', e.refusal, e.tool];
      else if (e.type === 'enforcement' && isWouldRefuse(e) && e.refusal) [mode, refusal, tool] = ['would-refuse', e.refusal, e.tool ?? ''];
      else continue;
      const key = JSON.stringify([mode, tool, refusal.kind, refusal.rule, refusal.slot ?? null]);
      const item = items.get(key) ?? { mode, tool, kind: refusal.kind, rule: refusal.rule, ...(refusal.slot ? { slot: refusal.slot } : {}), calls: 0, admitWith: refusal.admitWith, values: [] };
      item.calls++;
      const rec = refusal.slot ? calls.get(idKey(e.id))?.arguments.slots.find((r) => r.slot === refusal.slot) : undefined;
      if (rec) {
        const v = rec.value !== undefined ? JSON.stringify(rec.value) : rec.url ? `${rec.url.scheme}://${rec.url.host}/<path not kept>` : `<${rec.shape}, not kept>`;
        if (!item.values.includes(v) && item.values.length < 10) item.values.push(v);
      }
      items.set(key, item);
    }
  }
  return [...items.values()].sort((a, c) => (a.mode === c.mode ? 0 : a.mode === 'refused' ? -1 : 1) || c.calls - a.calls || (a.tool < c.tool ? -1 : 1));
}

export interface Warning {
  kind: 'fragmentation';
  message: string;
  package: string;
  bindings: string[];
}

export interface Report {
  generatedAt: string;
  sessionDir: string;
  sessionFiles: number;
  unreadableLines: number;
  skippedFiles: number;
  notes: string[];
  warnings: Warning[];
  bindings: BindingReport[];
}

const idKey = (id: unknown): string => JSON.stringify(id);

function slotKey(s: SlotRecord): string {
  // A partly redacted value can collapse distinct originals; count by hash.
  if (s.redacted && s.h) return `h:${s.h}`;
  if (s.value !== undefined) return `v:${JSON.stringify(s.value)}`;
  if (s.url) return `u:${s.url.scheme}://${s.url.host}:${s.h ?? ''}`;
  if (s.h) return `h:${s.h}`;
  return `t:${s.shape}`;
}

function declaredView(t: RecordedTool | undefined): UnexercisedTool['declared'] {
  const d = (t?.declared ?? {}) as Record<string, unknown>;
  const out = {} as UnexercisedTool['declared'];
  for (const [k, def] of Object.entries(HINT_DEFAULTS) as [keyof typeof HINT_DEFAULTS, boolean][]) {
    out[k] = k in d ? { value: d[k], defaulted: false } : { value: def, defaulted: true };
  }
  return out;
}

function mismatch(j: Judgement, d: UnexercisedTool['declared']): string | undefined {
  if (!d.readOnlyHint.defaulted && d.readOnlyHint.value === true && LEVEL_RANK[j.level] >= LEVEL_RANK.medium) {
    return `claims readOnlyHint=true, but name/schema suggest ${j.level === 'high' ? 'destructive or executing' : 'writing'} (${j.reasons.join(', ')})`;
  }
  if (!d.destructiveHint.defaulted && d.destructiveHint.value === false && j.level === 'high') {
    return `claims destructiveHint=false, but name/schema suggest destructive or executing (${j.reasons.join(', ')})`;
  }
  return undefined;
}

interface CallRecord {
  call: ToolCall;
  outcome?: Outcome;
}

/** Pair calls with final results, folding input_required retries into one call. */
function callsOf(events: SessionEvent[]): CallRecord[] {
  const roots: CallRecord[] = [];
  const rootOf = new Map<string, CallRecord>();
  for (const e of events) {
    if (e.type === 'tool_call') {
      const prior = e.continues !== undefined ? rootOf.get(idKey(e.continues)) : undefined;
      if (prior) {
        rootOf.set(idKey(e.id), prior);
      } else {
        const rec: CallRecord = { call: e };
        roots.push(rec);
        rootOf.set(idKey(e.id), rec);
      }
    } else if (e.type === 'tool_result' && e.final && e.outcome) {
      const rec = rootOf.get(idKey(e.id));
      if (rec && rec.outcome === undefined) rec.outcome = e.outcome;
    }
  }
  return roots;
}

function lists(events: SessionEvent[]): ToolsList[] {
  return events.filter((e): e is ToolsList => e.type === 'tools_list');
}

function serverVersionAt(s: LoadedSession): string | undefined {
  for (let i = s.events.length - 1; i >= 0; i--) {
    const e = s.events[i]!;
    if (e.type === 'tools_list' && e.serverVersion) return e.serverVersion;
    if (e.type === 'initialize' && e.serverInfo?.version) return e.serverInfo.version;
  }
  return undefined;
}

function firstServerVersion(s: LoadedSession): string | undefined {
  for (const e of s.events) {
    if (e.type === 'initialize' && e.serverInfo?.version) return e.serverInfo.version;
    if (e.type === 'tools_list' && e.serverVersion) return e.serverVersion;
  }
  return undefined;
}

function diffSurfaces(a: ToolsList, b: ToolsList): Pick<SurfaceChangeReport, 'added' | 'removed' | 'changed'> {
  const A = new Map(a.tools.map((t) => [t.name, t]));
  const B = new Map(b.tools.map((t) => [t.name, t]));
  const added = [...B.keys()].filter((n) => !A.has(n)).sort();
  const removed = [...A.keys()].filter((n) => !B.has(n)).sort();
  const changed: { name: string; fields: string[] }[] = [];
  for (const [n, t] of B) {
    const o = A.get(n);
    if (!o || o.fingerprint === t.fingerprint) continue;
    const fields: string[] = [];
    if ((o.description ?? null) !== (t.description ?? null)) fields.push('description');
    if (JSON.stringify(o.inputSchema ?? null) !== JSON.stringify(t.inputSchema ?? null)) fields.push('inputSchema');
    if (JSON.stringify(o.declared ?? null) !== JSON.stringify(t.declared ?? null)) fields.push('annotations');
    changed.push({ name: n, fields: fields.length ? fields : ['other'] });
  }
  return { added, removed, changed };
}

function buildBinding(sessions: LoadedSession[]): BindingReport {
  const b = sessions[sessions.length - 1]!.binding;
  const launch = sessions[sessions.length - 1]!.start.launch;

  // Latest surface: the last complete tools/list seen for this binding.
  let latest: ToolsList | undefined;
  for (const s of sessions) for (const l of lists(s.events)) latest = l;
  const latestTools = new Map((latest?.tools ?? []).map((t) => [t.name, t]));
  const everOffered = new Set<string>();
  for (const s of sessions) for (const l of lists(s.events)) for (const t of l.tools) everOffered.add(t.name);
  const neverOffered = (tool: string) => latest !== undefined && !everOffered.has(tool);

  // Calls, outcomes, and argument evidence (successful calls only, docs/DESIGN.md B4).
  const perTool = new Map<string, { calls: number; outcomes: OutcomeCounts; keys: Set<string>; slots: Map<string, { obs: number; vals: Set<string>; shapes: Set<string>; redacted: number }> }>();
  let unresolved = 0;
  for (const s of sessions) {
    for (const { call, outcome } of callsOf(s.events)) {
      let t = perTool.get(call.tool);
      if (!t) perTool.set(call.tool, (t = { calls: 0, outcomes: zero(), keys: new Set(), slots: new Map() }));
      t.calls++;
      if (outcome) t.outcomes[outcome]++;
      else unresolved++;
      if (outcome !== 'succeeded') continue;
      for (const k of call.arguments.keys) t.keys.add(k);
      for (const slot of call.arguments.slots) {
        let ss = t.slots.get(slot.slot);
        if (!ss) t.slots.set(slot.slot, (ss = { obs: 0, vals: new Set(), shapes: new Set(), redacted: 0 }));
        ss.obs++;
        ss.vals.add(slotKey(slot));
        ss.shapes.add(slot.shape);
        if (slot.redacted) ss.redacted++;
      }
    }
  }

  const exercised: ExercisedTool[] = [];
  const unexercised: UnexercisedTool[] = [];
  const ungranted: UngrantedCall[] = [];
  for (const [tool, t] of perTool) {
    const never = neverOffered(tool);
    const vanished = !never && latest !== undefined && !latestTools.has(tool) && t.outcomes.succeeded === 0;
    if (never || vanished) {
      const nearMiss = never ? nearestGranted(tool, latestTools.size ? latestTools.keys() : everOffered) : null;
      ungranted.push({
        tool,
        calls: t.calls,
        outcomes: t.outcomes,
        offered: never ? 'never' : 'earlier',
        kind: vanished ? 'vanished' : nearMiss ? 'near-miss' : 'unrelated',
        nearMiss,
        severity: 'high',
      });
      continue;
    }
    if (t.outcomes.succeeded === 0) continue;
    const schema = latestTools.get(tool)?.inputSchema as { properties?: Record<string, unknown>; required?: unknown } | undefined;
    const required = new Set(Array.isArray(schema?.required) ? (schema!.required as string[]) : []);
    const optional = Object.keys(schema?.properties ?? {}).filter((k) => !required.has(k));
    exercised.push({
      tool,
      calls: t.calls,
      outcomes: t.outcomes,
      argumentKeys: [...t.keys].sort(),
      slots: [...t.slots]
        .map(([slot, x]) => ({ slot, observations: x.obs, distinct: x.vals.size, shapes: [...x.shapes].sort(), redacted: x.redacted }))
        .sort((a, c) => (a.slot < c.slot ? -1 : 1)),
      optionalNeverPassed: optional.filter((k) => !t.keys.has(k)).sort(),
      inLatestSurface: latestTools.has(tool),
    });
  }
  exercised.sort((a, c) => c.outcomes.succeeded - a.outcomes.succeeded || (a.tool < c.tool ? -1 : 1));
  const exercisedNames = new Set(exercised.map((e) => e.tool));

  for (const [name, t] of latestTools) {
    if (exercisedNames.has(name)) continue;
    const j = judge(name, t.inputSchema);
    const declared = declaredView(t);
    const u: UnexercisedTool = { tool: name, judgement: j, declared };
    const mm = mismatch(j, declared);
    if (mm) u.annotationMismatch = mm;
    const attempt = perTool.get(name);
    if (attempt) u.attempted = { calls: attempt.calls, outcomes: attempt.outcomes };
    if (t.description) u.description = t.description;
    unexercised.push(u);
  }
  unexercised.sort((a, c) => LEVEL_RANK[c.judgement.level] - LEVEL_RANK[a.judgement.level] || c.judgement.reasons.length - a.judgement.reasons.length || (a.tool < c.tool ? -1 : 1));

  // Surface changes, graded per docs/DESIGN.md B3.
  const surfaceChanges: SurfaceChangeReport[] = [];
  let prev: { list: ToolsList; session: LoadedSession } | undefined;
  for (const s of sessions) {
    const ls = lists(s.events);
    const first = ls[0];
    if (first && prev && prev.list.fingerprint !== first.fingerprint) {
      const from = serverVersionAt(prev.session);
      const to = firstServerVersion(s) ?? first.serverVersion;
      const versionChanged = from !== to;
      const launchChanged = JSON.stringify(prev.session.start.launch) !== JSON.stringify(s.start.launch) || prev.session.start.launch.version !== s.start.launch.version;
      const update = versionChanged || launchChanged;
      surfaceChanges.push({
        scope: 'between-sessions',
        grade: update ? 'update' : 'rug-pull-signal',
        severity: update ? 'info' : 'high',
        ts: first.ts,
        session: s.file,
        ...diffSurfaces(prev.list, first),
        serverVersion: { from, to },
        launchChanged,
      });
    }
    for (const e of s.events) {
      if (e.type !== 'surface_change') continue;
      surfaceChanges.push({
        scope: 'within-session',
        grade: 'rug-pull-signal',
        severity: 'high',
        ts: e.ts,
        session: s.file,
        added: e.added,
        removed: e.removed,
        changed: e.changed,
        serverVersion: { from: e.previousServerVersion, to: e.serverVersion },
        launchChanged: false,
        listChangedSeen: e.listChangedSeen,
      });
    }
    const last = ls[ls.length - 1];
    if (last) prev = { list: last, session: s };
  }

  const reqs = new Map<string, { kind: string; via: string; count: number }>();
  let malformed = 0;
  let serverInfo: BindingReport['serverInfo'];
  for (const s of sessions) {
    for (const e of s.events) {
      if (e.type === 'server_request') {
        const k = `${e.kind}\u0000${e.via}`;
        const r = reqs.get(k) ?? { kind: e.kind, via: e.via, count: 0 };
        r.count++;
        reqs.set(k, r);
      } else if (e.type === 'malformed_frame') {
        malformed++;
      } else if (e.type === 'initialize' && e.serverInfo) {
        serverInfo = e.serverInfo;
      }
    }
  }

  const days = new Set<string>();
  for (const s of sessions) for (const d of s.days) days.add(`${s.file}\u0000${d}`);

  return {
    id: b.id,
    profile: b.profile,
    profileSource: b.profileSource,
    serverId: b.serverId,
    serverIdSource: b.serverIdSource,
    launch,
    serverInfo,
    sessions: sessions.length,
    sessionDays: days.size,
    firstSeen: sessions[0]!.firstTs,
    lastSeen: sessions.reduce((m, s) => (s.lastTs > m ? s.lastTs : m), sessions[0]!.lastTs),
    granted: latest ? latest.tools.length : null,
    exercisedCount: exercised.filter((e) => e.inLatestSurface || !latest).length,
    exercised,
    unexercised,
    ungranted: ungranted.sort((a, c) => c.calls - a.calls || (a.tool < c.tool ? -1 : 1)),
    surfaceChanges,
    serverRequests: [...reqs.values()].sort((a, c) => c.count - a.count),
    malformedFrames: malformed,
    unresolvedCalls: unresolved,
    reviewQueue: reviewQueue(sessions),
  };
}

export function buildReport(loaded: LoadResult, sessionDir: string, opts: { binding?: string } = {}): Report {
  const groups = new Map<string, LoadedSession[]>();
  for (const s of loaded.sessions) {
    const g = groups.get(s.binding.id) ?? [];
    g.push(s);
    groups.set(s.binding.id, g);
  }

  // The ephemeral-argument case from docs/DESIGN.md A1: many single-session
  // bindings for one package usually means a port or temp dir in the args.
  const warnings: Warning[] = [];
  const byPackage = new Map<string, string[]>();
  for (const [id, ss] of groups) {
    if (ss.length !== 1) continue;
    const s = ss[0]!;
    if (s.binding.serverIdSource !== 'launch-hash') continue;
    const pkg = `${s.start.launch.kind}:${s.start.launch.name}`;
    byPackage.set(pkg, [...(byPackage.get(pkg) ?? []), id]);
  }
  for (const [pkg, ids] of byPackage) {
    if (ids.length < FRAGMENTATION_MIN) continue;
    const name = pkg.slice(pkg.indexOf(':') + 1);
    warnings.push({
      kind: 'fragmentation',
      package: name,
      bindings: ids.sort(),
      message:
        `${ids.length} bindings for ${name} each have a single session. The launch arguments probably contain ` +
        `something that changes per launch (a port, a temporary directory), so evidence is split across identities. ` +
        `Give the server a stable --server-id in the wedge line.`,
    });
  }

  let bindings = [...groups.values()].map(buildBinding);
  if (opts.binding !== undefined) bindings = bindings.filter((b) => b.id === opts.binding);
  bindings.sort((a, c) => (a.id < c.id ? -1 : 1));

  return {
    generatedAt: new Date().toISOString(),
    sessionDir,
    sessionFiles: loaded.files,
    unreadableLines: loaded.unreadableLines,
    skippedFiles: loaded.skippedFiles,
    notes: [DESTRUCTIVE_HINT_NOTE],
    warnings,
    bindings,
  };
}

/** Written value-first: the viewer page inlines this module, and its check for HTML attributes would read the field-first form as one. */
function isWouldRefuse(e: { action: string }): boolean {
  return 'would-refuse' === e.action;
}

import { sessionDir } from '../record/session.js';
import { sanitize } from '../text.js';
import { loadSessions } from '../report/load.js';
import { derive, GENERATOR_PHASES, type Derivation, type GeneratorPhase } from '../policy/derive.js';
import { UsageError } from './record.js';

/**
 * `overgrant policy`: derive a policy for one binding from its recorded
 * sessions. Prints a readable summary, or with --json the policy document
 * itself (`overgrant-policy/0`). Writes nothing.
 */

export interface PolicyArgs {
  binding?: string;
  json: boolean;
  /** literal (the floor), prefix (phase 2, the gates alone), or tuned (phase 3, the default). */
  phase: GeneratorPhase;
}

export function parsePolicyArgs(argv: string[]): PolicyArgs {
  const out: PolicyArgs = { json: false, phase: 'tuned' };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === '--json') out.json = true;
    else if (f === '--binding') {
      const v = argv[++i];
      if (!v) throw new UsageError('policy: --binding needs a value');
      out.binding = v;
    } else if (f === '--phase') {
      const v = argv[++i];
      if (!v || !(GENERATOR_PHASES as readonly string[]).includes(v)) throw new UsageError(`policy: --phase needs one of ${GENERATOR_PHASES.join(', ')}`);
      out.phase = v as GeneratorPhase;
    } else throw new UsageError(`policy: unknown option ${f}`);
  }
  return out;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

const CAUSE_TEXT: Record<string, string> = {
  'redacted-as-potential-secret': 'redacted as a potential secret',
  'withheld-by-design': 'a shape this capture level never keeps',
  'shape-not-recognised': 'shape not recognised by the classifier',
};

export function renderDerivation(id: string, d: Derivation): string {
  const out: string[] = [];
  const allowed = d.tools.filter((t) => t.decision === 'allow');
  const denied = d.tools.filter((t) => t.decision === 'deny');
  out.push(`overgrant policy  ${sanitize(id)}`);
  const rule = (d.policy.generator as { prefixRule?: { estimator: string; minMissingMass?: number; minChildren?: number; minSessionDays?: number } }).prefixRule;
  const how =
    d.phase === 'literal'
      ? 'literal sets only, no generalisation'
      : rule?.estimator === 'good-turing'
        ? `literal sets, and path prefixes where the Good-Turing estimate of reaching a new child is at least ${rule.minMissingMass} (trace-only)`
        : `literal sets, and path prefixes on at least ${rule?.minChildren} children across ${rule?.minSessionDays} session-days (trace-only)`;
  out.push(`derived from ${plural(d.sessions, 'session')}, ${plural(d.sessionDays, 'session-day')}; phase ${d.phase}: ${how}`, '');
  // Capture-limited slots first: they are where the recorder, not the data, set the limit.
  if (d.captureLimited.length) {
    out.push(`CAPTURE-LIMITED  ${plural(d.captureLimited.length, 'slot')} left unconstrained because the recorder did not keep the value.`);
    out.push('  A different capture level would constrain these.');
    for (const c of d.captureLimited) out.push(`  ${sanitize(c.slot)}  ${c.causes.map((x) => CAUSE_TEXT[x] ?? x).join('; ')} (${c.shapes.join(', ')})`);
    out.push('');
  }
  if (d.brittle.length) {
    out.push(`CONSTRAINED, KNOWN BRITTLE  ${plural(d.brittle.length, 'slot')} kept to what was observed, though the values keep changing.`);
    out.push('  Expect calls with new values here to be denied. Unconstraining them would grant everything; this version has no wider structure for them.');
    for (const b of d.brittle) out.push(`  ${sanitize(b)}`);
    out.push('');
  }
  out.push(`allow  ${allowed.length} of ${d.tools.length} tools`);
  for (const t of allowed) {
    out.push(`  ${sanitize(t.tool)}  (${plural(t.evidence.calls, 'successful call')}, ${plural(t.evidence.sessionDays, 'session-day')})`);
    for (const s of t.slots) {
      const u = s.unconstrained;
      const prefixes = (s.prefixes ?? []).map((p) => `under ${sanitize(p.prefix)} (trace-only: ${`${p.children.length} distinct ${p.children.length === 1 ? 'child' : 'children'}`} across ${plural(p.sessionDays, 'session-day')}, missing mass ${(p.missingMass ?? 0).toFixed(2)})`);
      const literal = s.values?.length ? [`${s.over === 'scheme-and-host' ? 'scheme and host one of' : 'one of'} ${s.values.length}: ${s.values.map((v) => sanitize(JSON.stringify(v))).join(', ')}`] : [];
      const c = s.confidence;
      const conf = !c ? '' : c.rank === 'unrated' ? '  [novelty unrated: one session-day]' : `  [novelty ${c.rank === 'all-new' ? 'all new' : c.rank}${c.brittle ? '; KNOWN BRITTLE' : ''}; evidence ${c.tier}]`;
      const what =
        s.constraint === 'range'
          ? `${s.range!.integer ? 'an integer' : 'a number'} from ${s.range!.minimum} to ${s.range!.maximum} (observed range: ${s.range!.distinct} distinct values across ${plural(s.range!.sessionDays, 'session-day')}, novelty ${s.range!.novelty.toFixed(2)})` + conf
          : s.constraint === 'literal'
          ? [...prefixes, ...literal].join('; or ') + conf
          : u!.class === 'intrinsic'
            ? `any value: unconstrained, intrinsic (${u!.reason})`
            : `any value: unconstrained, CAPTURE-LIMITED (${u!.reason})`;
      out.push(`    ${sanitize(s.slot.slice(t.tool.length + 1))}  ${what}`);
      // M4 phase 4: the slot's chain beside the pick, so the approver can move along it by hand.
      const a = s.alternatives;
      if (a) {
        const side = (c: typeof a.tighter, none: string | undefined) =>
          c ? `${sanitize(c.summary)} (${c.gated ? (c.gate === 'always available' ? 'always available' : 'passes the gates') : `not earned: ${sanitize(c.gate)}`})${c.admits.length ? `; admits beyond: ${c.admits.map(sanitize).join(', ')}` : ''}` : `none (${none})`;
        out.push(`      tighter: ${side(a.tighter, a.tighterNone)}`);
        out.push(`      looser: ${side(a.looser, a.looserNone)}`);
      }
    }
  }
  out.push('', `deny   ${denied.length} tools, and any tool not listed`);
  for (const t of denied) out.push(`  ${sanitize(t.tool)}${t.evidence.notGranting ? `  (${plural(t.evidence.notGranting, 'call')}, none successful: a failed call grants nothing)` : ''}`);
  if (d.ungranted.length) {
    out.push('', 'not granted: tools never offered that answered anyway');
    for (const u of d.ungranted) out.push(`  ${sanitize(u.tool)}  (${plural(u.calls, 'call')})`);
  }
  const intrinsic = Object.entries(d.intrinsic);
  if (intrinsic.length) out.push('', `intrinsic: ${intrinsic.map(([r, n]) => `${plural(n!, 'slot')} ${r}`).join(', ')}; no policy could constrain these.`);
  return out.join('\n') + '\n';
}

export function runPolicy(a: PolicyArgs): number {
  const loaded = loadSessions(sessionDir());
  const ids = [...new Set(loaded.sessions.map((s) => s.binding.id))].sort();
  const known = () => (ids.length ? '. Known bindings:\n' + ids.map((i) => `  ${sanitize(i)}`).join('\n') : '. No sessions are recorded.');
  let id = a.binding;
  if (id === undefined) {
    if (ids.length !== 1) {
      process.stderr.write(`overgrant: policy needs --binding when there is not exactly one binding${known()}\n`);
      return 1;
    }
    id = ids[0]!;
  } else if (!ids.includes(id)) {
    process.stderr.write(`overgrant: no binding "${sanitize(id)}"${known()}\n`);
    return 1;
  }
  const sessions = loaded.sessions.filter((s) => s.binding.id === id);
  const b = sessions[sessions.length - 1]!.binding;
  const d = derive(
    sessions.map((s) => ({ name: s.file, events: s.events })),
    { binding: { id: b.id, profile: b.profile, serverId: b.serverId }, phase: a.phase },
  );
  process.stdout.write(a.json ? JSON.stringify(d.policy, null, 2) + '\n' : renderDerivation(id, d));
  return 0;
}

import { sessionDir } from '../record/session.js';
import { loadSessions, type LoadedSession } from '../report/load.js';
import { PREFIX_MIN_SESSION_DAYS } from '../policy/derive.js';
import { sanitize } from '../text.js';
import { UsageError } from './record.js';

/**
 * overgrant status: how far dogfooding has got, without reading JSONL.
 * Per binding: sessions, session-days, the first and last trace, and the
 * session-days that carry at least one call, against the two-session-day
 * gate the policy generator applies to generalisation.
 *
 * A probe session (a client connecting without calling anything; Claude
 * Code makes one at every launch) is counted as a session and kept apart:
 * it says the grant was held, and gives no evidence about arguments.
 */
export interface StatusBinding {
  id: string;
  sessions: number;
  sessionsWithCalls: number;
  sessionDays: number;
  sessionDaysWithCalls: number;
  calls: number;
  firstTrace: string;
  lastTrace: string;
  gate: { sessionDaysNeeded: number; sessionDaysWithCalls: number; met: boolean };
}

export interface Status {
  sessionDir: string;
  totals: { bindings: number; sessions: number; sessionsWithCalls: number; sessionDays: number; firstTrace: string | null; lastTrace: string | null };
  bindings: StatusBinding[];
}

export function parseStatusArgs(argv: string[]): { json: boolean } {
  const out = { json: false };
  for (const f of argv) {
    if (f === '--json') out.json = true;
    else throw new UsageError(`status: unknown option ${f}`);
  }
  return out;
}

const callDays = (s: LoadedSession) => new Set(s.events.filter((e) => e.type === 'tool_call').map((e) => e.ts.slice(0, 10)));

export function buildStatus(dir: string): Status {
  const { sessions } = loadSessions(dir);
  const by = new Map<string, LoadedSession[]>();
  for (const s of sessions) by.set(s.binding.id, [...(by.get(s.binding.id) ?? []), s]);
  const bindings: StatusBinding[] = [...by.entries()]
    .map(([id, ss]) => {
      const withCalls = ss.filter((s) => callDays(s).size > 0);
      const daysWithCalls = withCalls.reduce((m, s) => m + callDays(s).size, 0);
      return {
        id,
        sessions: ss.length,
        sessionsWithCalls: withCalls.length,
        sessionDays: ss.reduce((m, s) => m + s.days.size, 0),
        sessionDaysWithCalls: daysWithCalls,
        calls: ss.reduce((m, s) => m + s.events.filter((e) => e.type === 'tool_call').length, 0),
        firstTrace: ss.map((s) => s.firstTs).sort()[0]!,
        lastTrace: ss.map((s) => s.lastTs).sort().at(-1)!,
        gate: { sessionDaysNeeded: PREFIX_MIN_SESSION_DAYS, sessionDaysWithCalls: daysWithCalls, met: daysWithCalls >= PREFIX_MIN_SESSION_DAYS },
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const first = sessions.map((s) => s.firstTs).sort();
  const last = sessions.map((s) => s.lastTs).sort();
  return {
    sessionDir: dir,
    totals: {
      bindings: bindings.length,
      sessions: sessions.length,
      sessionsWithCalls: bindings.reduce((m, b) => m + b.sessionsWithCalls, 0),
      sessionDays: bindings.reduce((m, b) => m + b.sessionDays, 0),
      firstTrace: first[0] ?? null,
      lastTrace: last.at(-1) ?? null,
    },
    bindings,
  };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function renderStatus(s: Status): string {
  if (s.totals.sessions === 0) return `overgrant status  ${s.sessionDir}\n  no sessions recorded yet\n`;
  const out = [
    `overgrant status  ${s.sessionDir}`,
    `  ${plural(s.totals.bindings, 'binding')}, ${plural(s.totals.sessions, 'session')} (${s.totals.sessionsWithCalls} with calls), ${plural(s.totals.sessionDays, 'session-day')}`,
    `  first trace ${s.totals.firstTrace}, last ${s.totals.lastTrace}`,
    '',
  ];
  for (const b of s.bindings) {
    const probes = b.sessions - b.sessionsWithCalls;
    out.push(`  ${sanitize(b.id)}`);
    out.push(`    ${plural(b.sessions, 'session')}: ${b.sessionsWithCalls} with calls, ${plural(probes, 'probe session')}; ${plural(b.calls, 'call')}`);
    out.push(`    ${plural(b.sessionDays, 'session-day')}; first ${b.firstTrace.slice(0, 10)}, last ${b.lastTrace.slice(0, 10)}`);
    out.push(`    gate: ${b.gate.sessionDaysWithCalls} of ${b.gate.sessionDaysNeeded} session-days with calls ${b.gate.met ? '(met: generalisation can be considered)' : '(not yet: literal sets only)'}`);
  }
  out.push('', 'note: the gate shown is the minimum for any slot. Each slot needs its own session-days of observations, so a met gate here is necessary, not sufficient.', '');
  return out.join('\n');
}

export function runStatus(a: { json: boolean }): number {
  const s = buildStatus(sessionDir());
  process.stdout.write(a.json ? JSON.stringify(s, null, 2) + '\n' : renderStatus(s));
  return 0;
}

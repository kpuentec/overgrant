import { PREFIX_MIN_SESSION_DAYS } from '../policy/derive.js';
import type { LoadedSession } from './parse.js';

/**
 * overgrant status: how far dogfooding has got, without reading JSONL.
 * Per binding: sessions, session-days, the first and last trace, and the
 * session-days that carry at least one call, against the two-session-day
 * gate the policy generator applies to generalisation.
 *
 * A session with no calls is counted as a session and kept apart: it says
 * the grant was held, and gives no evidence about arguments. It may be a
 * client's probe (connect, list, leave) or a live connection that has not
 * been used yet; the trace cannot tell them apart, so neither is claimed.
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

const callDays = (s: LoadedSession) => new Set(s.events.filter((e) => e.type === 'tool_call').map((e) => e.ts.slice(0, 10)));

/** Pure: the CLI's `overgrant status` and the trace viewer both call this. */
export function statusOf(sessions: LoadedSession[], dir: string): Status {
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


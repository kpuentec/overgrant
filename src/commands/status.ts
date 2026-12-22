import { sessionDir } from '../record/session.js';
import { loadSessions } from '../report/load.js';
import { statusOf, type Status } from '../report/status.js';
import { sanitize } from '../text.js';
import { UsageError } from './record.js';

export type { Status, StatusBinding } from '../report/status.js';

export function parseStatusArgs(argv: string[]): { json: boolean } {
  const out = { json: false };
  for (const f of argv) {
    if (f === '--json') out.json = true;
    else throw new UsageError(`status: unknown option ${f}`);
  }
  return out;
}

export function buildStatus(dir: string): Status {
  return statusOf(loadSessions(dir).sessions, dir);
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

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionEnd, SessionEvent, SessionStart } from '../record/events.js';
import { resolveBinding, type Binding } from '../record/identity.js';

export interface LoadedSession {
  file: string;
  start: SessionStart;
  end?: SessionEnd;
  events: SessionEvent[];
  binding: Binding;
  firstTs: string;
  lastTs: string;
  /** UTC calendar dates on which this session produced events. */
  days: Set<string>;
}

export interface LoadResult {
  sessions: LoadedSession[];
  files: number;
  unreadableLines: number;
  skippedFiles: number;
}

export function loadSessions(dir: string): LoadResult {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort();
  } catch {
    return { sessions: [], files: 0, unreadableLines: 0, skippedFiles: 0 };
  }
  const sessions: LoadedSession[] = [];
  let unreadableLines = 0;
  let skippedFiles = 0;
  for (const name of names) {
    const file = join(dir, name);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      skippedFiles++;
      continue;
    }
    const events: SessionEvent[] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const ev = JSON.parse(line) as SessionEvent;
        if (ev && typeof ev === 'object' && typeof ev.type === 'string' && typeof ev.ts === 'string') events.push(ev);
        else unreadableLines++;
      } catch {
        unreadableLines++;
      }
    }
    const start = events.find((e): e is SessionStart => e.type === 'session_start');
    if (!start) {
      skippedFiles++;
      continue;
    }
    const end = events.find((e): e is SessionEnd => e.type === 'session_end');
    sessions.push({
      file,
      start,
      ...(end ? { end } : {}),
      events,
      binding: end?.binding ?? deriveBinding(start, events),
      firstTs: events[0]!.ts,
      lastTs: events[events.length - 1]!.ts,
      days: new Set(events.map((e) => e.ts.slice(0, 10))),
    });
  }
  sessions.sort((a, b) => (a.firstTs < b.firstTs ? -1 : a.firstTs > b.firstTs ? 1 : 0));
  return { sessions, files: names.length, unreadableLines, skippedFiles };
}

/** A session that crashed before session_end: re-derive the binding from what it recorded. */
function deriveBinding(start: SessionStart, events: SessionEvent[]): Binding {
  let clientInfoName: string | undefined;
  for (const e of events) {
    if (e.type === 'initialize' && e.clientInfo?.name) {
      clientInfoName = e.clientInfo.name;
      break;
    }
  }
  const b = resolveBinding({
    profileFlag: start.binding.profileFlag ?? undefined,
    serverIdFlag: start.binding.serverIdFlag ?? undefined,
    clientInfoName,
    launch: start.launch,
  });
  // Keep the recorded server id: it was computed by the version that recorded it.
  return { ...b, serverId: start.binding.serverId, id: `${b.profile}:${start.binding.serverId}` };
}

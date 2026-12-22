import type { SessionEnd, SessionEvent, SessionStart } from '../record/events.js';
import { resolveProfile, type Binding } from '../record/binding.js';

/**
 * Parsing a session log, with no file system: the CLI's loader reads the
 * files and calls this, and so does the trace viewer with files a user
 * dropped. Both therefore count unreadable lines and skip a file without a
 * session_start in the same way.
 */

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

export interface ParsedFile {
  session: LoadedSession | null;
  unreadableLines: number;
  /** A file that ends without a newline after its last line was cut off mid-write; that line is unreadable or complete by luck. */
  truncated: boolean;
}

export function parseSessionText(file: string, text: string): ParsedFile {
  const events: SessionEvent[] = [];
  let unreadableLines = 0;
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
  const truncated = text.length > 0 && !text.endsWith('\n');
  const start = events.find((e): e is SessionStart => e.type === 'session_start');
  if (!start) return { session: null, unreadableLines, truncated };
  const end = events.find((e): e is SessionEnd => e.type === 'session_end');
  return {
    session: {
      file,
      start,
      ...(end ? { end } : {}),
      events,
      binding: end?.binding ?? deriveBinding(start, events),
      firstTs: events[0]!.ts,
      lastTs: events[events.length - 1]!.ts,
      days: new Set(events.map((e) => e.ts.slice(0, 10))),
    },
    unreadableLines,
    truncated,
  };
}

/** Combine parsed files into the loader's result: unreadable files are counted as skipped, sessions sorted by first event. */
export function collectSessions(parsed: ParsedFile[], unreadableFiles = 0): LoadResult {
  const sessions: LoadedSession[] = [];
  let unreadableLines = 0;
  let skippedFiles = unreadableFiles;
  for (const p of parsed) {
    unreadableLines += p.unreadableLines;
    if (p.session) sessions.push(p.session);
    else skippedFiles++;
  }
  sessions.sort((a, b) => (a.firstTs < b.firstTs ? -1 : a.firstTs > b.firstTs ? 1 : 0));
  return { sessions, files: parsed.length + unreadableFiles, unreadableLines, skippedFiles };
}

/**
 * A session that crashed before session_end: re-derive the binding from what
 * it recorded. The recorded server id is kept: it was computed by the
 * version that recorded it.
 */
function deriveBinding(start: SessionStart, events: SessionEvent[]): Binding {
  let clientInfoName: string | undefined;
  for (const e of events) {
    if (e.type === 'initialize' && e.clientInfo?.name) {
      clientInfoName = e.clientInfo.name;
      break;
    }
  }
  const { profile, profileSource } = resolveProfile(start.binding.profileFlag ?? undefined, clientInfoName);
  const serverId = start.binding.serverId;
  return { id: `${profile}:${serverId}`, profile, profileSource, serverId, serverIdSource: start.binding.serverIdFlag ? 'flag' : 'launch-hash' };
}

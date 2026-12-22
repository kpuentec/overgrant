import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectSessions, parseSessionText, type ParsedFile, type LoadResult } from './parse.js';

export type { LoadedSession, LoadResult } from './parse.js';

/** Read every session log in a directory. Parsing is parse.ts, shared with the trace viewer. */
export function loadSessions(dir: string): LoadResult {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort();
  } catch {
    return { sessions: [], files: 0, unreadableLines: 0, skippedFiles: 0 };
  }
  const parsed: ParsedFile[] = [];
  let unreadable = 0;
  for (const name of names) {
    const file = join(dir, name);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      unreadable++;
      continue;
    }
    parsed.push(parseSessionText(file, text));
  }
  return collectSessions(parsed, unreadable);
}

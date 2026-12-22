import { buildReport, type BindingReport, type Warning } from '../report/build.js';
import { collectSessions, parseSessionText } from '../report/parse.js';
import { statusOf, type StatusBinding } from '../report/status.js';
import { derive, type Derivation } from '../policy/derive.js';

/**
 * The trace viewer's model: the CLI's own computation over files a user
 * dropped (or the embedded sample), with nothing reimplemented. Parsing is
 * report/parse.ts, the report is buildReport, sessions and session-days
 * are statusOf, the policy is derive at the default phase, exactly as
 * `overgrant report`, `status` and `policy` compute them.
 *
 * It runs in a browser. Nothing it imports may touch Node built-ins; the
 * viewer's linker refuses to build a page if one does.
 */

export interface InputFile {
  name: string;
  text: string;
}

export interface FileNote {
  file: string;
  empty: boolean;
  /** No newline after the last line: the file was cut off mid-write or mid-copy. */
  truncated: boolean;
  unreadableLines: number;
  /** No session_start: nothing in the file can be attributed to a binding. */
  skipped: boolean;
}

export interface BindingView {
  report: BindingReport;
  status: StatusBinding;
  derivation: Derivation | null;
  derivationError?: string;
}

export interface ViewModel {
  files: number;
  sessions: number;
  /** Only files with something to say. */
  fileNotes: FileNote[];
  warnings: Warning[];
  notes: string[];
  bindings: BindingView[];
  /** The report could not be built at all. */
  error?: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function analyse(files: InputFile[]): ViewModel {
  const parsed = files.map((f) => ({ f, p: parseSessionText(f.name, f.text) }));
  const fileNotes: FileNote[] = parsed
    .map(({ f, p }) => ({ file: f.name, empty: f.text.trim() === '', truncated: p.truncated, unreadableLines: p.unreadableLines, skipped: p.session === null }))
    .filter((n) => n.empty || n.truncated || n.unreadableLines > 0 || n.skipped);
  const loaded = collectSessions(parsed.map((x) => x.p));
  const base: ViewModel = { files: files.length, sessions: loaded.sessions.length, fileNotes, warnings: [], notes: [], bindings: [] };
  let report;
  try {
    report = buildReport(loaded, '');
  } catch (e) {
    return { ...base, error: `the report could not be built from these files: ${message(e)}` };
  }
  const status = new Map(statusOf(loaded.sessions, '').bindings.map((b) => [b.id, b]));
  const bindings = report.bindings.map((r): BindingView => {
    // As `overgrant policy` does: the binding as the latest session recorded it, phase tuned.
    const ss = loaded.sessions.filter((s) => s.binding.id === r.id);
    const last = ss[ss.length - 1]!.binding;
    try {
      const derivation = derive(ss.map((s) => ({ name: s.file, events: s.events })), { binding: { id: last.id, profile: last.profile, serverId: last.serverId }, phase: 'tuned' });
      return { report: r, status: status.get(r.id)!, derivation };
    } catch (e) {
      return { report: r, status: status.get(r.id)!, derivation: null, derivationError: message(e) };
    }
  });
  return { ...base, warnings: report.warnings, notes: report.notes, bindings };
}

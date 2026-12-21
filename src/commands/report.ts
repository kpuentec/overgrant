import { sessionDir } from '../record/session.js';
import { sanitize } from '../text.js';
import { buildReport } from '../report/build.js';
import { loadSessions } from '../report/load.js';
import { renderReport } from '../report/render.js';
import { UsageError } from './record.js';

export interface ReportArgs {
  binding?: string;
  json: boolean;
}

export function parseReportArgs(argv: string[]): ReportArgs {
  const out: ReportArgs = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === '--json') out.json = true;
    else if (f === '--binding') {
      const v = argv[++i];
      if (!v) throw new UsageError('report: --binding needs a value');
      out.binding = v;
    } else throw new UsageError(`report: unknown option ${f}`);
  }
  return out;
}

export function runReport(a: ReportArgs): number {
  const dir = sessionDir();
  const loaded = loadSessions(dir);
  const report = buildReport(loaded, dir, a.binding === undefined ? {} : { binding: a.binding });
  if (a.binding !== undefined && report.bindings.length === 0) {
    const all = buildReport(loaded, dir).bindings.map((b) => `  ${sanitize(b.id)}`);
    process.stderr.write(`overgrant: no binding "${sanitize(a.binding)}"${all.length ? '. Known bindings:\n' + all.join('\n') : ''}\n`);
    return 1;
  }
  if (a.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
    process.stdout.write(renderReport(report, { color, width: process.stdout.columns || 100 }));
  }
  return 0;
}

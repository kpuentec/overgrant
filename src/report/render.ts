import { sanitize } from '../text.js';
import { REVIEW_NOTE, UNGRANTED_NOTE, type BindingReport, type DeclaredHint, type ExercisedTool, type Report, type UngrantedCall, type UnexercisedTool } from './build.js';

/**
 * Human-readable rendering. Every string that came from a server, a client
 * or a session file goes through `s()` (sanitize) before it is printed: a
 * tool named "\x1b]52;c;..." must not reach the terminal as an escape.
 */

export interface RenderOptions {
  color: boolean;
  width?: number;
}

const s = (x: unknown): string => sanitize(String(x));

function styles(color: boolean) {
  const wrap = (code: string) => (t: string) => (color ? `\u001b[${code}m${t}\u001b[0m` : t);
  return { bold: wrap('1'), dim: wrap('2'), red: wrap('31'), yellow: wrap('33'), green: wrap('32'), cyan: wrap('36') };
}

function truncate(t: string, n: number): string {
  const chars = [...t];
  return chars.length <= n ? t : chars.slice(0, Math.max(0, n - 1)).join('') + '\u2026';
}

function pad(t: string, n: number): string {
  const len = [...t].length;
  return len >= n ? t : t + ' '.repeat(n - len);
}

function hint(name: string, h: DeclaredHint): string {
  return `${name}=${s(JSON.stringify(h.value))}${h.defaulted ? ' (default)' : ''}`;
}

function outcomes(o: ExercisedTool['outcomes']): string {
  return (Object.entries(o) as [string, number][])
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
}

function day(ts: string): string {
  return ts.slice(0, 10);
}

function renderBinding(b: BindingReport, st: ReturnType<typeof styles>, width: number): string[] {
  const out: string[] = [];
  out.push(st.bold(`binding ${s(b.id)}`));
  const launch = `${s(b.launch.name)}${b.launch.version ? '@' + s(b.launch.version) : ''} (${b.launch.kind})`;
  out.push(`  server      ${launch}  [server id: ${b.serverIdSource === 'flag' ? 'label' : 'launch-spec hash'}]`);
  if (b.serverInfo) out.push(`  serverInfo  ${s(b.serverInfo.name ?? '?')} ${s(b.serverInfo.version ?? '')}  ${st.dim('(self-reported, not used for identity)')}`);
  out.push(`  profile     ${s(b.profile)}  ${st.dim(`(from ${b.profileSource})`)}`);
  out.push(
    `  observed    ${b.sessions} session${b.sessions === 1 ? '' : 's'}, ${b.sessionDays} session-day${b.sessionDays === 1 ? '' : 's'}, ` +
      `first ${day(b.firstSeen)}, last ${day(b.lastSeen)}`,
  );
  out.push(
    b.granted === null
      ? `  granted     unknown (no complete tools/list was observed); exercised ${b.exercisedCount}`
      : `  granted     ${b.granted} tools; exercised ${b.exercisedCount} (at least one successful call)`,
  );
  if (b.ungranted.length) {
    const n = b.ungranted.reduce((m, u) => m + u.calls, 0);
    out.push(`  ${st.red(`ungranted   ${n} call${n === 1 ? '' : 's'} to ${b.ungranted.length} tool${b.ungranted.length === 1 ? '' : 's'} not on offer (high)`)}`);
  }
  out.push('');

  // Calls to tools not on offer come first: they outrank every other finding.
  if (b.ungranted.length) {
    out.push(st.bold(st.red(`  CALLS TO TOOLS NOT OFFERED (${b.ungranted.length})`)) + st.dim('  severity high, above any failed call to a granted tool'));
    const nameW = Math.min(36, Math.max(8, ...b.ungranted.map((u) => [...s(u.tool)].length)));
    for (const u of b.ungranted) out.push(...renderUngranted(u, nameW, st));
    for (const line of wrap(UNGRANTED_NOTE, Math.max(40, width - 4))) out.push(`    ${st.dim(line)}`);
    out.push('');
  }

  if (b.reviewQueue.length) {
    out.push(st.bold(st.yellow(`  REVIEW QUEUE (${b.reviewQueue.length})`)) + st.dim('  calls the policy refused, with the smallest change that would admit each'));
    for (const q of b.reviewQueue) {
      out.push(`    ${q.mode === 'refused' ? st.red('refused') : st.yellow('would refuse')}  ${s(q.tool)}  ${q.calls} call${q.calls === 1 ? '' : 's'}  ${st.dim(`rule ${s(q.rule)}`)}`);
      if (q.values.length) out.push(`      ${s(q.slot ?? 'value')}: ${q.values.map(s).join(', ')}`);
      out.push(`      to admit: ${s(q.admitWith)}`);
    }
    for (const line of wrap(REVIEW_NOTE, Math.max(40, width - 4))) out.push(`    ${st.dim(line)}`);
    out.push('');
  }
  // Unexercised: the primary output.
  out.push(st.bold(`  UNEXERCISED (${b.unexercised.length})`) + st.dim('  ranked by a judgement from tool name and schema'));
  if (b.unexercised.length === 0) out.push('    none');
  const nameW = Math.min(36, Math.max(8, ...b.unexercised.map((u) => [...s(u.tool)].length)));
  for (const u of b.unexercised) out.push(...renderUnexercised(u, nameW, st, width));
  out.push('');

  out.push(st.bold(`  EXERCISED (${b.exercised.length})`) + st.dim('  argument evidence from successful calls only'));
  if (b.exercised.length === 0) out.push('    none');
  for (const e of b.exercised) {
    out.push(`    ${st.green(s(e.tool))}  ${e.calls} call${e.calls === 1 ? '' : 's'}: ${outcomes(e.outcomes)}${e.inLatestSurface ? '' : st.yellow('  [not in latest tools/list]')}`);
    if (e.argumentKeys.length) out.push(`      keys seen: ${e.argumentKeys.map(s).join(', ')}`);
    for (const slot of e.slots) {
      const red = slot.redacted ? `, ${slot.redacted} redacted` : '';
      out.push(`      ${pad(s(slot.slot), 24)} ${slot.observations} obs, ${slot.distinct} distinct  ${st.dim(slot.shapes.map(s).join('/') + red)}`);
    }
    if (e.optionalNeverPassed.length) out.push(`      ${st.yellow('optional keys never passed:')} ${e.optionalNeverPassed.map(s).join(', ')}`);
  }
  out.push('');

  if (b.surfaceChanges.length) {
    out.push(st.bold(`  SURFACE CHANGES (${b.surfaceChanges.length})`));
    for (const c of b.surfaceChanges) {
      const label = c.grade === 'rug-pull-signal' ? st.red('rug-pull signal (high)') : st.cyan('update');
      const where = c.scope === 'within-session' ? 'within one session' : 'between sessions';
      const ver = c.serverVersion.from !== undefined || c.serverVersion.to !== undefined ? `, server version ${s(c.serverVersion.from ?? '?')} -> ${s(c.serverVersion.to ?? '?')}` : '';
      out.push(`    ${label}  ${where}, ${c.ts}${ver}${c.launchChanged ? ', launch spec changed' : ''}${c.listChangedSeen ? ', list_changed seen' : ''}`);
      if (c.added.length) out.push(`      added:   ${c.added.map(s).join(', ')}`);
      if (c.removed.length) out.push(`      removed: ${c.removed.map(s).join(', ')}`);
      for (const ch of c.changed) out.push(`      changed: ${s(ch.name)} (${ch.fields.map(s).join(', ')})`);
    }
    out.push('');
  }

  if (b.serverRequests.length) {
    out.push(st.bold('  SERVER -> CLIENT REQUESTS'));
    for (const r of b.serverRequests) out.push(`    ${s(r.kind)}  via ${r.via}  x${r.count}`);
    out.push('');
  }
  const extra: string[] = [];
  if (b.malformedFrames) extra.push(`${b.malformedFrames} malformed frame${b.malformedFrames === 1 ? '' : 's'}`);
  if (b.unresolvedCalls) extra.push(`${b.unresolvedCalls} call${b.unresolvedCalls === 1 ? '' : 's'} with no recorded result`);
  if (extra.length) out.push(`  ${st.dim(extra.join('; '))}`, '');
  return out;
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const w of text.split(' ')) {
    if (line && line.length + 1 + w.length > width) {
      lines.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines;
}

/** Why an ungranted call is labelled as it is: near miss, unrelated or vanished. Shared with the trace viewer. */
export function ungrantedWhy(u: UngrantedCall): string {
  if (u.kind === 'vanished') return 'offered in an earlier tools/list, absent from the latest: the tool vanished between list and call';
  if (u.kind === 'near-miss') {
    const nm = u.nearMiss!;
    const how = nm.via === 'prefixed' ? 'a granted name with a prefix' : nm.distance === 0 ? 'differs only in case or separators' : `${nm.distance} edit${nm.distance === 1 ? '' : 's'} away`;
    return `near miss for granted ${s(nm.tool)} (${how}): suggests hallucination`;
  }
  return 'unrelated to every granted name: suggests probing';
}

function renderUngranted(u: UngrantedCall, nameW: number, st: ReturnType<typeof styles>): string[] {
  const name = pad(truncate(s(u.tool), nameW), nameW);
  const indent = ' '.repeat(4 + 8 + nameW + 2);
  const why = ungrantedWhy(u);
  const lines = [`    ${st.red(pad('high', 7))} ${name}  ${u.calls} call${u.calls === 1 ? '' : 's'}: ${outcomes(u.outcomes)}`];
  if (s(u.tool) !== u.tool) lines.push(`${indent}${st.red('tool name contained control characters or escape sequences (removed for display)')}`);
  lines.push(`${indent}${st.yellow(why)}`);
  if (u.outcomes.succeeded > 0) lines.push(`${indent}${st.red('the server answered a call to a tool it never listed')}`);
  return lines;
}

function renderUnexercised(u: UnexercisedTool, nameW: number, st: ReturnType<typeof styles>, width: number): string[] {
  const lvl = u.judgement.level;
  const tag = lvl === 'high' ? st.red(pad('high', 7)) : lvl === 'medium' ? st.yellow(pad('medium', 7)) : pad(lvl, 7);
  const name = pad(truncate(s(u.tool), nameW), nameW);
  const lines = [`    ${tag} ${name}  ${st.dim(u.judgement.reasons.map(s).join(', '))}`];
  if (s(u.tool) !== u.tool) lines.push(`${' '.repeat(4 + 8 + nameW + 2)}${st.red('tool name contained control characters or escape sequences (removed for display)')}`);
  const d = u.declared;
  const indent = ' '.repeat(4 + 8 + nameW + 2);
  lines.push(`${indent}${st.dim('server claims: ' + [hint('readOnlyHint', d.readOnlyHint), hint('destructiveHint', d.destructiveHint)].join(' '))}`);
  if (u.annotationMismatch) lines.push(`${indent}${st.red('annotation mismatch: ' + s(u.annotationMismatch))}`);
  if (u.attempted) lines.push(`${indent}${st.yellow(`attempted ${u.attempted.calls}x, never succeeded: ${outcomes(u.attempted.outcomes)}`)}`);
  if (u.description) lines.push(`${indent}${st.dim(truncate(s(u.description), Math.max(20, width - indent.length)))}`);
  return lines;
}

export function renderReport(r: Report, opts: RenderOptions): string {
  const st = styles(opts.color);
  const width = opts.width ?? 100;
  const out: string[] = [];
  out.push(st.bold('overgrant report') + `  ${r.sessionFiles} session file${r.sessionFiles === 1 ? '' : 's'} in ${s(r.sessionDir)}`);
  if (r.unreadableLines || r.skippedFiles) out.push(st.yellow(`  skipped ${r.skippedFiles} file(s) and ${r.unreadableLines} unreadable line(s)`));
  out.push('');
  if (r.bindings.length === 0) {
    out.push('No sessions recorded yet. Wrap a server with `overgrant wedge`, use it, then run this again.');
    return out.join('\n') + '\n';
  }
  for (const w of r.warnings) out.push(st.yellow(`warning: ${s(w.message)}`), ...w.bindings.map((id) => `  ${s(id)}`), '');
  for (const b of r.bindings) out.push(...renderBinding(b, st, width));
  for (const n of r.notes) out.push(st.dim(`note: ${n}`));
  out.push(st.dim('note: this report describes what was observed while recording. Recording protects nothing; the agent held every grant.'));
  return out.join('\n') + '\n';
}

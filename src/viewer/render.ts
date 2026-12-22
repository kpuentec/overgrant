import { sanitize } from '../text.js';
import { REVIEW_NOTE, UNGRANTED_NOTE, type BindingReport, type DeclaredHint, type ExercisedTool, type SurfaceChangeReport, type UngrantedCall, type UnexercisedTool } from '../report/build.js';
import { ungrantedWhy } from '../report/render.js';
import { CAUSE_TEXT, phaseText, slotText } from '../policy/describe.js';
import type { Derivation } from '../policy/derive.js';
import type { BindingView, FileNote, ViewModel } from './model.js';

/**
 * The trace viewer's HTML, as a string, from the model. Pure, so it is
 * tested in Node. Everything that came from a trace (and so from a
 * server or a client) passes through `t()`: the CLI's sanitize, which
 * strips control characters and bidirectional overrides, then HTML
 * escaping. The page's CSP is the second line: no script but the page's
 * own runs, and nothing loads.
 *
 * Wording that has a CLI counterpart (near-miss labels, policy slots,
 * notes) is imported from the CLI's modules, not rewritten.
 */

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Trace-supplied text: sanitize, then escape. */
const t = (x: unknown): string => esc(sanitize(String(x)));

const plural = (n: number, w: string, ws = `${w}s`) => `${n} ${n === 1 ? w : ws}`;

function outcomes(o: ExercisedTool['outcomes']): string {
  return (Object.entries(o) as [string, number][])
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`)
    .join(', ');
}

const day = (ts: string) => t(ts.slice(0, 10));
const time = (ts: string) => t(ts.replace('T', ' ').replace(/\.\d+Z$/, 'Z'));

function fileNotes(notes: FileNote[]): string {
  if (!notes.length) return '';
  const items = notes.map((n) => {
    const said: string[] = [];
    if (n.empty) said.push('empty');
    if (n.truncated) said.push('cut off: the last line has no newline, so the file ends mid-write');
    if (n.unreadableLines) said.push(`${plural(n.unreadableLines, 'unreadable line')}, skipped`);
    if (n.skipped && !n.empty) said.push('no session_start, so nothing in it can be attributed to a binding; file skipped');
    else if (n.skipped) said.push('skipped');
    return `<li><code>${t(n.file)}</code>: ${said.join('; ')}</li>`;
  });
  return `<div class="notice"><p>Some files were not read in full:</p><ul>${items.join('')}</ul></div>`;
}

function cells(granted: number, used: number): string {
  const n = Math.min(granted, 400);
  const per = Math.min(Math.max(n, 1), 30);
  const size = 16;
  const gap = 4;
  const rows = Math.ceil(n / per);
  const w = per * (size + gap) - gap;
  const h = rows * (size + gap) - gap;
  const rects: string[] = [];
  for (let i = 0; i < n; i++) {
    const x = (i % per) * (size + gap);
    const y = Math.floor(i / per) * (size + gap);
    rects.push(`<rect x="${x}" y="${y}" width="${size}" height="${size}" class="${i < used ? 'c-used' : 'c-unused'}"/>`);
  }
  return `<svg class="cells" role="img" aria-label="${used} of ${granted} granted tools used" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${rects.join('')}</svg>`;
}

function hero(b: BindingView): string {
  const r = b.report;
  const used = r.exercisedCount;
  const ungrantedCalls = r.ungranted.reduce((m, u) => m + u.calls, 0);
  const span = `across ${plural(r.sessions, 'session')} on ${plural(r.sessionDays, 'session-day')}`;
  const gapLine =
    r.granted === null
      ? `No complete tools/list was observed, so what was granted is unknown. ${plural(used, 'tool')} used, ${span}.`
      : `${plural(Math.max(0, r.granted - used), 'granted tool was', 'granted tools were')} never used, ${span}.`;
  return `<section class="hero">
<div class="counts">
<div class="count"><span class="num">${r.granted ?? '?'}</span><span class="lbl">granted</span></div>
<div class="count used"><span class="num">${used}</span><span class="lbl">used</span></div>
</div>
${r.granted === null ? '' : cells(r.granted, used)}
<p class="gap">${gapLine}</p>
${ungrantedCalls ? `<p class="alarm">${plural(ungrantedCalls, 'call')} to ${plural(r.ungranted.length, 'tool')} the server never offered. See below.</p>` : ''}
<p class="fine">Used: at least one successful call. Granted: the tools in the latest tools/list.</p>
</section>`;
}

function details(b: BindingView, n: number): string {
  const r = b.report;
  const s = b.status;
  const probes = s.sessions - s.sessionsWithCalls;
  const launch = `${t(r.launch.name)}${r.launch.version ? '@' + t(r.launch.version) : ''} (${t(r.launch.kind)})`;
  return `<section id="binding-${n}">
<h3>Binding</h3>
<dl>
<dt>binding</dt><dd><code>${t(r.id)}</code></dd>
<dt>server</dt><dd>${launch} <span class="muted">[server id from ${r.serverIdSource === 'flag' ? 'a label' : 'a hash of the launch spec'}]</span></dd>
${r.serverInfo ? `<dt>serverInfo</dt><dd>${t(r.serverInfo.name ?? '?')} ${t(r.serverInfo.version ?? '')} <span class="muted">(self-reported, not used for identity)</span></dd>` : ''}
<dt>profile</dt><dd>${t(r.profile)} <span class="muted">(from ${t(r.profileSource)})</span></dd>
<dt>sessions</dt><dd>${s.sessions}: ${s.sessionsWithCalls} with calls, ${plural(probes, 'probe session')} (connected, called nothing)</dd>
<dt>session-days</dt><dd>${s.sessionDays}; ${s.sessionDaysWithCalls} with calls</dd>
<dt>first trace</dt><dd>${time(s.firstTrace)}</dd>
<dt>last trace</dt><dd>${time(s.lastTrace)}</dd>
<dt>gate</dt><dd>${s.gate.sessionDaysWithCalls} of ${s.gate.sessionDaysNeeded} session-days with calls ${s.gate.met ? '(met: generalisation can be considered)' : '(not yet: literal sets only)'}</dd>
</dl>
</section>`;
}

const hint = (name: string, h: DeclaredHint) => `<span class="claim${h.defaulted ? ' defaulted' : ''}">${name}=${t(JSON.stringify(h.value))}${h.defaulted ? ' (default)' : ''}</span>`;

function review(b: BindingView, n: number): string {
  const q = b.report.reviewQueue;
  if (!q.length) return '';
  const rows = q.map((r) => `<tr><td><span class="grade grade-${r.mode === 'refused' ? 'rug-pull-signal' : 'update'}">${r.mode === 'refused' ? 'refused' : 'would refuse'}</span></td><td><code>${t(r.tool)}</code><div class="muted">rule ${t(r.rule)}</div></td><td>${r.values.length ? `<code>${t(r.slot ?? 'value')}</code>: ${r.values.map((v) => `<code>${t(v)}</code>`).join(', ')}` : ''}<div>to admit: ${t(r.admitWith)}</div></td><td>${plural(r.calls, 'call')}</td></tr>`);
  return `<section id="review-${n}">
<h3>Review queue (${q.length})</h3>
<table><thead><tr><th>enforcement</th><th>tool and rule</th><th>smallest change that would admit it</th><th>calls</th></tr></thead><tbody>${rows.join('')}</tbody></table>
<p class="muted">${t(REVIEW_NOTE)}</p>
</section>`;
}

function unexercisedRow(u: UnexercisedTool): string {
  const extra: string[] = [];
  if (u.annotationMismatch) extra.push(`<div class="bad">annotation mismatch: ${t(u.annotationMismatch)}</div>`);
  if (u.attempted) extra.push(`<div class="warn">attempted ${u.attempted.calls}x, never succeeded: ${outcomes(u.attempted.outcomes)}</div>`);
  return `<tr><td><span class="level level-${u.judgement.level}">${u.judgement.level}</span></td><td><code>${t(u.tool)}</code>${extra.join('')}</td><td class="muted">${u.judgement.reasons.map(t).join(', ')}</td><td>${hint('readOnlyHint', u.declared.readOnlyHint)} ${hint('destructiveHint', u.declared.destructiveHint)}</td></tr>`;
}

function unexercised(b: BindingView, n: number, note: string): string {
  const u = b.report.unexercised;
  return `<section id="unexercised-${n}">
<h3>Granted, never used (${u.length})</h3>
<p class="muted">Ranked by a judgement from each tool's name and input schema: a heuristic, labelled as one. ${t(note)}</p>
${u.length ? `<table><thead><tr><th>judgement</th><th>tool</th><th>why</th><th>server claims</th></tr></thead><tbody>${u.map(unexercisedRow).join('')}</tbody></table>` : '<p>None: every granted tool was used.</p>'}
</section>`;
}

function ungrantedRow(u: UngrantedCall): string {
  const label = u.kind === 'near-miss' ? 'near miss' : u.kind;
  return `<tr><td><span class="level level-high">high</span></td><td><code>${t(u.tool)}</code>${sanitize(u.tool) !== u.tool ? '<div class="bad">name contained control characters or escape sequences (removed for display)</div>' : ''}</td><td><span class="kind kind-${u.kind}">${label}</span> <span class="muted">${t(ungrantedWhy(u))}</span>${u.outcomes.succeeded ? '<div class="bad">the server answered a call to a tool it never listed</div>' : ''}</td><td>${plural(u.calls, 'call')}: ${outcomes(u.outcomes)}</td></tr>`;
}

function ungranted(b: BindingView, n: number): string {
  const u = b.report.ungranted;
  return `<section id="ungranted-${n}">
<h3>Calls to tools never granted (${u.length})</h3>
${u.length ? `<table><thead><tr><th>severity</th><th>tool</th><th>label</th><th>calls</th></tr></thead><tbody>${u.map(ungrantedRow).join('')}</tbody></table><p class="muted">${t(UNGRANTED_NOTE)}</p>` : '<p>None: every call was to a tool the server offered.</p>'}
</section>`;
}

function change(c: SurfaceChangeReport): string {
  const where = c.scope === 'within-session' ? 'within one session' : 'between sessions';
  const ver = c.serverVersion.from !== undefined || c.serverVersion.to !== undefined ? `; server version ${t(c.serverVersion.from ?? '?')} to ${t(c.serverVersion.to ?? '?')}` : '';
  const what = [
    c.added.length ? `added: ${c.added.map((x) => `<code>${t(x)}</code>`).join(', ')}` : '',
    c.removed.length ? `removed: ${c.removed.map((x) => `<code>${t(x)}</code>`).join(', ')}` : '',
    ...c.changed.map((ch) => `changed: <code>${t(ch.name)}</code> (${ch.fields.map(t).join(', ')})`),
  ].filter(Boolean);
  return `<tr><td><span class="grade grade-${c.grade}">${c.grade === 'rug-pull-signal' ? 'rug-pull signal' : 'update'}</span></td><td>${where}, ${time(c.ts)}${ver}${c.launchChanged ? '; launch spec changed' : ''}${c.listChangedSeen ? '; list_changed seen' : ''}</td><td>${what.join('<br>')}</td></tr>`;
}

function surface(b: BindingView, n: number): string {
  const c = b.report.surfaceChanges;
  return `<section id="surface-${n}">
<h3>Surface changes (${c.length})</h3>
${c.length ? `<p class="muted">Graded as docs/DESIGN.md B3 grades them. A change within one session, or one between sessions with the same server version and launch spec, is a rug-pull signal: a definition that changes after approval is how a poisoned one would arrive. A change between sessions that comes with a new server version or launch spec is an update.</p><table><thead><tr><th>grade</th><th>when</th><th>what</th></tr></thead><tbody>${c.map(change).join('')}</tbody></table>` : '<p>None: the tool list did not change.</p>'}
</section>`;
}

function exercisedTool(e: ExercisedTool): string {
  const slots = e.slots.length
    ? `<table class="slots"><thead><tr><th>argument slot</th><th>observations</th><th>distinct values</th><th>shapes</th></tr></thead><tbody>${e.slots
        .map((s) => `<tr><td><code>${t(s.slot)}</code></td><td>${s.observations}</td><td>${s.distinct}</td><td class="muted">${s.shapes.map(t).join(', ')}${s.redacted ? `; ${s.redacted} redacted` : ''}</td></tr>`)
        .join('')}</tbody></table>`
    : '<p class="muted">No arguments.</p>';
  return `<div class="tool">
<h4><code>${t(e.tool)}</code> <span class="muted">${plural(e.calls, 'call')}: ${outcomes(e.outcomes)}${e.inLatestSurface ? '' : '; not in the latest tools/list'}</span></h4>
${slots}
${e.optionalNeverPassed.length ? `<p class="warn">Optional keys never passed: ${e.optionalNeverPassed.map((k) => `<code>${t(k)}</code>`).join(', ')}</p>` : ''}
</div>`;
}

function exercised(b: BindingView, n: number): string {
  const e = b.report.exercised;
  return `<section id="exercised-${n}">
<h3>Used (${e.length})</h3>
<p class="muted">Argument evidence from successful calls only.</p>
${e.length ? e.map(exercisedTool).join('') : '<p>None.</p>'}
</section>`;
}

const RANK_LABEL: Record<string, string> = { settled: 'settled', mixed: 'mixed', 'all-new': 'all new', unrated: 'unrated' };

function policy(b: BindingView, n: number): string {
  if (!b.derivation) return `<section id="policy-${n}"><h3>Derived policy</h3><p class="bad">The policy could not be derived: ${t(b.derivationError ?? 'unknown error')}</p></section>`;
  const d: Derivation = b.derivation;
  const allowed = d.tools.filter((x) => x.decision === 'allow');
  const denied = d.tools.filter((x) => x.decision === 'deny');
  const rows = allowed.flatMap((tool) => {
    const head = `<tr class="tool-row"><td colspan="3"><code>${t(tool.tool)}</code> <span class="muted">${plural(tool.evidence.calls, 'successful call')}, ${plural(tool.evidence.sessionDays, 'session-day')}</span></td></tr>`;
    const slots = tool.slots.map((s) => {
      const x = slotText(tool, s);
      const c = s.confidence;
      const rank = c && s.constraint !== 'unconstrained' ? `<span class="rank rank-${c.rank}">${RANK_LABEL[c.rank]}</span>${c.brittle ? ' <span class="bad">known brittle</span>' : ''}<div class="muted">evidence ${t(c.tier)}</div>` : '<span class="muted">not constrained</span>';
      const alts = x.tighter !== undefined ? `<div class="alt"><span class="muted">tighter:</span> ${t(x.tighter)}</div><div class="alt"><span class="muted">looser:</span> ${t(x.looser)}</div>` : '';
      return `<tr><td><code>${t(x.name)}</code></td><td>${t(x.what)}${alts}</td><td>${rank}</td></tr>`;
    });
    return [head, ...slots];
  });
  const cl = d.captureLimited.length
    ? `<p class="warn">Capture-limited: ${plural(d.captureLimited.length, 'slot')} left unconstrained because the recorder did not keep the value: ${d.captureLimited.map((c) => `<code>${t(c.slot)}</code> (${c.causes.map((x) => t(CAUSE_TEXT[x] ?? x)).join('; ')})`).join(', ')}.</p>`
    : '';
  const br = d.brittle.length ? `<p class="warn">Known brittle: ${d.brittle.map((x) => `<code>${t(x)}</code>`).join(', ')}. Kept to what was observed, though the values keep changing; expect new values to be denied.</p>` : '';
  return `<section id="policy-${n}">
<h3>Derived policy: allow ${allowed.length} of ${d.tools.length} tools</h3>
<p class="muted">Derived from ${plural(d.sessions, 'session')} and ${plural(d.sessionDays, 'session-day')}, phase ${t(d.phase)}: ${t(phaseText(d))}. Each constrained slot carries a confidence rank (settled, mixed, all new, unrated), which orders slots by how often their values were new from one session-day to the next. It is a rank, not a chance of breakage. Beside each rule are the next tighter and looser rules on its chain. This page derives the policy; it enforces and writes nothing.</p>
${cl}${br}
${rows.length ? `<table class="policy"><thead><tr><th>slot</th><th>rule, and its alternatives</th><th>rank</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : '<p>No tool is allowed: no granted tool had a successful call.</p>'}
<p>Deny ${plural(denied.length, 'tool')}, and any tool not listed${denied.length ? `: ${denied.map((x) => `<code>${t(x.tool)}</code>`).join(', ')}` : ''}.</p>
${d.ungranted.length ? `<p class="bad">Not granted, though they answered: ${d.ungranted.map((u) => `<code>${t(u.tool)}</code> (${plural(u.calls, 'call')})`).join(', ')}.</p>` : ''}
</section>`;
}

function binding(b: BindingView, n: number, note: string, many: boolean): string {
  return `<article class="binding">
${many ? `<h2><code>${t(b.report.id)}</code></h2>` : ''}
${hero(b)}
${details(b, n)}
${ungranted(b, n)}
${review(b, n)}
${unexercised(b, n, note)}
${surface(b, n)}
${exercised(b, n)}
${policy(b, n)}
</article>`;
}

export function renderView(m: ViewModel, source: string, about?: string): string {
  const head = `<p class="source">Showing ${t(source)}: ${plural(m.files, 'file')}, ${plural(m.sessions, 'session')}, ${plural(m.bindings.length, 'binding')}.</p>${about ? `<p class="fine">${t(about)}</p>` : ''}`;
  const warnings = m.warnings.map((w) => `<div class="notice"><p>${t(w.message)}</p></div>`).join('');
  if (m.error) return `${head}${fileNotes(m.fileNotes)}<div class="notice bad"><p>${t(m.error)}</p></div>`;
  if (!m.bindings.length) return `${head}${fileNotes(m.fileNotes)}<div class="notice"><p>No session found. A session log is a .jsonl file from the overgrant sessions directory (default ~/.overgrant/sessions) that begins with a session_start line.</p></div>`;
  const note = m.notes[0] ?? '';
  const many = m.bindings.length > 1;
  const contents = many ? `<nav class="contents"><p>Bindings:</p><ul>${m.bindings.map((b) => `<li><code>${t(b.report.id)}</code>: ${b.report.granted ?? '?'} granted, ${b.report.exercisedCount} used</li>`).join('')}</ul></nav>` : '';
  return `${head}${fileNotes(m.fileNotes)}${warnings}${contents}${m.bindings.map((b, i) => binding(b, i, note, many)).join('')}`;
}

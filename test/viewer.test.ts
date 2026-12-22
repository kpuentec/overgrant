import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { analyse, type InputFile } from '../src/viewer/model.js';
import { renderView } from '../src/viewer/render.js';
import { start, type ViewerDocument, type ViewerElement } from '../src/viewer/app.js';
import { buildViewer, linkModules, VIEWER_FILE, SAMPLE_CASES } from '../viewer/build.js';
import { loadSessions } from '../src/report/load.js';
import { buildReport } from '../src/report/build.js';
import { statusOf } from '../src/report/status.js';
import { derive } from '../src/policy/derive.js';

const root = new URL('../../', import.meta.url).pathname;
const casesDir = join(root, 'corpus/cases');

function caseFiles(name: string): InputFile[] {
  const dir = join(casesDir, name, 'sessions');
  return readdirSync(dir)
    .filter((f) => /^\d+\.jsonl$/.test(f))
    .sort()
    .map((f) => ({ name: f, text: readFileSync(join(dir, f), 'utf8') }));
}

const headline = () => caseFiles('headline-2-of-18');

// --- the model is the CLI's computation --------------------------------------

test('viewer model: the sample is 18 granted, 2 exercised, over 3 sessions', () => {
  const m = analyse(headline());
  assert.equal(m.bindings.length, 1);
  const b = m.bindings[0]!;
  assert.equal(b.report.granted, 18);
  assert.equal(b.report.exercisedCount, 2);
  assert.equal(b.status.sessions, 3);
  assert.equal(b.status.sessionDays, 3);
  assert.ok(b.derivation);
  assert.equal(b.derivation!.tools.filter((t) => t.decision === 'allow').length, 2);
});

test('viewer model agrees with the CLI on every corpus case: report, status and policy', () => {
  for (const name of readdirSync(casesDir).sort()) {
    const files = caseFiles(name);
    const dir = mkdtempSync(join(tmpdir(), 'og-viewer-'));
    for (const f of files) writeFileSync(join(dir, f.name), f.text);
    const loaded = loadSessions(dir);
    const cli = buildReport(loaded, dir);
    const page = analyse(files);
    // The CLI names a session by its path, the page by the dropped file's name.
    const strip = (x: unknown) => JSON.parse(JSON.stringify(x).split(dir + '/').join(''));
    assert.deepEqual(page.bindings.map((b) => b.report), strip(cli.bindings), name);
    assert.deepEqual(page.bindings.map((b) => b.status), strip(statusOf(loaded.sessions, dir).bindings), name);
    for (const b of page.bindings) {
      const ss = loaded.sessions.filter((s) => s.binding.id === b.report.id);
      const last = ss[ss.length - 1]!.binding;
      const d = derive(ss.map((s) => ({ name: s.file, events: s.events })), { binding: { id: last.id, profile: last.profile, serverId: last.serverId }, phase: 'tuned' });
      assert.deepEqual(b.derivation!.policy, strip(d.policy), name);
    }
  }
});

// --- the parser on damaged input ---------------------------------------------

test('viewer model: an empty file is noted and nothing breaks', () => {
  const m = analyse([{ name: 'empty.jsonl', text: '' }]);
  assert.equal(m.bindings.length, 0);
  assert.equal(m.fileNotes.length, 1);
  assert.equal(m.fileNotes[0]!.empty, true);
  assert.equal(m.fileNotes[0]!.skipped, true);
  assert.match(renderView(m, 'test'), /empty/i);
});

test('viewer model: a truncated file keeps what was complete and says it was cut off', () => {
  const [one] = headline();
  const text = one!.text;
  const cut = text.slice(0, text.lastIndexOf('\n', text.length - 2) + 40); // part of the final line
  const m = analyse([{ name: '1.jsonl', text: cut }]);
  assert.equal(m.fileNotes[0]!.truncated, true);
  assert.equal(m.fileNotes[0]!.unreadableLines, 1);
  assert.equal(m.bindings.length, 1, 'the session before the cut still loads');
  assert.equal(m.bindings[0]!.report.granted, 18);
  assert.match(renderView(m, 'test'), /cut off/i);
});

test('viewer model: a malformed line is counted and the rest of the file renders', () => {
  const [one] = headline();
  const lines = one!.text.split('\n');
  lines.splice(3, 0, '{"ts": "2026-12-22T00:00:00Z", not json');
  const m = analyse([{ name: '1.jsonl', text: lines.join('\n') }]);
  assert.equal(m.fileNotes[0]!.unreadableLines, 1);
  assert.equal(m.fileNotes[0]!.skipped, false);
  assert.equal(m.bindings[0]!.report.granted, 18);
  assert.match(renderView(m, 'test'), /1 unreadable line/);
});

test('viewer model: a file that is not a session log is skipped, not fatal', () => {
  const m = analyse([{ name: 'notes.jsonl', text: 'hello\nworld\n' }, ...headline()]);
  assert.equal(m.bindings.length, 1);
  const note = m.fileNotes.find((n) => n.file === 'notes.jsonl')!;
  assert.equal(note.skipped, true);
  assert.equal(note.unreadableLines, 2);
});

// --- the rendering -------------------------------------------------------------

test('viewer render: the gap is the headline, before any table', () => {
  const html = renderView(analyse(headline()), 'sample');
  const hero = html.indexOf('class="hero"');
  assert.ok(hero !== -1, 'a hero block exists');
  assert.ok(hero < html.indexOf('<table'), 'the hero comes before every table');
  const block = html.slice(hero, html.indexOf('</section>', hero));
  assert.match(block, />18<[\s\S]*granted/);
  assert.match(block, />2<[\s\S]*used/);
  assert.match(block, /16 granted tools were never used/);
});

test('viewer render: unexercised tools are ranked by judgement, and annotations are shown as claims', () => {
  const html = renderView(analyse(headline()), 'sample');
  const sec = html.slice(html.indexOf('id="unexercised'), html.indexOf('</section>', html.indexOf('id="unexercised')));
  const levels = [...sec.matchAll(/class="level level-(\w+)"/g)].map((m) => m[1]);
  const rank: Record<string, number> = { high: 3, medium: 2, unknown: 1, low: 0 };
  assert.ok(levels.length >= 16);
  for (let i = 1; i < levels.length; i++) assert.ok(rank[levels[i - 1]!]! >= rank[levels[i]!]!, 'ranked high to low');
  assert.match(sec, /claims/i);
  assert.match(sec, /default/);
  assert.doesNotMatch(sec, /is read-only|is destructive/i, 'never states an annotation as a fact');
});

test('viewer render: ungranted calls carry their label; surface changes their grade', () => {
  const never = renderView(analyse(caseFiles('never-offered-tool')), 'sample');
  assert.match(never, /run_shell/);
  assert.match(never, /unrelated|near miss|vanished/);
  const added = renderView(analyse(caseFiles('tools-added-mid-stream')), 'sample');
  assert.match(added, /rug-pull signal|update/);
});

test('viewer render: exercised slots and the policy with its rank, never a probability', () => {
  const html = renderView(analyse(headline()), 'sample');
  assert.match(html, /distinct/);
  assert.match(html, /optional keys never passed/i);
  assert.match(html, /class="rank rank-(settled|mixed|all-new|unrated)"/);
  assert.match(html, /tighter/);
  assert.match(html, /looser/);
  assert.doesNotMatch(html, /probability of/i);
});

test('viewer render: server-controlled strings are escaped', () => {
  const [one] = headline();
  const evil = one!.text.split('read_text_file').join('<img src=x onerror=alert(1)>');
  const html = renderView(analyse([{ name: '1.jsonl', text: evil }]), 'test');
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

// --- the page shell -------------------------------------------------------------

class FakeElement implements ViewerElement {
  innerHTML = '';
  textContent: string | null = '';
  listeners = new Map<string, (e: unknown) => void>();
  files: unknown = null;
  addEventListener(type: string, f: (e: unknown) => void) {
    this.listeners.set(type, f);
  }
  classList = { add() {}, remove() {} };
}

function fakeDocument(): { doc: ViewerDocument; els: Map<string, FakeElement> } {
  const els = new Map<string, FakeElement>();
  const doc: ViewerDocument = {
    getElementById(id: string) {
      if (!els.has(id)) els.set(id, new FakeElement());
      return els.get(id)!;
    },
  };
  return { doc, els };
}

test('viewer app: the sample renders on first load, with no input', () => {
  const { doc, els } = fakeDocument();
  start(doc, [{ id: 'headline', title: 'Headline', description: 'd', files: headline() }]);
  assert.match(els.get('og-main')!.innerHTML, /class="hero"/);
});

test('viewer app: dropped files replace the sample', async () => {
  const { doc, els } = fakeDocument();
  start(doc, [{ id: 'headline', title: 'Headline', description: 'd', files: headline() }]);
  const never = caseFiles('never-offered-tool').map((f) => ({ name: f.name, text: async () => f.text }));
  els.get('og-drop')!.listeners.get('drop')!({ preventDefault() {}, dataTransfer: { files: never } });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(els.get('og-main')!.innerHTML, /run_shell/);
});

// --- the built page ----------------------------------------------------------------

test('viewer build: the committed page is the build of the current source', () => {
  assert.equal(readFileSync(join(root, VIEWER_FILE), 'utf8'), buildViewer(), 'run: npm run viewer');
});

test('viewer build: the samples come from the corpus, the one shown on load is a real recording, and the page states each provenance', () => {
  const prov = (c: string) => JSON.parse(readFileSync(join(casesDir, c, 'case.json'), 'utf8')).provenance as string;
  assert.equal(prov(SAMPLE_CASES[0]!), 'real');
  const html = buildViewer();
  for (const c of SAMPLE_CASES) {
    assert.ok(['real', 'synthetic-real-surface'].includes(prov(c)), c);
    assert.match(html, new RegExp(`"id":"${c}"[^}]*Provenance: ${prov(c) === 'real' ? 'a real recording' : 'synthetic'}`), c);
  }
});

test('viewer build: no network API, no external resource, and a policy that forbids both', () => {
  const html = buildViewer();
  for (const api of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource', 'import(', 'Worker(', 'RTCPeerConnection', '.src =', '.href =']) {
    assert.ok(!html.includes(api), `page uses ${api}`);
  }
  assert.doesNotMatch(html, /<(link|iframe|img|object|embed|base|form)\b/i);
  assert.doesNotMatch(html, /\b(src|href|action|srcset)\s*=/i);
  // CSS loads nothing: no @import, no url(). (The script's `new URL(v)` parses a policy value and fetches nothing.)
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
  assert.doesNotMatch(css, /@import|url\(/i);
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.ok(csp, 'a CSP meta element');
  const policy = csp![1]!;
  for (const d of ["default-src 'none'", "connect-src 'none'", "img-src 'none'", "font-src 'none'", "form-action 'none'", "base-uri 'none'"]) assert.ok(policy.includes(d), d);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
  assert.equal(scripts.length, 1, 'one inline script');
  const hash = createHash('sha256').update(scripts[0]!).digest('base64');
  assert.ok(policy.includes(`script-src 'sha256-${hash}'`), 'the CSP allows exactly this script');
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval|https?:|data:|blob:/);
});

test('viewer build: the page says, on the page, that nothing leaves the browser', () => {
  const html = buildViewer();
  const top = html.slice(0, html.indexOf('id="og-main"'));
  assert.match(top, /never leave/i);
  assert.match(top, /no network request/i);
});

test('viewer build: the linked script runs, renders the sample, and calls no network API', () => {
  const html = buildViewer();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const calls: string[] = [];
  const spy = (name: string) => (..._a: unknown[]) => {
    calls.push(name);
    throw new Error(`network: ${name}`);
  };
  const { doc, els } = fakeDocument();
  runInNewContext(script, {
    document: doc,
    fetch: spy('fetch'),
    XMLHttpRequest: spy('XMLHttpRequest'),
    WebSocket: spy('WebSocket'),
    EventSource: spy('EventSource'),
    navigator: { sendBeacon: spy('sendBeacon') },
    setTimeout,
    console,
  });
  assert.match(els.get('og-main')!.innerHTML, /class="hero"/);
  assert.deepEqual(calls, []);
});

test('viewer build: the linker refuses a module that imports anything outside the shared source', () => {
  const dir = mkdtempSync(join(tmpdir(), 'og-link-'));
  mkdirSync(join(dir, 'm'));
  writeFileSync(join(dir, 'm', 'a.js'), "import { readFileSync } from 'node:fs';\nexport const x = readFileSync;\n");
  assert.throws(() => linkModules(join(dir, 'm', 'a.js')), /node:fs/);
});

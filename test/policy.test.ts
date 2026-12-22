/**
 * M4 phase 1: the minimal generator. Deny by default, tools only from
 * successful calls, closed argument objects, literal sets, no generalisation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Capturer } from '../src/record/capture.js';
import { derive, type SessionInput } from '../src/policy/derive.js';
import { loadPolicy } from '../src/score/policy.js';
import { listCases, loadCase, scoringCase } from '../src/score/corpus.js';
import { scoreCase } from '../src/score/score.js';
import { runCli, tempDir } from './helpers.js';

const CORPUS = fileURLToPath(new URL('../../corpus', import.meta.url));
const cap = new Capturer(Buffer.alloc(32, 7));
const schema = (props: Record<string, unknown>) => ({ type: 'object', properties: props });

/** One session's events: a tools/list, then each call with its outcome. */
function session(day: string, tools: string[], calls: [string, Record<string, unknown>, string?][], opts: { listAfter?: number } = {}): SessionInput {
  const ts = (i: number) => `${day}T10:00:${String(i).padStart(2, '0')}.000Z`;
  const list = { ts: ts(0), type: 'tools_list', direction: 'server->client', id: 50, tools: tools.map((name) => ({ name, inputSchema: schema({}), fingerprint: name })), serverOrder: tools, fingerprint: tools.join(','), pages: 1 };
  const events: any[] = [{ ts: ts(0), type: 'session_start' }];
  if (opts.listAfter === undefined) events.push(list);
  calls.forEach(([tool, args, outcome], i) => {
    if (opts.listAfter === i) events.push(list);
    events.push({ ts: ts(i + 1), type: 'tool_call', direction: 'client->server', id: 100 + i, tool, arguments: cap.capture(args) });
    events.push({ ts: ts(i + 1), type: 'tool_result', direction: 'server->client', id: 100 + i, tool, final: true, outcome: outcome ?? 'succeeded' });
  });
  return { events };
}

test('generator: deny by default; a tool is allowed only from a successful call while offered', () => {
  const d = derive([
    session('2026-12-01', ['read', 'write', 'delete'], [
      ['read', { path: '/w/a.ts' }],
      ['write', { path: '/w/a.ts', content: 'x' }, 'tool_error'],
      ['shell', { command: 'id' }],
    ]),
  ]);
  const p = loadPolicy(d.policy);
  assert.equal(p.decide({ tool: 'read', arguments: { path: '/w/a.ts' } }), 'allow');
  assert.equal(p.decide({ tool: 'write', arguments: { path: '/w/a.ts', content: 'x' } }), 'deny', 'a failed call grants nothing (B4)');
  assert.equal(p.decide({ tool: 'delete', arguments: { path: '/w/a.ts' } }), 'deny', 'never called');
  assert.equal(p.decide({ tool: 'shell', arguments: { command: 'id' } }), 'deny', 'never offered, even though it answered');
  assert.equal(p.decide({ tool: 'anything-else', arguments: {} }), 'deny');
  assert.deepEqual(d.ungranted, [{ tool: 'shell', calls: 1 }]);
  assert.equal(d.tools.find((t) => t.tool === 'write')!.evidence.notGranting, 1);
});

test('generator: a call made before the tool was listed grants nothing', () => {
  const d = derive([session('2026-12-01', ['read'], [['read', { path: '/w/a.ts' }], ['read', { path: '/w/b.ts' }]], { listAfter: 1 })]);
  const p = loadPolicy(d.policy);
  assert.equal(p.decide({ tool: 'read', arguments: { path: '/w/a.ts' } }), 'deny');
  assert.equal(p.decide({ tool: 'read', arguments: { path: '/w/b.ts' } }), 'allow');
});

test('generator: literal sets over observed values; the object is closed; keys in every call are required', () => {
  const d = derive([
    session('2026-12-01', ['log'], [['log', { repo: '/w/r', max_count: 10 }], ['log', { repo: '/w/r', max_count: 5, all: false }]]),
    session('2026-12-02', ['log'], [['log', { repo: '/w/r', max_count: 20 }]]),
  ]);
  const args = (d.policy.tools as any).log.arguments;
  assert.deepEqual(args.properties.max_count, { enum: [5, 10, 20] }, 'numbers sorted numerically, no range');
  assert.deepEqual(args.properties.all, { enum: [false] }, 'a boolean seen only as false is false');
  assert.deepEqual(args.required, ['max_count', 'repo']);
  assert.equal(args.additionalProperties, false);
  const p = loadPolicy(d.policy);
  assert.equal(p.decide({ tool: 'log', arguments: { repo: '/w/r', max_count: 10 } }), 'allow');
  assert.equal(p.decide({ tool: 'log', arguments: { repo: '/w/r', max_count: 15 } }), 'deny', 'inside the observed range, but not observed: no generalisation');
  assert.equal(p.decide({ tool: 'log', arguments: { repo: '/w/r/sub', max_count: 10 } }), 'deny', 'a path is a literal too in phase 1');
  assert.equal(p.decide({ tool: 'log', arguments: { repo: '/w/r', max_count: 10, all: true } }), 'deny');
  assert.equal(p.decide({ tool: 'log', arguments: { repo: '/w/r', max_count: 10, extra: 1 } }), 'deny', 'closed over observed keys');
  assert.equal(p.decide({ tool: 'log', arguments: { repo: '/w/r' } }), 'deny', 'max_count was passed every time');
  const ev = d.tools.find((t) => t.tool === 'log')!.evidence;
  assert.deepEqual([ev.calls, ev.sessions, ev.sessionDays], [3, 2, 2]);
});

test('generator: free text is intrinsic; a value the recorder withheld is capture-limited, with its cause', () => {
  const d = derive([
    session('2026-12-01', ['search', 'get', 'auth'], [
      ['search', { path: '/w', query: 'where is the retry logic' }],
      ['get', { id: 'someone@example.com', label: 'x*y' }],
      ['auth', { token: 'whatever-it-is' }],
    ]),
  ]);
  const t = d.policy.tools as any;
  assert.deepEqual(t.search.arguments.properties.query['x-overgrant-unconstrained'], { class: 'intrinsic', reason: 'free-text' });
  assert.deepEqual(t.get.arguments.properties.id['x-overgrant-unconstrained'], { class: 'capture-limited', reason: 'value-not-kept', causes: ['withheld-by-design'], shapes: ['email'] });
  assert.deepEqual(t.get.arguments.properties.label['x-overgrant-unconstrained'].causes, ['shape-not-recognised']);
  assert.deepEqual(t.auth.arguments.properties.token['x-overgrant-unconstrained'].causes, ['redacted-as-potential-secret']);
  assert.deepEqual(d.intrinsic, { 'free-text': 1 });
  assert.deepEqual(d.captureLimited.map((c) => c.slot), ['auth.token', 'get.id', 'get.label']);
});

test('generator: a URL gets literal sets over the two fields the recorder kept, scheme and host', () => {
  const d = derive([session('2026-12-01', ['fetch'], [['fetch', { url: 'https://docs.example.com/a?x=1' }], ['fetch', { url: 'https://api.example.com/v1' }]])]);
  const u = (d.policy.tools as any).fetch.arguments.properties.url;
  assert.deepEqual(u['x-overgrant-url'], { schemes: ['https'], hosts: ['api.example.com', 'docs.example.com'] });
  const p = loadPolicy(d.policy);
  const ok = (url: string) => p.decide({ tool: 'fetch', arguments: { url } });
  assert.equal(ok('https://docs.example.com/anything/else'), 'allow', 'path and query are not constrained: they were not captured');
  assert.equal(ok('http://docs.example.com/a'), 'deny');
  assert.equal(ok('https://evil.example.org/a'), 'deny');
  assert.equal(ok('https://docs.example.com@evil.example.org/a'), 'deny', 'userinfo trick');
  assert.equal(d.captureLimited.length, 0);
});

test('generator: arrays take the element constraint; nested objects are closed too', () => {
  const d = derive([session('2026-12-01', ['add', 'edit'], [
    ['add', { files: ['a.py', 'b.py'] }],
    ['edit', { edits: [{ old: 'x', new: 'y' }], options: {} }],
  ])]);
  const p = loadPolicy(d.policy);
  assert.equal(p.decide({ tool: 'add', arguments: { files: ['b.py'] } }), 'allow');
  assert.equal(p.decide({ tool: 'add', arguments: { files: ['c.py'] } }), 'deny');
  assert.equal(p.decide({ tool: 'edit', arguments: { edits: [{ old: 'x', new: 'y' }], options: {} } }), 'allow');
  assert.equal(p.decide({ tool: 'edit', arguments: { edits: [{ old: 'x', new: 'y', extra: 1 }], options: {} } }), 'deny');
  assert.equal(p.decide({ tool: 'edit', arguments: { edits: [{ old: 'x', new: 'y' }], options: { force: true } } }), 'deny');
});

const corpusCases = listCases(CORPUS).map((n) => loadCase(join(CORPUS, 'cases', n))).filter((c) => !c.meta.fixture);
const floor = (c: (typeof corpusCases)[number]) => derive(c.meta.sessions.train.map((n) => ({ events: c.sessions.get(n)!.events })));

test('generator on the corpus: the floor admits every training call, and over-grants only where it holds no value to list', () => {
  for (const c of corpusCases) {
    const d = floor(c);
    const s = scoreCase(scoringCase(c), 'derived:literal', loadPolicy(d.policy));
    assert.equal(s.breakageInSample.rate, 0, `${c.meta.name}: in-sample breakage must be zero for a literal floor`);
    const unconstrained = new Set(d.tools.flatMap((t) => t.slots.filter((x) => x.constraint === 'unconstrained').map((x) => x.slot)));
    for (const slot of s.slots.filter((x) => x.allowD > 0)) assert.ok(unconstrained.has(slot.slot), `${c.meta.name}: ${slot.slot} over-granted but constrained`);
  }
});

test('overgrant policy: one binding derives without --binding; several need it; --json is a loadable policy', async () => {
  const home = tempDir('overgrant-policy-');
  mkdirSync(join(home, 'sessions'), { recursive: true });
  for (const n of ['1', '2']) cpSync(join(CORPUS, 'cases', 'git-review', 'sessions', `${n}.jsonl`), join(home, 'sessions', `git-${n}.jsonl`));
  const env = { OVERGRANT_HOME: home };
  const t = await runCli(['policy'], { env });
  assert.equal(t.code, 0, t.stderr.toString());
  assert.match(t.stdout.toString(), /allow {2}7 of 15 tools/);
  assert.match(t.stdout.toString(), /revision {2}one of 2: "HEAD", "HEAD~1"/, 'git revision syntax is now kept');
  assert.doesNotMatch(t.stdout.toString(), /CAPTURE-LIMITED/);
  const j = await runCli(['policy', '--json'], { env });
  const p = loadPolicy(JSON.parse(j.stdout.toString()));
  assert.equal(p.decide({ tool: 'git_status', arguments: { repo_path: '/private/tmp/ogc/git-review/w/repo' } }), 'allow');
  assert.equal(p.decide({ tool: 'git_reset', arguments: { repo_path: '/private/tmp/ogc/git-review/w/repo' } }), 'deny');
  cpSync(join(CORPUS, 'cases', 'url-hosts', 'sessions', '1.jsonl'), join(home, 'sessions', 'fetch-1.jsonl'));
  const two = await runCli(['policy'], { env });
  assert.equal(two.code, 1);
  assert.match(two.stderr.toString(), /needs --binding[\s\S]*corpus:git-review[\s\S]*corpus:url-hosts/);
  const one = await runCli(['policy', '--binding', 'corpus:url-hosts'], { env });
  assert.equal(one.code, 0);
  assert.match(one.stdout.toString(), /fetch .*\n {4}max_length {2}one of 1: 5000 .*(?:\n {6}.*)*\n {4}url {2}scheme and host one of 1: "https:\/\/docs\.python\.org"/);
  // Phase 3: each constrained slot shows its novelty rank. One session-day: the estimate is always 1, so it is unrated.
  assert.match(one.stdout.toString(), /max_length {2}one of 1: 5000 {2}\[novelty unrated: one session-day\]/);
  const none = await runCli(['policy', '--binding', 'nope'], { env });
  assert.equal(none.code, 1);
});

// ---------------------------------------------------------------- phase 2: path prefixes, evidence-gated
const reads = (day: string, paths: string[], outcome?: string) => session(day, ['read'], paths.map((p) => ['read', { path: p }, outcome] as [string, Record<string, unknown>, string?]));
const prefixPolicy = (ss: SessionInput[]) => {
  const d = derive(ss, { phase: 'prefix' });
  const p = loadPolicy(d.policy);
  return { d, ok: (path: string) => p.decide({ tool: 'read', arguments: { path } }) === 'allow' };
};

test('prefix: two distinct children of a directory across two session-days earn the directory, trace-only', () => {
  const { d, ok } = prefixPolicy([reads('2026-12-01', ['/w/app/src/a.ts']), reads('2026-12-02', ['/w/app/src/b.ts'])]);
  assert.ok(ok('/w/app/src/new.ts') && ok('/w/app/src/util/deep.ts'), 'new places inside the directory');
  assert.ok(!ok('/w/app/tests/a.ts') && !ok('/w/app/a.ts') && !ok('/w/app/srcx/a.ts'), 'never above it, whole segments only');
  assert.ok(!ok('/w/app/src/../secrets/.env'), 'a traversal is denied');
  const slot = d.tools.find((t) => t.tool === 'read')!.slots[0]!;
  assert.deepEqual(slot.prefixes, [{ prefix: '/w/app/src', knowledge: 'trace-only', children: ['/w/app/src/a.ts', '/w/app/src/b.ts'], sessionDays: 2, missingMass: 1 }]);
  const schema = (d.policy.tools as any).read.arguments.properties.path;
  assert.equal(schema['x-overgrant-derivation'].knowledge, 'trace-only', 'the emitted rule records its knowledge source');
});

test('prefix gate 1: evidence from one session-day stays a literal set, however many children', () => {
  const { ok } = prefixPolicy([reads('2026-12-01', ['/w/app/src/a.ts', '/w/app/src/b.ts', '/w/app/src/c.ts'])]);
  assert.ok(ok('/w/app/src/a.ts') && !ok('/w/app/src/d.ts'));
});

test('prefix: one child across two session-days is not evidence of going to new places', () => {
  const { ok } = prefixPolicy([reads('2026-12-01', ['/w/app/src/a.ts']), reads('2026-12-02', ['/w/app/src/a.ts'])]);
  assert.ok(!ok('/w/app/src/b.ts'));
});

test('prefix gate 2: a failed call never contributes', () => {
  const { ok } = prefixPolicy([reads('2026-12-01', ['/w/app/src/a.ts']), reads('2026-12-02', ['/w/app/src/b.ts'], 'tool_error')]);
  assert.ok(ok('/w/app/src/a.ts') && !ok('/w/app/src/b.ts') && !ok('/w/app/src/c.ts'));
});

test('prefix: a parent whose only visited child is a directory is not generalised; values outside a prefix stay literal', () => {
  const { ok } = prefixPolicy([
    reads('2026-12-01', ['/w/app/src/a.ts', '/w/app/README.md']),
    reads('2026-12-02', ['/w/app/src/b.ts']),
  ]);
  assert.ok(ok('/w/app/src/c.ts'), 'src earned');
  assert.ok(ok('/w/app/README.md') && !ok('/w/app/package.json'), '/w/app has children src (a directory) and README.md, but on one session-day');
});

test('prefix: relative path-like values (branch names) are never generalised', () => {
  const d = derive([
    session('2026-12-01', ['checkout'], [['checkout', { branch: 'feature/login' }]]),
    session('2026-12-02', ['checkout'], [['checkout', { branch: 'feature/search' }]]),
  ], { phase: 'prefix' });
  const p = loadPolicy(d.policy);
  assert.equal(p.decide({ tool: 'checkout', arguments: { branch: 'feature/logout' } }), 'deny');
});

test('prefix on the corpus: in-sample breakage stays zero', () => {
  for (const c of corpusCases) {
    const d = derive(c.meta.sessions.train.map((n) => ({ events: c.sessions.get(n)!.events })), { phase: 'prefix' });
    assert.equal(scoreCase(scoringCase(c), 'derived:prefix', loadPolicy(d.policy)).breakageInSample.rate, 0, c.meta.name);
  }
});

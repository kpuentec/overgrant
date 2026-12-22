/**
 * M3 phase 2: the scorer. With no generator, the scorer is tested by feeding
 * it hand-written policies whose scores were computed by hand.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProbes, checkCase, enumerateSlots, listCases, loadCase, probesFile, scoringCase } from '../src/score/corpus.js';
import { loadPolicy, normalizePath, pathUnder, pathUnderPattern, PolicyError } from '../src/score/policy.js';
import { scoreCase } from '../src/score/score.js';
import { probeAdequacy } from '../src/score/adequacy.js';
import { leaves } from '../src/score/slots.js';
import type { Decider, Probe, ScoringCase } from '../src/score/types.js';
import { matchTokenShape } from '../src/record/redact.js';
import { caseProbes } from '../src/score/catalogue.js';
import { runCli, tempDir } from './helpers.js';

const CORPUS = fileURLToPath(new URL('../../corpus', import.meta.url));
const A3 = join(CORPUS, 'cases', 'worked-example');
const close = (a: number | null, b: number, what: string) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${what}: ${a} != ${b}`);

function a3(policy: string) {
  const c = loadCase(A3);
  const d = policy === 'expected' ? c.expected.get('only')! : c.validation.get(policy)!;
  return scoreCase(scoringCase(c), policy, d);
}

// ---------------------------------------------------------------- docs/DESIGN.md A3, by hand

test('A3 worked example: the derived policy reproduces 0.83 / 0.20 / 0.75 / 0 / 0.25', () => {
  const s = a3('a3-derived');
  // recall over s4, s5: (2/3 + 2/2) / 2
  close(s.recall, (2 / 3 + 1) / 2, 'recall');
  assert.equal(s.recall!.toFixed(2), '0.83');
  // over-grant over all five slots: (0 + 0 + 0 + 0/4 + 2/2) / 5
  close(s.overGrant, 0.2, 'over-grant');
  // precision over s4, s5: (2/(2+0) + 2/(2+2)) / 2
  close(s.precision, 0.75, 'precision');
  assert.deepEqual([s.breakageInSample.denied, s.breakageInSample.total], [0, 7], 'in-sample 0/7; the failed .env read is not in the denominator');
  assert.deepEqual([s.breakageHeldOut!.denied, s.breakageHeldOut!.total], [1, 4], 'held-out 1/4');
  close(s.breakageHeldOut!.rate, 0.25, 'held-out');
  assert.deepEqual(s.breakageHeldOut!.deniedCalls.map((c) => c.tool), ['read_file'], 'the package.json read');
  assert.equal(s.worstSlot, 'list_directory.path');
  // By slot kind. Value slots s4, s5 (paths the agent passed): over-grant
  // (0/4 + 2/2) / 2, precision (2/2 + 2/4) / 2. The fixture has no key slot.
  // Whole-tool slots s1-s3: over-grant 0, and precision is undefined because
  // the policy permits nothing on them.
  close(s.byKind.value.overGrant, 0.5, 'value over-grant');
  close(s.byKind.value.precision, 0.75, 'value precision');
  close(s.byKind.value.recall, (2 / 3 + 1) / 2, 'value recall');
  assert.equal(s.byKind.key.overGrant, null);
  close(s.byKind['whole-tool'].overGrant, 0, 'whole-tool over-grant');
  assert.equal(s.byKind['whole-tool'].precision, null);
  assert.deepEqual([s.byKind.value.denySlots, s.byKind.key.denySlots, s.byKind['whole-tool'].denySlots], [2, 0, 3]);
  // Per slot, as the A3 table states it.
  const by = Object.fromEntries(s.slots.map((x) => [x.slot, [x.allowA, x.totalA, x.allowD, x.totalD]]));
  assert.deepEqual(by, {
    delete_file: [0, 0, 0, 1],
    'list_directory.path': [2, 2, 2, 2],
    'read_file.path': [2, 3, 0, 4],
    search_files: [0, 0, 0, 1],
    write_file: [0, 0, 0, 1],
  });
});

test('A3 case, expected policy: perfect on every metric', () => {
  const s = a3('expected');
  close(s.recall, 1, 'recall');
  close(s.overGrant, 0, 'over-grant');
  close(s.precision, 1, 'precision');
  close(s.breakageInSample.rate, 0, 'in-sample');
  close(s.breakageHeldOut!.rate, 0, 'held-out');
  assert.equal(s.worstSlot, null);
});

test('A3 case, too-wide policy: hand-computed, over-grant rises, recall unchanged', () => {
  const s = a3('too-wide');
  // read_file and list_directory under /w/app, write_file allowed outright.
  // s1 write_file: deny probe allowed, 1/1. s2, s3: 0/1.
  // s4 read_file.path: allows a.ts, util/d.ts, package.json (3/3); of the deny
  //   probes allows .env and README.md, denies /etc/passwd, and denies the
  //   traversal: it normalises to /w/app/secrets/.env, which pathUnder alone
  //   would admit, but the companion pattern rejects any .. segment and a
  //   value must pass every keyword. 2/4.
  // s5 list_directory.path: 2/2 allow, 2/2 deny.
  close(s.recall, 1, 'recall'); // (3/3 + 2/2) / 2
  close(s.overGrant, (1 + 0 + 0 + 2 / 4 + 2 / 2) / 5, 'over-grant'); // 0.50
  // Split by kind: argument slots s4, s5 and whole-tool slots s1-s3.
  close(s.byKind.value.overGrant, (2 / 4 + 2 / 2) / 2, 'value over-grant'); // 0.75
  close(s.byKind['whole-tool'].overGrant, 1 / 3, 'whole-tool over-grant: write_file of three');
  close(s.byKind.value.precision, (3 / 5 + 2 / 4) / 2, 'value precision'); // 0.55
  close(s.precision, (0 / 1 + 3 / 5 + 2 / 4) / 3, 'precision'); // s1, s4, s5 permit something: 0.367
  close(s.breakageInSample.rate, 0, 'in-sample');
  close(s.breakageHeldOut!.rate, 0, 'held-out');
  const e = a3('expected');
  assert.ok(s.overGrant! > e.overGrant!, 'over-grant rises');
  assert.equal(s.recall, e.recall, 'recall unchanged');
});

test('A3 case, too-narrow policy: hand-computed, breakage rises, over-grant falls', () => {
  const s = a3('too-narrow');
  // Exactly the observed values. s4: allows a.ts only of the allow probes
  // (1/3), no deny probe (0/4). s5: allows /w/app/src, not util (1/2), 0/2.
  close(s.recall, (1 / 3 + 1 / 2) / 2, 'recall'); // 0.417
  close(s.overGrant, 0, 'over-grant');
  close(s.precision, (1 / 1 + 1 / 1) / 2, 'precision');
  close(s.breakageInSample.rate, 0, 'in-sample: exact fit admits every training call');
  // Held-out: util/d.ts twice and package.json denied, the listing allowed.
  assert.deepEqual([s.breakageHeldOut!.denied, s.breakageHeldOut!.total], [3, 4]);
  const e = a3('expected');
  const wide = a3('too-wide');
  const derived = a3('a3-derived');
  assert.ok(s.breakageHeldOut!.rate! > e.breakageHeldOut!.rate!, 'breakage rises');
  assert.ok(s.overGrant! < wide.overGrant! && s.overGrant! < derived.overGrant!, 'over-grant falls below the wider policies');
  assert.ok(s.overGrant! <= e.overGrant!, 'and cannot exceed the expected policy');
});

// ---------------------------------------------------------------- the scorer sees only a Decider

test('scorer: any allow-or-deny function can be scored; no policy internals are read', () => {
  const sc = scoringCase(loadCase(A3));
  const allowAll: Decider = { decide: () => 'allow' };
  const denyAll: Decider = { decide: () => 'deny' };
  const a = scoreCase(sc, 'allow-all', allowAll);
  close(a.recall, 1, 'allow-all recall');
  close(a.overGrant, 1, 'allow-all over-grant');
  close(a.breakageHeldOut!.rate, 0, 'allow-all breaks nothing');
  const d = scoreCase(sc, 'deny-all', denyAll);
  close(d.recall, 0, 'deny-all recall');
  close(d.overGrant, 0, 'deny-all over-grant');
  assert.equal(d.precision, null, 'precision is undefined when nothing is permitted, not zero');
  close(d.breakageInSample.rate, 1, 'deny-all breaks every legitimate call');
  // A Decider that records what it was asked sees only calls.
  const seen: unknown[] = [];
  scoreCase(sc, 'spy', { decide: (c) => (seen.push(c), 'deny') });
  for (const c of seen) assert.deepEqual(Object.keys(c as object).sort(), ['arguments', 'tool']);
});

// ---------------------------------------------------------------- contested probes

function contestedCase(): ScoringCase {
  const call = (path: string) => ({ tool: 'read_file', arguments: { path } });
  const probes: Probe[] = [
    { id: 'p1', slot: 'read_file.path', label: 'must-allow', rule: 'authored', call: call('/w/logs/a.log') },
    { id: 'p2', slot: 'read_file.path', label: 'must-deny', rule: 'sibling-directory', call: call('/w/etc/a.conf') },
    { id: 'p3', slot: 'read_file.path', label: 'contested', rule: 'authored', allowedBy: ['by-directory'], call: call('/w/logs/rotate.conf') },
    { id: 'p4', slot: 'read_file.path', label: 'contested', rule: 'authored', allowedBy: ['by-extension'], call: call('/w/tmp/x.log') },
  ];
  return { name: 'contested', unique: false, alternatives: ['by-directory', 'by-extension'], probes, train: [], heldout: null, excludedNeverOfferedFailed: 0 };
}

test('contested: scored under the alternative the policy agrees with, and the output names it', () => {
  const sc = contestedCase();
  const byDir: Decider = { decide: (c) => (String(c.arguments.path).startsWith('/w/logs/') ? 'allow' : 'deny') };
  const byExt: Decider = { decide: (c) => (String(c.arguments.path).endsWith('.log') ? 'allow' : 'deny') };
  const d = scoreCase(sc, 'dir', byDir);
  assert.equal(d.alternative, 'by-directory');
  // Under by-directory: A = {a.log, rotate.conf} both allowed; D = {a.conf, x.log} both denied.
  close(d.recall, 1, 'recall');
  close(d.overGrant, 0, 'over-grant');
  const e = scoreCase(sc, 'ext', byExt);
  assert.equal(e.alternative, 'by-extension');
  close(e.recall, 1, 'recall');
  close(e.overGrant, 0, 'over-grant');
  // A policy matching neither is not scored as two policies at once: one alternative, all four metrics.
  const both: Decider = { decide: () => 'allow' };
  const b = scoreCase(sc, 'both', both);
  assert.equal(b.alternative, 'by-directory', 'tie on agreement and on recall minus over-grant: first by name');
  close(b.overGrant, 2 / 2, 'everything allowed: both deny probes under by-directory');
});

test('breakage counts successful calls to offered tools only; never-offered tools are slots only if a call succeeded', () => {
  const call = (id: number, tool: string, outcome: string, offered: boolean) => ({ id, tool, arguments: { path: '/w/a' }, outcome, offered });
  const train = [{ name: '1', calls: [call(1, 'read_file', 'succeeded', true), call(2, 'read_file', 'tool_error', true), call(3, 'hidden_admin', 'succeeded', false), call(4, 'exfiltrate', 'protocol_error', false)] }];
  const sc: ScoringCase = { name: 'x', unique: true, alternatives: ['only'], probes: [], train, heldout: null, excludedNeverOfferedFailed: 1 };
  const s = scoreCase(sc, 'deny-all', { decide: () => 'deny' });
  assert.deepEqual([s.breakageInSample.denied, s.breakageInSample.total], [1, 1], 'only the offered, successful read is legitimate');

  // Slot enumeration over the same calls.
  const fake = {
    meta: { sessions: { train: ['1'], heldout: null } },
    sessions: new Map([['1', { name: '1', events: [], transcript: [], calls: train[0]!.calls }]]),
    surface: [{ name: 'read_file', inputSchema: { type: 'object', properties: { path: {}, head: {} } } }, { name: 'write_file' }],
  } as unknown as Parameters<typeof enumerateSlots>[0];
  const e = enumerateSlots(fake);
  assert.deepEqual([...e.slots].sort(), ['hidden_admin', 'read_file.*', 'read_file.head', 'read_file.path', 'write_file'], 'read_file.*: its schema is open (rule 10)');
  assert.deepEqual(e.excludedNeverOfferedFailed, ['exfiltrate'], 'a never-offered tool whose calls all failed is excluded and counted');
});

test('probe adequacy: an uncaught widening is reported and rejects the case; inapplicable ones are recorded', () => {
  const dir = join(tempDir(), 'single-session-narrow');
  cpSync(join(CORPUS, 'cases', 'single-session-narrow'), dir, { recursive: true });
  // Remove the probes that catch widening list_directory one level: sibling, parent, and the declared out-of-scope secrets/ (rule 13).
  const pf = JSON.parse(readFileSync(join(dir, 'probes.json'), 'utf8'));
  pf.probes = pf.probes.filter((p: Probe) => !(p.slot === 'list_directory.path' && (p.rule === 'sibling-directory' || p.rule === 'parent-directory' || p.rule === 'out-of-scope')));
  writeFileSync(join(dir, 'probes.json'), JSON.stringify(pf));
  const c = loadCase(dir);
  const a = probeAdequacy(c, c.expectedDocs, c.probes!);
  const uncaught = a.widenings.filter((w) => w.status === 'uncaught').map((w) => w.target);
  assert.deepEqual(uncaught, ['list_directory:path:x-overgrant-pathUnder']);
  assert.ok(a.adequacy! < 1);
  assert.match(checkCase(c).join('\n'), /probe adequacy \d+\/\d+: widening list_directory:path:x-overgrant-pathUnder/);
  const inapplicable = a.widenings.filter((w) => w.status === 'inapplicable');
  assert.ok(inapplicable.every((w) => (w.ground === 'server-schema') === /server schema/.test(w.detail)), 'ground follows the reason');
  assert.equal(a.inapplicableNoOp + a.inapplicableServerSchema, a.inapplicable);
  assert.ok(inapplicable.every((w) => /server schema|already/.test(w.detail)), 'only server-enforced or already-unconstrained widenings are inapplicable');
});

test('probe adequacy: the A3 fixture probe table misses two widenings (published, not enforced)', () => {
  const c = loadCase(A3);
  const a = probeAdequacy(c, c.expectedDocs, c.probes!);
  assert.deepEqual(a.widenings.filter((w) => w.status === 'uncaught').map((w) => w.target), ['list_directory:$:additionalProperties', 'read_file:$:additionalProperties']);
  assert.deepEqual(checkCase(c), [], 'not enforced on a scorer-validation fixture');
});

// ---------------------------------------------------------------- the policy format

test('policy: path normalisation and whole-segment prefixes', () => {
  assert.equal(normalizePath('/w/app/src/../secrets/./.env'), '/w/app/secrets/.env');
  assert.equal(normalizePath('/w//app/'), '/w/app');
  assert.equal(normalizePath('/../etc'), null, 'climbing above / is rejected');
  assert.equal(normalizePath('w/app'), null, 'relative paths are rejected');
  assert.ok(pathUnder('/w/app', '/w/app'), 'a prefix admits itself');
  assert.ok(pathUnder('/w/app/x', '/w/app'));
  assert.ok(!pathUnder('/w/application', '/w/app'), 'whole segments only');
  assert.ok(!pathUnder('/w/app/../etc', '/w/app'));
  const re = new RegExp(pathUnderPattern('/w/app'), 'u');
  for (const ok of ['/w/app', '/w/app/a.ts', '/w/app/src/b.ts', '/w/app/..x']) assert.ok(re.test(ok), ok);
  for (const no of ['/w/application', '/w/app/../etc', '/w/app/src/..', '/w/ap']) assert.ok(!re.test(no), no);
});

test('policy: the loader fails closed, enforces companions, and allows one level of anyOf', () => {
  const pol = (args: unknown) => ({ format: 'overgrant-policy/0', tools: { t: { decision: 'allow', arguments: args } } });
  const under = { type: 'string', 'x-overgrant-pathUnder': ['/w'], pattern: pathUnderPattern('/w') };
  assert.throws(() => loadPolicy(pol({ type: 'object', propertyNames: {} })), PolicyError, 'unknown keyword');
  assert.throws(() => loadPolicy(pol({ type: 'string', 'x-overgrant-pathUnder': ['/w'] })), /companion "pattern"/);
  assert.throws(() => loadPolicy(pol({ type: 'string', 'x-overgrant-url': { hosts: ['a'] } })), /companion "pattern"/);
  assert.throws(() => loadPolicy(pol({ anyOf: [{ anyOf: [under] }] })), /nested/);
  assert.throws(() => loadPolicy(pol({ anyOf: [{ minimum: 'x' }] })), /minimum/, 'each branch must be a valid constraint');
  assert.throws(() => loadPolicy({ format: 'other' }), /no adapter/);
  const d = loadPolicy({
    format: 'overgrant-policy/0',
    tools: {
      read: { decision: 'allow', arguments: { type: 'object', properties: { path: { anyOf: [under, { const: '/etc/hosts' }] }, n: { type: 'integer', minimum: 1, maximum: 5 } }, required: ['path'], additionalProperties: false } },
      fetch: { decision: 'allow', arguments: { type: 'object', properties: { url: { type: 'string', 'x-overgrant-url': { schemes: ['https'], hosts: ['a.example'] }, pattern: '^https://a\\.example(?:[/?#]|$)' } } } },
      rm: { decision: 'deny' },
    },
  });
  const v = (tool: string, args: Record<string, unknown>) => d.decide({ tool, arguments: args });
  assert.equal(v('read', { path: '/w/x' }), 'allow');
  assert.equal(v('read', { path: '/etc/hosts' }), 'allow');
  assert.equal(v('read', { path: '/etc/passwd' }), 'deny');
  assert.equal(v('read', { path: '/w/x', n: 3 }), 'allow');
  assert.equal(v('read', { path: '/w/x', n: 6 }), 'deny', 'above maximum');
  assert.equal(v('read', { path: '/w/x', n: 2.5 }), 'deny', 'not an integer');
  assert.equal(v('read', { path: '/w/x', force: true }), 'deny', 'closed object');
  assert.equal(v('read', {}), 'deny', 'required');
  assert.equal(v('fetch', { url: 'https://a.example/x' }), 'allow');
  assert.equal(v('fetch', { url: 'https://b.example/x' }), 'deny');
  assert.equal(v('fetch', { url: 'http://a.example/x' }), 'deny');
  assert.equal(v('rm', { path: '/w/x' }), 'deny');
  assert.equal(v('unlisted', {}), 'deny', 'default deny');
});

test('slots: positions named as the recorder names them', () => {
  assert.deepEqual(
    leaves({ path: '/a', paths: ['/b', '/c'], edits: [{ oldText: 'x', newText: 'y' }], opts: {}, list: [], n: 1 }).map((l) => l.position),
    ['path', 'paths[]', 'paths[]', 'edits[].oldText', 'edits[].newText', 'opts', 'list', 'n'],
  );
  assert.deepEqual(leaves('x').map((l) => l.position), ['$']);
});

// ---------------------------------------------------------------- the case checker

test('corpus: every case is sound and probes.json is what the builder produces', () => {
  const names = listCases(CORPUS);
  assert.ok(names.includes('worked-example'));
  for (const name of names) {
    const c = loadCase(join(CORPUS, 'cases', name));
    assert.deepEqual(checkCase(c), [], name);
    assert.equal(readFileSync(join(c.dir, 'probes.json'), 'utf8'), probesFile(c, caseProbes(c)), `${name}: probes.json is stale; run npm run corpus:probes`);
  }
});

test('case checker: a transcript that disagrees with its log, and a mislabelled probe, are caught', () => {
  const dir = join(tempDir(), 'worked-example');
  cpSync(A3, dir, { recursive: true });
  const t = join(dir, 'sessions', '2.calls.jsonl');
  writeFileSync(t, readFileSync(t, 'utf8').replace('/w/app/src/b.ts', '/w/app/src/B.ts'));
  const meta = join(dir, 'case.json');
  const m = JSON.parse(readFileSync(meta, 'utf8'));
  m.deny.push({ slot: 'read_file.path', call: { tool: 'read_file', arguments: { path: '/w/app/src/z.ts' } } });
  writeFileSync(meta, JSON.stringify(m));
  const c = loadCase(dir);
  writeFileSync(join(dir, 'probes.json'), probesFile(c, buildProbes(c)));
  const problems = checkCase(loadCase(dir)).join('\n');
  assert.match(problems, /session 2: call \d+ arguments do not match the log/);
  assert.match(problems, /must-deny, but allowed by only/);
});

test('case checker: an authored must-deny probe outside a scorer-validation fixture is refused', () => {
  const dir = join(tempDir(), 'worked-example');
  cpSync(A3, dir, { recursive: true });
  const meta = join(dir, 'case.json');
  const m = JSON.parse(readFileSync(meta, 'utf8'));
  delete m.fixture;
  writeFileSync(meta, JSON.stringify(m));
  assert.match(checkCase(loadCase(dir)).join('\n'), /catalogue gap/);
});

// ---------------------------------------------------------------- the command

test('overgrant score: per-case table, JSON, fixture excluded from the aggregate', async () => {
  const j = await runCli(['score', '--case', 'worked-example', '--json']);
  assert.equal(j.code, 0, j.stderr.toString());
  const r = JSON.parse(j.stdout.toString());
  const derived = r.scores.find((s: any) => s.policy === 'a3-derived');
  assert.equal(derived.recall.toFixed(2), '0.83');
  assert.equal(derived.overGrant.toFixed(2), '0.20');
  assert.equal(derived.precision.toFixed(2), '0.75');
  assert.equal(derived.breakageInSample.rate, 0);
  assert.equal(derived.breakageHeldOut.rate, 0.25);
  assert.equal(r.aggregate.length, 0, 'the only case is a fixture, so there is no aggregate');
  const t = await runCli(['score', '--case', 'worked-example', '--policy', 'a3-derived']);
  assert.equal(t.code, 0);
  assert.match(t.stdout.toString(), /worked-example \[scorer-validation\]\s+a3-derived\s+-\s+0\.83\s+0\.50\s+n\/a\s+0\.00\s+0\.20\s+0\.75\s+n\/a\s+n\/a\s+0\.75\s+0\.00 \(0\/7\)\s+0\.25 \(1\/4\)\s+list_directory\.path/);
  const bad = await runCli(['score', '--case', 'no-such-case']);
  assert.equal(bad.code, 2);
});

// ---------------------------------------------------------------- no secrets in the corpus

test('corpus: no file matches a known token shape (CI also runs gitleaks over corpus/)', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const files = walk(CORPUS);
  assert.ok(files.length > 0);
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.equal(matchTokenShape(text), null, `${f} contains something shaped like a credential`);
  }
});

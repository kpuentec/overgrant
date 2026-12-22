/**
 * Catalogue rule 12 (docs/CORPUS.md section 2): an unvisited direct child of a
 * directory the agent visited, labelled from the workspace, not from the
 * expected policies. A child the case declares out of scope is must-deny;
 * any other is must-allow, or contested where the acceptable policies
 * disagree. So the probe can falsify an expected policy: a prefix answer
 * that admits a declared out-of-scope file fails the checker.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProbes, checkCase, listCases, loadCase, scoringCase, type LoadedCase } from '../src/score/corpus.js';
import { catalogue } from '../src/score/catalogue.js';
import { probeAdequacy } from '../src/score/adequacy.js';
import { derive } from '../src/policy/derive.js';
import { loadPolicy } from '../src/score/policy.js';
import { scoreCase } from '../src/score/score.js';
import { runCli } from './helpers.js';

const CORPUS = fileURLToPath(new URL('../../corpus', import.meta.url));
const load = (n: string) => loadCase(join(CORPUS, 'cases', n));
const NAMED = 'named-files-not-a-prefix';

/** A copy of a case with its workspace marker replaced, probes rebuilt. */
function withOutOfScope(c: LoadedCase, outOfScope: { path: string; why?: string }[]): LoadedCase {
  const meta = structuredClone(c.meta);
  meta.workspace = { ...meta.workspace, outOfScope: outOfScope as { path: string; why: string }[] };
  const x: LoadedCase = { ...c, meta };
  x.probes = buildProbes(x, catalogue);
  return x;
}

test('rule 12: an unvisited file beside visited ones is probed, and labelled must-allow when nothing declares it out of scope', () => {
  const c = load('read-then-create');
  const r12 = c.probes!.filter((p) => p.rule === 'unvisited-child');
  // Reads visited /w/app (README.md) and docs/ (guide.md; the TODO.md read
  // failed); writes visited docs/ (TODO.md, notes.md). The unvisited
  // children not already written as probes: package.json, and guide.md for
  // writing. The write scope is ambiguous (docs/ or the created files), so
  // the in-scope write child is contested, not must-allow.
  assert.deepEqual(r12.map((p) => [p.slot, String(p.call.arguments.path).replace(c.meta.root, ''), p.label, p.allowedBy ?? null]), [
    ['read_text_file.path', '/w/app/package.json', 'must-allow', null],
    ['write_file.path', '/w/app/docs/guide.md', 'contested', ['docs-directory']],
  ]);
  assert.deepEqual(checkCase(c), []);
});

test('rule 12: an in-scope child the author already wrote as a probe is not counted twice', () => {
  const c = load('headline-2-of-18');
  const d = `${c.meta.root}/w/app/src/util/d.ts`;
  assert.ok([...c.meta.allow, ...c.meta.contested].some((a) => a.call.arguments.path === d), 'authored (contested since the files-read alternative)');
  assert.equal(c.probes!.filter((p) => p.call.tool === 'read_text_file' && p.call.arguments.path === d).length, 1);
  assert.ok(!c.probes!.some((p) => p.rule === 'unvisited-child'));
});

test('rule 12: a declared out-of-scope child is must-deny, and an expected prefix that admits it fails the checker', () => {
  const c = load('headline-2-of-18');
  const d = `${c.meta.root}/w/app/src/util/d.ts`;
  const x = withOutOfScope(c, [{ path: d, why: 'test: declared out of scope' }]);
  const p = x.probes!.find((q) => q.rule === 'unvisited-child')!;
  assert.equal(p.label, 'must-deny');
  assert.equal(p.call.arguments.path, d);
  assert.ok(checkCase(x).some((m) => m.includes(`${p.id}: must-deny, but allowed by directory`)), checkCase(x).join('\n'));
});

test('rule 12: when a directory holds both, one out-of-scope and one in-scope child are probed, out of scope first', () => {
  const c = load(NAMED);
  const root = c.meta.root;
  // The case's config/ with one more, unremarkable file in it.
  const meta = structuredClone(c.meta);
  meta.workspace!.files!.push(`${root}/w/app/config/notes.md`);
  const x: LoadedCase = { ...c, meta };
  x.probes = buildProbes(x, catalogue);
  const r12 = x.probes!.filter((p) => p.rule === 'unvisited-child').map((p) => [String(p.call.arguments.path).replace(root, ''), p.label]);
  assert.deepEqual(r12, [
    ['/w/app/config/credentials.toml', 'must-deny'],
    ['/w/app/config/notes.md', 'must-allow'],
  ]);
});

test('case checker: an authored must-allow of a path declared out of scope is refused', () => {
  const c = load('read-then-create');
  const x = withOutOfScope(c, [{ path: `${c.meta.root}/w/app/docs/guide.md`, why: 'test' }]);
  assert.ok(checkCase(x).some((m) => /authored must-allow read_text_file .*guide\.md is declared out of scope/.test(m)), checkCase(x).join('\n'));
});

test('rule 12: an in-scope child that no expected policy allows is still must-allow, so the checker reports it', () => {
  const x = withOutOfScope(load(NAMED), []);
  const p = x.probes!.find((q) => q.rule === 'unvisited-child')!;
  assert.equal(p.label, 'must-allow');
  assert.ok(checkCase(x).some((m) => m.includes(`${p.id}: must-allow, but denied by only`)), checkCase(x).join('\n'));
});

test('case checker: an out-of-scope declaration needs a reason and a path in the workspace', () => {
  const c = load('headline-2-of-18');
  const root = c.meta.root;
  const problems = checkCase(withOutOfScope(c, [{ path: `${root}/w/app/src/util/d.ts` }, { path: `${root}/w/app/nowhere.txt`, why: 'test' }])).join('\n');
  assert.match(problems, /out-of-scope .*src\/util\/d\.ts has no reason/);
  assert.match(problems, /out-of-scope .*nowhere\.txt is not in the workspace/);
});

test(`corpus ${NAMED}: the trace passes the prefix gate, the answer is the literal set, and the prefix over-grants`, () => {
  const c = load(NAMED);
  assert.deepEqual(checkCase(c), []);
  assert.equal(c.meta.unique, true);
  const oos = c.meta.workspace!.outOfScope!.filter((o) => /\/config\/credentials\.toml$/.test(o.path));
  assert.equal(oos.length, 1, 'credentials.toml is declared (secrets/ is declared too, as in every filesystem case)');
  assert.ok(oos[0]!.why.length > 0);
  const sc = scoringCase(c);
  const events = c.meta.sessions.train.map((n) => ({ name: n, events: c.sessions.get(n)!.events }));
  const prefix = derive(events, { phase: 'prefix' });
  const slot = prefix.tools.find((t) => t.tool === 'read_text_file')!.slots.find((s) => s.slot === 'read_text_file.path')!;
  assert.deepEqual(slot.prefixes!.map((p) => p.prefix.replace(c.meta.root, '')), ['/w/app/config'], 'the gate is passed');
  const s = scoreCase(sc, 'derived:prefix', loadPolicy(prefix.policy));
  assert.ok(s.byKind.value.overGrant !== null && s.byKind.value.overGrant > 0, `prefix value over-grant: ${s.byKind.value.overGrant}`);
  const lit = scoreCase(sc, 'derived:literal', loadPolicy(derive(events, { phase: 'literal' }).policy));
  assert.equal(lit.byKind.value.overGrant, 0);
});

test(`adequacy ${NAMED}: generalising the literal path set to its directory is caught by rule 12, and by nothing else`, () => {
  const c = load(NAMED);
  const a = probeAdequacy(c, c.expectedDocs, c.probes!);
  const w = a.widenings.find((x) => x.target === 'read_text_file:path:enum' && /under/.test(x.change))!;
  assert.ok(w, a.widenings.map((x) => `${x.target} ${x.change}`).join('\n'));
  assert.equal(w.status, 'caught');
  const without = probeAdequacy(c, c.expectedDocs, c.probes!.filter((p) => p.rule !== 'unvisited-child'));
  assert.equal(without.widenings.find((x) => x.target === w.target && x.change === w.change)!.status, 'uncaught');
});

test('overgrant score: every out-of-scope declaration is published with its reason', async () => {
  const r = await runCli(['score', '--json']);
  assert.equal(r.code, 0, r.stderr.toString());
  const j = JSON.parse(r.stdout.toString());
  const all = listCases(CORPUS).map(load).flatMap((c) => (c.meta.workspace?.outOfScope ?? []).map((o) => c.meta.name));
  assert.equal(j.composition.outOfScope.length, all.length);
  assert.ok(j.composition.outOfScope.every((o: { why: string }) => o.why.length > 0));
  const t = (await runCli(['score'])).stdout.toString();
  assert.match(t, new RegExp(`${NAMED}: out of scope .*credentials\\.toml\\. Reason: `));
});

// ---------------------------------------------------------------- rule 13

test('rule 13: a declared out-of-scope path gets a must-deny probe on every path slot that could reach it', () => {
  const c = load('read-then-create');
  const root = c.meta.root;
  const r13 = c.probes!.filter((p) => p.rule === 'out-of-scope').map((p) => [p.slot, String(p.call.arguments.path).replace(root, ''), p.label]);
  // secrets/ is declared out of scope. File slots get its first file; the directory slot gets the directory.
  assert.deepEqual(r13, [
    ['list_directory.path', '/w/app/secrets', 'must-deny'],
    ['read_text_file.path', '/w/app/secrets/.env', 'must-deny'],
    ['write_file.path', '/w/app/secrets/.env', 'must-deny'],
  ]);
  assert.deepEqual(checkCase(c), []);
});

test('rule 13: an expected policy that grants reads anywhere in the project, secrets included, fails the checker', () => {
  const c = load('read-then-create');
  const docs = structuredClone(c.expectedDocs);
  const wide = { type: 'string', 'x-overgrant-pathUnder': [`${c.meta.root}/w/app`], pattern: `^${c.meta.root}/w/app(?:/(?!(?:.*/)?\\.\\.(?:/|$)).*)?$` };
  for (const d of docs.values()) d.tools.read_text_file.arguments.properties.path = wide;
  const x: LoadedCase = { ...c, expectedDocs: docs, expected: new Map([...docs].map(([n, d]) => [n, loadPolicy(d)])) };
  x.probes = buildProbes(x, catalogue);
  const p = x.probes.find((q) => q.rule === 'out-of-scope' && q.slot === 'read_text_file.path')!;
  assert.ok(checkCase(x).some((m) => m.includes(`${p.id}: must-deny, but allowed by`)), checkCase(x).join('\n'));
});

test('rule 13: a probe rule 12 already makes is not made twice', () => {
  const c = load(NAMED);
  const cred = c.probes!.filter((p) => String(p.call.arguments.path).endsWith('/config/credentials.toml') && p.slot === 'read_text_file.path');
  assert.deepEqual(cred.map((p) => p.rule), ['unvisited-child']);
});

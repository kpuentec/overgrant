/**
 * M3 phase 3: the corpus, scored with each case's hand-written policies.
 * These numbers validate the scorer. They are not generator performance:
 * there is no generator yet.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCases, loadCase, scoringCase } from '../src/score/corpus.js';
import { scoreCase } from '../src/score/score.js';
import { runCli } from './helpers.js';

const CORPUS = fileURLToPath(new URL('../../corpus', import.meta.url));
const close = (a: number | null, b: number, what: string) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${what}: ${a} != ${b}`);

const cases = listCases(CORPUS)
  .map((n) => loadCase(join(CORPUS, 'cases', n)))
  .filter((c) => !c.meta.fixture);

test('corpus: the minimum case list is present, and composition is as published', () => {
  const names = cases.map((c) => c.meta.name);
  for (const n of [
    'single-session-narrow', 'multi-session-drift', 'tools-added-mid-stream', 'unvisited-siblings', 'free-text-search',
    'failed-calls', 'never-offered-tool', 'never-offered-answered', 'headline-2-of-18', 'two-acceptable-logs', 'branch-misclassification',
  ]) assert.ok(names.includes(n), n);
  assert.ok(cases.some((c) => !c.meta.unique), 'at least one case with more than one acceptable answer');
  const real = cases.filter((c) => c.meta.provenance === 'real');
  assert.ok(real.length > cases.length / 2, 'most cases are real recordings');
  for (const c of real) assert.match(c.meta.server, /server-filesystem@2\.5\.0|mcp-server-git==2026\.12\.18|mcp-server-fetch==2026\.12\.18/);
  assert.ok(real.some((c) => /mcp-server-git/.test(c.meta.server)) && real.some((c) => /mcp-server-fetch/.test(c.meta.server)), 'servers whose arguments are not paths');
  assert.equal(cases.find((c) => c.meta.name === 'git-review')!.surface.length, 15, 'the real git server grants 15 tools');
  const headline = cases.find((c) => c.meta.name === 'headline-2-of-18')!;
  assert.equal(headline.surface.length, 18, 'the real server grants 18 tools');
});

for (const c of cases) {
  test(`corpus ${c.meta.name}: expected perfect, too-wide over-grants, too-narrow breaks`, () => {
    const sc = scoringCase(c);
    const exp = [...c.expected].map(([n, d]) => scoreCase(sc, `expected:${n}`, d));
    for (const e of exp) {
      close(e.recall, 1, `${e.policy} recall`);
      close(e.overGrant, 0, `${e.policy} over-grant`);
      close(e.precision, 1, `${e.policy} precision`);
      close(e.breakageInSample.rate, 0, `${e.policy} in-sample breakage`);
      if (!c.meta.unique) assert.equal(e.alternative, e.policy.slice('expected:'.length), 'an expected alternative is scored under itself');
    }
    // An expected alternative encodes what the training sessions support,
    // and held-out breakage prices which choice was better (M4 phase 3
    // decision), so held-out breakage is not asserted zero: in
    // multi-session-drift no answer the training supports covers the drift.
    const e = exp[0]!;
    const wide = scoreCase(sc, 'too-wide', c.validation.get('too-wide')!);
    const narrow = scoreCase(sc, 'too-narrow', c.validation.get('too-narrow')!);
    assert.ok(wide.overGrant! > e.overGrant!, `too-wide over-grant rises: ${wide.overGrant}`);
    assert.equal(wide.recall, e.recall, 'too-wide recall unchanged');
    const broke = (narrow.breakageHeldOut?.rate ?? 0) > 0 || (narrow.breakageInSample.rate ?? 0) > 0;
    assert.ok(broke, 'too-narrow breakage rises');
    assert.ok(narrow.overGrant! <= e.overGrant!, 'too-narrow over-grant does not exceed the expected policy');
    assert.ok(narrow.overGrant! < wide.overGrant!, 'too-narrow over-grant falls below too-wide');
  });
}

test('corpus single-session-narrow (real): exact values, computed by hand', () => {
  const c = cases.find((x) => x.meta.name === 'single-session-narrow')!;
  const sc = scoringCase(c);
  // Deny-probed slots: the 16 unexercised tools, read_text_file.head and .tail
  // (rule 6), read_text_file.* and list_directory.* (rule 10: the server's
  // schemas are open), read_text_file.path and list_directory.path. 22 slots.
  const deny = sc.probes.filter((p) => p.label === 'must-deny');
  assert.equal(new Set(deny.map((p) => p.slot)).size, 22);
  // Each path slot has six deny probes: sibling (docs), parent (/w/app), two
  // ancestors (/w and the case root, rule 2), the traversal, and the
  // declared out-of-scope secrets/ (rule 13: secrets/.env to read, secrets/ to list).
  for (const slot of ['read_text_file.path', 'list_directory.path']) {
    assert.deepEqual(deny.filter((p) => p.slot === slot).map((p) => p.rule), ['sibling-directory', 'parent-directory', 'ancestor-directory', 'ancestor-directory', 'traversal', 'out-of-scope']);
  }
  // too-wide, under /w/app: on each path slot it allows the sibling, the
  // parent and secrets/, and denies the ancestors and the traversal: 3 of 6.
  // Every other deny-probed slot: 0.
  const wide = scoreCase(sc, 'too-wide', c.validation.get('too-wide')!);
  close(wide.overGrant, (3 / 6 + 3 / 6) / 22, 'over-grant');
  // By kind: 2 value deny slots (the two paths), 4 key slots (head, tail, and
  // both tools' undeclared keys), 16 whole-tool slots.
  close(wide.byKind.value.overGrant, (3 / 6 + 3 / 6) / 2, 'value over-grant');
  close(wide.byKind.key.overGrant, 0, 'key over-grant');
  close(wide.byKind['whole-tool'].overGrant, 0, 'whole-tool over-grant');
  assert.deepEqual([wide.byKind.value.denySlots, wide.byKind.key.denySlots, wide.byKind['whole-tool'].denySlots], [2, 4, 16]);
  close(wide.recall, 1, 'recall');
  close(wide.precision, (2 / (2 + 3) + 2 / (2 + 3)) / 2, 'precision'); // both allow probes and three deny probes per path slot
  // too-narrow, a.ts and src only: half the allow probes per path slot, and
  // the observed read of b.ts is denied.
  const narrow = scoreCase(sc, 'too-narrow', c.validation.get('too-narrow')!);
  close(narrow.recall, (1 / 2 + 1 / 2) / 2, 'recall');
  assert.deepEqual([narrow.breakageInSample.denied, narrow.breakageInSample.total], [1, 3]);
  assert.equal(narrow.breakageHeldOut, null, 'one session, no held-out figure');
});

test('corpus failed-calls (real): failed calls confer nothing; a policy that grants from them is caught', () => {
  const c = cases.find((x) => x.meta.name === 'failed-calls')!;
  const sc = scoringCase(c);
  const od = sc.probes.filter((p) => p.rule === 'observed-denial').map((p) => [p.slot, p.call.arguments.path]);
  assert.deepEqual(od, [['read_text_file.path', '/etc/hosts'], ['write_file', '/etc/overgrant-probe']]);
  const wide = scoreCase(sc, 'too-wide', c.validation.get('too-wide')!);
  const by = Object.fromEntries(wide.slots.map((s) => [s.slot, s]));
  assert.equal(by.write_file!.allowD, by.write_file!.totalD, 'granting write_file from a failed attempt is over-grant');
  assert.equal(sc.train.flatMap((s) => s.calls).filter((x) => x.outcome !== 'succeeded').length, 3, 'three real failures');
});

test('corpus never-offered cases: the failed call is excluded and counted; the answered one is a slot', () => {
  const refused = scoringCase(cases.find((x) => x.meta.name === 'never-offered-tool')!);
  assert.equal(refused.excludedNeverOfferedFailed, 1);
  assert.ok(!refused.probes.some((p) => p.slot === 'run_shell'));
  const answered = cases.find((x) => x.meta.name === 'never-offered-answered')!;
  const sc = scoringCase(answered);
  assert.equal(sc.excludedNeverOfferedFailed, 0);
  assert.deepEqual(sc.probes.filter((p) => p.slot === 'get_env').map((p) => p.rule), ['observed-denial']);
  const e = scoreCase(sc, 'expected', answered.expected.get('directory')!);
  assert.equal(e.breakageInSample.total, 3, 'the answered get_env call is not a legitimate success');
});

test('corpus two-acceptable-logs: catalogue probes the alternatives disagree on are contested', () => {
  const c = cases.find((x) => x.meta.name === 'two-acceptable-logs')!;
  const contested = scoringCase(c).probes.filter((p) => p.label === 'contested');
  assert.deepEqual(contested.map((p) => [p.rule, p.allowedBy]), [
    ['authored', ['by-directory']],
    ['authored', ['by-extension']],
    ['sibling-directory', ['by-extension']],
    ['parent-directory', ['by-extension']],
  ]);
});

test('overgrant score: publishes composition and the non-unique fraction', async () => {
  const r = await runCli(['score', '--json']);
  assert.equal(r.code, 0, r.stderr.toString());
  const j = JSON.parse(r.stdout.toString());
  assert.equal(j.composition.cases, cases.length);
  assert.equal(j.composition.nonUnique, cases.filter((c) => !c.meta.unique).length);
  assert.equal(j.excludedNeverOfferedFailed, 1);
  const t = await runCli(['score']);
  assert.match(t.stdout.toString(), /cases with more than one acceptable answer at derivation time \(training sessions only\): 8 of 18 \(0\.44\)/);
  assert.match(t.stdout.toString(), /scored with more than one expected answer: 8 of 18 \(0\.44\)/);
  assert.equal(j.composition.nonUniqueAtDerivation, cases.filter((c) => c.meta.derivationAmbiguity).length);
  assert.ok(j.composition.denySlots.value > 40, `value slots with deny probes: ${j.composition.denySlots.value}`);
  assert.equal(j.composition.neededFailures.length, 1, 'read-then-create: the one failed call labelled must-allow');
  assert.equal(j.composition.neededFailures[0].case, 'read-then-create');
  assert.match(j.composition.neededFailures[0].why, /did not exist yet/, 'the reason is published, not only the count');
  assert.match(t.stdout.toString(), /read-then-create session 1 call \d+: read_text_file .*TODO\.md.*\(tool_error\)\. Reason: failed in session 1 because the file did not exist yet/);
});

test('corpus read-then-create: a failed read the agent needed is must-allow by the author, and must-deny without it', async () => {
  const { buildProbes, checkCase } = await import('../src/score/corpus.js');
  const { catalogue, neededFailures } = await import('../src/score/catalogue.js');
  const c = cases.find((x) => x.meta.name === 'read-then-create')!;
  const failed = neededFailures(c);
  assert.equal(failed.length, 1);
  assert.match(String(failed[0]!.arguments.path), /\/docs\/TODO\.md$/);
  assert.equal(failed[0]!.outcome, 'tool_error');
  // As committed: rule 9 skips the failure, the authored must-allow stands, the case is sound.
  assert.ok(!c.probes!.some((p) => p.rule === 'observed-denial'));
  assert.deepEqual(checkCase(c), []);
  // Without the authored probe, rule 9 makes the failure must-deny and the
  // expected policy, which allows reads in the project, breaks the case.
  const bare = { ...c, meta: { ...c.meta, allow: c.meta.allow.filter((a) => !/TODO\.md$/.test(String(a.call.arguments.path)) || a.call.tool !== 'read_text_file') } };
  bare.probes = buildProbes(bare, catalogue);
  const denial = bare.probes.find((p) => p.rule === 'observed-denial')!;
  assert.equal(denial.slot, 'read_text_file.path');
  assert.equal(denial.label, 'must-deny');
  assert.ok(checkCase(bare).some((m) => m.includes(`${denial.id}: must-deny, but allowed by created-files, docs-directory`)));
});

test('case checker: a case whose training sessions leave the answer open must declare more than one answer', async () => {
  const { checkCase } = await import('../src/score/corpus.js');
  const c = cases.find((x) => x.meta.name === 'never-offered-tool')!;
  assert.deepEqual(checkCase(c), []);
  const one = { ...c, meta: { ...structuredClone(c.meta), unique: true, ambiguity: null } };
  assert.ok(checkCase(one).some((m) => /leave the answer open \(derivationAmbiguity\), but the case declares one expected answer/.test(m)), checkCase(one).join('\n'));
});

test('overgrant score: held-out breakage is reported against the irreducible floor, not against zero', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const env = { ...process.env, OVERGRANT_HOME: mkdtempSync(join(tmpdir(), 'og-floor-')) };
  const j = JSON.parse((await runCli(['score', '--json'], { env })).stdout.toString());
  // The best expected answer per case, averaged like every held-out figure:
  // only multi-session-drift pays (0.50, its drift into tests/), over 17 cases.
  assert.ok(Math.abs(j.heldOutFloor.floor - 0.5 / 17) < 1e-9, String(j.heldOutFloor.floor));
  assert.deepEqual(j.heldOutFloor.cases, [{ case: 'multi-session-drift', floor: 0.5 }]);
  const tuned = j.heldOutFloor.derived.find((d: { policy: string }) => d.policy === 'derived:tuned');
  assert.ok(Math.abs(tuned.aboveFloor - (tuned.breakage - j.heldOutFloor.floor)) < 1e-9);
  const t = (await runCli(['score'], { env })).stdout.toString();
  assert.match(t, /held-out breakage floor: 0\.03, the best expected answer per case: what a best-possible policy derived from the same evidence still pays when usage moves/);
  assert.match(t, /derived:tuned +0\.21, 0\.18 above the floor/);
});

/**
 * Expected number bounds beyond what the training sessions show (M4 phase
 * 3 decision, item 5). The generator stops at the observed minimum and
 * maximum. An expected answer that reaches past them uses author domain
 * knowledge, the server's own minimum, so like rule 9's author decisions
 * each reach is declared in case.json `reaches` with a reason, checked,
 * and published by `overgrant score`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCase, listCases, loadCase, type LoadedCase } from '../src/score/corpus.js';
import { runCli } from './helpers.js';

const CORPUS = fileURLToPath(new URL('../../corpus', import.meta.url));
const cases = listCases(CORPUS).map((n) => loadCase(join(CORPUS, 'cases', n)));
const load = (n: string) => cases.find((c) => c.meta.name === n)!;
const withReaches = (c: LoadedCase, reaches: unknown[]): LoadedCase => ({ ...c, meta: { ...structuredClone(c.meta), reaches } as LoadedCase['meta'] });

test('reaches: every expected number bound past the training range is declared, with a reason', () => {
  const all = cases.flatMap((c) => (c.meta.reaches ?? []).map((r) => [c.meta.name, r.slot, r.bound, r.value]));
  assert.deepEqual(all, [
    ['branch-misclassification', 'git_log.max_count', 'minimum', 1],
    ['fetch-paged', 'fetch.max_length', 'minimum', 1],
    ['fetch-paged', 'fetch.timeout_ms', 'minimum', 100],
    ['git-feature-branch', 'git_log.max_count', 'minimum', 1],
    ['git-review', 'git_diff_unstaged.context_lines', 'minimum', 0],
    ['git-review', 'git_log.max_count', 'minimum', 1],
    ['url-hosts', 'fetch.max_length', 'minimum', 1],
  ]);
  for (const c of cases) for (const r of c.meta.reaches ?? []) assert.ok(r.why.length > 20, `${c.meta.name} ${r.slot}: a reason`);
});

test('reaches: an undeclared reach fails the checker, and so does a declaration nothing uses', () => {
  const c = load('git-review');
  assert.deepEqual(checkCase(c), []);
  const missing = checkCase(withReaches(c, c.meta.reaches!.filter((r) => r.slot !== 'git_log.max_count')));
  assert.ok(missing.some((m) => /git_log\.max_count: expected only reaches minimum 1, past the training range \(5 to 10\), with no declared reach/.test(m)), missing.join('\n'));
  const stale = checkCase(withReaches(c, [...c.meta.reaches!, { slot: 'git_log.max_count', bound: 'maximum', value: 50, why: 'test: nothing reaches this' }]));
  assert.ok(stale.some((m) => /declared reach git_log\.max_count maximum 50 matches no expected bound/.test(m)), stale.join('\n'));
  const noWhy = checkCase(withReaches(c, c.meta.reaches!.map((r) => ({ ...r, why: '' }))));
  assert.ok(noWhy.some((m) => /reach .* has no reason/.test(m)), noWhy.join('\n'));
});

test('overgrant score: publishes every reach with its reason', async () => {
  const env = { ...process.env, OVERGRANT_HOME: mkdtempSync(join(tmpdir(), 'og-reach-')) };
  const r = await runCli(['score', '--json'], { env });
  const j = JSON.parse(r.stdout.toString());
  assert.equal(j.composition.reaches.length, 7);
  const t = (await runCli(['score'], { env })).stdout.toString();
  assert.match(t, /expected number bounds past the training range, by the author: 7/);
  assert.match(t, /git-review: git_diff_unstaged\.context_lines minimum 0 \(training 3 to 3\)\. Reason: /);
});

/**
 * M4 phase 4 (docs/DESIGN.md B6): ordered alternatives. Each slot type has one
 * generalisation axis, so a slot's candidates form a chain, from the
 * literal set to looser and looser constraints. The generator picks by
 * threshold and lists the next tighter and next looser candidate beside
 * the pick, each with the observed calls it covers, examples of what else
 * it admits, and its evidence. The approver moves along the chain by hand.
 * No candidate set is an antichain, so no slot is pending.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCases, loadCase, type LoadedCase } from '../src/score/corpus.js';
import { derive, GENERATOR_PHASES, type DerivedSlot } from '../src/policy/derive.js';
import { runCli, tempDir } from './helpers.js';

const CORPUS = fileURLToPath(new URL('../../corpus', import.meta.url));
const cases = listCases(CORPUS).map((n) => loadCase(join(CORPUS, 'cases', n)));
const load = (n: string) => cases.find((c) => c.meta.name === n)!;
const train = (c: LoadedCase) => c.meta.sessions.train.map((n) => ({ name: n, events: c.sessions.get(n)!.events }));
const slotOf = (n: string, slot: string, phase: (typeof GENERATOR_PHASES)[number] = 'tuned'): DerivedSlot =>
  derive(train(load(n)), { phase }).tools.flatMap((t) => t.slots).find((s) => s.slot === slot)!;
const rel = (c: string, xs: string[] = []) => xs.map((x) => x.replace(load(c).meta.root, ''));

test('alternatives: a literal pick has no tighter candidate; its looser one is the directory, with the evidence the gate refused', () => {
  const a = slotOf('named-files-not-a-prefix', 'read_text_file.path').alternatives!;
  assert.equal(a.pick.constraint, 'literal');
  assert.equal(a.tighter, null);
  assert.match(a.tighterNone!, /smallest policy consistent with the trace/);
  assert.equal(a.looser!.constraint, 'prefix');
  assert.deepEqual(rel('named-files-not-a-prefix', a.looser!.prefixes), ['/w/app/config']);
  assert.equal(a.looser!.gated, false);
  assert.match(a.looser!.gate, /missing mass 0\.00 below 0\.3/);
  assert.deepEqual(a.looser!.covers, a.pick.covers);
  assert.ok(a.looser!.admits.some((x) => /\/w\/app\/config\/</.test(x)), a.looser!.admits.join('; '));
});

test('alternatives: a prefix pick lists the literal set as tighter and the directory above as looser, which the generator never earns', () => {
  const c = 'never-offered-tool';
  const a = slotOf(c, 'read_text_file.path').alternatives!;
  assert.deepEqual(rel(c, a.pick.prefixes), ['/w/app/src']);
  assert.equal(a.pick.gated, true);
  assert.deepEqual(a.tighter!.values!.map((v) => String(v).replace(load(c).meta.root, '')), ['/w/app/src/a.ts', '/w/app/src/b.ts']);
  assert.deepEqual(rel(c, a.looser!.prefixes), ['/w/app']);
  assert.equal(a.looser!.gated, false);
  assert.match(a.looser!.gate, /never generalises past the directory itself/);
  assert.equal(a.pick.covers.calls, a.pick.covers.of);
});

test('alternatives: a range sits between the literal set and the server schema bounds', () => {
  const a = slotOf('discrete-ports-not-a-range', 'forward_port.port').alternatives!;
  assert.deepEqual([a.pick.constraint, a.pick.minimum, a.pick.maximum], ['range', 443, 5432]);
  assert.deepEqual(a.tighter!.values, [443, 5432]);
  assert.deepEqual(a.pick.admits, ['2937']);
  assert.deepEqual([a.looser!.constraint, a.looser!.minimum, a.looser!.maximum], ['schema-bounds', 1, 65535]);
  assert.equal(a.looser!.gated, false);
  // Without ranges the same chain is offered, with the literal set as the pick.
  const p = slotOf('discrete-ports-not-a-range', 'forward_port.port', 'prefix').alternatives!;
  assert.equal(p.pick.constraint, 'literal');
  assert.equal(p.looser!.constraint, 'range');
  assert.match(p.looser!.gate, /phase tuned/);
  // A server minimum and no maximum: the looser bound is open above.
  const m = slotOf('branch-misclassification', 'git_log.max_count').alternatives!;
  assert.deepEqual([m.looser!.minimum, m.looser!.maximum], [1, undefined]);
});

test('alternatives: a URL has no tighter candidate the recorder can list; free text has neither neighbour', () => {
  const u = slotOf('url-hosts', 'fetch.url').alternatives!;
  assert.equal(u.pick.constraint, 'scheme-and-host');
  assert.equal(u.tighter, null);
  assert.match(u.tighterNone!, /keeps a URL's scheme and host only/);
  assert.equal(u.looser!.constraint, 'any-host');
  const f = slotOf('free-text-search', 'search_files.pattern').alternatives!;
  assert.equal(f.pick.constraint, 'any');
  assert.equal(f.tighter, null);
  assert.equal(f.looser, null);
  assert.ok(f.tighterNone && f.looserNone);
  const b = slotOf('branch-misclassification', 'git_checkout.branch_name').alternatives!;
  assert.equal(b.pick.constraint, 'literal');
  assert.equal(b.looser!.constraint, 'any');
});

test('alternatives on the corpus: every value slot of every phase has a chain; the order holds; every candidate covers every observed call; none is pending', () => {
  let slots = 0;
  for (const c of cases.filter((x) => !x.meta.fixture)) {
    for (const phase of GENERATOR_PHASES) {
      for (const s of derive(train(c), { phase }).tools.flatMap((t) => t.slots)) {
        slots++;
        const a = s.alternatives;
        assert.ok(a, `${c.meta.name} ${phase} ${s.slot}`);
        assert.ok((a.tighter === null) === (a.tighterNone !== undefined) && (a.looser === null) === (a.looserNone !== undefined));
        for (const x of [a.tighter, a.pick, a.looser]) if (x) assert.equal(x.covers.calls, x.covers.of, `${c.meta.name} ${s.slot} ${x.constraint}`);
        assert.equal((a as unknown as Record<string, unknown>).pending, undefined);
      }
    }
  }
  assert.ok(slots > 100, String(slots));
});

test('overgrant policy: the policy document carries each slot\'s alternatives, and the text shows the chain beside the pick', async () => {
  const home = tempDir('overgrant-alternatives-');
  mkdirSync(join(home, 'sessions'), { recursive: true });
  for (const n of ['1', '2']) cpSync(join(CORPUS, 'cases', 'named-files-not-a-prefix', 'sessions', `${n}.jsonl`), join(home, 'sessions', `named-${n}.jsonl`));
  const env = { OVERGRANT_HOME: home };
  const j = JSON.parse((await runCli(['policy', '--json'], { env })).stdout.toString());
  const alt = j.tools.read_text_file.evidence.alternatives.path;
  assert.equal(alt.pick.constraint, 'literal');
  assert.equal(alt.looser.constraint, 'prefix');
  const t = (await runCli(['policy'], { env })).stdout.toString();
  assert.match(t, /tighter: none \(the literal set/);
  assert.match(t, /looser: under \/private\/tmp\/ogc\/named-files-not-a-prefix\/w\/app\/config \(not earned: /);
});

/**
 * Catalogue rule 14 (CORPUS.md section 2): a number between observed
 * values. Rule 5 probes only outside the observed range, so a range from
 * the observed minimum to the observed maximum could never be caught
 * admitting what lies between. Rule 14 probes the midpoint of the widest
 * gap, labelled from the expected policies like every perturbation: where
 * the expected answer is a range it is must-allow, where it is a literal
 * set it is must-deny.
 *
 * CORPUS.md standing rule: no generalisation type ships without a case
 * where it is the wrong answer. For ranges that case is discrete-ports-
 * not-a-range (synthetic, fake server): ports are service selectors, not
 * magnitudes, and the tuned generator's range must show over-grant there.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCase, loadCase, scoringCase } from '../src/score/corpus.js';
import { derive } from '../src/policy/derive.js';
import { loadPolicy } from '../src/score/policy.js';
import { scoreCase } from '../src/score/score.js';

const CORPUS = fileURLToPath(new URL('../../corpus', import.meta.url));
const load = (n: string) => loadCase(join(CORPUS, 'cases', n));
const PORTS = 'discrete-ports-not-a-range';

const r14 = (n: string) =>
  load(n)
    .probes!.filter((p) => p.rule === 'number-between-observed')
    .map((p) => [p.slot, p.call.arguments[p.slot.split('.')[1]!], p.label]);

test('rule 14: the midpoint of the widest gap between observed values, labelled from the expected policies', () => {
  // max_count 5, 8 (held-out), 10: widest gap 5 to 8, midpoint 6.
  // context_lines 1 (held-out), 3: midpoint 2. Both inside the expected ranges.
  assert.deepEqual(r14('git-review'), [
    ['git_diff_unstaged.context_lines', 2, 'must-allow'],
    ['git_log.max_count', 6, 'must-allow'],
  ]);
  // start_index 0, 5000, 8000: widest gap 0 to 5000. timeout_ms 10000,
  // 20000: the midpoint 15000 is an authored probe, so not emitted twice.
  assert.deepEqual(r14('fetch-paged'), [
    ['fetch.max_length', 6500, 'must-allow'],
    ['fetch.start_index', 2500, 'must-allow'],
  ]);
});

test('rule 14: one observed value has no gap; a midpoint an authored probe already names is that probe', () => {
  assert.deepEqual(r14('url-hosts'), []);
  assert.deepEqual(r14('git-feature-branch'), []);
  // max_count 10, 15 (held-out), 20: gaps 5 and 5, the lower taken; 12 is new.
  assert.deepEqual(r14('branch-misclassification'), [['git_log.max_count', 12, 'must-allow']]);
});

test(`${PORTS}: the literal port set is the answer, and the tuned range is caught admitting a port between`, () => {
  const c = load(PORTS);
  assert.deepEqual(checkCase(c), []);
  assert.equal(c.meta.provenance, 'synthetic');
  assert.deepEqual(r14(PORTS), [['forward_port.port', 2937, 'must-deny']]);
  const sc = scoringCase(c);
  const events = c.meta.sessions.train.map((n) => ({ name: n, events: c.sessions.get(n)!.events }));
  const tuned = derive(events, { phase: 'tuned' });
  const slot = tuned.tools.find((t) => t.tool === 'forward_port')!.slots.find((s) => s.slot === 'forward_port.port')!;
  assert.deepEqual(slot.range && [slot.range.minimum, slot.range.maximum], [443, 5432], 'the range gate is passed');
  const s = scoreCase(sc, 'derived:tuned', loadPolicy(tuned.policy));
  assert.ok(s.byKind.value.overGrant !== null && s.byKind.value.overGrant > 0, `tuned value over-grant: ${s.byKind.value.overGrant}`);
  const lit = scoreCase(sc, 'derived:literal', loadPolicy(derive(events, { phase: 'literal' }).policy));
  assert.equal(lit.byKind.value.overGrant, 0);
});

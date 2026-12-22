/**
 * Catalogue rule 14 (docs/CORPUS.md section 2): a number between observed
 * values. Rule 5 probes only outside the observed range, so a range from
 * the observed minimum to the observed maximum could never be caught
 * admitting what lies between. Rule 14 probes the midpoint of the widest
 * gap, labelled from the expected policies like every perturbation: where
 * the expected answer is a range it is must-allow, where it is a literal
 * set it is must-deny.
 *
 * docs/CORPUS.md standing rule: no generalisation type ships without a case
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

test('rule 14: the midpoint of the widest gap between observed (training) values, an authored probe where the expected answer admits it', () => {
  // A generated perturbation every expected policy admits fails the checker
  // unless the author writes it as must-allow; the catalogue then does not
  // emit it twice. So inside an expected range rule 14 is authored.
  for (const [n, slot, v] of [['git-review', 'git_log.max_count', 7], ['fetch-paged', 'fetch.max_length', 6500], ['fetch-paged', 'fetch.start_index', 2500]] as const) {
    const c = load(n);
    assert.ok(c.meta.allow.some((a) => a.slot === slot && a.call.arguments[slot.split('.')[1]!] === v), `${n} ${slot} ${v} authored`);
    assert.deepEqual(r14(n), []);
    assert.deepEqual(checkCase(c), []);
  }
});

test('rule 14: one observed value has no gap', () => {
  assert.deepEqual(r14('url-hosts'), []);
  assert.deepEqual(r14('git-feature-branch'), []);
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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { generateSet, serializeSet, SET_FILE, SESSION_DAYS, type Scenario } from '../study/threshold/set.js';
import { studyCurve, CURVE_FILE } from '../study/threshold/curve.js';
import { parseSessionText } from '../src/report/parse.js';

const root = new URL('../../', import.meta.url).pathname;

test('threshold study: the committed set is what the generator produces', () => {
  const committed = gunzipSync(readFileSync(join(root, SET_FILE))).toString('utf8');
  assert.equal(committed, serializeSet(generateSet()), 'regenerate: node dist/study/threshold/curve.js --write');
});

test('threshold study: every scenario is labelled synthetic, at 3 to 6 training session-days, with varying child counts', () => {
  const set = generateSet();
  assert.deepEqual(SESSION_DAYS, [3, 4, 5, 6]);
  assert.deepEqual([...new Set(set.map((s) => s.trainSessionDays))].sort(), [3, 4, 5, 6]);
  assert.ok(new Set(set.map((s) => s.children)).size >= 3, 'child counts vary');
  for (const s of set) {
    assert.equal(s.provenance, 'synthetic');
    assert.equal(s.train.length, s.trainSessionDays);
    for (const text of [...s.train, s.heldOut]) {
      const p = parseSessionText('x.jsonl', text);
      assert.ok(p.session, 'a valid session log');
      assert.equal(p.unreadableLines, 0);
      assert.equal(p.session!.binding.profile, 'synthetic-threshold-study');
      assert.equal(p.session!.days.size, 1, 'one session per session-day');
    }
  }
});

test('threshold study: the training session-days of a scenario fall on distinct dates', () => {
  for (const s of generateSet()) {
    const days = new Set(s.train.map((t) => parseSessionText('x', t).session!.firstTs.slice(0, 10)));
    assert.equal(days.size, s.trainSessionDays);
  }
});

test('threshold study: the set is separate from the scored corpus', () => {
  const cases = readdirSync(join(root, 'corpus/cases'));
  assert.equal(cases.length, 19, 'corpus unchanged: 18 cases and the A3 fixture');
  assert.ok(!cases.some((c) => c.includes('study') || c.includes('threshold')));
  assert.ok(!SET_FILE.startsWith('corpus/'));
});

test('threshold study: the committed curve is what the set gives', () => {
  const committed = JSON.parse(readFileSync(join(root, CURVE_FILE), 'utf8'));
  assert.deepEqual(committed, JSON.parse(JSON.stringify(studyCurve(generateSet()))));
});

test('threshold study: the curve has both estimators, overall and per session-day count, with the sweep objective', () => {
  const c = studyCurve(generateSet());
  assert.equal(c.provenance, 'synthetic');
  for (const e of [c.overall.counts, c.overall.goodTuring]) {
    assert.ok(e.points.length > 2);
    assert.ok(e.optimum.index >= 0 && e.optimum.index < e.points.length);
  }
  assert.deepEqual(c.bySessionDays.map((x) => x.trainSessionDays), [3, 4, 5, 6]);
  // The floor point (no prefix) admits no must-deny probe and breaks on new children.
  const floor = c.overall.goodTuring.points.at(-1)!;
  assert.equal(floor.overGrantValue, 0);
  assert.ok(floor.breakageHeldOut! > 0);
});

test('threshold study: a closed directory (named files) is the case a wrong prefix shows up in', () => {
  const set: Scenario[] = generateSet();
  const closed = set.filter((s) => s.kind === 'closed');
  const open = set.filter((s) => s.kind !== 'closed');
  assert.ok(closed.length > 0 && open.length > 0);
  for (const s of closed) assert.ok(s.mustDeny.some((p) => p.endsWith('/credentials.toml')));
});

/** The CLI demo's renderer, on invented scenes. No process runs. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { castFile, svg, timeline, wrap, TIMING } from '../demo/cast.js';

const layout = { cols: 20, rows: 5 };

test('wrap splits at the width and keeps empty lines', () => {
  assert.deepEqual(wrap('a'.repeat(45), 20), ['a'.repeat(20), 'a'.repeat(20), 'a'.repeat(5)]);
  assert.deepEqual(wrap('', 20), ['']);
});

test('timeline: the command is typed after its comment, then the output appears, in order', () => {
  const tl = timeline([{ comment: 'step one', command: 'echo hi', output: 'hi\n' }], layout);
  const text = tl.lines.map((l) => l.map((c) => c.text).join(''));
  assert.deepEqual(text, ['$ # step one', '$ echo hi', 'hi']);
  const times = tl.lines.flat().map((c) => c.t);
  assert.deepEqual(times, [...times].sort((a, b) => a - b), 'revealed in time order');
  const [comment, command] = [tl.lines[0]!, tl.lines[1]!];
  assert.ok(command.length > 2, 'the command is typed in chunks, not shown at once');
  assert.equal(command[0]!.cls, 'prompt');
  assert.equal(comment[1]!.cls, 'comment');
});

test('timeline: output longer than the screen scrolls, and pauses once per page for reading', () => {
  const out = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n') + '\n';
  const tl = timeline([{ command: 'seq', output: out }], layout);
  assert.ok(tl.scroll.length > 0);
  const lastTop = tl.scroll[tl.scroll.length - 1]![1];
  assert.equal(lastTop, tl.lines.length - layout.rows, 'the last row ends at the bottom of the screen');
  const starts = tl.lines.map((l) => l[0]!.t);
  const gaps = starts.slice(1).map((t, i) => t - starts[i]!);
  assert.ok(gaps.some((g) => g >= TIMING.pageHoldMs), 'at least one page pause');
});

test('castFile is asciicast v2: a header line, then [seconds, "o", text] events', () => {
  const tl = timeline([{ command: 'echo hi', output: 'hi\n' }], layout);
  const [head, ...events] = castFile(tl, layout, 'demo').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual({ version: head.version, width: head.width, height: head.height, title: head.title }, { version: 2, width: 20, height: 5, title: 'demo' });
  assert.ok(events.every((e) => typeof e[0] === 'number' && e[1] === 'o' && typeof e[2] === 'string'));
  assert.equal(events.map((e) => e[2]).join(''), '$ echo hi\r\nhi\r\n');
});

test('svg: escaped text, one animation per revealed chunk, a loop of the timeline duration', () => {
  const tl = timeline([{ command: 'echo "<a> & b"', output: '<a> & b\n' }], layout);
  const s = svg(tl, layout, 'demo');
  assert.match(s, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.doesNotMatch(s.replace(/<[^>]*>/g, ''), /[<>]/, 'no raw angle bracket in text');
  assert.match(s, /&lt;a&gt; &amp; b/);
  const chunks = tl.lines.flat().filter((c) => c.t > 0).length;
  assert.equal((s.match(/@keyframes k\d+/g) ?? []).length, chunks);
  assert.match(s, new RegExp(`${(tl.duration / 1000).toFixed(2)}s step-end infinite`));
});

// A scene's exit status must not be lost in a pipe: a failing command
// before `| sed` once could have rendered a demo with an empty section.
test('a scene fails when any command in a pipeline fails, not only the last', async () => {
  const { runScene } = await import('../demo/shell.js');
  const opts = { cwd: process.cwd(), env: process.env };
  assert.equal(runScene('printf "a\\nb\\n" | sed -n 2p', opts), 'b\n');
  assert.throws(() => runScene('false | cat', opts), /demo command failed/);
  assert.throws(() => runScene('cat ./no-such-file-here | sed -n 1p', opts), /demo command failed/);
  assert.throws(() => runScene('exit 3', opts), /demo command failed \(3\)/);
});

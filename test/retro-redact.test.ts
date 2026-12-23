/** M5: retroactive redaction of a harness file written before redaction existed. Invented rows. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retroRedact } from '../bench/retro-redact.js';

test('the cap flag is taken from the stored length before redaction shortens it', () => {
  const tail = 'x'.repeat(470) + '\nexport SERVICE_API_TOKEN=s3cr3tvalue';
  assert.equal(tail.length >= 500, true);
  const { row } = retroRedact({ package: 'p', stderrTail: tail, failure: 'exited (1) before answering' }, 500, '2026-12-22');
  assert.equal(row.stderrAtCap, true);
  assert.ok((row.stderrTail as string).length < tail.length, 'redaction shortened it');
  assert.doesNotMatch(row.stderrTail as string, /s3cr3tvalue/);
  assert.equal(row.stderrRedactions, 1);
  assert.equal(row.stderrCap, 500);
  assert.equal(row.redactedRetroactively, '2026-12-22');
});

test('a row already processed is left alone, so the script can run twice', () => {
  const once = retroRedact({ package: 'p', stderrTail: 'api_key: v4lue', failure: null }, 500, '2026-12-22').row;
  const twice = retroRedact(once, 500, '2026-12-23');
  assert.deepEqual(twice.row, once);
});

test('the failure text is redacted too, and a row with no stderr gets a zero count', () => {
  const { row } = retroRedact({ package: 'p', failure: 'install failed (1): token=abc123def' }, 500, '2026-12-22');
  assert.doesNotMatch(row.failure as string, /abc123def/);
  assert.equal(row.stderrAtCap, undefined);
  const none = retroRedact({ package: 'q', failure: null }, 500, '2026-12-22').row;
  assert.equal(none.stderrRedactions, 0);
});

test('the review shows each replacement by description and context, never the value', async () => {
  const { reviewLines } = await import('../bench/review-redactions.js');
  const { row } = retroRedact({ package: 'p', failedAt: 'responded to initialize', stderrTail: 'boot\nexport SERVICE_API_TOKEN=s3cr3tvalue\nfatal', failure: null }, 500, '2026-12-22');
  const lines = reviewLines(row);
  assert.match(lines.join('\n'), /assignment SERVICE_API_TOKEN: 11 chars, digit\+lower/);
  assert.match(lines.join('\n'), /SERVICE_API_TOKEN=<redacted>/);
  assert.doesNotMatch(lines.join('\n'), /s3cr3tvalue/);
  assert.deepEqual(reviewLines({ package: 'q', stderrRedactions: 0 }), []);
});

test('the review also reads the writable attempt, kept beside the read-only one since 2026-12-23', async () => {
  const { reviewLines } = await import('../bench/review-redactions.js');
  const row = { package: 'w', failedAt: 'responded to initialize', stderrRedactions: 0, stderrTail: 'EROFS', writableAttempt: { failure: 'exited (1) before answering', stderrTail: 'token=<redacted> rejected', stderrRedactions: 1, stderrRedactionNotes: ['assignment: name token, 40 chars, letters and digits'] } };
  const lines = reviewLines(row).join('\n');
  assert.match(lines, /w \(responded to initialize, writable attempt\): 1 replacement/);
  assert.match(lines, /note: assignment: name token/);
  assert.match(lines, /writableAttempt\.stderrTail: …token=<redacted> rejected/);
});

/**
 * M5: apply the stored-stderr redaction (bench/stderr.ts) retroactively to
 * a harness file written before redaction existed (METHODOLOGY.md section 8,
 * "Stored stderr"). Rewrites the file in place, row for row:
 *
 *   - stderrAtCap is recorded from the length as it was stored, before
 *     redaction shortens it, at the cap the file was written with;
 *   - stderrTail and failure pass through storedStderr;
 *   - stderrRedactions counts the replacements, and redactedRetroactively
 *     records the date.
 *
 * Prints a count per field and nothing of what was replaced.
 *
 *   node dist/bench/retro-redact.js <harness file> <cap it was written with>
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { storedStderr } from './stderr.js';

export function retroRedact(row: Record<string, unknown>, writtenCap: number, date: string): { row: Record<string, unknown>; tail: number; failure: number } {
  if (row.redactedRetroactively) return { row, tail: 0, failure: 0 };
  const out = { ...row };
  const tail = typeof row.stderrTail === 'string' ? storedStderr(row.stderrTail) : null;
  const failure = typeof row.failure === 'string' ? storedStderr(row.failure) : null;
  if (tail) {
    out.stderrAtCap = (row.stderrTail as string).length >= writtenCap;
    out.stderrTail = tail.text;
  }
  if (failure) out.failure = failure.text;
  out.stderrRedactions = (tail?.redactions ?? 0) + (failure?.redactions ?? 0);
  out.stderrRedactionNotes = [...(tail?.notes ?? []), ...(failure?.notes ?? []).map((n) => `failure: ${n}`)];
  out.stderrCap = writtenCap;
  out.redactedRetroactively = date;
  return { row: out, tail: tail?.redactions ?? 0, failure: failure?.redactions ?? 0 };
}

function main() {
  const [file, capArg] = process.argv.slice(2);
  const cap = Number(capArg);
  if (!file || !Number.isInteger(cap) || cap <= 0) {
    console.error('usage: node dist/bench/retro-redact.js <harness file> <cap it was written with>');
    process.exit(2);
  }
  const date = new Date().toISOString().slice(0, 10);
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  let tails = 0, failures = 0, rows = 0, already = 0;
  const out = lines.map((l) => {
    const before = JSON.parse(l);
    if (before.redactedRetroactively) already++;
    const r = retroRedact(before, cap, date);
    if (r.tail + r.failure) rows++;
    tails += r.tail;
    failures += r.failure;
    return JSON.stringify(r.row);
  });
  writeFileSync(`${file}.tmp`, out.join('\n') + '\n');
  renameSync(`${file}.tmp`, file);
  console.log(JSON.stringify({ file, rows: lines.length, alreadyRedacted: already, rowsWithReplacements: rows, replacementsInStderr: tails, replacementsInFailure: failures }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

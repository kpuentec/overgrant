/**
 * M5: the review that METHODOLOGY.md section 9 requires before a data file
 * is committed. For every row with a replacement, prints the row, what each
 * replacement was (bench/stderr.ts notes: rule, name, length, character
 * classes, never the value), and the text around each marker.
 *
 *   node dist/bench/review-redactions.js <harness file>...
 *
 * Read the output, then decide: a placeholder, hash, UUID or identifier is
 * not a case; anything that looks like a real credential stops the commit.
 * Exits 1 when there is anything to review, so it cannot be skipped by
 * accident in a script.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MARKERS = /<redacted>|\[redacted:[a-z0-9-]+\]/g;

export function reviewLines(row: Record<string, any>): string[] {
  const out = attemptLines(row, `${row.package} (${row.failedAt ?? 'listed'})`, '');
  // The writable retry, stored beside the row since 2026-12-23 (bench/harness.ts settleAttempts).
  if (row.writableAttempt) out.push(...attemptLines(row.writableAttempt, `${row.package} (${row.failedAt ?? 'listed'}, writable attempt)`, 'writableAttempt.'));
  return out;
}

function attemptLines(a: Record<string, any>, title: string, prefix: string): string[] {
  if (!a.stderrRedactions) return [];
  const out = [`${title}: ${a.stderrRedactions} replacement(s)`];
  for (const n of a.stderrRedactionNotes ?? ['(no notes: row written before notes existed)']) out.push(`  note: ${n}`);
  for (const field of ['stderrTail', 'failure']) {
    const t = a[field];
    if (typeof t !== 'string') continue;
    for (const m of t.matchAll(MARKERS)) {
      const i = m.index ?? 0;
      out.push(`  ${prefix}${field}: …${t.slice(Math.max(0, i - 60), i + m[0].length + 30).replace(/\s+/g, ' ')}…`);
    }
  }
  return out;
}

function main() {
  let any = false;
  for (const f of process.argv.slice(2)) {
    for (const l of readFileSync(f, 'utf8').trim().split('\n').filter(Boolean)) {
      const lines = reviewLines(JSON.parse(l));
      if (lines.length) {
        any = true;
        console.log(lines.join('\n'));
      }
    }
  }
  if (!any) console.log('no replacements to review');
  process.exit(any ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

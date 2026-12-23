/**
 * M5: redaction of a credential published in a registry description
 * (METHODOLOGY.md section 8, "The registry snapshot is redacted").
 *
 * The rule is narrow on purpose: a high-entropy run (src/record/redact.ts,
 * the same test the recorder and the stored stderr use) that comes within
 * three words after a credential word. Running the whole redactor over the
 * snapshot would rewrite descriptions that hold no secret: the bearer
 * pattern matches prose ("check bearer auth"), and product names, standards
 * identifiers and hashes pass the entropy test on their own.
 *
 * Rewrites the snapshot in place, row for row, and marks each changed row.
 * Prints counts and line numbers, never a value.
 *
 *   node dist/bench/snapshot-redact.js <registry-*.jsonl.gz> <date>
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { highEntropyRun } from '../src/record/redact.js';

export interface SnapshotRedaction { field: 'description'; rule: 'entropy-after-credential-word'; redactions: number; date: string }

const MARK = '<redacted>';
const LOOKBACK = 3;
const CREDENTIAL_WORD = /^(?:api[-_]?)?(?:keys?|tokens?|secrets?|passwords?|passwd)$/i;
const bare = (w: string) => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');

export function redactDescription(text: string): { text: string; redactions: number } {
  const parts = text.split(/(\s+)/);
  const words: number[] = [];
  let redactions = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === '' || /^\s+$/.test(part)) continue;
    const run = highEntropyRun(part);
    const cued = words.slice(-LOOKBACK).some((j) => CREDENTIAL_WORD.test(bare(parts[j]!)));
    if (run && cued) {
      parts[i] = part.replace(run, MARK);
      redactions++;
    }
    words.push(i);
  }
  return redactions ? { text: parts.join(''), redactions } : { text, redactions: 0 };
}

export function redactSnapshotRow<T extends Record<string, unknown>>(row: T, date: string): T & { redacted?: SnapshotRedaction } {
  if (row.redacted || typeof row.description !== 'string') return row;
  const r = redactDescription(row.description);
  if (!r.redactions) return row;
  return { ...row, description: r.text, redacted: { field: 'description', rule: 'entropy-after-credential-word', redactions: r.redactions, date } };
}

function main() {
  const [file, date] = process.argv.slice(2);
  if (!file || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) {
    console.error('usage: node dist/bench/snapshot-redact.js <registry-*.jsonl.gz> <YYYY-MM-DD>');
    process.exit(2);
  }
  const lines = gunzipSync(readFileSync(file)).toString('utf8').split('\n');
  let changed = 0;
  const out = lines.map((line, i) => {
    if (!line) return line;
    const row = JSON.parse(line) as Record<string, unknown>;
    const next = redactSnapshotRow(row, date!);
    if (next === row) return line;
    changed++;
    console.log(`line ${i + 1}: ${next.redacted!.redactions} redaction(s) in description`);
    return JSON.stringify(next);
  });
  if (!changed) {
    console.log('nothing to redact');
    return;
  }
  writeFileSync(`${file}.tmp`, gzipSync(out.join('\n')));
  renameSync(`${file}.tmp`, file);
  console.log(`${changed} row(s) redacted in ${file}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

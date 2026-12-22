/**
 * M5: what of a server's stderr is stored (bench/METHODOLOGY.md section 8,
 * "Stored stderr"). The last STDERR_CAP characters, redacted by the
 * recorder's own rules before they are written anywhere.
 */
import { highEntropyRun, isSensitiveKey, scrubTokens } from '../src/record/redact.js';

/** 16 KiB: enough for a full Python traceback. */
export const STDERR_CAP = 16_384;

const MARK = '<redacted>';
const count = (s: string, needle: string) => s.split(needle).length - 1;
// NAME=value, NAME: value, "name": "value". The value stops at whitespace, a quote, or a separator.
const ASSIGNMENT = /(["']?)([A-Za-z][A-Za-z0-9_.-]{0,80})\1(\s*[=:]\s*)(["']?)([^\s"',;}]+)\4/g;

/** The last STDERR_CAP characters, through token shapes, sensitive assignments and high-entropy runs, in that order. */
export function storedStderr(raw: string): { text: string; redactions: number; truncated: boolean; notes: string[] } {
  const truncated = raw.length > STDERR_CAP;
  let text = raw.slice(-STDERR_CAP);
  let redactions = 0;

  const before = count(text, '[redacted:');
  text = scrubTokens(text);
  redactions += count(text, '[redacted:') - before;

  text = text.replace(ASSIGNMENT, (whole, q1: string, name: string, sep: string, q2: string, value: string) => {
    if (!isSensitiveKey(name) || value === MARK || value.startsWith('[redacted:')) return whole;
    redactions++;
    return `${q1}${name}${q1}${sep}${q2}${MARK}${q2}`;
  });

  text = text
    .split('\n')
    .map((line) => {
      for (let run = highEntropyRun(line); run; run = highEntropyRun(line)) {
        line = line.split(run).join(MARK);
        redactions++;
      }
      return line;
    })
    .join('\n');

  return { text, redactions, truncated, notes: [] as string[] };
}

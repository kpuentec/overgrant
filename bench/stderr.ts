/**
 * M5: what of a server's stderr is stored (bench/METHODOLOGY.md section 8,
 * "Stored stderr"). The last STDERR_CAP characters, redacted by the
 * recorder's own rules before they are written anywhere.
 */
import { highEntropyRun, isSensitiveKey, scrubTokens } from '../src/record/redact.js';

/** 16 KiB: enough for a full Python traceback. */
export const STDERR_CAP = 16_384;

const MARK = '<redacted>';
// NAME=value, NAME: value, "name": "value". The value stops at whitespace, a quote, or a separator.
const ASSIGNMENT = /(["']?)([A-Za-z][A-Za-z0-9_.-]{0,80})\1(\s*[=:]\s*)(["']?)([^\s"',;}]+)\4/g;
// An exception class in a traceback line, dotted or not: SomeCredentialsError: message is not an assignment.
const EXCEPTION_NAME = /(?:Error|Exception|Warning)$/;
const TOKEN_MARK = /\[redacted:([a-z0-9-]+)\]/g;

/** Length and character classes of a value: enough to tell a placeholder from a key, and nothing of the value. */
function shape(v: string): string {
  const classes = [/[0-9]/.test(v) && 'digit', /[a-z]/.test(v) && 'lower', /[A-Z]/.test(v) && 'upper', /[^A-Za-z0-9]/.test(v) && 'punct'].filter(Boolean).join('+');
  return `${v.length} chars, ${classes || 'empty'}`;
}

const tokenMarks = (s: string) => [...s.matchAll(TOKEN_MARK)].map((m) => m[1]);

/**
 * The last STDERR_CAP characters, through token shapes, sensitive
 * assignments and high-entropy runs, in that order. Each replacement is
 * described in notes, for the review of METHODOLOGY.md section 9.
 */
export function storedStderr(raw: string): { text: string; redactions: number; truncated: boolean; notes: string[] } {
  const truncated = raw.length > STDERR_CAP;
  let text = raw.slice(-STDERR_CAP);
  const notes: string[] = [];

  const before = tokenMarks(text);
  text = scrubTokens(text);
  const after = tokenMarks(text);
  for (const name of before) after.splice(after.indexOf(name), 1);
  for (const name of after) notes.push(`token ${name}`);

  text = text.replace(ASSIGNMENT, (whole, q1: string, name: string, sep: string, q2: string, value: string) => {
    if (EXCEPTION_NAME.test(name) || !isSensitiveKey(name) || value === MARK || value.startsWith('[redacted:')) return whole;
    notes.push(`assignment ${name}: ${shape(value)}`);
    return `${q1}${name}${q1}${sep}${q2}${MARK}${q2}`;
  });

  text = text
    .split('\n')
    .map((line) => {
      for (let run = highEntropyRun(line); run; run = highEntropyRun(line)) {
        const n = line.split(run).length - 1;
        line = line.split(run).join(MARK);
        for (let i = 0; i < n; i++) notes.push(`entropy: ${shape(run)}`);
      }
      return line;
    })
    .join('\n');

  return { text, redactions: notes.length, truncated, notes };
}

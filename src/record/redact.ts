/**
 * Redaction. Runs before every write, in this order:
 *
 *   1. key-name rules    a string value under a sensitive key is always redacted
 *   2. token shapes      a value containing a known secret format is redacted
 *   3. entropy test      a long, mixed, high-entropy run is redacted
 *
 * Redaction is pattern matching on a stream this tool does not control. It
 * will miss secrets. See README "What redaction does not do".
 */

// ---------------------------------------------------------------- 1. key names

/**
 * A key is sensitive when one of its segments, or a run of consecutive
 * segments, equals one of these terms exactly. Keys are split on `_`, `-`,
 * `.`, whitespace and camelCase boundaries, and compared lower-cased:
 *
 *   access_token -> [access, token]  sensitive
 *   apiKey       -> [api, key]       sensitive
 *   X-Api-Key    -> [x, api, key]    sensitive
 *   max_tokens   -> [max, tokens]    not sensitive
 *   token_count  -> [token, count]   sensitive
 *
 * Whole-segment matching replaced substring matching, which redacted
 * `max_tokens` and so destroyed one of the most common numeric arguments in
 * LLM-adjacent servers. Plurals are listed where the plural still names a
 * secret (`credentials`, `secrets`, `passwords`, `cookies`, `apikeys`);
 * `tokens` is deliberately absent because it almost always names a count.
 *
 * This layer applies to string values only (see redactionReason). A
 * number or boolean under a sensitive key is not a credential. Layers 2
 * and 3 still run on every string, so a secret under an innocent key is
 * still caught by its shape or its entropy.
 */
const SENSITIVE_TERMS: readonly (readonly string[])[] = [
  ['password'],
  ['passwords'],
  ['passwd'],
  ['secret'],
  ['secrets'],
  ['token'],
  ['apikey'],
  ['apikeys'],
  ['api', 'key'],
  ['api', 'keys'],
  ['authorization'],
  ['cookie'],
  ['cookies'],
  ['credential'],
  ['credentials'],
  ['privatekey'],
  ['private', 'key'],
];

/** Split a key into lower-case segments on separators and camelCase boundaries. */
export function keySegments(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[_\-.\s]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export function isSensitiveKey(key: string): boolean {
  const seg = keySegments(key);
  return SENSITIVE_TERMS.some((term) => {
    for (let i = 0; i + term.length <= seg.length; i++) {
      if (term.every((t, j) => seg[i + j] === t)) return true;
    }
    return false;
  });
}

// ---------------------------------------------------------------- 2. token shapes

/**
 * Known secret formats.
 *
 * UNVERIFIED. Every pattern in this table was written from memory of the
 * vendors' formats. None has been checked against vendor documentation or
 * against vendor-issued test strings. Each must be checked before any
 * release. Tracked in OPEN_QUESTIONS.md. Do not describe this table as
 * verified anywhere.
 */
export const TOKEN_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  // UNVERIFIED: AWS access key id prefixes.
  { name: 'aws-access-key-id', re: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/ },
  // UNVERIFIED: GitHub classic (ghp_, gho_, ghu_, ghs_, ghr_) and fine-grained tokens.
  { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: 'github-fine-grained-pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  // UNVERIFIED: Slack bot/user/app/refresh tokens.
  { name: 'slack-token', re: /\bxox[abposre]-[A-Za-z0-9-]{10,}\b/ },
  // UNVERIFIED: Stripe live secret and restricted keys.
  { name: 'stripe-live-key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/ },
  // UNVERIFIED: Google API keys.
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  // UNVERIFIED: JSON Web Tokens (base64url header and payload starting '{"').
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/ },
  // UNVERIFIED: PEM private key blocks of any key type.
  { name: 'pem-private-key', re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/ },
  // UNVERIFIED: HTTP Authorization values.
  { name: 'bearer-or-basic', re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/i },
  // UNVERIFIED: credentials in URL userinfo (scheme://user:pass@host).
  { name: 'url-userinfo', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i },
];

export function matchTokenShape(s: string): string | null {
  for (const { name, re } of TOKEN_PATTERNS) if (re.test(s)) return name;
  return null;
}

/** Replace every token-shaped substring, for server-controlled text that is stored. */
export function scrubTokens(s: string): string {
  let out = s;
  for (const { name, re } of TOKEN_PATTERNS) {
    out = out.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), `[redacted:${name}]`);
  }
  return out;
}

// ---------------------------------------------------------------- 3. entropy

/**
 * Entropy test. Thresholds were chosen by measurement, not intuition
 * (scratch measurement, 2,000 samples per class, recorded in DEFENSE.md):
 *
 *   random base62, 20 chars    median 4.02 bits/char, 5th percentile 3.78
 *   random base62, 32 chars    median 4.54, 5th percentile 4.30
 *   random hex, 32 chars       median 3.62, 5th percentile 3.38
 *   UUID                       median 3.72, 5th percentile 3.50
 *   identifiers such as getUserProfileByIdentifier, application-settings-production:
 *                              3.6 to 3.9; the_quick_brown_fox_jumps: 4.16
 *
 * Entropy alone does not separate the classes: some English identifiers
 * score higher than short random tokens. The test therefore also requires
 * a run to mix letters and digits, which random tokens almost always do
 * and identifiers rarely do.
 *
 * A candidate run is a maximal sequence of [A-Za-z0-9+=_-] of at least
 * ENTROPY_MIN_LENGTH characters. '/' and '.' split runs, so path segments
 * are tested one at a time and a path as a whole is not.
 *
 * Flagged when the run contains a letter and a digit and its Shannon
 * entropy is at least ENTROPY_THRESHOLD_HEX bits/char for hex-only runs
 * (UUIDs and digests included) or ENTROPY_THRESHOLD bits/char otherwise.
 *
 * Known misses: random strings shorter than 20 characters, random strings
 * with no digit (about 3% of 20-character base62 strings), secrets split by
 * '/' into short pieces, and low-entropy passwords. Known false positives:
 * commit hashes, UUIDs, and identifiers with embedded numbers; these are
 * stored as hash and length, which loses readability but not counts.
 */
export const ENTROPY_MIN_LENGTH = 20;
export const ENTROPY_THRESHOLD = 3.5;
export const ENTROPY_THRESHOLD_HEX = 3.0;

export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  const n = [...s].length;
  for (const c of counts.values()) {
    const p = c / n;
    h -= p * Math.log2(p);
  }
  return h;
}

export function highEntropyRun(s: string): string | null {
  const runs = s.match(/[A-Za-z0-9+=_-]{20,}/g);
  if (!runs) return null;
  for (const run of runs) {
    if (!/[A-Za-z]/.test(run) || !/[0-9]/.test(run)) continue;
    const hexOnly = /^[0-9a-fA-F-]+$/.test(run);
    const threshold = hexOnly ? ENTROPY_THRESHOLD_HEX : ENTROPY_THRESHOLD;
    if (shannonEntropy(run) >= threshold) return run;
  }
  return null;
}

// ---------------------------------------------------------------- combined

export type RedactionReason = `key:${string}` | `token:${string}` | 'entropy';

/**
 * Decide whether a string value must be redacted. `keyPath` is the chain of
 * object keys leading to the value; any sensitive ancestor redacts.
 */
export function redactionReason(value: string, keyPath: readonly string[]): RedactionReason | null {
  const sensitive = keyPath.find(isSensitiveKey);
  if (sensitive !== undefined) return `key:${sensitive}`;
  const token = matchTokenShape(value);
  if (token) return `token:${token}`;
  if (highEntropyRun(value)) return 'entropy';
  return null;
}

/**
 * Redact command-line arguments (the launch spec). A flag whose name is
 * sensitive (`--api-key x`, `--token=x`) has its value replaced; any other
 * argument is replaced if it matches a token shape or the entropy test.
 */
export function redactArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const flag = /^--?([A-Za-z0-9_.-]+)(=(.*))?$/s.exec(a);
    if (flag && isSensitiveKey(flag[1]!)) {
      if (flag[2] !== undefined) {
        out.push(`--${flag[1]}=[redacted:key]`);
      } else {
        out.push(a);
        if (i + 1 < args.length) {
          out.push('[redacted:key]');
          i++;
        }
      }
      continue;
    }
    const reason = matchTokenShape(a) ? 'token' : highEntropyRun(a) ? 'entropy' : null;
    out.push(reason ? `[redacted:${reason}]` : a);
  }
  return out;
}

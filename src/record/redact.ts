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

export interface TokenPattern {
  name: string;
  re: RegExp;
  /** The format as documented, and anything the documentation does not state. */
  format: string;
  /** Where the format was checked. */
  source: string;
  /** Date the source was read. */
  checked: string;
  /**
   * verified: prefix and structure stated by the vendor or the RFC.
   * partial:  prefix stated by the vendor; length or alphabet not documented,
   *           so the bound in the regex is a choice, recorded in `format`.
   */
  status: 'verified' | 'partial';
  /** Optional second test on the match, for shapes a regex alone over-matches. */
  confirm?: (m: RegExpExecArray) => boolean;
}

const CHECKED = '2026-12-21';

/**
 * Known secret formats, checked against vendor documentation and RFCs on
 * 2026-12-21 (docs/OPEN_QUESTIONS.md item 12). Order matters: the first pattern
 * that matches names the redaction reason, so specific formats come before
 * general ones (GitHub's ghs_ JWT before the JWT pattern).
 *
 * Every pattern is tested in test/record-units.test.ts against invented
 * strings in the documented shape and against look-alikes that are not
 * secrets. None of the test strings is a real credential.
 */
export const TOKEN_PATTERNS: readonly TokenPattern[] = [
  {
    name: 'aws-access-key-id',
    re: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16,124}\b/,
    format: 'Prefixes AKIA (access key), ASIA (temporary STS key), ABIA (STS service bearer token), ACCA (context-specific credential) are documented. The API types give AccessKeyId 16-128 word characters; the 20-character upper-case form is what is seen in practice but is not documented as fixed.',
    source: 'https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_identifiers.html#identifiers-prefixes ; https://docs.aws.amazon.com/IAM/latest/APIReference/API_AccessKey.html',
    checked: CHECKED,
    status: 'partial',
  },
  {
    // Must precede github-token and jwt: a stateless token is ghs_<app id>_<JWT>.
    name: 'github-installation-token',
    re: /\bghs_[A-Za-z0-9._-]{36,}/,
    format: 'GitHub App installation token. Since the rollout completed 2026-10-02 newly minted tokens are stateless, ghs_APPID_JWT, about 520 characters with two dots; older ones are ghs_ plus 36 base62. Regex is the one GitHub recommends for both.',
    source: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github#githubs-token-formats ; https://blog.github.com/changelog/2026-05-15-github-app-installation-tokens-per-request-override-header ; https://blog.github.com/changelog/2026-10-02-stateless-github-app-installation-tokens-rolled-out/',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'github-token',
    re: /\bgh[pour]_[A-Za-z0-9]{36,}\b/,
    format: 'ghp_ (classic PAT), gho_ (OAuth), ghu_ (app user token), ghr_ (refresh token): prefix plus 36 base62 characters, the last 6 a CRC32 checksum; 40 characters in all.',
    source: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github#githubs-token-formats ; https://github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats/',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'github-fine-grained-pat',
    re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
    format: 'Prefix github_pat_ is documented; length is not (scanners use 82 word characters). Lower bound 22 is a choice.',
    source: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github#githubs-token-formats',
    checked: CHECKED,
    status: 'partial',
  },
  {
    // Must precede slack-token, which would match only the inner part.
    name: 'slack-rotating-token',
    re: /\bxoxe\.(?:xox[bp]|xapp)-[A-Za-z0-9-]{10,}/,
    format: 'Rotating tokens: xoxe.xoxb-1-..., xoxe.xoxp-1-..., xoxe.xapp-...; refresh tokens xoxe-1-... (matched by slack-token).',
    source: 'https://docs.slack.dev/authentication/using-token-rotation',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'slack-token',
    re: /\b(?:xox[abposre]|xapp|xwfp)-[A-Za-z0-9-]{10,}/,
    format: 'xoxb- (bot), xoxp- (user), xapp- (app-level), xwfp- (workflow), xoxe- (refresh), dash-separated with a 32-character final secret (6 or 10 for pre-2016 user tokens). xoxa-, xoxr-, xoxo-, xoxs- are no longer on the docs page and are kept as legacy.',
    source: 'https://docs.slack.dev/authentication/tokens',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'slack-webhook-url',
    re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/,
    format: 'Incoming webhook URL https://hooks.slack.com/services/T.../B.../...; the docs state the URL contains a secret.',
    source: 'https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'stripe-secret-key',
    re: /\b(?:sk|rk)_(?:org_)?(?:live|test)_[A-Za-z0-9]{10,}\b/,
    format: 'sk_ (secret) and rk_ (restricted), live and test modes, and organization keys sk_org_live_/sk_org_test_. Test keys are still secrets. pk_ publishable keys are documented as safe to expose and are deliberately not matched. Length not documented.',
    source: 'https://docs.stripe.com/keys',
    checked: CHECKED,
    status: 'partial',
  },
  {
    name: 'stripe-webhook-secret',
    re: /\bwhsec_[A-Za-z0-9]{16,}\b/,
    format: 'Webhook signing secret, prefix whsec_. Length not documented.',
    source: 'https://docs.stripe.com/webhooks',
    checked: CHECKED,
    status: 'partial',
  },
  {
    name: 'google-api-key',
    re: /\bAIza[0-9A-Za-z_-]{35}\b/,
    format: 'Not documented. Google calls the key "an encrypted string"; the prefix AIza and length 39 come from the documented example key only.',
    source: 'https://docs.cloud.google.com/docs/authentication/api-keys',
    checked: CHECKED,
    status: 'partial',
  },
  {
    name: 'anthropic-api-key',
    re: /\bsk-ant-[A-Za-z0-9_-]{20,}/,
    format: 'Prefix sk-ant- (API keys; admin keys sk-ant-admin01-). Length not documented.',
    source: 'https://platform.claude.com/docs/en/get-api-key ; https://platform.claude.com/docs/en/manage-claude/admin-api-keys',
    checked: CHECKED,
    status: 'partial',
  },
  {
    name: 'gitlab-token',
    re: /\b(?:glpat|gloas|gldt|glrtr|glrt|glcbt|gljsrt|glptt|glft|glimt|glagent|glwt|glsoat|glffct|glhcat)-[A-Za-z0-9_-]{20,}/,
    format: 'Documented prefixes glpat-, gloas-, gldt-, glrt-, glrtr-, glcbt-, gljsrt-, glptt-, glft-, glimt-, glagent-, glwt-, glsoat-, glffct-, glhcat-. Length not documented.',
    source: 'https://docs.gitlab.com/security/tokens/',
    checked: CHECKED,
    status: 'partial',
  },
  {
    name: 'huggingface-token',
    re: /\bhf_(?:oauth_)?[A-Za-z0-9]{30,}\b/,
    format: 'User access tokens hf_..., OAuth tokens hf_oauth_.... Length not documented; 30 is a choice.',
    source: 'https://huggingface.co/docs/hub/security-tokens',
    checked: CHECKED,
    status: 'partial',
  },
  {
    name: 'npm-token',
    re: /\bnpm_[A-Za-z0-9]{36}\b/,
    format: 'npm_ plus base62 with a 6-character CRC32 suffix (GitHub token format, so 36 characters after the prefix). The npm docs page still describes a hexadecimal string, which is outdated.',
    source: 'https://github.blog/changelog/2021-09-23-npm-has-a-new-access-token-format/',
    checked: CHECKED,
    status: 'partial',
  },
  {
    // ey: base64url of '{' followed by '"' or a space. Not \b: '_' before the
    // header is a word character, and ghs_..._eyJ... must still match.
    name: 'jwt',
    re: /(?<![A-Za-z0-9-])ey[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/,
    format: 'JWS compact serialization: three base64url segments without padding. A JWT header is a JSON object, so the first segment begins ey for {" or { . The payload of a JWT is a JSON object but of a JWS need not be, so it is not required to begin ey. The signature may be empty (alg none). JWE (five segments) is not covered. A 15-character minimum on the header keeps words like "eyeball.x.y" out.',
    source: 'https://www.rfc-editor.org/rfc/rfc7515 ; https://www.rfc-editor.org/rfc/rfc7519',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'pem-private-key',
    re: /-----BEGIN (?:[A-Z0-9]+[ -])*PRIVATE KEY(?: BLOCK)?-----/,
    format: 'RFC 7468 labels PRIVATE KEY and ENCRYPTED PRIVATE KEY; RFC 9580 armor BEGIN PGP PRIVATE KEY BLOCK. Legacy labels (RSA, EC, DSA PRIVATE KEY) and OpenSSH\'s OPENSSH PRIVATE KEY are matched but were not confirmed from a primary source.',
    source: 'https://www.rfc-editor.org/rfc/rfc7468 ; https://www.rfc-editor.org/rfc/rfc9580',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'bearer-or-basic',
    re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/i,
    format: 'RFC 6750 b64token = 1*(ALPHA / DIGIT / "-" / "." / "_" / "~" / "+" / "/") *"="; RFC 7617 Basic uses token68, same set. Credentials shorter than 8 characters (a very short Basic user:pass) are missed.',
    source: 'https://www.rfc-editor.org/rfc/rfc6750#section-2.1 ; https://www.rfc-editor.org/rfc/rfc7617 ; https://www.rfc-editor.org/rfc/rfc7235#section-2.1',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'url-userinfo',
    re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@:]+:[^\s/?#@]+@/i,
    format: 'RFC 3986 userinfo in the deprecated user:password form. Stops at / ? # so a query containing @ is not matched.',
    source: 'https://www.rfc-editor.org/rfc/rfc3986#section-3.2.1',
    checked: CHECKED,
    status: 'verified',
  },
  {
    name: 'url-userinfo-token',
    re: /\b[a-z][a-z0-9+.-]*:\/\/([^\s/?#@:]{16,})@/i,
    format: 'RFC 3986 userinfo with no colon, as used to embed a token as the user name. Flagged only when the user part passes the entropy test, so ordinary user names (git@, alice@) are not.',
    source: 'https://www.rfc-editor.org/rfc/rfc3986#section-3.2.1',
    checked: CHECKED,
    status: 'verified',
    confirm: (m) => highEntropyRun(m[1] ?? '') !== null,
  },
];

function globalOf(re: RegExp): RegExp {
  return new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
}

export function matchTokenShape(s: string): string | null {
  for (const p of TOKEN_PATTERNS) {
    if (!p.confirm) {
      if (p.re.test(s)) return p.name;
      continue;
    }
    for (const m of s.matchAll(globalOf(p.re))) if (p.confirm(m as RegExpExecArray)) return p.name;
  }
  return null;
}

/** Replace every token-shaped substring, for server-controlled text that is stored. */
export function scrubTokens(s: string): string {
  let out = s;
  for (const p of TOKEN_PATTERNS) {
    out = out.replace(globalOf(p.re), (...args: unknown[]) => {
      const whole = args[0] as string;
      if (p.confirm) {
        const groups = args.slice(0, -2) as string[];
        const m = Object.assign([...groups], { index: 0, input: out }) as unknown as RegExpExecArray;
        if (!p.confirm(m)) return whole;
      }
      return `[redacted:${p.name}]`;
    });
  }
  return out;
}

// ---------------------------------------------------------------- 3. entropy

/**
 * Entropy test. Thresholds were chosen by measurement, not intuition
 * (scratch measurement, 2,000 samples per class, recorded in docs/IMPLEMENTATION.md):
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
 * are tested one at a time and a path as a whole is not. '=' belongs to a
 * run only as trailing base64 padding: an '=' with run characters after it
 * splits the run (M4 phase 0, re-derived from measurement; docs/IMPLEMENTATION.md
 * appendix). So `mcp-server-git==2026.12.18` is the pieces
 * `mcp-server-git` and `2026`, neither long enough, while
 * `dXNlcjpwYXNzd29yZA==` keeps its padding and its length.
 *
 * Flagged when the run contains a letter and a digit and its Shannon
 * entropy is at least ENTROPY_THRESHOLD_HEX bits/char for hex-only runs
 * (UUIDs and digests included) or ENTROPY_THRESHOLD bits/char otherwise.
 *
 * Known misses: random strings shorter than 20 characters, random strings
 * with no digit (about 3% of 20-character base62 strings), secrets split by
 * '/' into short pieces, and low-entropy passwords. Known false positives,
 * measured (test/fixtures/entropy-samples.ts): random identifiers that are
 * not secrets, such as the macOS per-user temp folder name, commit hashes,
 * digests and UUIDs. No threshold separates these from random secrets; they
 * are random. Within a path or URL host only the failing segment is lost.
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
  const runs = (s.match(/[A-Za-z0-9+=_-]{20,}/g) ?? []).flatMap((r) => r.split(/=+(?=[A-Za-z0-9+_-])/)).filter((r) => r.length >= ENTROPY_MIN_LENGTH);
  for (const run of runs) {
    if (!/[A-Za-z]/.test(run) || !/[0-9]/.test(run)) continue;
    const hexOnly = /^[0-9a-fA-F-]+$/.test(run);
    const threshold = hexOnly ? ENTROPY_THRESHOLD_HEX : ENTROPY_THRESHOLD;
    if (shannonEntropy(run) >= threshold) return run;
  }
  return null;
}

/** What replaces a redacted path segment or host label in a kept value. */
export const REDACTED_SEGMENT = '<redacted>';

/**
 * Apply the entropy test to each piece of `value` between separators and
 * replace only the pieces that fail. Separators are kept, so the structure
 * survives: /var/folders/<random>/T/x.ts -> /var/folders/<redacted>/T/x.ts.
 */
function redactPieces(value: string, separators: RegExp): { value: string; redacted: number } {
  let redacted = 0;
  const out = value
    .split(separators)
    .map((piece, i) => {
      // split() with a capturing group puts the separators at odd indexes.
      if (i % 2 === 1 || highEntropyRun(piece) === null) return piece;
      redacted++;
      return REDACTED_SEGMENT;
    })
    .join('');
  return { value: out, redacted };
}

/** Per-segment entropy redaction for a path. Both / and \ separate segments. */
export function redactPathSegments(path: string): { value: string; redacted: number } {
  return redactPieces(path, /([\\/])/);
}

/** Per-label entropy redaction for a URL host (a port is a label of digits and never fails). */
export function redactHostLabels(host: string): { value: string; redacted: number } {
  return redactPieces(host, /([.:])/);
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

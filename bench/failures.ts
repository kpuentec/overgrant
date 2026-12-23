/**
 * M5: run-phase failure classes and the funnel (bench/METHODOLOGY.md
 * section 8, "Run-phase failure classes" and "The funnel leads").
 * Aggregates only: nothing here names a server.
 */
import { CREDENTIAL_NAME } from './classify.js';

export const FAILURE_CLASSES = [
  'outside-network',
  'mcp-sdk-drift',
  'undeclared-credential',
  'undeclared-path',
  'missing-system-library',
  'missing-module',
  'unsupported-platform',
  'arguments',
  'connect-failed',
  'no-stdio-answer',
  'silent-exit',
  'other',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** The fields of a harness row these functions read. */
export interface RunRow {
  built?: boolean;
  started?: boolean;
  initialized?: boolean;
  listed?: boolean;
  tools?: number;
  failedAt?: string | null;
  failure?: string | null;
  stderrTail?: string;
  /** Whether the stored tail was cut at its cap, recorded before redaction. */
  stderrAtCap?: boolean;
  /** Set when the harness, not the server, caused the failure: the reason. Left out of every failure count. */
  harnessArtifact?: string;
  /** The writable retry, when it failed too (bench/harness.ts settleAttempts). */
  writableAttempt?: { failure: string | null; stderrTail?: string };
}

// Node's error codes are matched case-sensitively and as words: /ENOTFOUND/i matches "ModuleNotFoundError".
const OUTSIDE_PHRASE = /Temporary failure in name resolution|Name or service not known|getaddrinfo|Network is unreachable/i;
const OUTSIDE_CODE = /\b(?:ENOTFOUND|EAI_AGAIN)\b/;
const OUTSIDE = { test: (s: string) => OUTSIDE_PHRASE.test(s) || OUTSIDE_CODE.test(s) };
const SDK = /No module named 'mcp\.[^']*'|cannot import name '[^']+' from 'mcp(?:\.[^']*)?'|'(?:Server|FastMCP)' object has no attribute/;
const CRED_WORD = /api[ _-]?key|token|secret|credential|password|authenticat/i;
const CRED_NEED = /required|missing|not set|not configured|configure|must|failed|no [^\n]{0,30}configured/i;
const PATH_VAR = /\b[A-Z][A-Z0-9_]*(?:_PATH|_DIR|_ROOT|_HOME|_VAULT)\b[^\n]{0,40}\b(?:is not set|not set|required|must be set)/;
const SYSLIB = /cannot open shared object file|spawn \S+ ENOENT|: not found\s*$|command not found/m;
const MODULE = /ModuleNotFoundError|ImportError|Cannot find module/;
const PLATFORM = /does not support platform|unsupported platform|PlatformUnsupported/i;
const ARGPARSE = /error: (?:unrecognized arguments|the following arguments are required|argument )/;
const CLICK = /^Usage: [\s\S]*^Error: /m;
const ARGS = { test: (s: string) => ARGPARSE.test(s) || CLICK.test(s) };
const CONNECT = /Connection refused|ECONNREFUSED|ConnectError|Failed to connect/i;

const MISSING_VARS = /missing required environment variables?/i;

/** A missing-variables heading with a credential-named variable among the five lines under it (METHODOLOGY.md rule 3). */
function missingCredentialListed(text: string): boolean {
  const lines = text.split('\n');
  return lines.some((l, i) => MISSING_VARS.test(l) && lines.slice(i + 1, i + 6).some((v) => /^\s*[-*]?\s*[A-Z][A-Z0-9_]*\s*$/.test(v) && CREDENTIAL_NAME.test(v)));
}

/** One class per server that started and did not list, first matching rule wins (METHODOLOGY.md section 8). */
export function classifyFailure(r: RunRow): FailureClass {
  const err = r.stderrTail ?? '';
  const text = `${r.failure ?? ''}\n${err}`;
  if (OUTSIDE.test(text)) return 'outside-network';
  if (SDK.test(text)) return 'mcp-sdk-drift';
  if (text.split('\n').some((l) => CRED_WORD.test(l) && CRED_NEED.test(l.replace(CRED_WORD, '')))) return 'undeclared-credential';
  if (missingCredentialListed(text)) return 'undeclared-credential';
  if (PATH_VAR.test(text)) return 'undeclared-path';
  if (SYSLIB.test(err)) return 'missing-system-library';
  if (MODULE.test(err)) return 'missing-module';
  if (PLATFORM.test(err)) return 'unsupported-platform';
  if (ARGS.test(err)) return 'arguments';
  if (CONNECT.test(err)) return 'connect-failed';
  if (/^no answer within/.test(r.failure ?? '')) return 'no-stdio-answer';
  if (!err.trim()) return 'silent-exit';
  return 'other';
}

// Extended rules (METHODOLOGY.md section 8, "Extended rules", added 2026-12-23,
// after the npm heads ran). Post hoc: they describe npm and test nothing. Each
// pattern widens one frozen class; the class order and first-match rule are the
// frozen ones, and so is the principle that help text alone is not an error.
const X_CRED = /\b(?:not authenticated|unauthenticated|not logged in)\b|\bauth(?:enticate)? login\b/i;
const X_VAR_NOT_SET = /\benvironment variable (?:is )?(?:not set|required|missing)\b/i;
const X_SYSLIB = /couldn't find a valid ICU package|install libicu|\bneeds? (?:bun|deno|java|docker|podman)\b|\bno (?:podman|docker) implementation available\b|\b(?:podman|docker) (?:is )?not (?:available|installed|found)\b/i;
// Not exec format error: re-run under linux/amd64, it came from a bin with no #! line.
const X_PLATFORM = /Failed to load [^\n]*native addon|\bprebuilds?\/(?:linux|darwin|win32)-|could not locate its platform binary|no prebuilt binar/i;
const X_ARGS = /\bunknown command\b|\berror: (?:unknown option|missing required argument|required option)\b|^Unknown arguments?:|Not enough non-option arguments|\b(?:needs|requires) --[a-z][\w-]*/im;

/** A variable reported not set, with a credential-named variable on that line or the two after it. */
function credentialVarNotSet(text: string): boolean {
  const lines = text.split('\n');
  return lines.some((l, i) => X_VAR_NOT_SET.test(l) && lines.slice(i, i + 3).some((v) => (v.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? []).some((n) => CREDENTIAL_NAME.test(n))));
}

/** The frozen rules, each class widened with Node and npm wording; same order, first match wins. */
export function classifyFailureExtended(r: RunRow): FailureClass {
  const err = r.stderrTail ?? '';
  const text = `${r.failure ?? ''}\n${err}`;
  if (OUTSIDE.test(text)) return 'outside-network';
  if (SDK.test(text)) return 'mcp-sdk-drift';
  if (text.split('\n').some((l) => CRED_WORD.test(l) && CRED_NEED.test(l.replace(CRED_WORD, '')))) return 'undeclared-credential';
  if (missingCredentialListed(text) || X_CRED.test(text) || credentialVarNotSet(text)) return 'undeclared-credential';
  if (PATH_VAR.test(text)) return 'undeclared-path';
  if (SYSLIB.test(err) || X_SYSLIB.test(err)) return 'missing-system-library';
  if (MODULE.test(err)) return 'missing-module';
  if (PLATFORM.test(err) || X_PLATFORM.test(err)) return 'unsupported-platform';
  if (ARGS.test(err) || X_ARGS.test(err)) return 'arguments';
  if (CONNECT.test(err)) return 'connect-failed';
  if (/^no answer within/.test(r.failure ?? '')) return 'no-stdio-answer';
  if (!err.trim()) return 'silent-exit';
  return 'other';
}

/** Rule 1 alone, for servers that listed their tools anyway. */
export function outsideNetworkAttempt(stderr: string | undefined): boolean {
  return OUTSIDE.test(stderr ?? '');
}

export interface Funnel {
  attempted: number;
  launchCommandDerived: number;
  containerBuilt: number;
  processStarted: number;
  respondedToInitialize: number;
  answeredToolsList: number;
  returnedAtLeastOneTool: number;
  harnessArtifact: number;
}

export function funnel(rows: RunRow[]): Funnel {
  const n = (f: (r: RunRow) => boolean) => rows.filter(f).length;
  return {
    attempted: rows.length,
    launchCommandDerived: n((r) => r.failedAt !== 'launch command derived'),
    containerBuilt: n((r) => r.built === true),
    processStarted: n((r) => r.started === true),
    respondedToInitialize: n((r) => r.initialized === true),
    answeredToolsList: n((r) => r.listed === true),
    returnedAtLeastOneTool: n((r) => (r.tools ?? 0) > 0),
    harnessArtifact: n((r) => r.harnessArtifact !== undefined),
  };
}

export interface RunPhase {
  /** Started and did not list: the rows classified. */
  failed: number;
  byClass: Record<FailureClass, number>;
  /** Listed their tools after a failed outside lookup (rule 1 on their stderr). */
  listedAfterOutsideNetworkAttempt: number;
  lowerBound: string;
  /** Started and did not list because of the harness: shown, not classified. */
  harnessArtifacts: number;
}

export const LOWER_BOUND =
  'Every count is a lower bound: stored stderr is a tail (its last 16 KiB; 500 characters in the PyPI first pass), so an earlier error can be cut off, a silent exit leaves nothing to classify, and an unlogged network attempt leaves no trace. No class is evidence of telemetry.';

export function runPhase(rows: RunRow[], classify: (r: RunRow) => FailureClass = classifyFailure): RunPhase {
  const stopped = rows.filter((r) => r.started === true && r.listed !== true);
  const failed = stopped.filter((r) => r.harnessArtifact === undefined);
  const byClass = Object.fromEntries(FAILURE_CLASSES.map((c) => [c, 0])) as Record<FailureClass, number>;
  for (const r of failed) byClass[classify(r)]++;
  return {
    failed: failed.length,
    byClass,
    listedAfterOutsideNetworkAttempt: rows.filter((r) => r.listed === true && outsideNetworkAttempt(r.stderrTail)).length,
    lowerBound: LOWER_BOUND,
    harnessArtifacts: stopped.length - failed.length,
  };
}

export interface RunComparison {
  /** First-pass rows that were re-run. */
  rerun: number;
  /** Failed in the first pass, answered tools/list in the re-run: a re-run disagreement. */
  nowListed: number;
  /** Failed in both passes, at a different stage. */
  stageChanged: number;
  /** Failed at initialize in both passes, in a different class. */
  classChanged: number;
  /** "from -> to" for each class change, counted. */
  classChanges: Record<string, number>;
}

export function compareRuns(first: (RunRow & { package: string })[], rerun: (RunRow & { package: string })[]): RunComparison {
  const before = new Map(first.map((r) => [r.package, r]));
  const out: RunComparison = { rerun: 0, nowListed: 0, stageChanged: 0, classChanged: 0, classChanges: {} };
  for (const r of rerun) {
    const b = before.get(r.package);
    if (!b) continue;
    out.rerun++;
    if (r.listed === true) {
      out.nowListed++;
      continue;
    }
    if (r.failedAt !== b.failedAt) {
      out.stageChanged++;
      continue;
    }
    if (r.started === true && b.started === true) {
      const from = classifyFailure(b);
      const to = classifyFailure(r);
      if (from !== to) {
        out.classChanged++;
        const k = `${from} -> ${to}`;
        out.classChanges[k] = (out.classChanges[k] ?? 0) + 1;
      }
    }
  }
  return out;
}

/** Rows whose stored stderr reached the cap it was stored at. */
export function atCap(rows: RunRow[], cap: number): number {
  return rows.filter((r) => r.stderrAtCap ?? (r.stderrTail ?? '').length >= cap).length;
}

const lnFact = (n: number) => {
  let s = 0;
  for (let i = 2; i <= n; i++) s += Math.log(i);
  return s;
};
const lnChoose = (n: number, k: number) => (k < 0 || k > n ? -Infinity : lnFact(n) - lnFact(k) - lnFact(n - k));

/** One-sided Fisher exact p that the first sample's share is larger: P(X >= a), X hypergeometric. */
export function fisherGreater(a: number, n1: number, c: number, n2: number): number {
  const K = a + c;
  const N = n1 + n2;
  // At or below the smallest possible count, the probability is exactly 1; summing would give 1 - epsilon.
  if (a <= Math.max(0, K - n2)) return 1;
  let p = 0;
  for (let x = a; x <= Math.min(K, n1); x++) p += Math.exp(lnChoose(K, x) + lnChoose(N - K, n1 - x) - lnChoose(N, n1));
  return Math.min(1, p);
}

/** Wilson score interval at 95%. */
export function wilson(k: number, n: number): { low: number; high: number } {
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export type OutOfSampleVerdict = 'generalises' | 'pypi-specific' | 'inconclusive' | 'not testable';

/** The decision rule written in METHODOLOGY.md before the npm heads ran ("npm is the out-of-sample test"). */
export function outOfSample(pypi: { failed: number; k: number }, npm: { failed: number; k: number }): { pypiShare: number | null; npmShare: number | null; npmInterval: { low: number; high: number } | null; p: number | null; verdict: OutOfSampleVerdict } {
  if (!pypi.failed || !npm.failed) return { pypiShare: pypi.failed ? pypi.k / pypi.failed : null, npmShare: null, npmInterval: null, p: null, verdict: 'not testable' };
  const pypiShare = pypi.k / pypi.failed;
  const npmShare = npm.k / npm.failed;
  const p = fisherGreater(npm.k, npm.failed, pypi.k, pypi.failed);
  const twice = npmShare > 2 * pypiShare;
  const verdict: OutOfSampleVerdict = !twice && p >= 0.05 ? 'generalises' : twice && p < 0.05 ? 'pypi-specific' : 'inconclusive';
  return { pypiShare, npmShare, npmInterval: wilson(npm.k, npm.failed), p, verdict };
}

/** The row as its writable attempt saw it, when that attempt was kept; otherwise the row itself. */
export function withWritable(r: RunRow): RunRow {
  return r.writableAttempt ? { ...r, failure: r.writableAttempt.failure, stderrTail: r.writableAttempt.stderrTail } : r;
}

/** How many failures change class when the writable attempt's stderr is read instead of the read-only one's. */
export function compareAttempts(rows: RunRow[], classify: (r: RunRow) => FailureClass = classifyFailure) {
  const kept = rows.filter((r) => r.writableAttempt !== undefined);
  const changes: Record<string, number> = {};
  for (const r of kept) {
    const a = classify(r);
    const b = classify(withWritable(r));
    if (a !== b) changes[`${a} -> ${b}`] = (changes[`${a} -> ${b}`] ?? 0) + 1;
  }
  return { rows: rows.length, writableKept: kept.length, sameTail: kept.filter((r) => r.writableAttempt!.stderrTail === r.stderrTail).length, changed: Object.values(changes).reduce((m, n) => m + n, 0), changes };
}

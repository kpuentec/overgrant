/**
 * M5: run-phase failure classes and the funnel, on invented harness rows.
 * The stderr here is written for the tests; no server's output is copied.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyFailure, classifyFailureExtended, compareAttempts, funnel, outsideNetworkAttempt, runPhase, withWritable, type RunRow } from '../bench/failures.js';

const exited = (stderrTail: string, code = 1): RunRow => ({ built: true, started: true, initialized: false, listed: false, tools: 0, failedAt: 'responded to initialize', failure: `exited (${code}) before answering`, stderrTail });

test('outside-network: name resolution failing, in Python and Node wording', () => {
  assert.equal(classifyFailure(exited('RuntimeError: could not fetch helper binary: <urlopen error [Errno -3] Temporary failure in name resolution>')), 'outside-network');
  assert.equal(classifyFailure(exited('Error: getaddrinfo ENOTFOUND assets.example.org')), 'outside-network');
  assert.equal(classifyFailure(exited('OSError: [Errno 101] Network is unreachable')), 'outside-network');
});

test('outside-network wins over a later rule in the same tail', () => {
  assert.equal(classifyFailure(exited('WARNING failed to fetch index: Temporary failure in name resolution\nError: No API key configured.')), 'outside-network');
});

test('a refused connection is not outside-network: loopback works with networking off', () => {
  assert.equal(classifyFailure(exited('Failed to connect to localhost:9000: [Errno 111] Connection refused')), 'connect-failed');
  assert.equal(classifyFailure(exited('{"error": {"type": "ConnectError", "retryable": true}}')), 'connect-failed');
});

test('mcp-sdk-drift: the mcp package API, and only that package', () => {
  assert.equal(classifyFailure(exited("ImportError: cannot import name 'McpThing' from 'mcp' (/venv/lib/python3.12/site-packages/mcp/__init__.py)")), 'mcp-sdk-drift');
  assert.equal(classifyFailure(exited("ModuleNotFoundError: No module named 'mcp.server.oldname'")), 'mcp-sdk-drift');
  assert.equal(classifyFailure(exited("AttributeError: 'Server' object has no attribute 'tool'")), 'mcp-sdk-drift');
  assert.equal(classifyFailure(exited("ModuleNotFoundError: No module named 'anyio'")), 'missing-module', 'another dependency is not SDK drift');
  assert.equal(classifyFailure(exited("ModuleNotFoundError: No module named 'mcp_helpers'")), 'missing-module', 'a module merely named like mcp is not the SDK');
});

test('undeclared-credential: a credential word and a requirement on one line', () => {
  assert.equal(classifyFailure(exited('Error: No API key configured. Run: tool setup')), 'undeclared-credential');
  assert.equal(classifyFailure(exited('Value error, service credentials are required: set SERVICE_TOKEN')), 'undeclared-credential');
  assert.equal(classifyFailure(exited('RuntimeError: All authentication methods failed. Please configure credentials.')), 'undeclared-credential');
  assert.equal(classifyFailure(exited('RuntimeError: SVC_CLIENT_ID and SVC_CLIENT_SECRET are required for credential exchange.')), 'undeclared-credential');
  assert.equal(classifyFailure(exited('INFO loaded token cache\nTypeError: bad operand')), 'other', 'a credential word with no requirement is not this class');
});

test('undeclared-path: a location variable reported not set', () => {
  assert.equal(classifyFailure(exited('tool failed: NOTES_VAULT_PATH is not set. Point it at your vault root.')), 'undeclared-path');
  assert.equal(classifyFailure(exited('DATA_DIR must be set')), 'undeclared-path');
});

test('system libraries come before missing modules, so an ImportError for a .so is the library', () => {
  assert.equal(classifyFailure(exited('ImportError: libfoo.so.1: cannot open shared object file: No such file or directory')), 'missing-system-library');
  assert.equal(classifyFailure(exited('Error: spawn ffmpeg ENOENT')), 'missing-system-library');
  assert.equal(classifyFailure(exited("Error: Cannot find module 'left-pad'")), 'missing-module');
});

test('platform, arguments, timeout, silence, and the rest', () => {
  assert.equal(classifyFailure(exited("PlatformUnsupportedError: tool does not support platform 'linux'; use darwin or win32.")), 'unsupported-platform');
  assert.equal(classifyFailure(exited('usage: tool [-h] url\ntool: error: the following arguments are required: url', 2)), 'arguments');
  assert.equal(classifyFailure(exited('usage: tool [-h]\ntool: error: unrecognized arguments: --stdio', 2)), 'arguments');
  assert.equal(classifyFailure(exited("Usage: tool [OPTIONS]\nTry 'tool --help' for help.\nError: Mode X requires the --flag flag.", 2)), 'arguments', 'click wording');
  assert.equal(classifyFailure(exited('options:\n  -h, --help  show this help message and exit\n  --policy POLICY', 2)), 'other', 'help text alone states no error');
  assert.equal(classifyFailure({ ...exited('INFO: serving on http://localhost:8000'), failure: 'no answer within 60000 ms' }), 'no-stdio-answer');
  assert.equal(classifyFailure(exited('', 0)), 'silent-exit');
  assert.equal(classifyFailure(exited('  \n', 2)), 'silent-exit', 'whitespace is silence');
  assert.equal(classifyFailure(exited('sqlite3.OperationalError: unable to open database file')), 'other');
});

test('outsideNetworkAttempt is rule 1 alone', () => {
  assert.equal(outsideNetworkAttempt('WARNING could not fetch sitemap: [Errno -3] Temporary failure in name resolution'), true);
  assert.equal(outsideNetworkAttempt('ERROR failed to connect to localhost:9877: [Errno 111] Connection refused'), false);
  assert.equal(outsideNetworkAttempt(undefined), false);
});

const listed = (tools: number, stderrTail = ''): RunRow => ({ built: true, started: true, initialized: true, listed: true, tools, failedAt: null, failure: null, stderrTail });

test('funnel: each stage counts the rows that got that far', () => {
  const rows: RunRow[] = [
    { failedAt: 'launch command derived', failure: 'unfilled template' },
    { built: false, failedAt: 'container built', failure: 'no wheel' },
    exited('Error: No API key configured.'),
    listed(0),
    listed(4),
    listed(12),
  ];
  assert.deepEqual(funnel(rows), { attempted: 6, launchCommandDerived: 5, containerBuilt: 4, processStarted: 4, respondedToInitialize: 3, answeredToolsList: 3, returnedAtLeastOneTool: 2, harnessArtifact: 0 });
});

test('runPhase: classifies only the rows that started and did not list, and counts listed servers that reached outside', () => {
  const rows: RunRow[] = [
    { failedAt: 'container built', failure: 'no wheel' },
    exited('Error: No API key configured.'),
    exited('', 0),
    listed(3, 'WARNING index fetch failed: Temporary failure in name resolution'),
    listed(5, 'ERROR Connection refused'),
  ];
  const r = runPhase(rows);
  assert.equal(r.failed, 2);
  assert.equal(r.byClass['undeclared-credential'], 1);
  assert.equal(r.byClass['silent-exit'], 1);
  assert.equal(Object.values(r.byClass).reduce((a, b) => a + b, 0), 2, 'every class is present, and they sum to the failures');
  assert.equal(r.listedAfterOutsideNetworkAttempt, 1);
  // The caveat names both caps: 16 KiB from the PyPI re-run on, 500 characters in the PyPI first pass.
  assert.match(r.lowerBound, /16 KiB/);
  assert.match(r.lowerBound, /500 characters in the PyPI first pass/);
  assert.doesNotMatch(r.lowerBound, /stores only the last 500 characters/);
});

test('compareRuns: a re-run row that now lists is a disagreement; stage and class changes are counted apart', async () => {
  const { compareRuns } = await import('../bench/failures.js');
  const f = (p: string, r: RunRow) => ({ ...r, package: p });
  const first = [
    f('a', exited('', 0)),
    f('b', exited('', 0)),
    f('c', exited('Error: No API key configured.')),
    f('d', { built: false, failedAt: 'container built', failure: 'no wheel' }),
    f('e', listed(3)),
  ];
  const rerun = [
    f('a', exited('Traceback ...\nModuleNotFoundError: No module named \'anyio\'')),
    f('b', exited('', 0)),
    f('c', listed(7)),
    f('d', exited('usage: d [-h] url\nd: error: the following arguments are required: url', 2)),
  ];
  assert.deepEqual(compareRuns(first, rerun), { rerun: 4, nowListed: 1, stageChanged: 1, classChanged: 1, classChanges: { 'silent-exit -> missing-module': 1 } });
});

test('atCap counts stored tails at the cap they were stored at', async () => {
  const { atCap } = await import('../bench/failures.js');
  assert.equal(atCap([exited('x'.repeat(500)), exited('x'.repeat(499)), exited('')], 500), 1);
});

test('atCap prefers the recorded flag over the length, which redaction changes', async () => {
  const { atCap } = await import('../bench/failures.js');
  // By length this would be 2 (the two long tails); by the recorded flags it is 1.
  assert.equal(atCap([{ ...exited('short after redaction'), stderrAtCap: true }, { ...exited('x'.repeat(500)), stderrAtCap: false }, { ...exited('x'.repeat(600)), stderrAtCap: false }], 500), 1);
});

test('undeclared-credential: a missing-variables heading with a credential-named variable listed under it', () => {
  assert.equal(classifyFailure(exited('Configuration Error\nMissing required environment variables:\n  - SERVICE_URL\n  - SERVICE_TOKEN\n\nSee the docs.')), 'undeclared-credential');
  assert.equal(classifyFailure(exited('Missing required environment variables:\n  - SERVICE_URL\n  - SERVICE_REGION\n')), 'other', 'no credential-named variable listed: not this class');
  assert.equal(classifyFailure(exited('Missing required environment variables:\n  - SERVICE_URL\nline\nline\nline\nline\nline\n  - SERVICE_TOKEN')), 'other', 'only the five lines under the heading count');
});

test('fisherGreater: the classic 4 x 4 table', async () => {
  const { fisherGreater } = await import('../bench/failures.js');
  assert.ok(Math.abs(fisherGreater(3, 4, 1, 4) - 17 / 70) < 1e-12);
  assert.equal(fisherGreater(0, 4, 4, 4), 1);
});

test('wilson: 3 of 36 at 95%', async () => {
  const { wilson } = await import('../bench/failures.js');
  const w = wilson(3, 36);
  assert.ok(Math.abs(w.low - 0.02875) < 1e-3 && Math.abs(w.high - 0.21827) < 1e-3, JSON.stringify(w));
});

test('outOfSample: the verdict rule fixed before npm ran', async () => {
  const { outOfSample } = await import('../bench/failures.js');
  const pypi = { failed: 36, k: 3 };
  assert.equal(outOfSample(pypi, { failed: 40, k: 4 }).verdict, 'generalises', '10%: under twice 8.3%, not significantly larger');
  assert.equal(outOfSample(pypi, { failed: 40, k: 16 }).verdict, 'pypi-specific', '40%: over twice, and significant');
  assert.equal(outOfSample(pypi, { failed: 5, k: 1 }).verdict, 'inconclusive', '20%: over twice, but too few to be significant');
  assert.equal(outOfSample(pypi, { failed: 0, k: 0 }).verdict, 'not testable');
});

// Extended rules (METHODOLOGY.md section 8, "Extended rules", added 2026-12-23
// after the npm heads ran). They are post hoc: written after reading npm's
// failures, so they describe npm and test nothing. The frozen rules stay the
// pre-registered test, and every figure says which rules produced it.
// Invented text in the shape of each Node/npm wording.
test('extended: Node and npm vocabulary the frozen rules lack, in the frozen class order', () => {
  const cases: [string, string][] = [
    ['Error: Not authenticated. Run `tool auth login` first.', 'undeclared-credential'],
    ['{"error":"Unauthenticated: run tool login"}', 'undeclared-credential'],
    ['ERROR: [<redacted> environment variable is not set\nINFO: Either set EXAMPLE_ACCESS_TOKEN or EXAMPLE_COOKIE_PATH', 'undeclared-credential'],
    ["Couldn't find a valid ICU package installed on the system. Please install libicu", 'missing-system-library'],
    ['Error: tool mcp needs bun. The MCP server runs on bun', 'missing-system-library'],
    ['panic: no podman implementation available: api (not available), cli (not available)', 'missing-system-library'],
    ['Error: Failed to load keytar native addon, checked ["../prebuilds/linux-arm64"] on prebuilds/linux-arm64', 'unsupported-platform'],
    ['Error: tool could not locate its platform binary.', 'unsupported-platform'],
    ["  ✖  unknown command 'tool-mcp'", 'arguments'],
    ['{"error":{"code":"CLI_USAGE_ERROR","message":"unknown command: tool-mcp"}}', 'arguments'],
    ['error: unknown option \'--stdio\'', 'arguments'],
    ['error: missing required argument \'path\'', 'arguments'],
    ['Unknown arguments: stdio, port', 'arguments'],
    ['serve needs --graph <id or name>, or --folder <path>.', 'arguments'],
  ];
  for (const [text, want] of cases) {
    assert.equal(classifyFailureExtended(exited(text)), want, text);
  }
});

test('extended: the frozen rules are untouched, and everything they already classify stays where it was', () => {
  assert.equal(classifyFailure(exited('Error: Not authenticated. Run `tool auth login` first.')), 'other', 'frozen rules do not know this wording');
  for (const text of ['getaddrinfo EAI_AGAIN example.org', "No module named 'mcp.server.fastmcp'", 'Error: EXAMPLE_API_KEY is required', 'libfoo.so.1: cannot open shared object file', "Error: Cannot find module 'x'", 'error: unrecognized arguments: --x', '']) {
    assert.equal(classifyFailureExtended(exited(text)), classifyFailure(exited(text)), text);
  }
});

test('extended: help text alone is still not arguments, and an unknown failure is still other', () => {
  const help = 'Commands:\n  serve  Start the server\nOptions:\n  -h, --help  Show help\nRun \'tool mcp\' to start the MCP server.';
  assert.equal(classifyFailureExtended(exited(help)), 'other');
  assert.equal(classifyFailureExtended(exited('SyntaxError: Invalid regular expression: /(?-i:x)/: Invalid group')), 'other');
  // Re-run under linux/amd64 (2026-12-23): the one exec format error came
  // from a JavaScript bin with no #! line, which fails on every platform.
  assert.equal(classifyFailureExtended(exited('exec /app/node_modules/.bin/tool: exec format error')), 'other');
});

test('runPhase takes the classifier, frozen by default', () => {
  const rows = [exited('Error: Not authenticated. Run `tool auth login` first.')];
  assert.equal(runPhase(rows).byClass.other, 1);
  assert.equal(runPhase(rows, classifyFailureExtended).byClass['undeclared-credential'], 1);
});

// A failure the harness caused is not a server failure (METHODOLOGY.md
// section 7, "Harness artifacts", 2026-12-23): it stays in the funnel as its
// own category and is left out of every failure count, frozen or extended.
test('a harness artifact is its own funnel category and is left out of the failure counts', () => {
  const caused: RunRow = { ...exited("Error [ERR_UNSUPPORTED_DIR_IMPORT]: Directory import '/tmp' is not supported"), harnessArtifact: 'launch filled /tmp for a required config file' };
  const rows = [caused, exited('Error: Not authenticated.'), exited('')];
  const f = funnel(rows);
  assert.equal(f.processStarted, 3, 'the funnel still shows it started');
  assert.equal(f.harnessArtifact, 1);
  for (const r of [runPhase(rows), runPhase(rows, classifyFailureExtended)]) {
    assert.equal(r.failed, 2);
    assert.equal(r.harnessArtifacts, 1);
    assert.equal(Object.values(r.byClass).reduce((a, b) => a + b, 0), 2);
  }
});

// Both attempts (METHODOLOGY.md section 7, 2026-12-23): when the read-only
// and writable attempts both fail, how many classes change if the writable
// attempt's stderr is read instead.
test('compareAttempts: counts kept writable attempts, identical tails and class changes; withWritable reads the writable attempt', () => {
  const both = (ro: string, w: string): RunRow => ({ ...exited(ro), writableAttempt: { failure: 'exited (1) before answering', stderrTail: w } });
  const rows = [both('', 'getaddrinfo EAI_AGAIN example.org'), both('Error: EXAMPLE_API_KEY is required', 'Error: EXAMPLE_API_KEY is required'), exited('no retry kept')];
  assert.equal(classifyFailure(withWritable(rows[0]!)), 'outside-network');
  assert.equal(withWritable(rows[2]!), rows[2], 'a row without a kept writable attempt is unchanged');
  assert.deepEqual(compareAttempts(rows), { rows: 3, writableKept: 2, sameTail: 1, changed: 1, changes: { 'silent-exit -> outside-network': 1 } });
  assert.deepEqual(compareAttempts(rows, classifyFailureExtended).changed, 1);
});

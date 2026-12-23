/**
 * M5 phase 1: the definitions of bench/METHODOLOGY.md section 3 and the
 * open-question-7 figures, on invented registry entries. No network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { credentialFree, credentialFreeStrict, locallyLaunchable, npmPackage, type Package, type Server } from '../bench/classify.js';
import { phase1 } from '../bench/frame.js';
import { responseState, stateOf } from '../bench/rows.js';

const flag = (name: string, isRequired = false, isSecret = false) => ({ name, type: null, isRequired, isSecret });
const pkg = (identifier: string, env: ReturnType<typeof flag>[] = [], over: Partial<Package> = {}): Package => ({ registryType: 'npm', identifier, version: '1.0.0', transport: 'stdio', environmentVariables: env, packageArguments: [], runtimeArguments: [], ...over });
const server = (name: string, packages: Package[], remotes: string[] = []): Server => ({ name, publisher: name.split('/')[0]!, version: '1', description: 'an invented server for a test', status: 'active', publishedAt: null, updatedAt: null, isLatest: true, remotes, packages });

test('definitions: locally launchable means a stdio package; the npm package is the first stdio npm one', () => {
  assert.equal(locallyLaunchable(server('a/remote', [], ['streamable-http'])), false);
  assert.equal(locallyLaunchable(server('a/sse', [pkg('x', [], { transport: 'sse' })])), false);
  const s = server('a/two', [pkg('py', [], { registryType: 'pypi' }), pkg('first'), pkg('second')]);
  assert.equal(locallyLaunchable(s), true);
  assert.equal(npmPackage(s)!.identifier, 'first');
});

test('definitions: credential-free refuses a required secret or credential-named declaration; strict refuses any required variable', () => {
  assert.equal(credentialFree(pkg('a')), true);
  assert.equal(credentialFree(pkg('a', [flag('GITHUB_TOKEN')])), true, 'optional');
  assert.equal(credentialFree(pkg('a', [flag('GITHUB_TOKEN', true)])), false, 'named like a credential');
  assert.equal(credentialFree(pkg('a', [flag('WHATEVER', true, true)])), false, 'marked secret');
  assert.equal(credentialFree(pkg('a', [flag('GCS_BUCKET', true)])), true, 'required but not a credential');
  assert.equal(credentialFreeStrict(pkg('a', [flag('GCS_BUCKET', true)])), false);
  assert.equal(credentialFree(pkg('a', [], { packageArguments: [flag('api-key', true)] })), false, 'arguments count too');
});

test('phase 1 figures: coverage, the distribution and the head, by the rule fixed in the methodology', () => {
  const servers = [
    server('p/a', [pkg('a')]),
    server('p/b', [pkg('b')]),
    server('q/c', [pkg('c', [flag('API_KEY', true)])]),
    server('q/d', [pkg('gone')]),
    server('r/e', [pkg('e', [], { registryType: 'pypi' })]),
    server('r/f', [], ['sse']),
  ];
  const rows = [
    { package: 'a', found: true, early: 10, late: 30, days: 60 },
    { package: 'b', found: true, early: 5, late: 0, days: 60 },
    { package: 'gone', found: false, early: null, late: null, days: 0 },
  ];
  const f = phase1(servers, { npm: rows, pypi: [{ package: 'e', found: true, early: 1, late: 2, days: 60 }] });
  assert.equal(f.registry.servers, 6);
  assert.equal(f.locallyLaunchable.servers, 5);
  assert.equal(f.locallyLaunchable.credentialFree, 4, 'a, b, gone, and the pypi one');
  // METHODOLOGY.md section 2: the frame ranks packages, so it never calls itself "the most-installed MCP servers".
  assert.doesNotMatch(f.frame.definition, /most-installed MCP servers/);
  assert.match(f.frame.definition, /^MCP servers attached to the most-installed packages/);
  assert.equal(f.ecosystems.npm.credentialFree, 3);
  assert.equal(f.ecosystems.npm.serversWithUsableSignal, 2);
  assert.equal(f.ecosystems.npm.serversWithNonZeroSignal, 1);
  assert.equal(f.ecosystems.npm.coverageOfCredentialFree, 2 / 3);
  assert.equal(f.ecosystems.pypi.serversWithNonZeroSignal, 1);
  assert.equal(f.frame.credentialFreeServersInFrame, 4);
  assert.equal(f.frame.coverageOfCredentialFreeLocal, 3 / 4);
  assert.equal(f.outsideFrame.servers, 0);
  assert.equal(f.ecosystems.npm.distribution.zero, 1);
  assert.equal(f.ecosystems.npm.head.top100Overlap, 2);
  assert.deepEqual(f.frame.combined.head.top100.map((r) => r.package), ['npm:a', 'pypi:e', 'npm:b']);
  assert.equal(f.decision.installSignal, false, 'fewer than 300 servers with a non-zero signal');
});

test('no data is never zero: a genuine zero, a failed or unattempted query, and a package absent from its registry are distinct states', () => {
  // How a response becomes a state, for both download services.
  assert.equal(responseState(200, true), 'counted');
  assert.equal(responseState(200, false), 'absent', 'npm bulk: the package is null in a 200');
  assert.equal(responseState(404, false), 'absent');
  assert.equal(responseState(403, false), 'failed', 'any other status is a failure, never an absence');
  assert.equal(responseState(400, false), 'failed');
  assert.equal(stateOf(undefined), 'unattempted');
  assert.equal(stateOf({ package: 'x', found: false, early: null, late: null, days: 0, error: 'HTTP 429 persisted' }), 'failed');
  assert.equal(stateOf({ package: 'x', found: true, early: 0, late: 0, days: 60 }), 'counted');

  const servers = ['a', 'zero', 'failed', 'gone', 'quiet', 'never'].map((n) => server(`p/${n}`, [pkg(n)]));
  const rows = [
    { package: 'a', found: true, early: 40, late: 50, days: 60 },
    { package: 'zero', found: true, early: 0, late: 0, days: 60 },
    { package: 'failed', found: false, early: null, late: null, days: 0, error: 'HTTP 429 persisted' },
    { package: 'gone', found: false, early: null, late: null, days: 0 },
    { package: 'quiet', found: false, early: null, late: null, days: 0 },
  ];
  const f = phase1(servers, { npm: rows }, { npm: { gone: false, quiet: true } });
  const want = { counted: 2, countedZero: 1, absent: 2, absentNotOnRegistry: 1, absentPublishedNoData: 1, absentUnchecked: 0, failed: 1, unattempted: 1 };
  assert.deepEqual(f.ecosystems.npm.states.packages, want);
  assert.deepEqual(f.ecosystems.npm.states.servers, want);
  assert.equal(f.ecosystems.npm.coverageOfCredentialFree, 2 / 6, 'only counted packages cover');
  assert.equal(f.ecosystems.npm.distribution.packages, 2);
  assert.equal(f.ecosystems.npm.distribution.zero, 1, 'the genuine zero, and only it');
  assert.deepEqual(f.ecosystems.npm.head.top100.map((r) => r.package), ['a', 'zero'], 'nothing without a count is ranked, not even last');
  assert.deepEqual(f.frame.combined.head.top100.map((r) => r.package), ['npm:a', 'npm:zero']);
});

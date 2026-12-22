/**
 * M5 phase 1: the definitions of bench/METHODOLOGY.md section 3 and the
 * open-question-7 figures, on invented registry entries. No network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { credentialFree, credentialFreeStrict, locallyLaunchable, npmPackage, type Package, type Server } from '../bench/classify.js';
import { phase1 } from '../bench/frame.js';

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

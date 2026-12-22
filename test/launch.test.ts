/**
 * M5 phase 3: how a registry package entry becomes the harness's command
 * line, and when it cannot (METHODOLOGY.md section 7). No network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveLaunch } from '../bench/launch.js';

test('fixed values are passed; optional declarations without a value are left out', () => {
  const d = deriveLaunch({ registryType: 'pypi', identifier: 'avrotize', version: '3.4.3', packageArguments: [{ type: 'positional', value: 'mcp' }, { type: 'named', name: '--port', isRequired: false }], environmentVariables: [{ name: 'LOG_LEVEL', isRequired: false, default: 'info' }] });
  assert.deepEqual(d, { ok: true, args: ['mcp'], env: {} });
});

test('named values, required defaults, and a filepath placeholder resolve; the default is used for a required variable', () => {
  const d = deriveLaunch({ registryType: 'npm', identifier: 'x', version: '1', packageArguments: [{ type: 'named', name: '--mode', value: 'stdio' }, { type: 'positional', isRequired: true, format: 'filepath', valueHint: 'directory' }], environmentVariables: [{ name: 'DATA_DIR', isRequired: true, default: '/tmp/data' }] });
  assert.deepEqual(d, { ok: true, args: ['--mode', 'stdio', '/tmp'], env: { DATA_DIR: '/tmp/data' } });
});

test('a required declaration with no value, default or filepath format cannot be launched, and says which', () => {
  assert.deepEqual(deriveLaunch({ registryType: 'pypi', identifier: 'y', version: '1', packageArguments: [{ type: 'named', name: '--service-config-file', isRequired: true }] }), { ok: false, reason: 'required argument --service-config-file has no value or default' });
  assert.deepEqual(deriveLaunch({ registryType: 'pypi', identifier: 'y', version: '1', environmentVariables: [{ name: 'SERVER_URL', isRequired: true }] }), { ok: false, reason: 'required environment variable SERVER_URL has no default' });
  assert.equal(deriveLaunch({ registryType: 'pypi', identifier: 'y', version: '1', packageArguments: [{ type: 'positional', value: '{config}' }] }).ok, false, 'an unfilled template is not a value');
});

test('a required secret is never filled, even with a default', () => {
  const d = deriveLaunch({ registryType: 'npm', identifier: 'z', version: '1', environmentVariables: [{ name: 'X', isRequired: true, isSecret: true, default: 'abc' }] });
  assert.equal(d.ok, false);
});

/**
 * M5 phase 3: how a registry package entry becomes the harness's command
 * line, and when it cannot (bench/METHODOLOGY.md section 7). No network.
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
  assert.deepEqual(d, { ok: true, args: ['--mode', 'stdio', '/tmp'], env: { DATA_DIR: '/tmp/data' }, filled: ['directory'] });
});

test('only the filepath placeholder is recorded as filled: a value or a declared default is the registry\'s', () => {
  const d = deriveLaunch({ registryType: 'npm', identifier: 'x', version: '1', packageArguments: [{ type: 'named', name: '--root', isRequired: true, default: '/srv' }, { type: 'named', name: '--config', isRequired: true, format: 'filepath' }] });
  assert.deepEqual(d, { ok: true, args: ['--root', '/srv', '--config', '/tmp'], env: {}, filled: ['--config'] });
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

import { interpretRuntime } from '../bench/launch.js';

test('uvx runtime arguments: --from replaces the requirement, --with adds one, --python picks the interpreter', () => {
  const r = interpretRuntime('pypi', [{ type: 'named', name: '--from', value: 'optimaru[mcp]==0.20.0' }, { type: 'positional', value: 'optimaru-mcp' }], 'optimaru', '0.20.0');
  assert.deepEqual(r, { requirements: ['optimaru[mcp]==0.20.0'], python: null, command: 'optimaru-mcp', leading: [], uninterpreted: [] });
  const w = interpretRuntime('pypi', [{ type: 'named', name: '--python', value: '3.13' }, { type: 'named', name: '--with', value: 'tiss[mcp]==0.6.0' }, { type: 'named', name: '--with', value: 'mcp>=2.3,<3' }], 'tiss', '0.6.0');
  assert.deepEqual(w, { requirements: ['tiss==0.6.0', 'tiss[mcp]==0.6.0', 'mcp>=2.3,<3'], python: '3.13', command: null, leading: [], uninterpreted: [] });
});

test('uvx: an unversioned --from of the same package is pinned to the registry version; positionals become a command or leading arguments', () => {
  const r = interpretRuntime('pypi', [{ type: 'named', name: '--from', value: 'llm-sandbox[mcp-docker]' }], 'llm-sandbox', '1.2.0');
  assert.deepEqual(r.requirements, ['llm-sandbox[mcp-docker]==1.2.0']);
  const p = interpretRuntime('pypi', [{ type: 'named', name: '-p', value: '3.13' }, { type: 'positional', value: 'start-mcp-server' }, { type: 'positional', value: '--project-from-cwd' }, { type: 'named', name: '--context', value: '' }], 'serena-agent', '1.0.0');
  assert.deepEqual(p, { requirements: ['serena-agent==1.0.0'], python: '3.13', command: null, leading: ['start-mcp-server', '--project-from-cwd'], uninterpreted: ['--context'] });
});

test('a range is not an interpreter version; unknown flags are recorded, not applied', () => {
  const r = interpretRuntime('pypi', [{ type: 'named', name: '--python', value: '>=3.11' }, { type: 'named', name: '--refresh' }], 'webrouter', '0.19.0');
  assert.equal(r.python, null);
  assert.deepEqual(r.uninterpreted, ['--python >=3.11', '--refresh']);
});

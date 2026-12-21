/**
 * Self-test for the fake MCP server fixture, driven directly (no proxy).
 * If these fail, every proxy and recorder test built on the fixture is suspect.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FAKE_SERVER, LEGACY_INIT, StdioClient, modernMeta } from './helpers.js';
import type { FakeConfig } from './fixtures/fake-server.js';

function server(config: FakeConfig): StdioClient {
  return new StdioClient(process.execPath, [FAKE_SERVER], { ...process.env, FAKE_MCP_CONFIG: JSON.stringify(config) });
}

test('fixture: legacy initialize returns configured serverInfo', async () => {
  const c = server({ serverInfo: { name: 'cfg-server', version: '4.5.6' } });
  const res = await c.request('initialize', LEGACY_INIT);
  assert.deepEqual(res.result.serverInfo, { name: 'cfg-server', version: '4.5.6' });
  assert.equal((await c.close()).code, 0);
});

test('fixture: modern server/discover and _meta serverInfo; initialize refused', async () => {
  const c = server({ era: 'modern', serverInfo: { name: 'm', version: '2.0.0' } });
  const res = await c.request('server/discover', { _meta: modernMeta() });
  assert.deepEqual(res.result._meta['io.modelcontextprotocol/serverInfo'], { name: 'm', version: '2.0.0' });
  const init = await c.request('initialize', LEGACY_INIT);
  assert.ok(init.error);
  await c.close();
});

test('fixture: tools/list returns configured tools, paginated when asked', async () => {
  const tools = [1, 2, 3, 4, 5].map((n) => ({ name: `t${n}`, inputSchema: { type: 'object' } }));
  const c = server({ tools, pageSize: 2 });
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const res = await c.request('tools/list', cursor ? { cursor } : {});
    names.push(...res.result.tools.map((t: { name: string }) => t.name));
    cursor = res.result.nextCursor;
  } while (cursor);
  assert.deepEqual(names, ['t1', 't2', 't3', 't4', 't5']);
  await c.close();
});

test('fixture: tools/call outcomes', async () => {
  const c = server({
    behaviors: {
      bad: { kind: 'tool_error' },
      rpc: { kind: 'protocol_error', code: -32602 },
      silent: { kind: 'no_response' },
    },
  });
  const ok = await c.request('tools/call', { name: 'good', arguments: {} });
  assert.equal(ok.result.isError, undefined);
  const bad = await c.request('tools/call', { name: 'bad', arguments: {} });
  assert.equal(bad.result.isError, true);
  const rpc = await c.request('tools/call', { name: 'rpc', arguments: {} });
  assert.equal(rpc.error.code, -32602);
  const silent = await c.request('tools/call', { name: 'silent', arguments: {} }, 300);
  assert.equal(silent, null);
  await c.close();
});

test('fixture: exit mid-response leaves a partial frame and the exit code', async () => {
  const c = server({ behaviors: { die: { kind: 'exit_mid_response', code: 7 } } });
  const res = await c.request('tools/call', { name: 'die', arguments: {} }, 1000);
  assert.equal(res, null);
  const { code } = await c.exited;
  assert.equal(code, 7);
  const raw = Buffer.concat(c.rawStdout).toString('utf8');
  assert.ok(raw.length > 0 && !raw.endsWith('\n'));
});

test('fixture: unprompted list_changed and server->client request', async () => {
  const c = server({ onStart: [{ emit: 'list_changed' }, { emit: 'server_request' }] });
  await c.waitFor((m) => m.method === 'notifications/tools/list_changed');
  const req = await c.waitFor((m) => m.method === 'sampling/createMessage');
  assert.ok(req.id !== undefined);
  await c.close();
});

test('fixture: input_required then completes on retry with requestState', async () => {
  const c = server({
    era: 'modern',
    behaviors: {
      ask: {
        kind: 'input_required',
        inputRequests: { q: { method: 'elicitation/create', params: {} } },
        requestState: 'rs-1',
        then: { kind: 'success' },
      },
    },
  });
  const first = await c.request('tools/call', { name: 'ask', arguments: {} });
  assert.equal(first.result.resultType, 'input_required');
  const second = await c.request('tools/call', { name: 'ask', arguments: {}, requestState: 'rs-1', inputResponses: { q: {} } });
  assert.equal(second.result.resultType, undefined);
  await c.close();
});

test('fixture: malformed frames, stderr, exit code', async () => {
  const c = server({
    onStart: [
      { emit: 'invalid_json' },
      { emit: 'duplicate_keys' },
      { emit: 'non_utf8' },
      { emit: 'oversized', bytes: 100_000 },
      { stderr: 'fixture-stderr-line\n' },
    ],
    exitOnEof: 5,
  });
  await new Promise((r) => setTimeout(r, 200));
  const { code } = await c.close();
  assert.equal(code, 5);
  const raw = Buffer.concat(c.rawStdout);
  assert.ok(raw.includes(Buffer.from([0xff, 0xfe])));
  assert.ok(raw.length > 100_000);
  assert.match(Buffer.concat(c.rawStderr).toString(), /fixture-stderr-line/);
});

test('fixture: die on signal', async () => {
  const c = server({ onStart: [{ signal: 'SIGTERM' }] });
  const { signal } = await c.exited;
  assert.equal(signal, 'SIGTERM');
});

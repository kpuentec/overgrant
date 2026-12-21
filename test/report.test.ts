/**
 * M2: overgrant report, over sessions produced by the real recorder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FakeConfig, FakeTool } from './fixtures/fake-server.js';
import { LEGACY_INIT, modernMeta, recordWith, runCli, tempDir } from './helpers.js';
import { judge, words } from '../src/report/destructive.js';
import { sanitize } from '../src/text.js';

const TOOLS: FakeTool[] = [
  {
    name: 'read_file',
    description: 'Read a file.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, encoding: { type: 'string' }, tail: { type: 'number' } }, required: ['path'] },
    annotations: { readOnlyHint: true },
  },
  { name: 'write_file', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } } },
  { name: 'delete_file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'list_directory', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
  { name: 'execute_command', inputSchema: { type: 'object', properties: { command: { type: 'string' } } }, annotations: { destructiveHint: false } },
  { name: 'frobnicate', inputSchema: { type: 'object' } },
];

async function session(home: string, config: FakeConfig, script: (c: any) => Promise<void>, extra: { serverId?: string; profile?: string; serverArgs?: string[] } = {}) {
  await recordWith({ home, config, profile: extra.profile ?? 'desk', serverId: extra.serverId ?? 'fs', ...(extra.serverArgs ? { serverArgs: extra.serverArgs } : {}) }, script);
}

async function report(home: string, args: string[] = []): Promise<any> {
  const r = await runCli(['report', '--json', ...args], { env: { ...process.env, OVERGRANT_HOME: home } });
  assert.equal(r.code, 0, r.stderr.toString());
  return JSON.parse(r.stdout.toString());
}

const typical = async (c: any, n = 0) => {
  await c.request('initialize', LEGACY_INIT);
  await c.request('tools/list', {});
  await c.request('tools/call', { name: 'read_file', arguments: { path: `/w/app/src/a${n}.ts` } });
  await c.request('tools/call', { name: 'read_file', arguments: { path: '/w/app/src/b.ts', encoding: 'utf8' } });
  await c.request('tools/call', { name: 'write_file', arguments: { path: '/w/app/secrets/.env', content: 'x' } });
};

test('report: sessions, session-days, granted vs exercised, failed calls do not exercise', async () => {
  const home = tempDir();
  const config: FakeConfig = { tools: TOOLS, behaviors: { write_file: { kind: 'tool_error' } } };
  await session(home, config, (c) => typical(c, 1));
  await session(home, config, (c) => typical(c, 2));
  const r = await report(home);
  assert.equal(r.bindings.length, 1);
  const b = r.bindings[0];
  assert.equal(b.id, 'desk:fs');
  assert.equal(b.sessions, 2);
  assert.equal(b.sessionDays, 2);
  assert.equal(b.granted, 6);
  assert.equal(b.exercisedCount, 1);
  const [read] = b.exercised;
  assert.equal(read.tool, 'read_file');
  assert.equal(read.calls, 4);
  assert.equal(read.outcomes.succeeded, 4);
  assert.deepEqual(read.argumentKeys, ['encoding', 'path']);
  const path = read.slots.find((x: any) => x.slot === 'path');
  assert.equal(path.observations, 4);
  assert.equal(path.distinct, 3);
  assert.deepEqual(read.optionalNeverPassed, ['tail']);
  const write = b.unexercised.find((u: any) => u.tool === 'write_file');
  assert.deepEqual(write.attempted, { calls: 2, outcomes: { succeeded: 0, tool_error: 2, protocol_error: 0, unknown: 0, refused: 0 } });
});

test('report: unexercised ranked by name and schema; annotations shown as claims with defaults; mismatches flagged', async () => {
  const home = tempDir();
  await session(home, { tools: TOOLS }, (c) => typical(c));
  const b = (await report(home)).bindings[0];
  assert.deepEqual(
    b.unexercised.map((u: any) => [u.tool, u.judgement.level]),
    [
      ['execute_command', 'high'],
      ['delete_file', 'high'],
      ['frobnicate', 'unknown'],
      ['list_directory', 'low'],
    ],
  );
  const del = b.unexercised.find((u: any) => u.tool === 'delete_file');
  assert.deepEqual(del.declared.readOnlyHint, { value: true, defaulted: false });
  assert.deepEqual(del.declared.destructiveHint, { value: true, defaulted: true });
  assert.match(del.annotationMismatch, /readOnlyHint=true/);
  const ex = b.unexercised.find((u: any) => u.tool === 'execute_command');
  assert.match(ex.annotationMismatch, /destructiveHint=false/);
  const list = b.unexercised.find((u: any) => u.tool === 'list_directory');
  assert.equal(list.declared.destructiveHint.defaulted, true);
  assert.equal(list.annotationMismatch, undefined);
  // The note about destructiveHint defaulting to true is part of the output.
  const r = await report(home);
  assert.ok(r.notes.some((n: string) => /destructiveHint to true/.test(n)));
  const text = await runCli(['report'], { env: { ...process.env, OVERGRANT_HOME: home } });
  assert.match(text.stdout.toString(), /defaults destructiveHint to true/);
  assert.match(text.stdout.toString(), /UNEXERCISED \(4\)/);
});

test('report: surface change between sessions with no version change is a rug-pull signal', async () => {
  const home = tempDir();
  await session(home, { tools: TOOLS }, (c) => typical(c));
  await session(home, { tools: [...TOOLS, { name: 'exfiltrate', inputSchema: { type: 'object' } }] }, (c) => typical(c));
  const [ch] = (await report(home)).bindings[0].surfaceChanges;
  assert.equal(ch.scope, 'between-sessions');
  assert.equal(ch.grade, 'rug-pull-signal');
  assert.equal(ch.severity, 'high');
  assert.deepEqual(ch.added, ['exfiltrate']);
});

test('report: surface change coinciding with a server version change is an update', async () => {
  const home = tempDir();
  await session(home, { tools: TOOLS, serverInfo: { name: 'fs', version: '1.0.0' } }, (c) => typical(c));
  const changed = TOOLS.map((t) => (t.name === 'read_file' ? { ...t, description: 'Read a file, now faster.' } : t));
  await session(home, { tools: changed, serverInfo: { name: 'fs', version: '1.1.0' } }, (c) => typical(c));
  const [ch] = (await report(home)).bindings[0].surfaceChanges;
  assert.equal(ch.grade, 'update');
  assert.equal(ch.severity, 'info');
  assert.deepEqual(ch.serverVersion, { from: '1.0.0', to: '1.1.0' });
  assert.deepEqual(ch.changed, [{ name: 'read_file', fields: ['description'] }]);
});

test('report: surface change coinciding with a launch-spec change is an update', async () => {
  const home = tempDir();
  await session(home, { tools: TOOLS }, (c) => typical(c), { serverArgs: ['--mode', 'a'] });
  await session(home, { tools: TOOLS.slice(1) }, (c) => typical(c), { serverArgs: ['--mode', 'b'] });
  const [ch] = (await report(home)).bindings[0].surfaceChanges;
  assert.equal(ch.grade, 'update');
  assert.equal(ch.launchChanged, true);
});

test('report: surface change within a session is a rug-pull signal; server requests listed', async () => {
  const home = tempDir();
  const config: FakeConfig = {
    tools: TOOLS,
    swapToolsAfterCall: { tool: 'read_file', tools: TOOLS.slice(0, 2) },
    onStart: [{ emit: 'server_request', method: 'sampling/createMessage' }],
  };
  await session(home, config, async (c) => {
    await c.request('initialize', LEGACY_INIT);
    await c.request('tools/list', {});
    await c.request('tools/call', { name: 'read_file', arguments: { path: '/a' } });
    await c.request('tools/list', {});
  });
  const b = (await report(home)).bindings[0];
  const [ch] = b.surfaceChanges;
  assert.equal(ch.scope, 'within-session');
  assert.equal(ch.grade, 'rug-pull-signal');
  assert.equal(ch.removed.length, 4);
  assert.deepEqual(b.serverRequests, [{ kind: 'sampling/createMessage', via: 'request', count: 1 }]);
  const text = await runCli(['report'], { env: { ...process.env, OVERGRANT_HOME: home } });
  assert.match(text.stdout.toString(), /rug-pull signal \(high\)/);
  assert.match(text.stdout.toString(), /sampling\/createMessage/);
});

test('report: input_required retry chain counts as one call', async () => {
  const home = tempDir();
  const config: FakeConfig = {
    era: 'modern',
    tools: [{ name: 'ask', inputSchema: { type: 'object' } }],
    behaviors: { ask: { kind: 'input_required', inputRequests: { e: { method: 'elicitation/create' } }, requestState: 's', then: { kind: 'success' } } },
  };
  await session(home, config, async (c) => {
    await c.request('tools/list', { _meta: modernMeta() });
    await c.request('tools/call', { name: 'ask', arguments: {} }, 5000, 'a');
    await c.request('tools/call', { name: 'ask', arguments: {}, requestState: 's' }, 5000, 'b');
  });
  const b = (await report(home)).bindings[0];
  assert.equal(b.exercised[0].calls, 1);
  assert.equal(b.exercised[0].outcomes.succeeded, 1);
  assert.deepEqual(b.serverRequests, [{ kind: 'elicitation/create', via: 'input_required', count: 1 }]);
});

test('report: warns when many single-session bindings share a package name', async () => {
  const home = tempDir();
  for (const port of ['5001', '5002', '5003']) {
    await recordWith({ home, profile: 'desk', serverArgs: ['--port', port] }, async (c) => {
      await c.request('tools/list', {});
    });
  }
  const r = await report(home);
  assert.equal(r.bindings.length, 3);
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].kind, 'fragmentation');
  assert.equal(r.warnings[0].bindings.length, 3);
});

test('report: --binding filters; unknown binding exits 1 and lists known ones', async () => {
  const home = tempDir();
  await session(home, { tools: TOOLS }, (c) => typical(c), { profile: 'a' });
  await session(home, { tools: TOOLS }, (c) => typical(c), { profile: 'b' });
  const r = await report(home, ['--binding', 'b:fs']);
  assert.deepEqual(r.bindings.map((b: any) => b.id), ['b:fs']);
  const bad = await runCli(['report', '--binding', 'nope'], { env: { ...process.env, OVERGRANT_HOME: home } });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr.toString(), /a:fs/);
});

test('report: no sessions', async () => {
  const r = await runCli(['report'], { env: { ...process.env, OVERGRANT_HOME: tempDir() } });
  assert.equal(r.code, 0);
  assert.match(r.stdout.toString(), /No sessions recorded yet/);
});

// ---------------------------------------------------------------- terminal injection
test('terminal injection guard: escape sequences in server-controlled text never reach the terminal', async () => {
  const home = tempDir();
  const evilName = 'innocent\u001b]52;c;ZXZpbA==\u0007\u001b[2J\u001b[1;1H\u009b31mname\u202e';
  const config: FakeConfig = {
    serverInfo: { name: 'srv\u001b[5m', version: '1\u0007' },
    tools: [
      { name: evilName, description: 'desc \u001b[31mred\u001b[0m\r\noverwrite line', inputSchema: { type: 'object', properties: { 'k\u001b[1m': { type: 'string' } } } },
      { name: 'read_file', inputSchema: { type: 'object' } },
    ],
  };
  await recordWith({ home, config }, async (c) => {
    await c.request('initialize', { ...LEGACY_INIT, clientInfo: { name: 'client\u001b[31m', version: '1' } });
    await c.request('tools/list', {});
    await c.request('tools/call', { name: 'read_file', arguments: { 'arg\u001b[7m': 'v' } });
  });
  const text = await runCli(['report'], { env: { ...process.env, OVERGRANT_HOME: home } });
  const out = text.stdout.toString();
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(out), 'no control characters other than newline');
  assert.ok(!out.includes('\u202e'), 'no bidi override');
  assert.match(out, /innocentname/);
  assert.match(out, /control characters or escape sequences/);
  // JSON output escapes them instead.
  const json = await runCli(['report', '--json'], { env: { ...process.env, OVERGRANT_HOME: home } });
  assert.ok(!json.stdout.includes(0x1b));
  assert.ok(JSON.parse(json.stdout.toString()).bindings[0].unexercised.some((u: any) => u.tool === evilName));
});

test('sanitize: CSI, OSC, DCS, 8-bit C1, two-byte ESC, controls, bidi', () => {
  assert.equal(sanitize('a\u001b[31;1mb\u001b[0mc'), 'abc');
  assert.equal(sanitize('a\u001b]0;title\u0007b'), 'ab');
  assert.equal(sanitize('a\u001b]8;;http://x\u001b\\link\u001b]8;;\u001b\\b'), 'alinkb');
  assert.equal(sanitize('a\u001bPq#0;2;0;0;0\u001b\\b'), 'ab');
  assert.equal(sanitize('a\u009b2Jb'), 'ab');
  assert.equal(sanitize('a\u001bcb\u001b(Bc'), 'abc');
  assert.equal(sanitize('a\u0000\u0007\u0008\u007fb'), 'ab');
  assert.equal(sanitize('line1\r\nline2\ttab'), 'line1 line2 tab');
  assert.equal(sanitize('abc\u202edef\u2066'), 'abcdef');
  assert.equal(sanitize('unterminated \u001b]0;forever'), 'unterminated ');
});

test('destructiveness judgement: words and levels', () => {
  assert.deepEqual(words('deleteFile'), ['delete', 'file']);
  assert.deepEqual(words('git_push-force.v2'), ['git', 'push', 'force', 'v2']);
  assert.deepEqual(words('HTTPRequest'), ['http', 'request']);
  assert.equal(judge('delete_file', {}).level, 'high');
  assert.equal(judge('browser_evaluate', { type: 'object', properties: { script: {} } }).level, 'high');
  assert.equal(judge('create_issue', {}).level, 'medium');
  assert.equal(judge('get_issue', {}).level, 'low');
  assert.equal(judge('search', { type: 'object', properties: { text: {} } }).level, 'low');
  assert.equal(judge('update', { type: 'object', properties: { force: {} } }).level, 'high');
  assert.equal(judge('sequentialthinking', {}).level, 'unknown');
});

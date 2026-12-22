/**
 * overgrant status: dogfooding progress at a glance, over sessions produced
 * by the real recorder. Sessions with no calls (a probe, or a connection not
 * yet used) are counted, and kept apart from sessions that carry calls.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FakeConfig } from './fixtures/fake-server.js';
import { LEGACY_INIT, recordWith, runCli, tempDir } from './helpers.js';

const CONFIG: FakeConfig = { tools: [{ name: 'read_file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }, { name: 'write_file', inputSchema: { type: 'object' } }] };

async function status(home: string, json = true) {
  const r = await runCli(['status', ...(json ? ['--json'] : [])], { env: { ...process.env, OVERGRANT_HOME: home } });
  assert.equal(r.code, 0, r.stderr.toString());
  return json ? JSON.parse(r.stdout.toString()) : r.stdout.toString();
}

/** Move every timestamp in one session file back by a day. */
function backdate(file: string) {
  const text = readFileSync(file, 'utf8').replace(/"ts":"([^"]+)"/g, (_, ts: string) => `"ts":"${new Date(Date.parse(ts) - 86_400_000).toISOString()}"`);
  writeFileSync(file, text);
}

test('status: bindings, sessions, session-days, first and last trace, and progress toward the two-session-day gate', async () => {
  const home = tempDir();
  // A probe: the client connects, initializes, and leaves.
  await recordWith({ home, config: CONFIG, profile: 'cc', serverId: 'fs' }, async (c: any) => {
    await c.request('initialize', LEGACY_INIT);
  });
  for (let i = 0; i < 2; i++)
    await recordWith({ home, config: CONFIG, profile: 'cc', serverId: 'fs' }, async (c: any) => {
      await c.request('initialize', LEGACY_INIT);
      await c.request('tools/list', {});
      await c.request('tools/call', { name: 'read_file', arguments: { path: `/w/a${i}` } });
    });
  const dir = join(home, 'sessions');
  const files = readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort();
  assert.equal(files.length, 3);
  backdate(join(dir, files[1]!));

  const s = await status(home);
  assert.equal(s.bindings.length, 1);
  const b = s.bindings[0];
  assert.equal(b.id, 'cc:fs');
  assert.equal(b.sessions, 3);
  assert.equal(b.sessionsWithCalls, 2, 'the probe carries no call');
  assert.equal(b.sessionDays, 3);
  assert.equal(b.sessionDaysWithCalls, 2);
  assert.equal(b.calls, 2);
  assert.deepEqual(b.gate, { sessionDaysNeeded: 2, sessionDaysWithCalls: 2, met: true });
  assert.ok(b.firstTrace < b.lastTrace);
  assert.equal(s.totals.bindings, 1);
  assert.equal(s.totals.sessions, 3);
  assert.equal(s.totals.firstTrace, b.firstTrace);

  const text = await status(home, false);
  assert.match(text, /cc:fs/);
  assert.match(text, /2 of 2 session-days with calls/);
  assert.match(text, /1 with no calls;/);
});

test('status: an empty store says so and exits 0', async () => {
  const s = await status(tempDir());
  assert.deepEqual(s.bindings, []);
  assert.equal(s.totals.sessions, 0);
  assert.match(await status(tempDir(), false), /no sessions recorded yet/);
});

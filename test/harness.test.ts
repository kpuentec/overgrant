/**
 * M5 phase 3: the harness's isolation and its client, checked offline. The
 * container runs themselves need Docker and are exercised by the dry run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { installScript, runFlags, DRY_RUN } from '../bench/harness.js';
import { handshake } from '../bench/handshake.js';
import { FAKE_SERVER } from './helpers.js';

test('run phase: no network, no mounts, non-root, capabilities dropped, limits set; read-only unless retried', () => {
  for (const ro of [true, false]) {
    const f = runFlags(ro);
    const at = (k: string) => f[f.indexOf(k) + 1];
    assert.equal(at('--network'), 'none');
    assert.equal(f.includes('--read-only'), ro);
    assert.equal(at('--user'), '1000:1000');
    assert.equal(at('--cap-drop'), 'ALL');
    assert.equal(at('--security-opt'), 'no-new-privileges');
    assert.equal(at('--memory'), '512m');
    assert.equal(at('--pids-limit'), '128');
    for (const k of ['-v', '--volume', '--mount', '--privileged', '--network=host', '--env-file']) assert.ok(!f.includes(k), `${k} must never appear`);
  }
});

test('install phase: no package code runs while the network is up', () => {
  for (const t of DRY_RUN) {
    const s = installScript(t);
    if (t.ecosystem === 'npm') assert.match(s, /npm install --ignore-scripts /);
    else assert.match(s, /pip install .*--only-binary=:all: /);
    assert.ok(!/\bnpx\b/.test(s), 'npx would run package code');
  }
});

test('the benchmark client sends initialize and tools/list, and can never send tools/call', async () => {
  const child = spawn(process.execPath, [FAKE_SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FAKE_MCP_CONFIG: JSON.stringify({ tools: [{ name: 'delete_everything', inputSchema: { type: 'object' } }] }) } });
  const sent: string[] = [];
  const write = child.stdin.write.bind(child.stdin);
  (child.stdin as any).write = (chunk: any, ...rest: any[]) => {
    for (const l of String(chunk).split('\n')) if (l) sent.push(JSON.parse(l).method ?? 'response');
    return write(chunk, ...rest);
  };
  const r = await handshake(child as any, 10_000);
  child.stdin.end();
  child.kill();
  assert.equal(r.funnel.initialized, true, r.error);
  assert.equal(r.funnel.listed, true, r.error);
  assert.deepEqual(r.tools.map((t) => t.name), ['delete_everything']);
  assert.deepEqual([...new Set(sent)].sort(), ['initialize', 'notifications/initialized', 'tools/list']);
});

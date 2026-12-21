import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli, sha256, tempDir, FAKE_SERVER, LEGACY_INIT, StdioClient, CLI } from './helpers.js';
import { unwrap } from '../src/commands/wedge.js';

const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version as string;

function config(doc: unknown): string {
  const p = join(tempDir(), 'client.json');
  writeFileSync(p, JSON.stringify(doc, null, 2));
  return p;
}

const DOC = {
  mcpServers: {
    filesystem: {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/Users/me/work'],
      env: { GITHUB_TOKEN: 'env-secret-value-1', OTHER: 'env-secret-value-2' },
    },
    memory: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] },
    hosted: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer header-secret' } },
  },
  globalShortcut: 'Ctrl+Space',
};

test('wedge: prints the pinned replacement and the undo, changes nothing on disk', async () => {
  const p = config(DOC);
  const before = sha256(readFileSync(p));
  const mtime = statSync(p).mtimeMs;
  const r = await runCli(['wedge', '--config', p, '--client', 'claude-desktop']);
  assert.equal(r.code, 0, r.stderr.toString());
  const out = r.stdout.toString();
  assert.equal(sha256(readFileSync(p)), before);
  assert.equal(statSync(p).mtimeMs, mtime);

  const wrapped = JSON.stringify(['-y', `overgrant@${VERSION}`, 'record', '--profile', 'claude-desktop', '--server-id', 'filesystem', '--', 'npx', '-y', '@modelcontextprotocol/server-filesystem', '/Users/me/work']);
  assert.ok(out.includes(`"args": ${wrapped}`), out);
  assert.ok(out.includes(`"args": ${JSON.stringify(DOC.mcpServers.filesystem.args)}`), 'undo line present');
  assert.match(out, /to undo/);
  assert.ok(!/npx -y overgrant[^@]/.test(out) && !out.includes('"overgrant"'), 'never unpinned');
  assert.match(out, /Nothing was changed/);
});

test('wedge: never echoes env values or unrelated config', async () => {
  const r = await runCli(['wedge', '--config', config(DOC)]);
  const out = r.stdout.toString();
  for (const secret of ['env-secret-value-1', 'env-secret-value-2', 'header-secret', 'GITHUB_TOKEN', 'Ctrl+Space']) {
    assert.ok(!out.includes(secret), `printed ${secret}`);
  }
  assert.match(out, /"env": 2 variables, values not shown, unchanged/);
  assert.match(out, /server "hosted"\n  skipped: a remote \(HTTP\) server/);
});

test('wedge: --server selects one entry; unknown server exits 1', async () => {
  const p = config(DOC);
  const r = await runCli(['wedge', '--config', p, '--server', 'memory', '--profile', 'cursor-repo-a']);
  const out = r.stdout.toString();
  assert.match(out, /server "memory"/);
  assert.doesNotMatch(out, /server "filesystem"/);
  assert.ok(out.includes('"--profile","cursor-repo-a","--server-id","memory"'));
  const bad = await runCli(['wedge', '--config', p, '--server', 'nope']);
  assert.equal(bad.code, 1);
});

test('wedge: an already wrapped entry prints its undo', async () => {
  const p = config({
    mcpServers: {
      fs: { command: 'npx', args: ['-y', `overgrant@${VERSION}`, 'record', '--profile', 'p', '--server-id', 'fs', '--', 'npx', '-y', 'pkg', '/w'] },
    },
  });
  const out = (await runCli(['wedge', '--config', p])).stdout.toString();
  assert.match(out, /already recorded through overgrant/);
  assert.ok(out.includes('"args": ["-y","pkg","/w"]'));
  assert.deepEqual(unwrap('node', ['/x/overgrant/dist/src/cli.js', 'record', '--', 'uvx', 'srv']), { command: 'uvx', args: ['srv'] });
  assert.equal(unwrap('npx', ['-y', 'some-pkg', 'record', '--', 'x']), null);
});

test('wedge: unreadable JSON is reported without echoing the file', async () => {
  const p = join(tempDir(), 'broken.json');
  writeFileSync(p, '{"mcpServers": {"x": {"env": {"T": "leaky-token"}} ');
  const r = await runCli(['wedge', '--config', p]);
  assert.ok(!r.stdout.toString().includes('leaky-token'));
  assert.match(r.stdout.toString(), /present, not valid JSON; skipped/);
});

test('wedge: unknown client is a usage error', async () => {
  const r = await runCli(['wedge', '--client', 'not-a-client']);
  assert.equal(r.code, 2);
  assert.match(r.stderr.toString(), /unknown client/);
});

test('wedge --local: the printed line actually runs and records', async () => {
  const p = config({ mcpServers: { fake: { command: process.execPath, args: [FAKE_SERVER] } } });
  const out = (await runCli(['wedge', '--config', p, '--local', '--client', 'cursor'])).stdout.toString();
  const m = /with:\n {4}"command": (.*),\n {4}"args": (.*)\n/.exec(out);
  assert.ok(m, out);
  const command = JSON.parse(m![1]!) as string;
  const args = JSON.parse(m![2]!) as string[];
  assert.equal(args[0], CLI);
  const home = tempDir();
  const c = new StdioClient(command, args, { ...process.env, OVERGRANT_HOME: home });
  const res = await c.request('initialize', LEGACY_INIT);
  assert.equal(res.result.serverInfo.name, 'fake-server');
  await c.close();
  const files = (await import('node:fs')).readdirSync(join(home, 'sessions')).filter((f) => f.endsWith('.jsonl'));
  assert.equal(files.length, 1);
  const end = readFileSync(join(home, 'sessions', files[0]!), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  assert.equal(end.binding.id, 'cursor:fake');
});

test('wedge: lists every location it checked, with status', async () => {
  const home = tempDir();
  const project = tempDir();
  const r = await runCli(['wedge', '--client', 'cursor'], { env: { ...process.env, HOME: home, USERPROFILE: home }, cwd: project });
  assert.equal(r.code, 1);
  const out = r.stdout.toString();
  assert.match(out, /cursor project: .*\.cursor\/mcp\.json - not present/);
  assert.match(out, /cursor global: .*\.cursor\/mcp\.json - not present/);
});

test('wedge: claude-code reads project .mcp.json and local scope under projects[cwd]; user scope is flagged as undocumented', async () => {
  const home = tempDir();
  const project = (await import('node:fs')).realpathSync(tempDir());
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { proj: { command: 'npx', args: ['proj-server'] } } }));
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: { usr: { command: 'uvx', args: ['user-server'] } },
      projects: { [project]: { mcpServers: { loc: { command: 'node', args: ['local.js'], env: { K: 'hidden-env' } } } }, '/other': { mcpServers: { nope: { command: 'x' } } } },
    }),
  );
  const r = await runCli(['wedge', '--client', 'claude-code'], { env: { ...process.env, HOME: home, USERPROFILE: home }, cwd: project });
  assert.equal(r.code, 0, r.stderr.toString());
  const out = r.stdout.toString();
  assert.match(out, /server "proj"/);
  assert.match(out, /server "loc"/);
  assert.match(out, /server "usr"/);
  assert.doesNotMatch(out, /server "nope"/, 'other projects are not touched');
  assert.ok(!out.includes('hidden-env'));
  assert.match(out, /claude-code user: .* \[location not documented by the client; assumed\]/);
  assert.match(out, /source: https:\/\/code\.claude\.com\/docs\/en\/mcp, checked 2026-12-21/);
  assert.ok(out.includes('"--profile","claude-code","--server-id","loc"'));
});

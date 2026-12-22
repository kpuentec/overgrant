/**
 * Integration tests against a real MCP server: the reference filesystem
 * server, fetched from npm with npx at test time. It is not a dependency of
 * this package and is not in package.json.
 *
 * The package version is pinned so that a server release cannot change the
 * result of a run that changed nothing here. Bump it deliberately.
 *
 * If npx cannot fetch the package (offline, registry down), every test here
 * is skipped with the reason. These tests are not part of `npm test`; run
 * them with `npm run test:integration`.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLI, readSessions, runCli, tempDir } from '../helpers.js';
import { McpClient, type Era } from './mcp-client.js';

const PKG = '@modelcontextprotocol/server-filesystem@2.5.0';
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const CALL_TIMEOUT = 60_000;

/** A string that occurs only inside the file the test reads, never in a request. */
const SENTINEL = 'overgrant-sentinel-' + 'c9f1d4a7e2b8';

// One allowed directory, shared by the direct and the proxied run so that the
// paths the server echoes back (in error messages, in stderr) are the same.
// realpath: on macOS the temp dir is under /var, a link to /private/var, and
// the server reports resolved paths.
const root = realpathSync(tempDir('overgrant-it-fs-'));
const allowed = join(root, 'allowed');
mkdirSync(allowed);
writeFileSync(join(allowed, 'note.txt'), `first line\n${SENTINEL}\nlast line\n`);
const OUTSIDE = '/etc/hosts';

let skipReason: string | undefined;

before(() => {
  // Fetch the package and warm the npx cache, so that neither measured run
  // pays for the install or sees npm's install-time warnings on stderr.
  const r = spawnSync(NPX, ['-y', PKG, allowed], { input: '', encoding: 'utf8', timeout: 180_000 });
  if (r.error) skipReason = `cannot run npx to fetch ${PKG}: ${r.error.message}`;
  else if (r.status !== 0) skipReason = `npx could not fetch or start ${PKG} (exit ${r.status}): ${(r.stderr || '').trim().slice(0, 300)}`;
});

interface Transcript {
  era: Era;
  replies: Record<string, any>;
  stdout: Buffer;
  stderr: Buffer;
  exit: { code: number | null; signal: NodeJS.Signals | null };
}

/** One fixed message sequence, sent identically on every run, each request awaited before the next. */
async function drive(cmd: string, args: string[], env: NodeJS.ProcessEnv, era: Era): Promise<Transcript> {
  const c = new McpClient(cmd, args, env);
  const replies: Record<string, any> = {};
  let exit: Transcript['exit'];
  try {
    await c.connect(era, CALL_TIMEOUT);
    replies.list = await c.request('tools/list', {}, CALL_TIMEOUT);
    replies.readInside = await c.callTool('read_file', { path: join(allowed, 'note.txt') }, CALL_TIMEOUT);
    replies.readOutside = await c.callTool('read_file', { path: OUTSIDE }, CALL_TIMEOUT);
    replies.unknownTool = await c.callTool('overgrant_no_such_tool', {}, CALL_TIMEOUT);
    replies.listDir = await c.callTool('list_directory', { path: allowed }, CALL_TIMEOUT);
  } finally {
    exit = await c.close();
  }
  return { era, replies, stdout: c.stdout, stderr: c.stderr, exit };
}

const directArgs = ['-y', PKG, allowed];

for (const era of ['modern', 'legacy'] as const) {
  const home = tempDir(`overgrant-it-home-${era}-`);
  const env = { ...process.env, OVERGRANT_HOME: home };
  let direct: Transcript | undefined;
  let proxied: Transcript | undefined;

  async function both(): Promise<{ direct: Transcript; proxied: Transcript }> {
    if (!direct) direct = await drive(NPX, directArgs, env, era);
    if (!proxied) proxied = await drive(process.execPath, [CLI, 'record', '--', NPX, ...directArgs], env, era);
    return { direct, proxied };
  }

  test(`A [${era}] differential transparency: direct and through overgrant are byte-identical`, async (t) => {
    if (skipReason) return t.skip(skipReason);
    const { direct, proxied } = await both();

    // The sequence did what it was meant to do, directly.
    assert.ok(Array.isArray(direct.replies.list?.result?.tools), 'tools/list returned tools');
    assert.equal(direct.replies.readInside?.result?.isError, undefined, 'read inside the allowed dir succeeded');
    assert.equal(direct.replies.readOutside?.result?.isError, true, `read of ${OUTSIDE} failed`);
    assert.ok(direct.replies.unknownTool?.error, 'unknown tool is a JSON-RPC error');
    assert.ok(direct.replies.listDir?.result?.content, 'list_directory succeeded');

    // No normalisation: with one allowed directory for both runs, sequential
    // requests with the same ids, and a warm npx cache, nothing in this
    // server's output varies between runs. If a field ever does, normalise
    // that field here and say why; do not compare less.
    assert.equal(proxied.stdout.length, direct.stdout.length, 'stdout length');
    assert.ok(proxied.stdout.equals(direct.stdout), 'stdout bytes identical');
    assert.ok(proxied.stderr.equals(direct.stderr), `stderr bytes identical\n direct: ${JSON.stringify(direct.stderr.toString())}\nproxied: ${JSON.stringify(proxied.stderr.toString())}`);
    assert.deepEqual(proxied.exit, direct.exit, 'exit status');
  });

  test(`B [${era}] recording against the real server is correct`, async (t) => {
    if (skipReason) return t.skip(skipReason);
    const { direct } = await both();
    const sessions = readSessions(home);
    assert.equal(sessions.length, 1, 'exactly one session file (the direct run records nothing)');
    const s = sessions[0]!;

    assert.equal(statSync(join(home, 'sessions')).mode & 0o777, 0o700, 'sessions dir is 0700');
    assert.equal(statSync(s.file).mode & 0o777, 0o600, 'session file is 0600');

    const granted: string[] = direct.replies.list.result.tools.map((x: any) => x.name);
    t.diagnostic(`real server granted ${granted.length} tools: ${granted.join(', ')}`);
    const lists = s.events.filter((e: any) => e.type === 'tools_list');
    assert.equal(lists.length, 1);
    // As a set: the recorder stores tools sorted by name (the surface
    // fingerprint must not depend on the order the server listed them in).
    assert.deepEqual(lists[0].tools.map((x: any) => x.name), [...granted].sort(), 'recorded surface = what the server returned');
    assert.deepEqual(lists[0].serverOrder, granted, 'the server\'s own order is recorded too');

    const finals = s.events.filter((e: any) => e.type === 'tool_result' && e.final);
    const byId = new Map(finals.map((e: any) => [e.id, e]));
    const calls = s.events.filter((e: any) => e.type === 'tool_call');
    assert.equal(calls.length, 4);
    const outcome = (i: number) => (byId.get(calls[i].id) as any)?.outcome;

    assert.equal(calls[0].tool, 'read_file');
    assert.equal(outcome(0), 'succeeded', 'read inside the allowed dir');
    assert.equal(calls[1].tool, 'read_file');
    assert.ok(['tool_error', 'protocol_error'].includes(outcome(1)), `read of ${OUTSIDE}: ${outcome(1)}`);
    assert.equal(calls[2].tool, 'overgrant_no_such_tool');
    assert.equal(outcome(2), 'protocol_error', 'unknown tool');
    assert.equal(calls[3].tool, 'list_directory');
    assert.equal(outcome(3), 'succeeded', 'list_directory');

    // Real paths survive redaction: a random segment (the macOS per-user temp
    // folder, a mkdtemp suffix) is replaced, the rest of the path is kept.
    const readPath = calls[0].arguments.slots.find((x: any) => x.slot === 'path');
    assert.equal(typeof readPath.value, 'string', `path kept: ${JSON.stringify(readPath)}`);
    assert.ok(readPath.value.endsWith('/allowed/note.txt'), readPath.value);
    assert.equal(readPath.value.split('/').length, join(allowed, 'note.txt').split('/').length, 'same number of segments');
    t.diagnostic(`recorded path: ${readPath.value}`);

    // Result content is never recorded.
    assert.equal(s.raw.split(SENTINEL).length - 1, 0, 'the file body appears nowhere in the session log');
    assert.equal(s.raw.includes('[FILE] note.txt'), false, 'the directory listing appears nowhere in the session log');

    const end = s.events.find((e: any) => e.type === 'session_end');
    assert.ok(end, 'session_end present');
    assert.equal(end.exit.code, direct.exit.code, 'session_end carries the exit code');
    assert.equal(end.binding.profile, 'overgrant-integration', 'profile from clientInfo');

    // Arguments of the failed call are not evidence (docs/DESIGN.md B4).
    const r = await runCli(['report', '--json'], { env });
    assert.equal(r.code, 0, r.stderr.toString());
    const report = JSON.parse(r.stdout.toString());
    const rf = report.bindings[0].exercised.find((e: any) => e.tool === 'read_file');
    assert.equal(rf.calls, 2);
    for (const slot of rf.slots) assert.equal(slot.observations, 1, `slot ${slot.slot} counts only the successful call`);
  });

  test(`C [${era}] the report on a real server`, async (t) => {
    if (skipReason) return t.skip(skipReason);
    const { direct } = await both();
    const granted: string[] = direct.replies.list.result.tools.map((x: any) => x.name);

    const text = await runCli(['report'], { env: { ...env, NO_COLOR: '1' } });
    assert.equal(text.code, 0, text.stderr.toString());
    t.diagnostic('report output:\n' + text.stdout.toString());

    const r = await runCli(['report', '--json'], { env });
    const report = JSON.parse(r.stdout.toString());
    assert.equal(report.bindings.length, 1);
    const b = report.bindings[0];
    assert.match(b.id, /^overgrant-integration:launch-[0-9a-f]{16}$/, 'binding');

    const exercised = b.exercised.map((e: any) => e.tool).sort();
    assert.deepEqual(exercised, ['list_directory', 'read_file']);
    const unexercised: string[] = b.unexercised.map((u: any) => u.tool);
    assert.equal(unexercised.length, granted.length - 2, 'granted minus exercised');
    assert.deepEqual([...unexercised, ...exercised].sort(), [...granted].sort());

    // Write, move and delete tools are listed, and ranked above every read-only one.
    const mutating = granted.filter((n) => /^(write|edit|move|delete)_/.test(n));
    const readOnly = unexercised.filter((n) => /^(read|list|get|search)_|^directory_tree$/.test(n));
    assert.ok(mutating.length >= 4, `expected write/move/delete tools, got ${mutating.join(', ')}`);
    assert.ok(readOnly.length > 0);
    const at = (n: string) => unexercised.indexOf(n);
    for (const m of mutating) {
      assert.ok(at(m) >= 0, `${m} is unexercised`);
      for (const ro of readOnly) assert.ok(at(m) < at(ro), `${m} (#${at(m)}) ranks above ${ro} (#${at(ro)})`);
    }

    // The failed calls are shown: the denied read in read_file's outcomes,
    // and the call to a tool the server never granted somewhere in the report.
    const rf = b.exercised.find((e: any) => e.tool === 'read_file');
    assert.equal(rf.outcomes.succeeded, 1);
    assert.equal(rf.outcomes.tool_error + rf.outcomes.protocol_error, 1, 'denied read counted as a failed attempt');
    assert.ok(text.stdout.toString().includes('overgrant_no_such_tool'), 'the call to an ungranted tool appears in the report');
    assert.deepEqual(
      b.ungranted.map((u: any) => [u.tool, u.calls, u.outcomes.protocol_error, u.offered, u.kind, u.severity]),
      [['overgrant_no_such_tool', 1, 1, 'never', 'unrelated', 'high']],
    );
  });
}

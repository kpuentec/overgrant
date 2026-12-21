/**
 * Record a corpus case's sessions: `node dist/test/corpus/record.js <case>...`
 * (or `npm run corpus:record -- <case>`). Writes, per session, the session
 * log (N.jsonl) and the client transcript (N.calls.jsonl), and the recording
 * key. Existing recorded files of the case are replaced; authored files are
 * not touched.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLI, StdioClient, LEGACY_INIT, modernMeta, tempDir } from '../helpers.js';
import { DRIVERS, type Driver } from './drivers.js';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const FS_PKG = '@modelcontextprotocol/server-filesystem@2.5.0';
/** PyPI servers, run with uvx. The package is pinned; its own dependencies are resolved by uv at install time. */
export const GIT_PKG = 'mcp-server-git==2026.12.18';
export const FETCH_PKG = 'mcp-server-fetch==2026.12.18';

/**
 * The corpus recording key. Fixed, so that re-recording a case gives the same
 * hashes. It is not a secret: it keys hashes of fixture values only, and the
 * case files hold the raw values anyway.
 */
export const CORPUS_KEY = createHash('sha256').update('overgrant corpus recording key; not a secret').digest('hex');

async function recordSession(d: Driver, home: string, calls: Driver['sessions'][string]) {
  const env: NodeJS.ProcessEnv = { ...process.env, OVERGRANT_HOME: home };
  let cmd: string[];
  let cwd: string | undefined;
  if (d.server.kind === 'fake') {
    env.FAKE_MCP_CONFIG = JSON.stringify(d.server.config);
    // Relative path, run from the fixtures directory, so no local path lands in the log.
    cmd = ['node', 'fake-server.js'];
    cwd = FIXTURES;
  } else if (d.server.kind === 'git') {
    cmd = ['uvx', GIT_PKG, '--repository', d.server.repository];
  } else if (d.server.kind === 'fetch') {
    cmd = ['uvx', FETCH_PKG];
  } else {
    cmd = ['npx', '-y', FS_PKG, ...d.server.allowed];
  }
  const client = new StdioClient(process.execPath, [CLI, 'record', '--profile', 'corpus', '--server-id', d.case, '--', ...cmd], env, cwd);
  const timeout = 120_000;
  if (d.era === 'modern') await client.request('server/discover', { _meta: modernMeta('corpus', '1.0.0') }, timeout);
  else {
    await client.request('initialize', { ...LEGACY_INIT, clientInfo: { name: 'corpus', version: '1.0.0' } }, timeout);
    client.notify('notifications/initialized');
  }
  const meta = d.era === 'modern' ? { _meta: modernMeta('corpus', '1.0.0') } : {};
  await client.request('tools/list', meta, timeout, 50);
  const transcript: string[] = [];
  let id = 100;
  let lists = 50;
  for (const c of calls) {
    if ('list' in c) {
      await client.request('tools/list', meta, timeout, ++lists);
      continue;
    }
    id++;
    await client.request('tools/call', { name: c.tool, arguments: c.arguments, ...meta }, timeout, id);
    transcript.push(JSON.stringify({ id, tool: c.tool, arguments: c.arguments }));
  }
  const exit = await client.close();
  if (exit.code !== 0) throw new Error(`${d.case}: server exited ${JSON.stringify(exit)}`);
  return transcript;
}

async function recordCase(d: Driver): Promise<void> {
  const dir = join(REPO, 'corpus', 'cases', d.case);
  const out = join(dir, 'sessions');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  if (d.root) rmSync(d.root, { recursive: true, force: true });
  if (d.workspace) {
    for (const [p, content] of Object.entries(d.workspace)) {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
    }
  }
  d.setup?.();
  const home = tempDir('overgrant-corpus-');
  mkdirSync(join(home, 'sessions'), { mode: 0o700 });
  writeFileSync(join(home, 'sessions', 'hash.key'), CORPUS_KEY + '\n', { mode: 0o600 });
  for (const [name, calls] of Object.entries(d.sessions)) {
    const before = new Set(readdirSafe(join(home, 'sessions')));
    const transcript = await recordSession(d, home, calls);
    const added = readdirSafe(join(home, 'sessions')).filter((f) => !before.has(f));
    if (added.length !== 1) throw new Error(`${d.case}/${name}: expected one new session file, got ${added.length}`);
    writeFileSync(join(out, `${name}.jsonl`), readFileSync(join(home, 'sessions', added[0]!)));
    writeFileSync(join(out, `${name}.calls.jsonl`), transcript.join('\n') + '\n');
  }
  writeFileSync(join(dir, 'recording.key'), CORPUS_KEY + '\n');
  process.stdout.write(`recorded ${d.case}: ${Object.keys(d.sessions).length} sessions\n`);
}

function readdirSafe(p: string): string[] {
  try {
    return readdirSync(p).filter((f) => f.endsWith('.jsonl')).sort();
  } catch {
    return [];
  }
}

const wanted = process.argv.slice(2);
const todo = DRIVERS.filter((d) => wanted.length === 0 || wanted.includes(d.case));
if (wanted.length && todo.length !== wanted.length) throw new Error(`unknown case in ${wanted.join(', ')}`);
for (const d of todo) await recordCase(d);

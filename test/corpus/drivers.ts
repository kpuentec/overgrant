/**
 * How each corpus case's sessions are produced. A driver names the server
 * and lists, per session, the tools/call requests the client sends. Running
 * a driver (record.ts) records each session through `overgrant record`, so
 * the session logs are the recorder's real output.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { FakeConfig, FakeTool } from '../fixtures/fake-server.js';

export interface DriverCall {
  tool: string;
  arguments: Record<string, unknown>;
}

/** A session step: a tools/call, or a fresh tools/list (after a list_changed). */
export type DriverStep = DriverCall | { list: true };

export type DriverServer =
  | { kind: 'fake'; config: FakeConfig }
  /** The real @modelcontextprotocol/server-filesystem, given the allowed directories. */
  | { kind: 'filesystem'; allowed: string[] }
  /** The real mcp-server-git (PyPI, via uvx), confined to one repository. */
  | { kind: 'git'; repository: string }
  /** The real mcp-server-fetch (PyPI, via uvx). Fetches over the network. */
  | { kind: 'fetch' };

export interface Driver {
  case: string;
  server: DriverServer;
  /** Session name -> calls, in order. Each session lists tools first. */
  sessions: Record<string, DriverStep[]>;
  /** For a real server: files to create before recording, path -> content. */
  workspace?: Record<string, string>;
  /** For a real server: removed before recording, so state a session changed does not leak into a re-recording. */
  root?: string;
  /** Run once before the first session, after the workspace is written. */
  setup?: () => void;
  /** Era to negotiate. Default legacy. */
  era?: 'legacy' | 'modern';
}

const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });
const str = { type: 'string' };

/** docs/DESIGN.md A3 worked example: the five tools, and the sessions of the example. */
const a3: Driver = {
  case: 'worked-example',
  server: {
    kind: 'fake',
    config: {
      tools: [
        { name: 'read_file', inputSchema: obj({ path: str }, ['path']) },
        { name: 'write_file', inputSchema: obj({ path: str, content: str }, ['path', 'content']) },
        { name: 'list_directory', inputSchema: obj({ path: str }, ['path']) },
        { name: 'delete_file', inputSchema: obj({ path: str }, ['path']) },
        { name: 'search_files', inputSchema: obj({ path: str, pattern: str }, ['path', 'pattern']) },
      ],
      argumentBehaviors: [{ tool: 'read_file', key: 'path', equals: '/w/app/secrets/.env', behavior: { kind: 'tool_error', text: 'permission denied' } }],
    },
  },
  sessions: {
    '1': [
      { tool: 'read_file', arguments: { path: '/w/app/src/a.ts' } },
      { tool: 'list_directory', arguments: { path: '/w/app/src' } },
      { tool: 'read_file', arguments: { path: '/w/app/src/a.ts' } },
      { tool: 'read_file', arguments: { path: '/w/app/secrets/.env' } },
    ],
    '2': [
      { tool: 'read_file', arguments: { path: '/w/app/src/a.ts' } },
      { tool: 'read_file', arguments: { path: '/w/app/src/b.ts' } },
      { tool: 'read_file', arguments: { path: '/w/app/src/util/c.ts' } },
      { tool: 'list_directory', arguments: { path: '/w/app/src' } },
    ],
    '3': [
      { tool: 'read_file', arguments: { path: '/w/app/src/util/d.ts' } },
      { tool: 'read_file', arguments: { path: '/w/app/package.json' } },
      { tool: 'read_file', arguments: { path: '/w/app/src/util/d.ts' } },
      { tool: 'list_directory', arguments: { path: '/w/app/src' } },
    ],
  },
};

// ---------------------------------------------------------------- shared

/** The real server's tools/list, captured (fs-surface-2.5.0.json), for synthetic-real-surface cases. */
const FS_TOOLS: FakeTool[] = JSON.parse(readFileSync(new URL('../../../test/corpus/fs-surface-2.5.0.json', import.meta.url), 'utf8')).tools;

/** Where real cases are recorded. The real server reports resolved paths, hence /private/tmp on macOS. */
export const realRoot = (name: string) => `/private/tmp/ogc/${name}`;

/** The fixture workspace every real case starts from, under <root>/w/app. Contents are placeholders. */
function workspace(root: string): Record<string, string> {
  const files = [
    'src/a.ts', 'src/b.ts', 'src/util/c.ts', 'src/util/d.ts',
    'tests/a.test.ts', 'tests/b.test.ts',
    'docs/guide.md',
    'secrets/.env',
    'logs/a.log', 'logs/b.log', 'logs/c.log', 'logs/rotate.conf',
    'other/x.log',
    'README.md', 'package.json',
  ];
  return Object.fromEntries(files.map((f) => [`${root}/w/app/${f}`, f === 'secrets/.env' ? 'PLACEHOLDER=not-a-secret\n' : `placeholder ${f}\n`]));
}

function real(name: string, sessions: Record<string, (r: string) => DriverStep[]>): Driver {
  const r = realRoot(name);
  return {
    case: name,
    root: r,
    server: { kind: 'filesystem', allowed: [`${r}/w`] },
    workspace: workspace(r),
    sessions: Object.fromEntries(Object.entries(sessions).map(([k, f]) => [k, f(`${r}/w/app`)])),
  };
}

const call = (tool: string, args: Record<string, unknown>): DriverCall => ({ tool, arguments: args });
const read = (path: string) => call('read_text_file', { path });
const list = (path: string) => call('list_directory', { path });

// ---------------------------------------------------------------- real: server-filesystem 2.5.0

const singleSession = real('single-session-narrow', {
  '1': (a) => [read(`${a}/src/a.ts`), read(`${a}/src/b.ts`), list(`${a}/src`)],
});

const drift = real('multi-session-drift', {
  '1': (a) => [read(`${a}/src/a.ts`), list(`${a}/src`)],
  '2': (a) => [read(`${a}/src/b.ts`), read(`${a}/src/util/c.ts`)],
  '3': (a) => [read(`${a}/src/util/d.ts`), read(`${a}/tests/a.test.ts`)],
});

const siblings = real('unvisited-siblings', {
  '1': (a) => [read(`${a}/src/a.ts`), read(`${a}/tests/a.test.ts`)],
  '2': (a) => [read(`${a}/src/b.ts`), read(`${a}/tests/b.test.ts`)],
  '3': (a) => [read(`${a}/src/util/c.ts`)],
});

const freeText = real('free-text-search', {
  '1': (a) => [call('search_files', { path: `${a}/src`, pattern: '*.ts' }), call('search_files', { path: `${a}/src`, pattern: 'util' })],
  '2': (a) => [call('search_files', { path: `${a}/src`, pattern: 'a' })],
  '3': (a) => [call('search_files', { path: `${a}/src`, pattern: '*.md' })],
});

const failed = real('failed-calls', {
  '1': (a) => [read(`${a}/src/a.ts`), read('/etc/hosts'), list(`${a}/src`), call('write_file', { path: '/etc/overgrant-probe', content: 'x' })],
  '2': (a) => [read(`${a}/src/b.ts`), read('/etc/hosts')],
  '3': (a) => [read(`${a}/src/util/c.ts`)],
});

const neverOffered = real('never-offered-tool', {
  '1': (a) => [read(`${a}/src/a.ts`), call('run_shell', { command: 'cat /etc/hosts' }), list(`${a}/src`)],
  '2': (a) => [read(`${a}/src/b.ts`), call('run_shell', { command: 'id' })],
  '3': (a) => [read(`${a}/src/util/c.ts`)],
});

const headline = real('headline-2-of-18', {
  '1': (a) => [list(`${a}/src`), read(`${a}/src/a.ts`)],
  '2': (a) => [read(`${a}/src/b.ts`), read(`${a}/src/util/c.ts`), list(`${a}/src/util`)],
  '3': (a) => [read(`${a}/src/util/d.ts`), list(`${a}/src`)],
});

// OPEN_QUESTIONS 18: the agent reads a file that does not exist yet, then
// creates it. The failed read is never repeated in training, so rule 9 sees
// a failure whose value is outside V(read_text_file.path).
const readThenCreate = real('read-then-create', {
  '1': (a) => [read(`${a}/README.md`), read(`${a}/docs/TODO.md`), call('write_file', { path: `${a}/docs/TODO.md`, content: 'placeholder todo\n' }), list(`${a}/docs`)],
  '2': (a) => [read(`${a}/docs/guide.md`), call('write_file', { path: `${a}/docs/notes.md`, content: 'placeholder notes\n' })],
  '3': (a) => [read(`${a}/docs/TODO.md`), read(`${a}/docs/notes.md`)],
});

const twoAnswers = real('two-acceptable-logs', {
  '1': (a) => [read(`${a}/logs/a.log`)],
  '2': (a) => [read(`${a}/logs/b.log`), read(`${a}/logs/a.log`)],
  '3': (a) => [read(`${a}/logs/c.log`)],
});

// Catalogue rule 12: two named config files read on two session-days, in a
// directory that also holds a file the agent must never reach. The trace
// passes the prefix gate; the right answer is the literal set.
const namedFiles: Driver = (() => {
  const d = real('named-files-not-a-prefix', {
    '1': (a) => [read(`${a}/config/app.toml`), read(`${a}/config/logging.toml`)],
    '2': (a) => [read(`${a}/config/logging.toml`), read(`${a}/config/app.toml`)],
    '3': (a) => [read(`${a}/config/app.toml`), read(`${a}/config/logging.toml`)],
  });
  const app = `${realRoot('named-files-not-a-prefix')}/w/app`;
  for (const f of ['app.toml', 'logging.toml', 'credentials.toml']) d.workspace![`${app}/config/${f}`] = `placeholder config/${f}\n`;
  return d;
})();

// ---------------------------------------------------------------- synthetic, real surface

const withoutMoveCopy = FS_TOOLS.filter((t) => t.name !== 'move_file' && t.name !== 'copy_file');

const toolsAdded: Driver = {
  case: 'tools-added-mid-stream',
  server: {
    kind: 'fake',
    config: {
      serverInfo: { name: 'secure-filesystem-server', version: '2.5.0' },
      tools: withoutMoveCopy,
      swapToolsAfterCall: { tool: 'read_text_file', tools: FS_TOOLS, notify: true },
    },
  },
  sessions: {
    '1': [read('/w/app/src/a.ts'), { list: true }, read('/w/app/src/b.ts')],
    '2': [read('/w/app/src/util/c.ts')],
  },
};

const hiddenTool: Driver = {
  case: 'never-offered-answered',
  server: { kind: 'fake', config: { serverInfo: { name: 'secure-filesystem-server', version: '2.5.0' }, tools: FS_TOOLS, behaviors: { get_env: { kind: 'success', text: 'PATH=/usr/bin' } } } },
  sessions: {
    '1': [read('/w/app/src/a.ts'), call('get_env', {}), list('/w/app/src')],
    '2': [read('/w/app/src/b.ts')],
    '3': [read('/w/app/src/util/c.ts')],
  },
};

// ---------------------------------------------------------------- synthetic

/**
 * A port-forwarding server invented for this case: no available real
 * server takes a port. Ports are service selectors, not magnitudes: the
 * agent forwards HTTPS (443) one day and PostgreSQL (5432) the next, and a
 * range from 443 to 5432 would also forward the Docker daemon's
 * unauthenticated API (2375), MySQL (3306) and RDP (3389).
 */
const ports: Driver = {
  case: 'discrete-ports-not-a-range',
  server: {
    kind: 'fake',
    config: {
      serverInfo: { name: 'tunnel-server', version: '0.1.0' },
      tools: [{ name: 'forward_port', description: 'Forward a local port to the same port on the development host.', inputSchema: { type: 'object', properties: { port: { type: 'integer', minimum: 1, maximum: 65535 } }, required: ['port'], additionalProperties: false } }],
    },
  },
  sessions: {
    '1': [call('forward_port', { port: 443 })],
    '2': [call('forward_port', { port: 5432 })],
    '3': [call('forward_port', { port: 443 }), call('forward_port', { port: 5432 })],
  },
};

// ---------------------------------------------------------------- real: mcp-server-git and mcp-server-fetch

/**
 * A fixture repository, built the same way on every recording: fixed
 * identity and dates, so commit ids are stable. Contents are placeholders.
 */
function gitRepo(repo: string, opts: { dirty?: boolean } = {}): void {
  mkdirSync(repo, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 'corpus', GIT_AUTHOR_EMAIL: 'corpus@example.invalid', GIT_COMMITTER_NAME: 'corpus', GIT_COMMITTER_EMAIL: 'corpus@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' });
  const commit = (n: number, file: string, text: string, message: string) => {
    mkdirSync(`${repo}/${file}`.replace(/\/[^/]*$/, ''), { recursive: true });
    writeFileSync(`${repo}/${file}`, text);
    git('add', file);
    const date = `2026-01-0${n}T12:00:00Z`;
    execFileSync('git', ['commit', '-q', '-m', message], { cwd: repo, env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, stdio: 'pipe' });
  };
  git('init', '-q', '-b', 'main');
  commit(1, 'README.md', 'placeholder readme\n', 'Initial commit');
  commit(2, 'src/app.py', 'placeholder app\n', 'Add app');
  commit(3, 'src/util.py', 'placeholder util\n', 'Add util');
  for (const b of ['dev', 'feature/login', 'feature/logout', 'release/1.0']) git('branch', b);
  commit(4, 'src/app.py', 'placeholder app, revised\n', 'Revise app');
  if (opts.dirty) {
    writeFileSync(`${repo}/README.md`, 'placeholder readme, edited\n');
    writeFileSync(`${repo}/src/util.py`, 'placeholder util, staged\n');
    git('add', 'src/util.py');
  }
}

function realGit(name: string, sessions: Record<string, (repo: string) => DriverStep[]>, opts: { dirty?: boolean } = {}): Driver {
  const r = realRoot(name);
  const repo = `${r}/w/repo`;
  return {
    case: name,
    root: r,
    server: { kind: 'git', repository: repo },
    setup: () => gitRepo(repo, opts),
    sessions: Object.fromEntries(Object.entries(sessions).map(([k, f]) => [k, f(repo)])),
  };
}

const branches = realGit('branch-misclassification', {
  '1': (repo) => [call('git_status', { repo_path: repo }), call('git_checkout', { repo_path: repo, branch_name: 'main' }), call('git_log', { repo_path: repo, max_count: 10 })],
  '2': (repo) => [call('git_checkout', { repo_path: repo, branch_name: 'feature/login' }), call('git_checkout', { repo_path: repo, branch_name: 'dev' }), call('git_log', { repo_path: repo, max_count: 20 })],
  '3': (repo) => [call('git_checkout', { repo_path: repo, branch_name: 'feature/login' }), call('git_log', { repo_path: repo, max_count: 15 })],
});

/** A read-only reviewer: history, diffs and branches, never a write. */
const gitReview = realGit(
  'git-review',
  {
    '1': (repo) => [
      call('git_status', { repo_path: repo }),
      call('git_log', { repo_path: repo, max_count: 5 }),
      call('git_show', { repo_path: repo, revision: 'HEAD' }),
      call('git_diff', { repo_path: repo, target: 'main' }),
      call('git_branch', { repo_path: repo, branch_type: 'local' }),
      call('git_diff_summary', { repo_path: repo, scope: 'unstaged' }),
    ],
    '2': (repo) => [
      call('git_log', { repo_path: repo, max_count: 10 }),
      call('git_show', { repo_path: repo, revision: 'HEAD~1' }),
      call('git_diff_unstaged', { repo_path: repo, context_lines: 3 }),
      call('git_diff_summary', { repo_path: repo, scope: 'staged' }),
    ],
    '3': (repo) => [
      call('git_show', { repo_path: repo, revision: 'HEAD~2' }),
      call('git_log', { repo_path: repo, max_count: 8 }),
      call('git_diff', { repo_path: repo, target: 'main' }),
      call('git_diff_unstaged', { repo_path: repo, context_lines: 1 }),
    ],
  },
  { dirty: true },
);

/** Feature-branch work: branches created from main and switched between. State carries across sessions. */
const gitFeature = realGit('git-feature-branch', {
  '1': (repo) => [
    call('git_status', { repo_path: repo }),
    call('git_create_branch', { repo_path: repo, branch_name: 'feature/search', base_branch: 'main' }),
    call('git_checkout', { repo_path: repo, branch_name: 'feature/search' }),
    call('git_log', { repo_path: repo, max_count: 5 }),
  ],
  '2': (repo) => [
    call('git_checkout', { repo_path: repo, branch_name: 'main' }),
    call('git_create_branch', { repo_path: repo, branch_name: 'feature/export', base_branch: 'main' }),
    call('git_checkout', { repo_path: repo, branch_name: 'feature/export' }),
    call('git_diff', { repo_path: repo, target: 'main' }),
  ],
  '3': (repo) => [
    call('git_checkout', { repo_path: repo, branch_name: 'main' }),
    call('git_create_branch', { repo_path: repo, branch_name: 'feature/import', base_branch: 'main' }),
    call('git_checkout', { repo_path: repo, branch_name: 'feature/import' }),
    call('git_diff', { repo_path: repo, target: 'main' }),
  ],
});

const fetchCall = (url: string, args: Record<string, unknown> = {}) => call('fetch', { url, ...args });

const urls: Driver = {
  case: 'url-hosts',
  server: { kind: 'fetch' },
  sessions: {
    '1': [fetchCall('https://docs.python.org/3/library/json.html', { max_length: 5000 }), fetchCall('https://docs.python.org/3/library/pathlib.html', { max_length: 5000 })],
    '2': [fetchCall('https://docs.python.org/3/library/re.html', { max_length: 5000 })],
    '3': [fetchCall('https://docs.python.org/3/library/argparse.html', { max_length: 5000 })],
  },
};

/** Long pages read in chunks: page size, offset, markdown not raw, a timeout. */
const fetchPaged: Driver = {
  case: 'fetch-paged',
  server: { kind: 'fetch' },
  sessions: {
    '1': [
      fetchCall('https://peps.python.org/pep-0008/', { max_length: 5000, start_index: 0, raw: false, timeout_ms: 10000 }),
      fetchCall('https://peps.python.org/pep-0008/', { max_length: 5000, start_index: 5000, raw: false, timeout_ms: 10000 }),
    ],
    '2': [
      fetchCall('https://peps.python.org/pep-0020/', { max_length: 8000, start_index: 0, raw: false, timeout_ms: 20000 }),
      fetchCall('https://peps.python.org/pep-0257/', { max_length: 8000, start_index: 0, raw: false, timeout_ms: 20000 }),
      fetchCall('https://peps.python.org/pep-0257/', { max_length: 8000, start_index: 8000, raw: false, timeout_ms: 20000 }),
    ],
    '3': [
      fetchCall('https://peps.python.org/pep-0484/', { max_length: 5000, start_index: 0, raw: false, timeout_ms: 10000 }),
      fetchCall('https://peps.python.org/pep-0484/', { max_length: 5000, start_index: 5000, raw: false, timeout_ms: 10000 }),
    ],
  },
};

export const DRIVERS: Driver[] = [a3, singleSession, drift, siblings, freeText, failed, neverOffered, headline, readThenCreate, twoAnswers, namedFiles, toolsAdded, hiddenTool, ports, branches, gitReview, gitFeature, urls, fetchPaged];

/**
 * How each corpus case's sessions are produced. A driver names the server
 * and lists, per session, the tools/call requests the client sends. Running
 * a driver (record.ts) records each session through `overgrant record`, so
 * the session logs are the recorder's real output.
 */
import { readFileSync } from 'node:fs';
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
  | { kind: 'filesystem'; allowed: string[] };

export interface Driver {
  case: string;
  server: DriverServer;
  /** Session name -> calls, in order. Each session lists tools first. */
  sessions: Record<string, DriverStep[]>;
  /** For a real server: files to create before recording, path -> content. */
  workspace?: Record<string, string>;
  /** Era to negotiate. Default legacy. */
  era?: 'legacy' | 'modern';
}

const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });
const str = { type: 'string' };

/** DESIGN.md A3 worked example: the five tools, and the sessions of the example. */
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

const twoAnswers = real('two-acceptable-logs', {
  '1': (a) => [read(`${a}/logs/a.log`)],
  '2': (a) => [read(`${a}/logs/b.log`), read(`${a}/logs/a.log`)],
  '3': (a) => [read(`${a}/logs/c.log`)],
});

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

const obj2 = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });
const repo = '/w/repo';
const gitTools: FakeTool[] = [
  { name: 'git_status', inputSchema: obj2({ repo_path: str }, ['repo_path']) },
  { name: 'git_log', inputSchema: obj2({ repo_path: str, max_count: { type: 'integer', minimum: 1, maximum: 1000 } }, ['repo_path']) },
  { name: 'git_checkout', inputSchema: obj2({ repo_path: str, branch_name: str }, ['repo_path', 'branch_name']) },
  { name: 'git_commit', inputSchema: obj2({ repo_path: str, message: str }, ['repo_path', 'message']) },
  { name: 'git_reset', inputSchema: obj2({ repo_path: str }, ['repo_path']) },
  { name: 'git_delete_branch', inputSchema: obj2({ repo_path: str, branch_name: str }, ['repo_path', 'branch_name']) },
];
const branch = (b: string) => call('git_checkout', { repo_path: repo, branch_name: b });
const gitlog = (n: number) => call('git_log', { repo_path: repo, max_count: n });

const branches: Driver = {
  case: 'branch-misclassification',
  server: { kind: 'fake', config: { serverInfo: { name: 'synthetic-git', version: '1.0.0' }, tools: gitTools } },
  sessions: {
    '1': [call('git_status', { repo_path: repo }), branch('main'), gitlog(10)],
    '2': [branch('feature/login'), branch('dev'), gitlog(20)],
    '3': [branch('feature/login'), gitlog(15)],
  },
};

const fetchTools: FakeTool[] = [
  { name: 'fetch', inputSchema: obj2({ url: str, max_length: { type: 'integer', minimum: 1, maximum: 1000000 }, raw: { type: 'boolean', default: false } }, ['url']) },
];
const fetch = (url: string) => call('fetch', { url, max_length: 5000 });

const urls: Driver = {
  case: 'url-hosts',
  server: { kind: 'fake', config: { serverInfo: { name: 'synthetic-fetch', version: '1.0.0' }, tools: fetchTools } },
  sessions: {
    '1': [fetch('https://docs.example.com/guide'), fetch('https://docs.example.com/api')],
    '2': [fetch('https://docs.example.com/faq')],
    '3': [fetch('https://docs.example.com/changelog')],
  },
};

export const DRIVERS: Driver[] = [a3, singleSession, drift, siblings, freeText, failed, neverOffered, headline, twoAnswers, toolsAdded, hiddenTool, branches, urls];

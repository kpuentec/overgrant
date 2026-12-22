/**
 * Builds the CLI demo shown in the README: demo/overgrant-demo.svg (shown
 * inline) and demo/overgrant-demo.cast (asciicast v2, for `asciinema play`).
 *
 * Every command shown is run here, for real, through `sh`, exactly as it
 * is displayed, against the corpus case headline-2-of-18: a real recording
 * through the real filesystem server, with invented files. `overgrant` is
 * a shim on PATH that runs this checkout's dist/src/cli.js. The output
 * shown is what the commands printed, with three rewrites and no others:
 *
 *   the temporary OVERGRANT_HOME   -> ~/.overgrant
 *   this checkout's path           -> /path/to/overgrant
 *   the node binary's path         -> /path/to/node
 *
 * so that no path on the machine that built it is published. Typing speed
 * and pauses are synthetic (demo/cast.ts); nothing waits on real time.
 *
 * Re-run it whenever the CLI's output changes:
 *
 *   npm run demo
 *
 * It needs network access the first time, for npx to fetch the server, and
 * writes the corpus workspace under the case's root (/private/tmp/ogc/...),
 * which it removes when it is done.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { castFile, svg, timeline, type Scene } from './cast.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CASE = join(REPO, 'corpus/cases/headline-2-of-18');
const LAYOUT = { cols: 118, rows: 30 };
const TITLE = 'overgrant: wedge, record, report, policy, enforce --dry-run';
const MAX_SECONDS = 90;
const SERVER = 'npx -y @modelcontextprotocol/server-filesystem@2.5.0 w';
const BINDING = 'corpus:headline-2-of-18';

const c = JSON.parse(readFileSync(join(CASE, 'case.json'), 'utf8'));
const ROOT: string = c.root;
const W = `${ROOT}/w`;

const rpc = (id: number | null, method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) });
const hello = [rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'demo', version: '1.0.0' } }), rpc(null, 'notifications/initialized'), rpc(2, 'tools/list')];
const call = (id: number, name: string, path: string) => rpc(id, 'tools/call', { name, arguments: { path } });

function setUp(): { home: string; bin: string } {
  rmSync(ROOT, { recursive: true, force: true });
  for (const d of c.workspace.dirs as string[]) mkdirSync(d.replace('${root}', ROOT), { recursive: true });
  for (const f of c.workspace.files as string[]) {
    const p = f.replace('${root}', ROOT);
    writeFileSync(p, p.endsWith('.env') ? 'DEMO_PLACEHOLDER=not-a-secret\n' : '// invented demo file\n');
  }
  writeFileSync(join(ROOT, 'mcp.json'), JSON.stringify({ mcpServers: { filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem@2.5.0', W] } } }, null, 2) + '\n');
  writeFileSync(join(ROOT, 'requests.jsonl'), [...hello, call(3, 'read_text_file', `${W}/app/src/a.ts`)].join('\n') + '\n');
  writeFileSync(join(ROOT, 'hello.jsonl'), hello.join('\n') + '\n');
  writeFileSync(join(ROOT, 'probes.jsonl'), [call(3, 'read_text_file', `${W}/app/src/b.ts`), call(4, 'read_text_file', `${W}/app/secrets/.env`), call(5, 'get_file_info', `${W}/app/src/a.ts`)].join('\n') + '\n');

  const home = mkdtempSync(join(tmpdir(), 'overgrant-demo-home-'));
  mkdirSync(join(home, 'sessions'));
  for (const s of ['1', '2', '3']) cpSync(join(CASE, 'sessions', `${s}.jsonl`), join(home, 'sessions', `${s}.jsonl`));
  const bin = mkdtempSync(join(tmpdir(), 'overgrant-demo-bin-'));
  writeFileSync(join(bin, 'overgrant'), `#!/bin/sh\nexec node ${JSON.stringify(join(REPO, 'dist/src/cli.js'))} "$@"\n`);
  chmodSync(join(bin, 'overgrant'), 0o755);
  return { home, bin };
}

const SCENES: Omit<Scene, 'output'>[] = [
  { comment: 'wedge prints the edit that puts the recorder in front of a server. It changes nothing.', command: 'overgrant wedge --config mcp.json --server filesystem --profile claude-code --local', holdMs: 3500 },
  { comment: 'record is byte-transparent: the same requests, without it and through it', command: `${SERVER} < requests.jsonl > direct.out 2>/dev/null` },
  { command: `overgrant record --server-id fs -- ${SERVER} < requests.jsonl > recorded.out 2>/dev/null` },
  { command: 'cmp direct.out recorded.out && echo byte-identical', holdMs: 1500 },
  { comment: 'three recorded sessions of a coding task: what the server granted, what the agent used', command: `overgrant report --binding ${BINDING}`, holdMs: 3000 },
  { comment: 'the policy derived from them, each slot with its tighter and looser alternative', command: `overgrant policy --binding ${BINDING}`, holdMs: 3500 },
  { comment: 'enforce --dry-run forwards everything and logs what it would refuse. probes.jsonl reads src/b.ts, reads secrets/.env, calls get_file_info', command: `(cat hello.jsonl; sleep 1; cat probes.jsonl) | overgrant enforce --dry-run --binding ${BINDING} -- ${SERVER} > /dev/null 2>&1` },
  { command: `overgrant report --binding ${BINDING} | sed -n '/REVIEW QUEUE/,/automatically/p'`, holdMs: 4000 },
];

function main() {
  const { home, bin } = setUp();
  const node = spawnSync('sh', ['-c', 'command -v node'], { encoding: 'utf8' }).stdout.trim();
  const rewrite = (s: string) => s.split(home).join('~/.overgrant').split(REPO).join('/path/to/overgrant').split(process.execPath).join('/path/to/node').split(node).join('/path/to/node');
  const scenes: Scene[] = [];
  try {
    for (const sc of SCENES) {
      const r = spawnSync('sh', ['-c', `${sc.command} 2>&1`], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, OVERGRANT_HOME: home } });
      if (r.status !== 0) throw new Error(`demo command failed (${r.status}): ${sc.command}\n${r.stdout}`);
      scenes.push({ ...sc, output: rewrite(r.stdout) });
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
    rmSync(ROOT, { recursive: true, force: true });
  }
  const leaked = scenes.find((s) => s.output.includes(tmpdir()) || s.output.includes(process.env.HOME ?? '\0'));
  if (leaked) throw new Error(`a local path survived the rewrites in: ${leaked.command}`);
  if (!scenes.some((s) => s.output.includes('byte-identical'))) throw new Error('the transparency check did not print byte-identical');
  const tl = timeline(scenes, LAYOUT);
  if (tl.duration / 1000 > MAX_SECONDS) throw new Error(`demo runs ${(tl.duration / 1000).toFixed(1)} s, over ${MAX_SECONDS} s`);
  writeFileSync(join(REPO, 'demo/overgrant-demo.cast'), castFile(tl, LAYOUT, TITLE));
  writeFileSync(join(REPO, 'demo/overgrant-demo.svg'), svg(tl, LAYOUT, TITLE));
  console.log(`wrote demo/overgrant-demo.svg and demo/overgrant-demo.cast: ${(tl.duration / 1000).toFixed(1)} s, ${tl.lines.length} rows`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

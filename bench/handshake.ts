/**
 * The benchmark's MCP client (METHODOLOGY.md section 7). It speaks to a
 * stdio server over a child's pipes and can send exactly three messages:
 * initialize, notifications/initialized, and tools/list (following
 * nextCursor). There is no code path that sends tools/call or any other
 * request; `send` refuses every other method, so a tool cannot be invoked.
 *
 * It identifies itself honestly as overgrant-benchmark, and reports each
 * funnel step it reached.
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { STDERR_CAP, storedStderr } from './stderr.js';

export const CLIENT_INFO = { name: 'overgrant-benchmark', version: '0.1', title: 'overgrant benchmark: initialize and tools/list only (+https://github.com/kpuentec/overgrant)' };
const PROTOCOL = '2025-06-18';
const ALLOWED = new Set(['initialize', 'notifications/initialized', 'tools/list']);
const MAX_PAGES = 20;

export type Tool = { name: string; title?: string; description?: string; inputSchema?: unknown; outputSchema?: unknown; annotations?: Record<string, unknown> };
export type Funnel = { started: boolean; initialized: boolean; listed: boolean; tools: number };
export type Result = { funnel: Funnel; serverInfo?: unknown; protocolVersion?: string; capabilities?: unknown; tools: Tool[]; error?: string; stderrTail?: string; stderrRedactions?: number; stderrAtCap?: boolean; stderrRedactionNotes?: string[] };

/** Speak initialize and tools/list over an already-running child's stdio. */
export async function handshake(child: ChildProcessByStdio<Writable, Readable, Readable>, timeoutMs: number): Promise<Result> {
  const funnel: Funnel = { started: true, initialized: false, listed: false, tools: 0 };
  const tools: Tool[] = [];
  let stderr = '';
  child.stderr.on('data', (b: Buffer) => (stderr = (stderr + b.toString('utf8')).slice(-STDERR_CAP)));
  const pending = new Map<number, (m: any) => void>();
  let buf = '';
  let exited: string | null = null;
  child.stdout.on('data', (b: Buffer) => {
    buf += b.toString('utf8');
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue; // a server that logs to stdout: not a message
      }
      // Server-to-client requests (sampling, roots, elicitation) are refused, never served.
      if (m && m.method && m.id !== undefined) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported by the benchmark client' } }) + '\n');
      else if (m && m.id !== undefined && pending.has(m.id)) pending.get(m.id)!(m);
    }
  });
  const gone = new Promise<never>((_, rej) => child.on('exit', (code, sig) => rej(new Error((exited = `exited (${sig ?? code}) before answering`)))));
  gone.catch(() => {});
  let nextId = 1;
  const send = (method: string, params: unknown, notify = false): Promise<any> => {
    if (!ALLOWED.has(method)) throw new Error(`the benchmark client never sends ${method}`);
    if (notify) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
      return Promise.resolve();
    }
    const id = nextId++;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return Promise.race([new Promise((res) => pending.set(id, res)), gone]);
  };
  const deadline = new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs).unref());
  deadline.catch(() => {});
  const result: Result = { funnel, tools };
  try {
    const init = await Promise.race([send('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO }), deadline]);
    if (init.error) throw new Error(`initialize error: ${JSON.stringify(init.error).slice(0, 300)}`);
    funnel.initialized = true;
    Object.assign(result, { serverInfo: init.result?.serverInfo, protocolVersion: init.result?.protocolVersion, capabilities: init.result?.capabilities });
    await send('notifications/initialized', undefined, true);
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await Promise.race([send('tools/list', cursor ? { cursor } : {}), deadline]);
      if (r.error) throw new Error(`tools/list error: ${JSON.stringify(r.error).slice(0, 300)}`);
      tools.push(...(Array.isArray(r.result?.tools) ? r.result.tools : []));
      cursor = r.result?.nextCursor;
      if (!cursor) break;
    }
    funnel.listed = true;
    funnel.tools = tools.length;
  } catch (e) {
    result.error = exited ?? (e as Error).message;
  }
  const stored = storedStderr(stderr);
  result.stderrTail = stored.text;
  result.stderrRedactions = stored.redactions;
  result.stderrAtCap = stored.truncated;
  result.stderrRedactionNotes = stored.notes;
  return result;
}

/** Spawn a command, run the handshake, then close stdin and kill. For local checks only; the benchmark runs servers in containers. */
export async function handshakeCommand(command: string, args: string[], timeoutMs = 60_000, env: NodeJS.ProcessEnv = process.env): Promise<Result> {
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
  child.on('error', () => {});
  try {
    return await handshake(child, timeoutMs);
  } finally {
    child.stdin.end();
    setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    child.kill('SIGTERM');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, ...args] = process.argv.slice(process.argv.indexOf('--') + 1);
  if (!command) {
    console.error('usage: node dist/bench/handshake.js -- <command> [args...]');
    process.exit(2);
  }
  void handshakeCommand(command, args).then((r) => {
    console.log(JSON.stringify({ funnel: r.funnel, serverInfo: r.serverInfo, protocolVersion: r.protocolVersion, tools: r.tools.map((t) => t.name), error: r.error }, null, 2));
    process.exit(0);
  });
}

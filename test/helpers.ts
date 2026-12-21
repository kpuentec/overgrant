import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
export const FAKE_SERVER = fileURLToPath(new URL('./fixtures/fake-server.js', import.meta.url));
export const BYTE_CHILD = fileURLToPath(new URL('./fixtures/byte-child.js', import.meta.url));

export function tempDir(prefix = 'overgrant-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Deterministic byte generator (xorshift32), so failures reproduce. */
export function prng(seed: number): (n: number) => Buffer {
  let state = seed >>> 0 || 1;
  return (n: number) => {
    const buf = Buffer.allocUnsafe(n);
    for (let i = 0; i < n; i++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      buf[i] = state & 0xff;
    }
    return buf;
  };
}

/** Same stream the byte-child `flood` mode produces for a given seed. */
export function floodBytes(n: number, seed = 1): Buffer {
  return prng(seed)(n);
}

/**
 * A corpus that looks like a hostile MCP stream: valid frames, frames with
 * multi-byte UTF-8, raw random bytes, CRLF and bare LF, empty lines.
 */
export function mixedCorpus(seed: number, approxBytes: number): Buffer {
  const rand = prng(seed);
  const parts: Buffer[] = [];
  let total = 0;
  let i = 0;
  while (total < approxBytes) {
    const pick = rand(1)[0]! % 6;
    let part: Buffer;
    switch (pick) {
      case 0:
        part = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'read_file', arguments: { path: `/w/app/src/${i}.ts` } } }) + '\n');
        break;
      case 1:
        part = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: i, result: { content: [{ type: 'text', text: 'héllo wörld 𝄞 日本語 ' + i }] } }) + '\r\n');
        break;
      case 2:
        part = rand(1 + (rand(2).readUInt16LE(0) % 4096));
        break;
      case 3:
        part = Buffer.from('\n\n\r\n');
        break;
      case 4:
        part = Buffer.from([0xff, 0xfe, 0xc0, 0xaf, 0x80, 0xe2, 0x82, 0x0a]);
        break;
      default:
        part = Buffer.from('{"jsonrpc":"2.0","method":"x","dup":1,"dup":2}\n');
    }
    parts.push(part);
    total += part.length;
    i++;
  }
  return Buffer.concat(parts);
}

/** Split a buffer at pseudorandom boundaries. */
export function randomChunks(buf: Buffer, seed: number, maxChunk = 97): Buffer[] {
  const rand = prng(seed);
  const out: Buffer[] = [];
  let off = 0;
  while (off < buf.length) {
    const n = 1 + (rand(1)[0]! % maxChunk);
    out.push(buf.subarray(off, off + n));
    off += n;
  }
  return out;
}

export interface RunResult {
  stdout: Buffer;
  stderr: Buffer;
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface RunOptions {
  input?: Buffer | Buffer[];
  /** Write each input chunk in its own tick, so the OS cannot coalesce them all. */
  separateWrites?: boolean;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  cwd?: string;
}

export function collect(child: ChildProcess, timeoutMs = 60_000): Promise<RunResult> {
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout?.on('data', (c: Buffer) => out.push(c));
  child.stderr?.on('data', (c: Buffer) => err.push(c));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err), code, signal });
    });
  });
}

export async function writeAll(child: ChildProcess, input: Buffer | Buffer[] | undefined, separate: boolean): Promise<void> {
  const stdin = child.stdin!;
  stdin.on('error', () => undefined);
  const chunks = input === undefined ? [] : Array.isArray(input) ? input : [input];
  for (const c of chunks) {
    const ok = stdin.write(c);
    if (!ok) await new Promise((r) => stdin.once('drain', r));
    if (separate) await new Promise((r) => setImmediate(r));
  }
  stdin.end();
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const child = spawn(cmd, args, { env: opts.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], ...(opts.cwd ? { cwd: opts.cwd } : {}) });
  const done = collect(child, opts.timeoutMs);
  void writeAll(child, opts.input, opts.separateWrites ?? false);
  return done;
}

/** Run `overgrant <args>` with node. */
export function runCli(args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return run(process.execPath, [CLI, ...args], opts);
}

type Json = any;

/**
 * Minimal line-oriented JSON-RPC client over a child's stdio. Used to drive
 * the fake server, either directly or through `overgrant record`.
 */
export class StdioClient {
  readonly child: ChildProcess;
  readonly received: Json[] = [];
  readonly rawStdout: Buffer[] = [];
  readonly rawStderr: Buffer[] = [];
  private pending = new Map<string, (msg: Json) => void>();
  private buf = Buffer.alloc(0);
  private nextId = 1;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  constructor(cmd: string, args: string[], env?: NodeJS.ProcessEnv, cwd?: string) {
    this.child = spawn(cmd, args, { env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], ...(cwd ? { cwd } : {}) });
    this.child.stdin!.on('error', () => undefined);
    this.child.stdout!.on('data', (c: Buffer) => this.onData(c));
    this.child.stderr!.on('data', (c: Buffer) => this.rawStderr.push(c));
    this.exited = new Promise((resolve) => this.child.on('close', (code, signal) => resolve({ code, signal })));
  }

  private onData(chunk: Buffer): void {
    this.rawStdout.push(chunk);
    this.buf = Buffer.concat([this.buf, chunk]);
    let nl: number;
    while ((nl = this.buf.indexOf(0x0a)) !== -1) {
      const line = this.buf.subarray(0, nl).toString('utf8').trim();
      this.buf = this.buf.subarray(nl + 1);
      if (!line) continue;
      let msg: Json;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      this.received.push(msg);
      if (msg && msg.id !== undefined && msg.method === undefined) {
        const key = JSON.stringify(msg.id);
        const resolve = this.pending.get(key);
        if (resolve) {
          this.pending.delete(key);
          resolve(msg);
        }
      }
    }
  }

  sendRaw(bytes: Buffer | string): void {
    this.child.stdin!.write(bytes);
  }

  send(msg: Json): void {
    this.sendRaw(JSON.stringify(msg) + '\n');
  }

  notify(method: string, params?: Json): void {
    this.send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  /** Send a request; resolve with the response, or null after timeoutMs. */
  request(method: string, params?: Json, timeoutMs = 5000, id?: string | number): Promise<Json | null> {
    const rid = id ?? this.nextId++;
    const key = JSON.stringify(rid);
    const p = new Promise<Json | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        resolve(null);
      }, timeoutMs);
      this.pending.set(key, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
    });
    this.send({ jsonrpc: '2.0', id: rid, method, ...(params === undefined ? {} : { params }) });
    return p;
  }

  /** Wait until a message matching pred has been received. */
  async waitFor(pred: (m: Json) => boolean, timeoutMs = 5000): Promise<Json> {
    const start = Date.now();
    for (;;) {
      const hit = this.received.find(pred);
      if (hit) return hit;
      if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  async close(): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    this.child.stdin!.end();
    return this.exited;
  }
}

export const LEGACY_INIT = {
  protocolVersion: '2025-11-25',
  capabilities: {},
  clientInfo: { name: 'test-client', version: '9.9.9' },
};

/** _meta block a modern-era client puts on every request. */
export function modernMeta(clientName = 'modern-client', version = '1.2.3'): Json {
  return {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': { name: clientName, version },
  };
}

/**
 * Synthetic secrets, one or more per token-shape pattern, in the format each
 * vendor documents. Every value is invented: none is or was a real
 * credential. They are assembled from pieces at runtime so that secret
 * scanners (including GitHub push protection) do not flag this file.
 */
export const SECRET_SAMPLES: readonly { name: string; value: string; note: string }[] = [
  { name: 'aws-access-key-id', value: 'AK' + 'IA' + 'Q3EGRZ7XN4KDT2WY', note: 'access key, 20 chars' },
  { name: 'aws-access-key-id', value: 'AS' + 'IA' + 'Q3EGRZ7XN4KDT2WYAB', note: 'temporary STS key, longer than 20' },
  { name: 'aws-access-key-id', value: 'AB' + 'IA' + 'Q3EGRZ7XN4KDT2WY', note: 'STS service bearer token' },
  { name: 'github-installation-token', value: 'gh' + 's_' + '123456_' + 'ey' + 'JhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.' + 'ey' + 'Jpc3MiOiIxMjM0NTYiLCJleHAiOjE3OTk5OTk5OTl9.' + 'c2lnbmF0dXJlLW5vdC1yZWFsLWp1c3Qtc2hhcGU', note: 'stateless ghs_APPID_JWT' },
  { name: 'github-installation-token', value: 'gh' + 's_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', note: 'stateful ghs_, 40 chars' },
  { name: 'github-token', value: 'gh' + 'p_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', note: 'classic PAT' },
  { name: 'github-token', value: 'gh' + 'o_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2', note: 'OAuth token' },
  { name: 'github-token', value: 'gh' + 'r_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2', note: 'refresh token' },
  { name: 'github-fine-grained-pat', value: 'github' + '_pat_' + '11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ', note: 'fine-grained PAT' },
  { name: 'slack-rotating-token', value: 'xo' + 'xe.xoxb-1-' + 'MTIzNDU2Nzg5MDEyMzQ1Ng-abcdef', note: 'rotating bot token' },
  { name: 'slack-token', value: 'xo' + 'xb-' + '123456789012-123456789012-AbCdEfGhIjKlMnOpQrStUvWx', note: 'bot token' },
  { name: 'slack-token', value: 'xa' + 'pp-' + '1-A0123456789-0123456789012-abcdef0123456789', note: 'app-level token' },
  { name: 'slack-token', value: 'xw' + 'fp-' + '1-0123456789-AbCdEfGhIjKlMnOp', note: 'workflow token' },
  { name: 'slack-webhook-url', value: 'https://hooks.slack' + '.com/services/' + 'T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX', note: 'incoming webhook' },
  { name: 'stripe-secret-key', value: 'sk' + '_live_' + '4eC39HqLyjWDarjtT1zdp7dc', note: 'live secret' },
  { name: 'stripe-secret-key', value: 'rk' + '_test_' + '4eC39HqLyjWDarjtT1zdp7dc', note: 'test restricted' },
  { name: 'stripe-secret-key', value: 'sk' + '_org_live_' + '4eC39HqLyjWDarjtT1zdp7dc', note: 'organization key' },
  { name: 'stripe-webhook-secret', value: 'wh' + 'sec_' + 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', note: 'webhook signing secret' },
  { name: 'google-api-key', value: 'AI' + 'za' + 'SyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY', note: 'shape of the documented example' },
  { name: 'anthropic-api-key', value: 'sk' + '-ant-' + 'api03-abcDEF123_ghiJKL456-mnoPQR789', note: 'API key' },
  { name: 'anthropic-api-key', value: 'sk' + '-ant-' + 'admin01-abcDEF123_ghiJKL456-mnoPQR789', note: 'admin key' },
  { name: 'gitlab-token', value: 'gl' + 'pat-' + 'xYz12AbCdEfGhIjKlMnO', note: 'personal access token' },
  { name: 'gitlab-token', value: 'gl' + 'rt-' + 'xYz12AbCdEfGhIjKlMnO', note: 'runner token' },
  { name: 'huggingface-token', value: 'h' + 'f_' + 'AbCdEfGhIjKlMnOpQrStUvWxYz123456', note: 'user access token' },
  { name: 'npm-token', value: 'np' + 'm_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', note: 'granular access token' },
  { name: 'jwt', value: 'ey' + 'JhbGciOiJIUzI1NiJ9.' + 'ey' + 'JzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', note: 'HS256 JWT' },
  { name: 'jwt', value: 'ey' + 'AiYWxnIjogIkhTMjU2In0.' + 'aGVsbG8gd29ybGQ.', note: 'spaced header, non-JSON payload, empty signature' },
  { name: 'pem-private-key', value: '-----BEGIN ' + 'RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----', note: 'legacy RSA label' },
  { name: 'pem-private-key', value: '-----BEGIN ' + 'PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----', note: 'RFC 7468 PKCS#8' },
  { name: 'pem-private-key', value: '-----BEGIN ' + 'ENCRYPTED PRIVATE KEY-----', note: 'RFC 7468 encrypted' },
  { name: 'pem-private-key', value: '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----', note: 'OpenSSH' },
  { name: 'pem-private-key', value: '-----BEGIN ' + 'PGP PRIVATE KEY BLOCK-----', note: 'RFC 9580 armor' },
  { name: 'bearer-or-basic', value: 'Bear' + 'er abcdef0123456789.ghijkl', note: 'bearer' },
  { name: 'bearer-or-basic', value: 'Bas' + 'ic dXNlcjpwYXNzd29yZA==', note: 'basic' },
  { name: 'url-userinfo', value: 'https://admin:' + 'hunter2pass@db.example.com/x', note: 'user:password' },
  { name: 'url-userinfo-token', value: 'https://' + 'q8Zr2LkX9vB4nM7pT1wY6sD3' + '@git.example.com/repo.git', note: 'token as user name' },
];

/** Strings that resemble secrets and must not match any token-shape pattern. */
export const NOT_SECRETS: readonly { value: string; note: string }[] = [
  { value: 'AKIA1234', note: 'AWS prefix, too short' },
  { value: 'pk' + '_live_' + '4eC39HqLyjWDarjtT1zdp7dc', note: 'Stripe publishable key: documented as safe to expose' },
  { value: 'ghp_short', note: 'GitHub prefix, too short' },
  { value: 'ghs_total_count', note: 'identifier with a ghs_ prefix' },
  { value: 'eyeballs.something.else', note: 'starts with ey, has dots' },
  { value: 'they.said.so', note: 'dotted words' },
  { value: 'feature/eyJ-like.branch.name', note: 'branch name' },
  { value: '-----BEGIN PUBLIC KEY-----', note: 'public key block' },
  { value: '-----BEGIN CERTIFICATE-----', note: 'certificate block' },
  { value: 'Bearer x', note: 'bearer with a one-character value' },
  { value: 'Basic auth is enabled', note: 'prose' },
  { value: 'git@github.com:org/repo.git', note: 'scp-style git remote' },
  { value: 'https://alice@example.com/', note: 'ordinary user name in userinfo' },
  { value: 'https://host:8080/path?q=a@b', note: '@ in the query, not userinfo' },
  { value: 'mailto:someone@example.com', note: 'mailto URL' },
  { value: 'xoxo hugs', note: 'xoxo as a word' },
  { value: 'sk-antelope', note: 'sk- prefix, not sk-ant-' },
  { value: 'npm_config_cache', note: 'npm environment variable name' },
  { value: 'hf_hub_download', note: 'Hugging Face library function name' },
  { value: 'glpat', note: 'GitLab prefix alone' },
  { value: 'whsec_short', note: 'Stripe webhook prefix, too short' },
  { value: 'AIzaShort', note: 'Google prefix, too short' },
  { value: 'https://hooks.slack.com/services/', note: 'webhook base URL, no secret part' },
];

/** One sample per pattern, by name. */
export const FAKE_SECRETS: Record<string, string> = Object.fromEntries(
  [...SECRET_SAMPLES].reverse().map((x) => [x.name, x.value]),
);

// ---------------------------------------------------------------- recording helpers
import { readdirSync, readFileSync as readFileSyncFs } from 'node:fs';

export interface SessionFile {
  file: string;
  raw: string;
  events: Json[];
}

export function readSessions(home: string): SessionFile[] {
  const dir = join(home, 'sessions');
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort();
  } catch {
    return [];
  }
  return names.map((n) => {
    const raw = readFileSyncFs(join(dir, n), 'utf8');
    return { file: join(dir, n), raw, events: raw.split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
  });
}

export interface RecordWithOptions {
  home: string;
  config?: unknown;
  profile?: string;
  serverId?: string;
  /** Extra arguments after the fake server path (they change the launch hash). */
  serverArgs?: string[];
}

/** Run the fake server behind `overgrant record`, drive it with `script`, return the exit status. */
export async function recordWith(
  opts: RecordWithOptions,
  script: (c: StdioClient) => Promise<void>,
): Promise<{ code: number | null; signal: NodeJS.Signals | null; client: StdioClient }> {
  const flags: string[] = [];
  if (opts.profile) flags.push('--profile', opts.profile);
  if (opts.serverId) flags.push('--server-id', opts.serverId);
  const c = new StdioClient(process.execPath, [CLI, 'record', ...flags, '--', process.execPath, FAKE_SERVER, ...(opts.serverArgs ?? [])], {
    ...process.env,
    OVERGRANT_HOME: opts.home,
    FAKE_MCP_CONFIG: JSON.stringify(opts.config ?? {}),
  });
  await script(c);
  const status = await c.close();
  return { ...status, client: c };
}

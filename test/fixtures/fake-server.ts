#!/usr/bin/env node
/**
 * A controllable fake MCP server, speaking newline-delimited JSON-RPC over
 * stdio. Test fixture only: it is not a dependency and not a published entry
 * point. The behaviour is set by a JSON config read from the FAKE_MCP_CONFIG
 * environment variable, or from the file named by FAKE_MCP_CONFIG_FILE.
 *
 * Configuration lives in the environment rather than in argv on purpose: the
 * proxy excludes environment variables from server identity, so tests can
 * vary behaviour while keeping one binding.
 *
 * Both protocol eras are answered by default. The legacy era handshake is
 * `initialize`; the modern era (2026-07-28) has `server/discover` and carries
 * serverInfo in every result's `_meta`.
 */

export interface FakeTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export type Action =
  | { emit: 'list_changed' }
  | { emit: 'server_request'; method?: string; id?: string | number }
  | { emit: 'invalid_json' }
  | { emit: 'duplicate_keys' }
  | { emit: 'oversized'; bytes: number }
  | { emit: 'non_utf8' }
  | { emit: 'raw'; base64: string }
  | { stderr: string }
  | { exit: number }
  | { signal: NodeJS.Signals }
  | { sleepMs: number };

export type CallBehavior =
  | { kind: 'success'; text?: string }
  | { kind: 'tool_error'; text?: string }
  | { kind: 'protocol_error'; code?: number; message?: string }
  | { kind: 'no_response' }
  | { kind: 'exit_mid_response'; code?: number }
  | {
      kind: 'input_required';
      inputRequests: Record<string, { method: string; params?: unknown }>;
      requestState?: string;
      then: CallBehavior;
    };

export interface FakeConfig {
  /** Which handshake methods to answer. Default 'both'. */
  era?: 'legacy' | 'modern' | 'both';
  serverInfo?: { name: string; version: string };
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  tools?: FakeTool[];
  /** If set, tools/list is paginated with this many tools per page. */
  pageSize?: number;
  /** Per-tool behaviour for tools/call. Unlisted tools succeed. */
  behaviors?: Record<string, CallBehavior>;
  /** Per-call overrides, checked first: when the named argument equals the value, use the behaviour. */
  argumentBehaviors?: { tool: string; key: string; equals: unknown; behavior: CallBehavior }[];
  /** Actions run before the response to a call of the named tool. */
  beforeCall?: Record<string, Action[]>;
  /** After the named tool is called, tools/list returns this set instead. */
  swapToolsAfterCall?: { tool: string; tools: FakeTool[]; notify?: boolean };
  /** Actions run once at startup, before reading any input. */
  onStart?: Action[];
  /** Exit code used when stdin reaches EOF. Default 0. */
  exitOnEof?: number;
}

import { readFileSync } from 'node:fs';

function loadConfig(): FakeConfig {
  const file = process.env.FAKE_MCP_CONFIG_FILE;
  if (file) return JSON.parse(readFileSync(file, 'utf8')) as FakeConfig;
  const inline = process.env.FAKE_MCP_CONFIG;
  return inline ? (JSON.parse(inline) as FakeConfig) : {};
}

const config = loadConfig();
const era = config.era ?? 'both';
const serverInfo = config.serverInfo ?? { name: 'fake-server', version: '1.0.0' };
let tools: FakeTool[] = config.tools ?? [
  {
    name: 'echo',
    description: 'Echo the input back.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
];

type Id = string | number;
type Message = { jsonrpc?: string; id?: Id; method?: string; params?: any; result?: any; error?: any };

function send(msg: unknown): Promise<void> {
  return writeRaw(Buffer.from(JSON.stringify(msg) + '\n', 'utf8'));
}

function writeRaw(bytes: Buffer): Promise<void> {
  return new Promise((resolve) => {
    process.stdout.write(bytes, () => resolve());
  });
}

function withMeta(result: Record<string, unknown>): Record<string, unknown> {
  if (era === 'legacy') return result;
  const meta = { ...(result._meta as object | undefined), 'io.modelcontextprotocol/serverInfo': serverInfo };
  return { ...result, _meta: meta };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

let serverRequestSeq = 0;

async function runAction(a: Action): Promise<void> {
  if ('sleepMs' in a) return sleep(a.sleepMs);
  if ('stderr' in a) {
    await new Promise<void>((r) => process.stderr.write(a.stderr, () => r()));
    return;
  }
  if ('exit' in a) {
    process.exit(a.exit);
  }
  if ('signal' in a) {
    process.kill(process.pid, a.signal);
    await sleep(10_000);
    return;
  }
  switch (a.emit) {
    case 'list_changed':
      return send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    case 'server_request':
      return send({
        jsonrpc: '2.0',
        id: a.id ?? `srv-${++serverRequestSeq}`,
        method: a.method ?? 'sampling/createMessage',
        params: {
          messages: [{ role: 'user', content: { type: 'text', text: 'hello' } }],
          maxTokens: 16,
        },
      });
    case 'invalid_json':
      return writeRaw(Buffer.from('{"jsonrpc":"2.0","method":\n', 'utf8'));
    case 'duplicate_keys':
      return writeRaw(
        Buffer.from(
          '{"jsonrpc":"2.0","method":"notifications/message","method":"notifications/tools/list_changed"}\n',
          'utf8',
        ),
      );
    case 'oversized': {
      const filler = 'x'.repeat(Math.max(0, a.bytes - 64));
      return send({ jsonrpc: '2.0', method: 'notifications/message', params: { data: filler } });
    }
    case 'non_utf8':
      return writeRaw(
        Buffer.concat([Buffer.from('{"jsonrpc":"2.0","method":"x","params":"', 'utf8'), Buffer.from([0xff, 0xfe, 0xc0, 0xaf]), Buffer.from('"}\n')]),
      );
    case 'raw':
      return writeRaw(Buffer.from(a.base64, 'base64'));
  }
}

async function runActions(list: Action[] | undefined): Promise<void> {
  for (const a of list ?? []) await runAction(a);
}

async function handleCall(msg: Message): Promise<void> {
  const name = String(msg.params?.name ?? '');
  await runActions(config.beforeCall?.[name]);
  const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
  const override = config.argumentBehaviors?.find((o) => o.tool === name && JSON.stringify(args[o.key]) === JSON.stringify(o.equals));
  let behavior: CallBehavior = override?.behavior ?? config.behaviors?.[name] ?? { kind: 'success' };

  // Modern-era multi-round-trip: the retry carries requestState back.
  if (behavior.kind === 'input_required' && msg.params?.requestState !== undefined) {
    behavior = behavior.then;
  }

  if (config.swapToolsAfterCall && config.swapToolsAfterCall.tool === name) {
    tools = config.swapToolsAfterCall.tools;
    if (config.swapToolsAfterCall.notify) {
      await send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }
  }

  const id = msg.id as Id;
  switch (behavior.kind) {
    case 'success':
      return send({
        jsonrpc: '2.0',
        id,
        result: withMeta({ content: [{ type: 'text', text: behavior.text ?? `ok:${name}` }] }),
      });
    case 'tool_error':
      return send({
        jsonrpc: '2.0',
        id,
        result: withMeta({ content: [{ type: 'text', text: behavior.text ?? 'it failed' }], isError: true }),
      });
    case 'protocol_error':
      return send({
        jsonrpc: '2.0',
        id,
        error: { code: behavior.code ?? -32602, message: behavior.message ?? 'Invalid params' },
      });
    case 'no_response':
      return;
    case 'exit_mid_response': {
      const full = JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'partial'.repeat(50) }] } });
      const half = Buffer.from(full.slice(0, Math.floor(full.length / 2)), 'utf8');
      process.stdout.write(half, () => process.exit(behavior.code ?? 3));
      await sleep(10_000);
      return;
    }
    case 'input_required':
      return send({
        jsonrpc: '2.0',
        id,
        result: withMeta({
          resultType: 'input_required',
          inputRequests: behavior.inputRequests,
          requestState: behavior.requestState ?? 'state-1',
        }),
      });
  }
}

function toolsPage(cursor: unknown): Record<string, unknown> {
  if (!config.pageSize) return { tools };
  const start = typeof cursor === 'string' ? Number(cursor) : 0;
  const page = tools.slice(start, start + config.pageSize);
  const next = start + config.pageSize;
  return next < tools.length ? { tools: page, nextCursor: String(next) } : { tools: page };
}

async function handle(msg: Message): Promise<void> {
  // Responses from the client to our own server->client requests: ignore.
  if (msg.method === undefined) return;
  // Notifications: nothing to answer.
  if (msg.id === undefined) return;

  switch (msg.method) {
    case 'initialize':
      if (era === 'modern') {
        return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
      }
      return send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: config.protocolVersion ?? msg.params?.protocolVersion ?? '2025-11-25',
          capabilities: config.capabilities ?? { tools: { listChanged: true } },
          serverInfo,
        },
      });
    case 'server/discover':
      if (era === 'legacy') {
        return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
      }
      return send({
        jsonrpc: '2.0',
        id: msg.id,
        result: withMeta({
          supportedVersions: [config.protocolVersion ?? '2026-07-28'],
          capabilities: config.capabilities ?? { tools: { listChanged: true } },
          ttlMs: 60_000,
          cacheScope: 'connection',
        }),
      });
    case 'tools/list':
      return send({ jsonrpc: '2.0', id: msg.id, result: withMeta(toolsPage(msg.params?.cursor)) });
    case 'tools/call':
      return handleCall(msg);
    case 'ping':
      return send({ jsonrpc: '2.0', id: msg.id, result: {} });
    default:
      return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
  }
}

async function main(): Promise<void> {
  await runActions(config.onStart);

  // Process input strictly in order, one message at a time.
  let queue: Promise<void> = Promise.resolve();
  let pending = Buffer.alloc(0);
  process.stdin.on('data', (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    let nl: number;
    while ((nl = pending.indexOf(0x0a)) !== -1) {
      const line = pending.subarray(0, nl).toString('utf8').trim();
      pending = pending.subarray(nl + 1);
      if (line === '') continue;
      let parsed: Message | Message[];
      try {
        parsed = JSON.parse(line);
      } catch {
        queue = queue.then(() => send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        continue;
      }
      const msgs = Array.isArray(parsed) ? parsed : [parsed];
      for (const m of msgs) queue = queue.then(() => handle(m));
    }
  });
  process.stdin.on('end', () => {
    queue.then(() => process.exit(config.exitOnEof ?? 0));
  });
}

main();

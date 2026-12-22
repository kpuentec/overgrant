import { createHash } from 'node:crypto';
import type { Observer, ExitStatus } from '../proxy.js';
import { Capturer } from './capture.js';
import type {
  Declared,
  Direction,
  Initialize,
  JsonRpcId,
  MalformedFrame,
  Outcome,
  RecordedTool,
  SessionEnd,
  SessionEvent,
  ToolResult,
} from './events.js';
import { LOG_FORMAT } from './events.js';
import type { GateEvent } from '../enforce/gate.js';
import { LineFramer, type Frame } from './framer.js';
import { normalizeLaunch, resolveBinding, launchHash, type LaunchSpec } from './identity.js';
import { parseFrame } from './json.js';
import { redactArgs, scrubTokens } from './redact.js';
import type { SessionLog } from './session.js';

/** The recorder parses frames up to this size; larger frames are counted, not parsed. */
export const MAX_PARSE_BYTES = 8 * 1024 * 1024;
/** After this many internal errors the recorder stops trying. */
const MAX_ERRORS = 100;

const META_PROTOCOL = 'io.modelcontextprotocol/protocolVersion';
const META_CLIENT_CAPS = 'io.modelcontextprotocol/clientCapabilities';
const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

export interface RecorderOptions {
  log: SessionLog;
  key: Buffer;
  command: string;
  args: string[];
  profileFlag?: string | undefined;
  serverIdFlag?: string | undefined;
  version: string;
  maxParseBytes?: number;
  now?: () => Date;
  /** Set when the session runs under `overgrant enforce`. */
  enforcement?: { mode: 'enforce' | 'dry-run'; policyDigest: string; allowed: string[] };
}

type Msg = Record<string, any>;

interface Pending {
  method: string;
  start: number;
  tool?: string;
  cursor?: unknown;
  cancelled?: boolean;
  params?: Msg;
}

interface Info {
  name?: string;
  version?: string;
}

const idKey = (id: unknown): string => JSON.stringify(id);

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((v as Msg)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function info(v: unknown): Info | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Msg;
  const out: Info = {};
  if (typeof o.name === 'string') out.name = o.name;
  if (typeof o.version === 'string') out.version = o.version;
  return out;
}

function deepScrub<T>(v: T): T {
  if (typeof v === 'string') return scrubTokens(v) as T;
  if (Array.isArray(v)) return v.map(deepScrub) as T;
  if (v !== null && typeof v === 'object') {
    const out: Msg = {};
    for (const [k, x] of Object.entries(v)) out[k] = deepScrub(x);
    return out as T;
  }
  return v;
}

export function toolFingerprint(t: Msg): string {
  return sha(canonical({ name: t.name, description: t.description ?? null, inputSchema: t.inputSchema ?? null, annotations: t.annotations ?? null }));
}

export class Recorder implements Observer {
  private readonly log: SessionLog;
  private readonly capturer: Capturer;
  private readonly now: () => Date;
  private readonly framers: Record<Direction, LineFramer>;
  private readonly launch: LaunchSpec;
  private readonly opts: RecorderOptions;

  private disabled = false;
  private errors = 0;
  private ended = false;

  private pending = new Map<string, Pending>();
  /** requestState (opaque, never written) -> the id of the call that returned it. */
  private requestStates = new Map<string, JsonRpcId>();
  /** Calls whose latest result was input_required and that have not been retried. */
  private awaitingRetry = new Map<string, { id: JsonRpcId; tool: string }>();

  private pages: RecordedTool[] | null = null;
  private pageCount = 0;
  private surface: { fingerprint: string; tools: Map<string, { fp: string; t: RecordedTool }>; serverVersion?: string } | null = null;
  private listChangedSinceSurface = false;

  private clientInfoName: string | undefined;
  private modernClient: { protocolVersion?: string; clientInfo?: Info; caps?: unknown } = {};
  private serverInfo: Info | undefined;
  private serverCaps: unknown;
  private lastInitKey = '';
  private legacyServerInfo: Info | undefined;

  private counts: SessionEnd['counts'] = {
    frames: { 'client->server': 0, 'server->client': 0 },
    bytes: { 'client->server': 0, 'server->client': 0 },
    malformed: 0,
    toolCalls: 0,
    outcomes: { succeeded: 0, tool_error: 0, protocol_error: 0, unknown: 0, refused: 0 },
    serverRequests: 0,
    surfaceChanges: 0,
    orphanResponses: 0,
    recorderErrors: 0,
  };

  constructor(opts: RecorderOptions) {
    this.opts = opts;
    this.log = opts.log;
    this.capturer = new Capturer(opts.key);
    this.now = opts.now ?? (() => new Date());
    const max = opts.maxParseBytes ?? MAX_PARSE_BYTES;
    this.framers = { 'client->server': new LineFramer(max), 'server->client': new LineFramer(max) };
    this.launch = normalizeLaunch(opts.command, opts.args);
    this.write({
      ts: this.ts(),
      type: 'session_start',
      format: LOG_FORMAT,
      overgrantVersion: opts.version,
      binding: {
        profileFlag: opts.profileFlag ?? null,
        serverIdFlag: opts.serverIdFlag ?? null,
        serverId: opts.serverIdFlag ?? launchHash(this.launch),
        serverIdSource: opts.serverIdFlag ? 'flag' : 'launch-hash',
      },
      launch: this.launch,
      command: { command: opts.command, args: redactArgs(opts.args) },
      pid: process.pid,
      platform: process.platform,
      ...(opts.enforcement ? { enforcement: opts.enforcement } : {}),
    });
  }

  /**
   * Enforce mode (M7): what the gate did. A refused call gets its final
   * result here, outcome `refused` with the rule that denied it, because
   * no server response will come. Everything else is an enforcement event.
   */
  onGateEvent(e: GateEvent): void {
    if (this.disabled || this.ended) return;
    this.guard('enforcement', () => {
      if (e.kind === 'refused-call') {
        const key = idKey(e.id);
        const p = this.pending.get(key);
        this.pending.delete(key);
        return this.result({ ts: this.ts(), type: 'tool_result', direction: 'server->client', id: e.id as JsonRpcId, tool: p?.tool ?? e.tool, outcome: 'refused', final: true, refusal: e.refusal });
      }
      if (e.kind === 'would-refuse') return this.write({ ts: this.ts(), type: 'enforcement', action: 'would-refuse', id: e.id as JsonRpcId, tool: e.tool, refusal: e.refusal });
      if (e.kind === 'frame-refused') return this.write({ ts: this.ts(), type: 'enforcement', action: 'frame-refused', direction: e.direction, reason: e.reason, ...(e.dryRun ? { dryRun: true } : {}) });
      return this.write({ ts: this.ts(), type: 'enforcement', action: 'tools-filtered', id: e.id as JsonRpcId, hidden: e.hidden, narrowed: e.narrowed, changed: e.changed, dryRun: e.dryRun });
    });
  }

  // ------------------------------------------------------------ Observer

  onChunk(direction: Direction, chunk: Buffer): void {
    if (this.disabled || this.ended) return;
    this.counts.bytes[direction] += chunk.length;
    this.guard('frame', () => this.framers[direction].push(chunk, (f) => this.onFrame(direction, f)));
  }

  onExit(status: ExitStatus): void {
    if (this.ended) return;
    this.ended = true;
    if (this.disabled) return;
    for (const d of ['client->server', 'server->client'] as const) {
      this.guard('flush', () => this.framers[d].end((f) => this.onFrame(d, f)));
    }
    this.guard('unresolved', () => this.resolveUnresolved());
    this.guard('session_end', () =>
      this.write({
        ts: this.ts(),
        type: 'session_end',
        exit: { code: status.code, signal: status.signal },
        binding: this.binding(),
        ...(this.clientInfoName === undefined ? {} : { clientInfoName: this.clientInfoName }),
        counts: { ...this.counts, recorderErrors: this.errors },
      }),
    );
    try {
      this.log.close();
    } catch {
      // nothing more to do
    }
  }

  binding() {
    return resolveBinding({
      profileFlag: this.opts.profileFlag,
      serverIdFlag: this.opts.serverIdFlag,
      clientInfoName: this.clientInfoName,
      launch: this.launch,
    });
  }

  // ------------------------------------------------------------ internals

  private ts(): string {
    return this.now().toISOString();
  }

  private write(ev: SessionEvent): void {
    if (this.disabled) return;
    try {
      this.log.write(deepScrub(ev));
    } catch {
      // The log cannot be written (disk full, file removed). Stop recording;
      // forwarding is not affected.
      this.disabled = true;
    }
  }

  private guard(where: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.errors++;
      this.counts.recorderErrors = this.errors;
      if (this.errors > MAX_ERRORS) {
        this.disabled = true;
        return;
      }
      this.write({ ts: this.ts(), type: 'recorder_error', where, message: err instanceof Error ? err.message : String(err) });
    }
  }

  private malformed(direction: Direction, f: Frame, failure: MalformedFrame['failure']): void {
    this.counts.malformed++;
    this.write({ ts: this.ts(), type: 'malformed_frame', direction, size: f.size, failure, ...(f.unterminated ? { unterminated: true as const } : {}) });
  }

  private onFrame(direction: Direction, f: Frame): void {
    this.counts.frames[direction]++;
    if (f.bytes === null) return this.malformed(direction, f, 'oversized');
    const parsed = parseFrame(f.bytes);
    if (!parsed.ok) {
      if (parsed.reason === 'empty') {
        this.counts.frames[direction]--;
        return;
      }
      return this.malformed(direction, f, parsed.reason);
    }
    // A JSON array is a batch: each element is a message. docs/DESIGN.md "One loose end".
    const messages = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
    if (messages.length === 0) return this.malformed(direction, f, 'empty-batch');
    for (const m of messages) {
      if (m === null || typeof m !== 'object' || Array.isArray(m)) {
        this.malformed(direction, f, 'not-jsonrpc');
        continue;
      }
      this.guard('message', () => (direction === 'client->server' ? this.fromClient(m as Msg) : this.fromServer(m as Msg)));
    }
  }

  // ------------------------------------------------------------ client -> server

  private fromClient(m: Msg): void {
    const isRequest = typeof m.method === 'string' && 'id' in m;
    if (typeof m.method === 'string' && !('id' in m)) {
      if (m.method === 'notifications/cancelled') {
        const p = this.pending.get(idKey(m.params?.requestId));
        if (p) p.cancelled = true;
      }
      return;
    }
    if (!isRequest) return; // a response to a server->client request
    const params: Msg = m.params && typeof m.params === 'object' ? m.params : {};
    this.observeClientMeta(params);

    const p: Pending = { method: m.method, start: Date.now() };
    if (m.method === 'initialize') {
      p.params = params;
      if (params.clientInfo && typeof params.clientInfo.name === 'string') this.clientInfoName ??= params.clientInfo.name;
    } else if (m.method === 'tools/list') {
      p.cursor = params.cursor;
    } else if (m.method === 'tools/call') {
      const tool = typeof params.name === 'string' ? params.name : String(params.name);
      p.tool = tool;
      let continues: JsonRpcId | undefined;
      if (typeof params.requestState === 'string' && this.requestStates.has(params.requestState)) {
        continues = this.requestStates.get(params.requestState)!;
        this.requestStates.delete(params.requestState);
        this.awaitingRetry.delete(idKey(continues));
      }
      // A retry after input_required is the same call, per docs/DESIGN.md B4.
      if (continues === undefined) this.counts.toolCalls++;
      this.write({
        ts: this.ts(),
        type: 'tool_call',
        direction: 'client->server',
        id: m.id,
        tool,
        arguments: this.capturer.capture(params.arguments ?? {}),
        ...(continues === undefined ? {} : { continues }),
      });
    }
    this.pending.set(idKey(m.id), p);
  }

  private observeClientMeta(params: Msg): void {
    const meta = params._meta;
    if (!meta || typeof meta !== 'object') return;
    if (typeof meta[META_PROTOCOL] === 'string') this.modernClient.protocolVersion = meta[META_PROTOCOL];
    if (meta[META_CLIENT_CAPS] !== undefined) this.modernClient.caps = meta[META_CLIENT_CAPS];
    const ci = info(meta[META_CLIENT_INFO]);
    if (ci) {
      this.modernClient.clientInfo = ci;
      if (ci.name) this.clientInfoName ??= ci.name;
    }
  }

  // ------------------------------------------------------------ server -> client

  private fromServer(m: Msg): void {
    if (typeof m.method === 'string') {
      if ('id' in m) {
        this.counts.serverRequests++;
        this.write({ ts: this.ts(), type: 'server_request', direction: 'server->client', id: m.id, kind: m.method, via: 'request' });
      } else if (m.method === 'notifications/tools/list_changed') {
        this.listChangedSinceSurface = true;
        this.write({ ts: this.ts(), type: 'list_changed_notification', direction: 'server->client' });
      }
      return;
    }
    if (!('id' in m) || (!('result' in m) && !('error' in m))) return this.malformedMessage();
    const key = idKey(m.id);
    const p = this.pending.get(key);
    if (!p) {
      this.counts.orphanResponses++;
      return;
    }
    this.pending.delete(key);
    const result: Msg | undefined = m.result && typeof m.result === 'object' ? m.result : undefined;
    if (result) this.observeServerMeta(result);

    switch (p.method) {
      case 'initialize':
        if (result) this.onLegacyInitialize(m.id, p, result);
        break;
      case 'server/discover':
        if (result) this.serverCaps = result.capabilities;
        break;
      case 'tools/list':
        if (result) this.onToolsList(m.id, p, result);
        break;
      case 'tools/call':
        this.onToolResult(m, p, result);
        break;
    }
    this.maybeEmitModernInitialize(m.id, p.method);
  }

  private malformedMessage(): void {
    this.counts.malformed++;
    this.write({ ts: this.ts(), type: 'malformed_frame', direction: 'server->client', size: 0, failure: 'not-jsonrpc' });
  }

  private observeServerMeta(result: Msg): void {
    const si = info(result._meta?.[META_SERVER_INFO]);
    if (si) this.serverInfo = si;
  }

  private onLegacyInitialize(id: JsonRpcId, p: Pending, result: Msg): void {
    const params = p.params ?? {};
    this.legacyServerInfo = info(result.serverInfo);
    const ev: Initialize = {
      ts: this.ts(),
      type: 'initialize',
      direction: 'server->client',
      id,
      era: 'legacy',
      via: 'initialize',
    };
    if (typeof result.protocolVersion === 'string') ev.protocolVersion = result.protocolVersion;
    if (typeof params.protocolVersion === 'string') ev.requestedProtocolVersion = params.protocolVersion;
    const ci = info(params.clientInfo);
    if (ci) ev.clientInfo = ci;
    if (this.legacyServerInfo) ev.serverInfo = this.legacyServerInfo;
    if (params.capabilities !== undefined) ev.clientCapabilities = params.capabilities;
    if (result.capabilities !== undefined) ev.serverCapabilities = result.capabilities;
    this.write(ev);
  }

  /** Modern era: no handshake. Emit when the observed client/server view changes. */
  private maybeEmitModernInitialize(id: JsonRpcId, via: string): void {
    if (via === 'initialize') return;
    const c = this.modernClient;
    if (!this.serverInfo && !c.clientInfo && !c.protocolVersion) return;
    // After a legacy handshake, a result _meta that only repeats the same
    // serverInfo adds nothing. A different serverInfo is still reported.
    if (
      this.legacyServerInfo &&
      !c.clientInfo &&
      !c.protocolVersion &&
      canonical(this.serverInfo ?? null) === canonical(this.legacyServerInfo)
    ) {
      return;
    }
    const view = canonical([c.protocolVersion, c.clientInfo, sha(canonical(c.caps ?? null)), this.serverInfo, sha(canonical(this.serverCaps ?? null))]);
    if (view === this.lastInitKey) return;
    this.lastInitKey = view;
    const ev: Initialize = { ts: this.ts(), type: 'initialize', direction: 'server->client', id, era: 'modern', via };
    if (c.protocolVersion) ev.protocolVersion = c.protocolVersion;
    if (c.clientInfo) ev.clientInfo = c.clientInfo;
    if (this.serverInfo) ev.serverInfo = this.serverInfo;
    if (c.caps !== undefined) ev.clientCapabilities = c.caps;
    if (this.serverCaps !== undefined) ev.serverCapabilities = this.serverCaps;
    this.write(ev);
  }

  private currentServerVersion(): string | undefined {
    return this.serverInfo?.version ?? this.legacyServerInfo?.version;
  }

  private onToolsList(id: JsonRpcId, p: Pending, result: Msg): void {
    if (!Array.isArray(result.tools)) return;
    if (p.cursor === undefined || this.pages === null) {
      this.pages = [];
      this.pageCount = 0;
    }
    this.pageCount++;
    for (const t of result.tools) {
      if (!t || typeof t !== 'object') continue;
      this.pages.push(this.recordTool(t as Msg));
    }
    if (typeof result.nextCursor === 'string' && result.nextCursor !== '') return;

    const tools = [...this.pages].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const fingerprint = sha(tools.map((t) => `${t.name}\u0000${t.fingerprint}`).join('\n'));
    const pages = this.pageCount;
    const serverOrder = this.pages.map((t) => t.name);
    this.pages = null;
    const serverVersion = this.currentServerVersion();
    this.write({
      ts: this.ts(),
      type: 'tools_list',
      direction: 'server->client',
      id,
      tools,
      serverOrder,
      fingerprint,
      pages,
      ...(serverVersion === undefined ? {} : { serverVersion }),
    });

    const next = new Map(tools.map((t) => [t.name, { fp: t.fingerprint, t }]));
    const prev = this.surface;
    if (prev && prev.fingerprint !== fingerprint) {
      const added = [...next.keys()].filter((n) => !prev.tools.has(n));
      const removed = [...prev.tools.keys()].filter((n) => !next.has(n));
      const changed: { name: string; fields: string[] }[] = [];
      for (const [name, cur] of next) {
        const old = prev.tools.get(name);
        if (!old || old.fp === cur.fp) continue;
        const fields: string[] = [];
        if ((old.t.description ?? null) !== (cur.t.description ?? null)) fields.push('description');
        if (canonical(old.t.inputSchema ?? null) !== canonical(cur.t.inputSchema ?? null)) fields.push('inputSchema');
        if (canonical(old.t.declared ?? null) !== canonical(cur.t.declared ?? null)) fields.push('annotations');
        if (fields.length === 0) fields.push('other');
        changed.push({ name, fields });
      }
      this.counts.surfaceChanges++;
      this.write({
        ts: this.ts(),
        type: 'surface_change',
        direction: 'server->client',
        id,
        previous: prev.fingerprint,
        current: fingerprint,
        added,
        removed,
        changed,
        ...(prev.serverVersion === undefined ? {} : { previousServerVersion: prev.serverVersion }),
        ...(serverVersion === undefined ? {} : { serverVersion }),
        listChangedSeen: this.listChangedSinceSurface,
      });
    }
    this.surface = { fingerprint, tools: next, ...(serverVersion === undefined ? {} : { serverVersion }) };
    this.listChangedSinceSurface = false;
  }

  private recordTool(t: Msg): RecordedTool {
    const out: RecordedTool = { name: String(t.name), fingerprint: toolFingerprint(t) };
    if (typeof t.title === 'string') out.title = t.title;
    if (typeof t.description === 'string') out.description = t.description;
    if (t.inputSchema !== undefined) out.inputSchema = t.inputSchema;
    const a = t.annotations;
    if (a && typeof a === 'object') {
      const declared: Declared = {};
      for (const k of ['title', 'readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
        if (k in a) declared[k] = a[k];
      }
      out.declared = declared;
    }
    return out;
  }

  private onToolResult(m: Msg, p: Pending, result: Msg | undefined): void {
    const tool = p.tool ?? '';
    const base = { ts: this.ts(), type: 'tool_result' as const, direction: 'server->client' as const, id: m.id, tool, durationMs: Date.now() - p.start };

    if (m.error !== undefined || !result) {
      const code = typeof m.error?.code === 'number' ? m.error.code : undefined;
      return this.result({ ...base, outcome: 'protocol_error', final: true, ...(code === undefined ? {} : { errorCode: code }) });
    }

    const resultType = typeof result.resultType === 'string' ? result.resultType : 'complete';
    const content = Array.isArray(result.content)
      ? result.content.map((b: Msg) => ({ type: typeof b?.type === 'string' ? b.type : 'unknown', bytes: Buffer.byteLength(JSON.stringify(b) ?? '') }))
      : undefined;
    const shape = {
      resultType,
      ...(content ? { content } : {}),
      ...(result.structuredContent !== undefined ? { structuredContentBytes: Buffer.byteLength(JSON.stringify(result.structuredContent)) } : {}),
    };

    if (resultType === 'input_required') {
      const requests = result.inputRequests && typeof result.inputRequests === 'object' ? Object.values(result.inputRequests as Msg) : [];
      for (const r of requests) {
        this.counts.serverRequests++;
        this.write({
          ts: this.ts(),
          type: 'server_request',
          direction: 'server->client',
          id: m.id,
          kind: typeof r?.method === 'string' ? r.method : 'unknown',
          via: 'input_required',
          callId: m.id,
        });
      }
      if (typeof result.requestState === 'string') this.requestStates.set(result.requestState, m.id);
      this.awaitingRetry.set(idKey(m.id), { id: m.id, tool });
      return this.result({ ...base, final: false, ...shape });
    }

    const outcome: Outcome = result.isError === true ? 'tool_error' : 'succeeded';
    this.result({ ...base, outcome, final: true, ...shape });
  }

  private result(ev: ToolResult): void {
    if (ev.outcome) this.counts.outcomes[ev.outcome]++;
    this.write(ev);
  }

  private resolveUnresolved(): void {
    for (const [key, p] of this.pending) {
      if (p.method !== 'tools/call') continue;
      this.result({
        ts: this.ts(),
        type: 'tool_result',
        direction: 'server->client',
        id: JSON.parse(key) as JsonRpcId,
        tool: p.tool ?? '',
        outcome: 'unknown',
        final: true,
        reason: p.cancelled ? 'cancelled' : 'no-response',
      });
    }
    this.pending.clear();
    for (const { id, tool } of this.awaitingRetry.values()) {
      this.result({ ts: this.ts(), type: 'tool_result', direction: 'server->client', id, tool, outcome: 'unknown', final: true, reason: 'input-required-not-retried' });
    }
    this.awaitingRetry.clear();
  }
}

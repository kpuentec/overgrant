import type { CapturedArguments } from './capture.js';
import type { Binding, LaunchSpec } from './identity.js';

/**
 * The session log format. One JSON object per line. Every event carries
 * `ts` (ISO 8601) and `type`; events that came off the wire also carry
 * `direction` and, where the message had one, the JSON-RPC `id`.
 *
 * Bump LOG_FORMAT when a change would mislead an older reader.
 */
export const LOG_FORMAT = 1;

export type Direction = 'client->server' | 'server->client';
export type JsonRpcId = string | number | null;

/** docs/DESIGN.md B4. `refused` is defined for enforce mode (M7) and never written in M1. */
export type Outcome = 'succeeded' | 'tool_error' | 'protocol_error' | 'unknown' | 'refused';

interface Base {
  ts: string;
}

interface Wire extends Base {
  direction: Direction;
  id?: JsonRpcId;
}

export interface SessionStart extends Base {
  type: 'session_start';
  format: number;
  overgrantVersion: string;
  /** Provisional: the profile may still come from clientInfo. session_end has the final binding. */
  binding: {
    profileFlag: string | null;
    serverIdFlag: string | null;
    serverId: string;
    serverIdSource: Binding['serverIdSource'];
  };
  /** Inputs to the launch-spec hash: launcher kind, name, args (redacted). */
  launch: LaunchSpec;
  /** The command line as given, arguments redacted. Environment is never recorded. */
  command: { command: string; args: string[] };
  pid: number;
  platform: NodeJS.Platform;
  /** Present when the session ran under `overgrant enforce` (M7). */
  enforcement?: { mode: 'enforce' | 'dry-run'; policyDigest: string; allowed: string[] };
}

export interface Declared {
  title?: unknown;
  readOnlyHint?: unknown;
  destructiveHint?: unknown;
  idempotentHint?: unknown;
  openWorldHint?: unknown;
}

export interface RecordedTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  /** Server annotations, stored as claims. Never interpret these as facts. */
  declared?: Declared;
  fingerprint: string;
}

export interface Initialize extends Wire {
  type: 'initialize';
  era: 'legacy' | 'modern';
  /** The method whose response completed this view: initialize, server/discover, or another. */
  via: string;
  protocolVersion?: string;
  requestedProtocolVersion?: string;
  clientInfo?: { name?: string; version?: string };
  serverInfo?: { name?: string; version?: string };
  clientCapabilities?: unknown;
  serverCapabilities?: unknown;
}

export interface ToolsList extends Wire {
  type: 'tools_list';
  /** Sorted by name, so that the fingerprint does not depend on order. */
  tools: RecordedTool[];
  /** Tool names in the order the server listed them, across pages. Not part of the fingerprint. */
  serverOrder: string[];
  fingerprint: string;
  pages: number;
  serverVersion?: string;
}

export interface SurfaceChange extends Wire {
  type: 'surface_change';
  previous: string;
  current: string;
  added: string[];
  removed: string[];
  changed: { name: string; fields: string[] }[];
  previousServerVersion?: string;
  serverVersion?: string;
  listChangedSeen: boolean;
}

export interface ToolCall extends Wire {
  type: 'tool_call';
  tool: string;
  arguments: CapturedArguments;
  /** For a modern-era retry after input_required: the id of the call it continues. */
  continues?: JsonRpcId;
}

export interface ToolResult extends Wire {
  type: 'tool_result';
  tool: string;
  /** Absent only on an intermediate input_required result, which is not final. */
  outcome?: Outcome;
  final: boolean;
  resultType?: string;
  /** Content block types and sizes. Content itself is never stored. */
  content?: { type: string; bytes: number }[];
  structuredContentBytes?: number;
  errorCode?: number;
  reason?: 'no-response' | 'cancelled' | 'input-required-not-retried';
  /** With outcome `refused`: the policy rule that denied the call, and the smallest change that would admit it. */
  refusal?: Refusal;
  durationMs?: number;
}

export type RefusalKind =
  | 'tool-not-in-policy'
  | 'tool-denied'
  | 'definition-changed'
  | 'surface-unverified'
  | 'unknown-key'
  | 'missing-key'
  | 'argument'
  | 'arguments-not-object';

/**
 * Why enforce refused a call. Never holds an argument value: the values
 * are in the call's own tool_call event, captured and redacted as always.
 */
export interface Refusal {
  kind: RefusalKind;
  /** The policy rule that denied the call, as a path into the policy document. */
  rule: string;
  reason: string;
  /** The argument slot that failed, for unknown-key, missing-key and argument. */
  slot?: string;
  /** The smallest change that would admit this call. A review aid; never applied automatically. */
  admitWith: string;
}

/** What enforce did or, under --dry-run, would have done, besides refusing calls. */
export interface EnforcementEvent extends Base {
  type: 'enforcement';
  action: 'would-refuse' | 'frame-refused' | 'tools-filtered';
  direction?: Direction;
  id?: JsonRpcId;
  tool?: string;
  refusal?: Refusal;
  reason?: string;
  hidden?: string[];
  narrowed?: string[];
  changed?: string[];
  dryRun?: boolean;
}

export interface ListChangedNotification extends Wire {
  type: 'list_changed_notification';
}

export interface ServerRequest extends Wire {
  type: 'server_request';
  /** sampling/createMessage, roots/list, elicitation/create, ... */
  kind: string;
  /** 'request': a server->client JSON-RPC request (legacy era). 'input_required': inside a tools/call result (modern era). */
  via: 'request' | 'input_required';
  callId?: JsonRpcId;
}

export interface MalformedFrame extends Wire {
  type: 'malformed_frame';
  size: number;
  failure: 'invalid-utf8' | 'invalid-json' | 'duplicate-keys' | 'oversized' | 'not-jsonrpc' | 'empty-batch';
  unterminated?: true;
}

export interface RecorderError extends Base {
  type: 'recorder_error';
  where: string;
  message: string;
}

export interface SessionEnd extends Base {
  type: 'session_end';
  exit: { code: number | null; signal: string | null };
  binding: Binding;
  clientInfoName?: string;
  counts: {
    frames: Record<Direction, number>;
    bytes: Record<Direction, number>;
    malformed: number;
    toolCalls: number;
    outcomes: Record<Outcome, number>;
    serverRequests: number;
    surfaceChanges: number;
    orphanResponses: number;
    recorderErrors: number;
  };
}

export type SessionEvent =
  | SessionStart
  | Initialize
  | ToolsList
  | SurfaceChange
  | ToolCall
  | ToolResult
  | ListChangedNotification
  | ServerRequest
  | MalformedFrame
  | RecorderError
  | EnforcementEvent
  | SessionEnd;

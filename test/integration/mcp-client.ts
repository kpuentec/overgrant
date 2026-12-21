/**
 * A minimal MCP client for integration tests: newline-delimited JSON-RPC
 * written to a child's stdin, responses read from its stdout. No SDK.
 *
 * Era negotiation follows the 2026-07-28 lifecycle guidance: try the modern
 * era (server/discover) first and fall back to the legacy initialize
 * handshake if it fails for any reason, not on one specific error code.
 * In the modern era every request carries the required _meta keys.
 */
import { StdioClient, LEGACY_INIT, modernMeta } from '../helpers.js';

export type Era = 'modern' | 'legacy';

type Json = any;

export class McpClient {
  readonly io: StdioClient;
  era: Era | null = null;
  readonly clientName: string;

  constructor(cmd: string, args: string[], env: NodeJS.ProcessEnv, clientName = 'overgrant-integration') {
    this.io = new StdioClient(cmd, args, env);
    this.clientName = clientName;
  }

  private meta(): Json {
    return modernMeta(this.clientName, '1.0.0');
  }

  /** Negotiate an era. `prefer` forces one; 'auto' tries modern then legacy. */
  async connect(prefer: Era | 'auto', timeoutMs: number): Promise<Era> {
    if (prefer !== 'legacy') {
      const r = await this.io.request('server/discover', { _meta: this.meta() }, timeoutMs);
      if (r && r.result) return (this.era = 'modern');
      if (prefer === 'modern') throw new Error(`server/discover failed: ${JSON.stringify(r)}`);
    }
    const r = await this.io.request('initialize', { ...LEGACY_INIT, clientInfo: { name: this.clientName, version: '1.0.0' } }, timeoutMs);
    if (!r || !r.result) throw new Error(`initialize failed: ${JSON.stringify(r)}`);
    this.io.notify('notifications/initialized');
    return (this.era = 'legacy');
  }

  request(method: string, params: Json = {}, timeoutMs = 30_000): Promise<Json | null> {
    const p = this.era === 'modern' ? { ...params, _meta: { ...(params._meta ?? {}), ...this.meta() } } : params;
    return this.io.request(method, p, timeoutMs);
  }

  callTool(name: string, args: Json, timeoutMs = 30_000): Promise<Json | null> {
    return this.request('tools/call', { name, arguments: args }, timeoutMs);
  }

  close(): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    return this.io.close();
  }

  get stdout(): Buffer {
    return Buffer.concat(this.io.rawStdout);
  }

  get stderr(): Buffer {
    return Buffer.concat(this.io.rawStderr);
  }
}

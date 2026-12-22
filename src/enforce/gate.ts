import type { Prepared } from './prepare.js';
export type RefusalKind = 'tool-not-in-policy' | 'tool-denied' | 'definition-changed' | 'surface-unverified' | 'unknown-key' | 'missing-key' | 'argument' | 'arguments-not-object';
export interface Refusal { kind: RefusalKind; rule: string; reason: string; slot?: string; admitWith: string }
export type GateEvent =
  | { kind: 'refused-call'; id: unknown; tool: string; refusal: Refusal }
  | { kind: 'would-refuse'; id: unknown; tool: string; refusal: Refusal }
  | { kind: 'frame-refused'; direction: 'client->server' | 'server->client'; reason: string }
  | { kind: 'tools-filtered'; id: unknown; hidden: string[]; narrowed: string[]; changed: string[]; dryRun: boolean };
export interface GateResult { forward: Buffer | null; reply: Buffer | null; events: GateEvent[] }
export class Gate {
  constructor(_p: Prepared, _o: { dryRun?: boolean }) {}
  client(_f: Buffer): GateResult { throw new Error('not implemented'); }
  server(_f: Buffer): GateResult { throw new Error('not implemented'); }
}

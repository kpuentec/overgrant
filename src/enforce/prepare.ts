import type { Decider } from '../score/types.js';
export class EnforceSetupError extends Error {}
export interface PrepareOptions { approveDestructive?: boolean; resolvePendingToLiteral?: boolean }
export interface AllowedTool { arguments?: Record<string, unknown>; fingerprint?: string }
export interface Prepared { policy: Record<string, unknown>; decider: Decider; allowed: Map<string, AllowedTool>; digest: string; notes: string[] }
export function preparePolicy(_doc: unknown, _opts: PrepareOptions = {}): Prepared { throw new Error('not implemented'); }

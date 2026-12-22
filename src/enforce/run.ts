import type { Readable, Writable } from 'node:stream';
import type { ExitStatus, Observer } from '../proxy.js';
import type { GateEvent, GateResult } from './gate.js';
export const STOPPED_EXIT = 70;
export interface EnforceObserver extends Observer { onGateEvent?(e: GateEvent): unknown }
export interface EnforceRunOptions { command: string; args: string[]; stdin: Readable; stdout: Writable; stderr: Writable; gate: { client(f: Buffer): GateResult; server(f: Buffer): GateResult }; observer?: EnforceObserver; env?: NodeJS.ProcessEnv }
export function startEnforcer(_o: EnforceRunOptions): { pid: number | undefined; kill(s: NodeJS.Signals): void; done: Promise<ExitStatus & { stopped?: string }> } { throw new Error('not implemented'); }

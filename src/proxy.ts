import type { Readable, Writable } from 'node:stream';

export type Direction = 'client->server' | 'server->client';

export interface ExitStatus {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface Observer {
  onChunk?(direction: Direction, chunk: Buffer): unknown;
  onExit?(status: ExitStatus): unknown;
}

export interface ProxyOptions {
  command: string;
  args: string[];
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
  observer?: Observer;
  env?: NodeJS.ProcessEnv;
}

export interface ProxyHandle {
  readonly pid: number | undefined;
  kill(signal: NodeJS.Signals): void;
  readonly done: Promise<ExitStatus>;
}

export function startProxy(_opts: ProxyOptions): ProxyHandle {
  throw new Error('not implemented');
}

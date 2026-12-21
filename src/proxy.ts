import { spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { tap } from './wire/tap.js';

export type Direction = 'client->server' | 'server->client';

export interface ExitStatus {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/**
 * The recorder's view of the session. Every call into it is guarded: a throw
 * is discarded, a returned promise is never awaited.
 */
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
  /** Resolves once the child has exited and all its output has been delivered. */
  readonly done: Promise<ExitStatus>;
}

function guarded(fn: () => unknown): void {
  try {
    const r = fn() as { then?: unknown } | undefined;
    if (r && typeof r.then === 'function') (r as Promise<unknown>).then(undefined, () => undefined);
  } catch {
    // never let the observer affect the session
  }
}

/**
 * Spawn the server and wire it to the given streams:
 *
 *   stdin        -> child stdin    (tee to observer, client->server)
 *   child stdout -> stdout         (tee to observer, server->client)
 *   child stderr -> stderr         (no tee, never observed)
 */
export function startProxy(opts: ProxyOptions): ProxyHandle {
  const { observer } = opts;
  const child = spawn(opts.command, opts.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: opts.env ?? process.env,
  });

  const onC2S = observer?.onChunk ? (c: Buffer) => observer.onChunk!('client->server', c) : undefined;
  const onS2C = observer?.onChunk ? (c: Buffer) => observer.onChunk!('server->client', c) : undefined;

  // Client to server. Ends the child's stdin when the client closes ours.
  void tap(opts.stdin, child.stdin, onC2S, { end: true });
  const stdoutDone = tap(child.stdout, opts.stdout, onS2C);
  const stderrDone = tap(child.stderr, opts.stderr);

  const exited = new Promise<ExitStatus>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', (err: NodeJS.ErrnoException) => {
      // Spawn failure: there is no child, so there is no stream to protect.
      if (child.pid === undefined) {
        opts.stderr.write(`overgrant: cannot start ${opts.command}: ${err.code ?? err.message}\n`);
        resolve({ code: err.code === 'ENOENT' ? 127 : 126, signal: null });
      }
    });
  });

  const done = (async () => {
    const status = await exited;
    if (child.pid !== undefined) await Promise.all([stdoutDone, stderrDone]);
    if (observer?.onExit) guarded(() => observer.onExit!(status));
    return status;
  })();

  return {
    get pid() {
      return child.pid;
    },
    kill(signal: NodeJS.Signals) {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    },
    done,
  };
}

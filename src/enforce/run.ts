import { spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { Direction, ExitStatus, Observer } from '../proxy.js';
import { LineFramer, type Frame } from '../record/framer.js';
import { tap } from '../wire/tap.js';
import type { GateEvent, GateResult } from './gate.js';

/**
 * The enforce data path. Unlike record's, it is not forward-first: each
 * newline-delimited frame is held until the gate has decided it, and only
 * then is anything written.
 *
 * Two failure rules, in opposite directions, both tested:
 *
 *  - The ENFORCER fails closed. If the gate throws, the proxy stops
 *    forwarding in both directions, stops the server and exits with
 *    STOPPED_EXIT. A control that fails open is not a control.
 *  - The RECORDER still fails open. The observer is called guarded, as in
 *    record mode: a recorder that throws loses its log, not the session.
 *
 * The recorder sees what the client sent and what the server sent, as
 * bytes, before the gate decides; refusals reach it as gate events.
 */

/** EX_SOFTWARE: the enforcer stopped the session. */
export const STOPPED_EXIT = 70;

/** Frames past this size cannot be parsed, so they cannot be decided, so they are refused. */
export const MAX_ENFORCE_FRAME = 8 * 1024 * 1024;

export interface EnforceObserver extends Observer {
  onGateEvent?(e: GateEvent): unknown;
}

export interface EnforceRunOptions {
  command: string;
  args: string[];
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
  gate: { client(f: Buffer): GateResult; server(f: Buffer): GateResult };
  observer?: EnforceObserver;
  env?: NodeJS.ProcessEnv;
}

export interface EnforceHandle {
  readonly pid: number | undefined;
  kill(signal: NodeJS.Signals): void;
  readonly done: Promise<ExitStatus & { stopped?: string }>;
}

function guarded(fn: () => unknown): void {
  try {
    const r = fn() as { then?: unknown } | undefined;
    if (r && typeof r.then === 'function') (r as Promise<unknown>).then(undefined, () => undefined);
  } catch {
    // the recorder never affects the session
  }
}

export function startEnforcer(o: EnforceRunOptions): EnforceHandle {
  const child = spawn(o.command, o.args, { stdio: ['pipe', 'pipe', 'pipe'], env: o.env ?? process.env });
  const toServer = child.stdin;
  const toClient = o.stdout;
  toServer.on('error', () => undefined);
  toClient.on('error', () => undefined);
  let stopped: string | undefined;

  const stop = (reason: string) => {
    if (stopped) return;
    stopped = reason;
    o.stdin.off('data', onClient);
    child.stdout.off('data', onServer);
    o.stdin.pause();
    o.stderr.write(`overgrant enforce: stopped forwarding: ${reason}\n`);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2000).unref();
    }
  };

  const apply = (r: GateResult, forwardTo: Writable) => {
    if (r.forward) forwardTo.write(r.forward);
    if (r.reply) toClient.write(r.reply);
    for (const e of r.events) guarded(() => o.observer?.onGateEvent?.(e));
  };

  const decide = (direction: Direction, f: Frame) => {
    if (stopped) return;
    let r: GateResult;
    try {
      if (f.bytes === null || f.unterminated) {
        // Oversized, or cut off by end of stream: neither can be parsed with confidence. Refuse it.
        const reason = f.bytes === null ? 'oversized' : 'unterminated';
        r = { forward: null, reply: null, events: [{ kind: 'frame-refused', direction, reason }] };
      } else {
        r = direction === 'client->server' ? o.gate.client(f.bytes) : o.gate.server(f.bytes);
      }
    } catch (e) {
      return stop(`the enforcer failed on a ${direction} frame: ${e instanceof Error ? e.message : String(e)}`);
    }
    apply(r, direction === 'client->server' ? toServer : toClient);
  };

  const framers: Record<Direction, LineFramer> = { 'client->server': new LineFramer(MAX_ENFORCE_FRAME), 'server->client': new LineFramer(MAX_ENFORCE_FRAME) };
  const feed = (direction: Direction, chunk: Buffer) => {
    if (stopped) return;
    const copy = Buffer.from(chunk);
    guarded(() => o.observer?.onChunk?.(direction, copy));
    try {
      framers[direction].push(chunk, (f) => decide(direction, f));
    } catch (e) {
      stop(`the enforcer failed framing ${direction}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  function onClient(c: Buffer) {
    feed('client->server', c);
  }
  function onServer(c: Buffer) {
    feed('server->client', c);
  }

  o.stdin.on('data', onClient);
  o.stdin.once('end', () => {
    if (stopped) return;
    framers['client->server'].end((f) => decide('client->server', f));
    toServer.end();
  });
  child.stdout.on('data', onServer);
  const stdoutDone = new Promise<void>((res) => {
    child.stdout.once('end', () => {
      if (!stopped) framers['server->client'].end((f) => decide('server->client', f));
      res();
    });
    child.stdout.once('close', () => res());
  });
  const stderrDone = tap(child.stderr, o.stderr);

  const exited = new Promise<ExitStatus>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', (err: NodeJS.ErrnoException) => {
      if (child.pid === undefined) {
        o.stderr.write(`overgrant: cannot start ${o.command}: ${err.code ?? err.message}\n`);
        resolve({ code: err.code === 'ENOENT' ? 127 : 126, signal: null });
      }
    });
  });

  const done = (async () => {
    const status = await exited;
    if (child.pid !== undefined) await Promise.all([stdoutDone, stderrDone]);
    if (o.observer?.onExit) guarded(() => o.observer!.onExit!(status));
    return stopped ? { code: STOPPED_EXIT, signal: null, stopped } : status;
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

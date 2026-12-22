import { constants } from 'node:os';
import { startProxy, type ExitStatus, type Observer } from '../proxy.js';
import { Recorder } from '../record/recorder.js';
import { SessionLog, ensurePrivateDir, loadOrCreateKey, overgrantHome, sessionDir } from '../record/session.js';
import { VERSION } from '../version.js';

export interface RecordArgs {
  profile?: string;
  serverId?: string;
  command: string;
  args: string[];
}

export class UsageError extends Error {}

export function parseRecordArgs(argv: string[]): RecordArgs {
  const sep = argv.indexOf('--');
  if (sep === -1) throw new UsageError('record: missing "--" before the server command');
  const flags = argv.slice(0, sep);
  const [command, ...args] = argv.slice(sep + 1);
  if (!command) throw new UsageError('record: no server command after "--"');
  const out: RecordArgs = { command, args };
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i];
    const v = flags[i + 1];
    if (f === '--profile' || f === '--server-id') {
      if (v === undefined || v === '') throw new UsageError(`record: ${f} needs a value`);
      if (f === '--profile') out.profile = v;
      else out.serverId = v;
      i++;
    } else {
      throw new UsageError(`record: unknown option ${f}`);
    }
  }
  return out;
}

/**
 * Set up the session file and recorder. Any failure here (unwritable home,
 * bad key file) means the session runs unrecorded: recording must never
 * stop the server from starting.
 */
export function createRecorder(a: RecordArgs): Recorder | undefined {
  try {
    const home = overgrantHome();
    ensurePrivateDir(home);
    const dir = sessionDir(home);
    ensurePrivateDir(dir);
    const key = loadOrCreateKey(dir);
    const log = new SessionLog(dir, new Date());
    return new Recorder({
      log,
      key,
      command: a.command,
      args: a.args,
      profileFlag: a.profile,
      serverIdFlag: a.serverId,
      version: VERSION,
    });
  } catch {
    return undefined;
  }
}

const FORWARDED: NodeJS.Signals[] = ['SIGTERM', 'SIGINT', 'SIGHUP'];

/**
 * Run the server behind the passthrough and mirror its fate: same exit code,
 * or death by the same signal.
 *
 * Nothing in this function writes to stdout or stderr. Both belong to the
 * child; a diagnostic of ours would break byte transparency on stderr.
 */
export async function runRecord(a: RecordArgs, observer?: Observer): Promise<never> {
  const handle = startProxy({
    command: a.command,
    args: a.args,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    observer,
  });

  const forward = (sig: NodeJS.Signals) => () => handle.kill(sig);
  for (const sig of FORWARDED) process.on(sig, forward(sig));

  const status: ExitStatus = await handle.done;
  return mirror(status);
}

export function mirror(status: ExitStatus): never {
  if (status.signal) {
    // Re-raise on ourselves so the parent sees death by the same signal.
    process.removeAllListeners(status.signal);
    const signo = constants.signals[status.signal] ?? 0;
    try {
      process.kill(process.pid, status.signal);
    } catch {
      // fall through to the exit-code convention
    }
    // Signals Node ignores by default (SIGPIPE) do not terminate us; fall
    // back to the shell convention of 128 + signal number.
    setTimeout(() => process.exit(128 + signo), 1000);
    return undefined as never;
  }
  process.exit(status.code ?? 1);
}

import { readFileSync } from 'node:fs';
import { derive } from '../policy/derive.js';
import { Recorder } from '../record/recorder.js';
import { SessionLog, ensurePrivateDir, loadOrCreateKey, overgrantHome, sessionDir } from '../record/session.js';
import { loadSessions } from '../report/load.js';
import { sanitize } from '../text.js';
import { VERSION } from '../version.js';
import { Gate } from '../enforce/gate.js';
import { EnforceSetupError, preparePolicy, type Prepared } from '../enforce/prepare.js';
import { startEnforcer } from '../enforce/run.js';
import { mirror, UsageError } from './record.js';

/**
 * overgrant enforce: run a server behind a policy.
 *
 *   overgrant enforce [--binding <id>] [--policy <path>] [--dry-run]
 *                     [--approve-destructive] [--resolve-pending-to-literal]
 *                     [--profile <label>] [--server-id <label>] -- <command> [args...]
 *
 * The policy is a file (--policy), or derived now, at the default phase,
 * from the recorded sessions of a binding (--binding, or the only one).
 * The session is recorded as record does, with refusals as outcome
 * `refused`. Unlike record, enforce writes its own diagnostics to stderr:
 * it is not byte-transparent, by design.
 */

export interface EnforceArgs {
  binding?: string;
  policy?: string;
  dryRun: boolean;
  approveDestructive: boolean;
  resolvePendingToLiteral: boolean;
  profile?: string;
  serverId?: string;
  command: string;
  args: string[];
}

export function parseEnforceArgs(argv: string[]): EnforceArgs {
  const sep = argv.indexOf('--');
  if (sep === -1) throw new UsageError('enforce: missing "--" before the server command');
  const flags = argv.slice(0, sep);
  const [command, ...args] = argv.slice(sep + 1);
  if (!command) throw new UsageError('enforce: no server command after "--"');
  const out: EnforceArgs = { dryRun: false, approveDestructive: false, resolvePendingToLiteral: false, command, args };
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i]!;
    const value = () => {
      const v = flags[++i];
      if (v === undefined || v === '') throw new UsageError(`enforce: ${f} needs a value`);
      return v;
    };
    if (f === '--dry-run') out.dryRun = true;
    else if (f === '--approve-destructive') out.approveDestructive = true;
    else if (f === '--resolve-pending-to-literal') out.resolvePendingToLiteral = true;
    else if (f === '--policy') out.policy = value();
    else if (f === '--binding') out.binding = value();
    else if (f === '--profile') out.profile = value();
    else if (f === '--server-id') out.serverId = value();
    else throw new UsageError(`enforce: unknown option ${f}`);
  }
  return out;
}

function loadPolicyDoc(a: EnforceArgs): Record<string, unknown> {
  if (a.policy !== undefined) {
    try {
      return JSON.parse(readFileSync(a.policy, 'utf8')) as Record<string, unknown>;
    } catch (e) {
      throw new EnforceSetupError(`cannot read the policy ${a.policy}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const loaded = loadSessions(sessionDir());
  const ids = [...new Set(loaded.sessions.map((s) => s.binding.id))].sort();
  const id = a.binding ?? (ids.length === 1 ? ids[0] : undefined);
  if (id === undefined) throw new EnforceSetupError(`give --policy, or --binding when there is not exactly one binding (${ids.length} recorded)`);
  const sessions = loaded.sessions.filter((s) => s.binding.id === id);
  if (!sessions.length) throw new EnforceSetupError(`no recorded sessions for binding "${sanitize(id)}"`);
  const b = sessions[sessions.length - 1]!.binding;
  return derive(sessions.map((s) => ({ name: s.file, events: s.events })), { binding: { id: b.id, profile: b.profile, serverId: b.serverId }, phase: 'tuned' }).policy;
}

function recorderFor(a: EnforceArgs, p: Prepared, profile: string | undefined, serverId: string | undefined): Recorder | undefined {
  try {
    const home = overgrantHome();
    ensurePrivateDir(home);
    const dir = sessionDir(home);
    ensurePrivateDir(dir);
    return new Recorder({
      log: new SessionLog(dir, new Date()),
      key: loadOrCreateKey(dir),
      command: a.command,
      args: a.args,
      profileFlag: profile,
      serverIdFlag: serverId,
      version: VERSION,
      enforcement: { mode: a.dryRun ? 'dry-run' : 'enforce', policyDigest: p.digest, allowed: [...p.allowed.keys()].sort() },
    });
  } catch {
    // Recording fails open, as in record mode. Enforcement does not depend on it.
    return undefined;
  }
}

export async function runEnforce(a: EnforceArgs): Promise<number> {
  let p: Prepared;
  let doc: Record<string, unknown>;
  try {
    doc = loadPolicyDoc(a);
    p = preparePolicy(doc, { approveDestructive: a.approveDestructive, resolvePendingToLiteral: a.resolvePendingToLiteral });
  } catch (e) {
    if (e instanceof EnforceSetupError) {
      process.stderr.write(`overgrant enforce: not started: ${e.message}\n`);
      return 2;
    }
    throw e;
  }
  const binding = (doc.binding ?? {}) as { profile?: string; serverId?: string };
  const profile = a.profile ?? binding.profile;
  const serverId = a.serverId ?? binding.serverId;
  for (const n of p.notes) process.stderr.write(`overgrant enforce: ${n}\n`);
  if (a.dryRun) process.stderr.write('overgrant enforce: dry run: forwarding everything, logging what would be refused\n');

  const recorder = recorderFor(a, p, profile, serverId);
  const handle = startEnforcer({
    command: a.command,
    args: a.args,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    gate: new Gate(p, { dryRun: a.dryRun }),
    ...(recorder ? { observer: recorder } : {}),
  });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as NodeJS.Signals[]) process.on(sig, () => handle.kill(sig));
  return mirror(await handle.done);
}

import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { redactArgs } from './redact.js';
import { sanitize } from '../text.js';

/**
 * Binding, per DESIGN.md A1: a policy binds to (profile, server identity).
 *
 *   profile   --profile flag, else clientInfo.name (without version), else "unknown-client"
 *   server    --server-id flag, else a hash of the normalised launch spec
 *
 * The server's self-reported name is never part of the key.
 */

export type LauncherKind = 'npx' | 'uvx' | 'docker' | 'exec';

export interface LaunchSpec {
  kind: LauncherKind;
  /** Package or image name with version or tag removed; the command itself for exec. */
  name: string;
  /** The version or tag that was removed, if any. Recorded, never hashed. */
  version?: string;
  /** Remaining arguments in their original order, redacted. Environment flags removed. */
  args: string[];
}

const NPX_LIKE = new Set(['npx', 'bunx', 'pnpx']);
const NPX_VALUE_FLAGS = new Set(['-p', '--package', '-c', '--call', '--cache', '--registry']);
const UVX_VALUE_FLAGS = new Set(['--from', '--with', '--with-requirements', '--python', '-p', '--index', '--index-url', '--extra-index-url']);

/** docker run flags that take a separate value. Unknown flags are assumed not to. */
const DOCKER_VALUE_FLAGS = new Set([
  '-e', '--env', '--env-file', '-v', '--volume', '-p', '--publish', '--name', '--network', '--net', '-w',
  '--workdir', '-u', '--user', '--entrypoint', '--mount', '-l', '--label', '--label-file', '--add-host',
  '--cap-add', '--cap-drop', '--device', '--platform', '-m', '--memory', '--cpus', '--restart', '--pull',
  '-h', '--hostname', '--log-driver', '--log-opt', '--tmpfs', '--dns', '--security-opt', '--ulimit',
  '--runtime', '--gpus', '--ipc', '--pid', '--shm-size', '--stop-signal', '--cidfile', '--user-ns', '--userns',
]);
const DOCKER_ENV_FLAGS = new Set(['-e', '--env', '--env-file']);

function commandName(command: string): string {
  return basename(command).replace(/\.(cmd|exe|bat|ps1)$/i, '').toLowerCase();
}

/** Split "@scope/pkg@1.2.3" or "pkg@latest" into name and version. */
export function splitNpmSpec(spec: string): { name: string; version?: string } {
  const at = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@');
  if (at <= 0) return { name: spec };
  return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

/** Split "pkg==1.0", "pkg@1.0", "pkg[extra]>=2" into name and version. */
export function splitPySpec(spec: string): { name: string; version?: string } {
  const m = /^([A-Za-z0-9_.\-]+(?:\[[^\]]*\])?)\s*(?:@|==|>=|<=|~=|!=|>|<)\s*(.+)$/.exec(spec);
  return m ? { name: m[1]!, version: m[2]! } : { name: spec };
}

/** Split "ghcr.io/org/img:tag@sha256:..." into name and tag/digest. */
export function splitImage(ref: string): { name: string; version?: string } {
  let name = ref;
  let version: string | undefined;
  const digest = name.indexOf('@');
  if (digest !== -1) {
    version = name.slice(digest + 1);
    name = name.slice(0, digest);
  }
  const colon = name.lastIndexOf(':');
  if (colon > name.lastIndexOf('/')) {
    version = version ? `${name.slice(colon + 1)}@${version}` : name.slice(colon + 1);
    name = name.slice(0, colon);
  }
  return version === undefined ? { name } : { name, version };
}

export function normalizeLaunch(command: string, rawArgs: readonly string[]): LaunchSpec {
  const cmd = commandName(command);
  const args = [...rawArgs];

  if (NPX_LIKE.has(cmd)) {
    let pkgFlag: string | undefined;
    let i = 0;
    for (; i < args.length; i++) {
      const a = args[i]!;
      if (a === '--') {
        i++;
        break;
      }
      if (!a.startsWith('-')) break;
      if (a.startsWith('--package=')) pkgFlag = a.slice('--package='.length);
      else if (NPX_VALUE_FLAGS.has(a)) {
        if (a === '-p' || a === '--package') pkgFlag = args[i + 1];
        i++;
      }
    }
    const spec = pkgFlag ?? args[i];
    if (spec !== undefined) {
      const rest = pkgFlag ? args.slice(i) : args.slice(i + 1);
      return { kind: 'npx', ...splitNpmSpec(spec), args: redactArgs(rest) };
    }
  }

  if (cmd === 'uvx' || (cmd === 'uv' && args[0] === 'tool' && args[1] === 'run')) {
    const a2 = cmd === 'uv' ? args.slice(2) : args;
    let from: string | undefined;
    let i = 0;
    for (; i < a2.length; i++) {
      const a = a2[i]!;
      if (!a.startsWith('-')) break;
      if (a.startsWith('--from=')) from = a.slice('--from='.length);
      else if (UVX_VALUE_FLAGS.has(a)) {
        if (a === '--from') from = a2[i + 1];
        i++;
      }
    }
    const spec = from ?? a2[i];
    if (spec !== undefined) {
      const rest = from ? a2.slice(i) : a2.slice(i + 1);
      return { kind: 'uvx', ...splitPySpec(spec), args: redactArgs(rest) };
    }
  }

  if ((cmd === 'docker' || cmd === 'podman') && args[0] === 'run') {
    const kept: string[] = [];
    let i = 1;
    for (; i < args.length; i++) {
      const a = args[i]!;
      if (!a.startsWith('-')) break;
      const eq = a.indexOf('=');
      const flag = eq === -1 ? a : a.slice(0, eq);
      const takesValue = eq === -1 && DOCKER_VALUE_FLAGS.has(flag);
      // Environment is excluded from identity: tokens rotate.
      if (DOCKER_ENV_FLAGS.has(flag)) {
        if (takesValue) i++;
        continue;
      }
      kept.push(a);
      if (takesValue && i + 1 < args.length) kept.push(args[++i]!);
    }
    const image = args[i];
    if (image !== undefined) {
      return { kind: 'docker', ...splitImage(image), args: redactArgs([...kept, ...args.slice(i + 1)]) };
    }
  }

  return { kind: 'exec', name: command, args: redactArgs(args) };
}

export function launchHash(spec: LaunchSpec): string {
  const h = createHash('sha256').update(JSON.stringify([spec.kind, spec.name, spec.args])).digest('hex');
  return `launch-${h.slice(0, 16)}`;
}

export interface Binding {
  id: string;
  profile: string;
  profileSource: 'flag' | 'clientInfo' | 'default';
  serverId: string;
  serverIdSource: 'flag' | 'launch-hash';
}

export const UNKNOWN_CLIENT = 'unknown-client';

/** Strip control characters from a label; labels are printed later. */
export function cleanLabel(s: string): string {
  return sanitize(s).trim();
}

export function resolveBinding(inputs: {
  profileFlag?: string | undefined;
  serverIdFlag?: string | undefined;
  clientInfoName?: string | undefined;
  launch: LaunchSpec;
}): Binding {
  let profile: string;
  let profileSource: Binding['profileSource'];
  if (inputs.profileFlag) {
    profile = inputs.profileFlag;
    profileSource = 'flag';
  } else if (inputs.clientInfoName && cleanLabel(inputs.clientInfoName) !== '') {
    profile = cleanLabel(inputs.clientInfoName);
    profileSource = 'clientInfo';
  } else {
    profile = UNKNOWN_CLIENT;
    profileSource = 'default';
  }
  const serverId = inputs.serverIdFlag ?? launchHash(inputs.launch);
  const serverIdSource: Binding['serverIdSource'] = inputs.serverIdFlag ? 'flag' : 'launch-hash';
  return { id: `${profile}:${serverId}`, profile, profileSource, serverId, serverIdSource };
}

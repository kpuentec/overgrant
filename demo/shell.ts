/**
 * Runs one demo scene's command and returns what it printed. Run with bash
 * and pipefail, so a pipeline fails when any command in it fails, not only
 * the last: `overgrant report | sed` must not render an empty section when
 * report fails. (/bin/sh is not used: whether it has pipefail depends on
 * which shell it is.)
 */
import { spawnSync } from 'node:child_process';

export function runScene(command: string, opts: { cwd: string; env: NodeJS.ProcessEnv }): string {
  const r = spawnSync('bash', ['--noprofile', '--norc', '-o', 'pipefail', '-c', `${command} 2>&1`], { cwd: opts.cwd, encoding: 'utf8', env: opts.env });
  if (r.status !== 0) throw new Error(`demo command failed (${r.status}): ${command}\n${r.stdout}`);
  return r.stdout;
}

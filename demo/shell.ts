/** Runs one demo scene's command. Stub: implemented in the next commit. */
import { spawnSync } from 'node:child_process';

export function runScene(command: string, opts: { cwd: string; env: NodeJS.ProcessEnv }): string {
  const r = spawnSync('sh', ['-c', `${command} 2>&1`], { cwd: opts.cwd, encoding: 'utf8', env: opts.env });
  if (r.status !== 0) throw new Error(`demo command failed (${r.status}): ${command}\n${r.stdout}`);
  return r.stdout;
}

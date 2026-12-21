import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fchmodSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Session files: one JSONL file per proxy process, never shared between
 * writers, so concurrent sessions need no locking.
 *
 *   $OVERGRANT_HOME/            mode 0700 (default ~/.overgrant)
 *     sessions/                 mode 0700
 *       hash.key                mode 0600, keys the value hashes in this directory
 *       <start>-<random>.jsonl  mode 0600
 */

export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

export function overgrantHome(): string {
  return process.env.OVERGRANT_HOME || join(homedir(), '.overgrant');
}

export function sessionDir(home = overgrantHome()): string {
  return join(home, 'sessions');
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  // mkdir's mode is filtered by umask and does not apply to an existing
  // directory; set it explicitly.
  if (process.platform !== 'win32') chmodSync(dir, DIR_MODE);
}

/**
 * Load the directory's hash key, creating it if absent. Creation is atomic
 * across concurrent processes: the key is written to a private temporary
 * file and hard-linked into place, so a reader never sees a partial key and
 * exactly one writer wins.
 */
export function loadOrCreateKey(dir: string): Buffer {
  const path = join(dir, 'hash.key');
  try {
    return readKey(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const tmp = join(dir, `.hash.key.${process.pid}.${randomBytes(6).toString('hex')}`);
  writeFileSync(tmp, randomBytes(32).toString('hex') + '\n', { mode: FILE_MODE, flag: 'wx' });
  try {
    linkSync(tmp, path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  } finally {
    unlinkSync(tmp);
  }
  return readKey(path);
}

function readKey(path: string): Buffer {
  const hex = readFileSync(path, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`malformed hash key at ${path}`);
  return Buffer.from(hex, 'hex');
}

export function sessionFileName(start: Date): string {
  const stamp = start.toISOString().replace(/[-:]/g, '').replace('.', '');
  return `${stamp}-${randomBytes(8).toString('hex')}.jsonl`;
}

/** Append-only JSONL writer. Synchronous, so a session_end is on disk before exit. */
export class SessionLog {
  readonly path: string;
  private fd: number | null;

  constructor(dir: string, start: Date) {
    this.path = join(dir, sessionFileName(start));
    this.fd = openSync(this.path, 'wx', FILE_MODE);
    if (process.platform !== 'win32') fchmodSync(this.fd, FILE_MODE);
  }

  write(event: object): void {
    if (this.fd === null) return;
    writeSync(this.fd, JSON.stringify(event) + '\n');
  }

  close(): void {
    if (this.fd === null) return;
    closeSync(this.fd);
    this.fd = null;
  }
}

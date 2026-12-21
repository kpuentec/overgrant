import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../version.js';
import { UsageError } from './record.js';

/**
 * overgrant wedge: print the edit that puts `overgrant record` in front of
 * a stdio server, and the edit that takes it out again. It reads the client
 * configuration and CHANGES NOTHING ON DISK. There is no write mode.
 *
 * The printed line pins this version of overgrant, carries --profile and
 * --server-id, and the command prints only the lines it proposes to change.
 * Environment blocks are never echoed: only the number of variables.
 */

export interface ClientDef {
  id: string;
  /** Candidate config paths, first existing wins. */
  paths: () => string[];
}

/**
 * Config locations as commonly documented by each client. Written from
 * memory, not verified against each client's current documentation; use
 * --config to point at a file directly. Tracked in OPEN_QUESTIONS.md.
 */
export const CLIENTS: ClientDef[] = [
  {
    id: 'claude-desktop',
    paths: () => {
      const home = homedir();
      if (process.platform === 'darwin') return [join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')];
      if (process.platform === 'win32') return [join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')];
      return [join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'Claude', 'claude_desktop_config.json')];
    },
  },
  { id: 'claude-code', paths: () => [join(process.cwd(), '.mcp.json'), join(homedir(), '.claude.json')] },
  { id: 'cursor', paths: () => [join(process.cwd(), '.cursor', 'mcp.json'), join(homedir(), '.cursor', 'mcp.json')] },
  { id: 'windsurf', paths: () => [join(homedir(), '.codeium', 'windsurf', 'mcp_config.json')] },
];

export interface WedgeArgs {
  client?: string;
  server?: string;
  config?: string;
  profile?: string;
  local: boolean;
}

export function parseWedgeArgs(argv: string[]): WedgeArgs {
  const out: WedgeArgs = { local: false };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    if (f === '--local') {
      out.local = true;
      continue;
    }
    const v = argv[i + 1];
    if (f === '--client' || f === '--server' || f === '--config' || f === '--profile') {
      if (!v) throw new UsageError(`wedge: ${f} needs a value`);
      out[f.slice(2) as 'client' | 'server' | 'config' | 'profile'] = v;
      i++;
    } else {
      throw new UsageError(`wedge: unknown option ${f}`);
    }
  }
  if (out.client && !CLIENTS.some((c) => c.id === out.client) && !out.config) {
    throw new UsageError(`wedge: unknown client "${out.client}". Known: ${CLIENTS.map((c) => c.id).join(', ')}. Or pass --config <path>.`);
  }
  return out;
}

interface Entry {
  command?: unknown;
  args?: unknown;
  env?: unknown;
  url?: unknown;
  type?: unknown;
  [k: string]: unknown;
}

const q = (v: unknown): string => JSON.stringify(v);

function lines(command: string, args: string[]): string[] {
  return [`    "command": ${q(command)},`, `    "args": ${q(args)}`];
}

/** The command prefix that runs this exact version of overgrant. */
function selfPrefix(local: boolean): { command: string; args: string[] } {
  if (local) return { command: process.execPath, args: [fileURLToPath(new URL('../cli.js', import.meta.url))] };
  return { command: 'npx', args: ['-y', `overgrant@${VERSION}`] };
}

/** An argv element that launches overgrant: `overgrant`, `overgrant@1.2.3`, a path to its bin or cli.js. */
function isOvergrant(a: string): boolean {
  return /^overgrant(@.+)?$/.test(a) || /(^|[\\/])overgrant$/.test(a) || (/overgrant/.test(a) && /[\\/]cli\.js$/.test(a));
}

/** If the entry already runs through overgrant, return the original command and args. */
export function unwrap(command: string, args: string[]): { command: string; args: string[] } | null {
  const all = [command, ...args];
  const rec = all.indexOf('record');
  if (rec === -1 || !all.slice(0, rec).some(isOvergrant)) return null;
  const sep = all.indexOf('--', rec);
  if (sep === -1 || sep + 1 >= all.length) return null;
  return { command: all[sep + 1]!, args: all.slice(sep + 2) };
}

export function wedgeEntry(name: string, e: Entry, profile: string, local: boolean): string[] {
  const out: string[] = [];
  out.push(`server ${q(name)}`);
  if (typeof e.command !== 'string') {
    const why = typeof e.url === 'string' || e.type === 'http' || e.type === 'sse' || e.type === 'streamable-http' ? 'a remote (HTTP) server' : 'no "command"';
    out.push(`  skipped: ${why}. overgrant records stdio servers only.`, '');
    return out;
  }
  const args = Array.isArray(e.args) ? e.args.map(String) : [];
  const envCount = e.env && typeof e.env === 'object' ? Object.keys(e.env).length : 0;
  const envNote = envCount ? `  "env": ${envCount} variable${envCount === 1 ? '' : 's'}, values not shown, unchanged.` : '';

  const already = unwrap(e.command, args);
  if (already) {
    out.push('  already recorded through overgrant.');
    out.push('  to undo, replace these lines:');
    out.push(...lines(e.command, args));
    out.push('  with:');
    out.push(...lines(already.command, already.args));
    if (envNote) out.push(envNote);
    out.push('');
    return out;
  }

  const self = selfPrefix(local);
  const wrapped = [...self.args, 'record', '--profile', profile, '--server-id', name, '--', e.command, ...args];
  out.push('  replace these lines:');
  out.push(...lines(e.command, args));
  out.push('  with:');
  out.push(...lines(self.command, wrapped));
  out.push('  to undo, put the original lines back:');
  out.push(...lines(e.command, args));
  if (envNote) out.push(envNote);
  out.push('');
  return out;
}

function serversOf(doc: unknown): Record<string, Entry> | null {
  if (!doc || typeof doc !== 'object') return null;
  const d = doc as Record<string, unknown>;
  const s = d.mcpServers ?? d.servers;
  return s && typeof s === 'object' ? (s as Record<string, Entry>) : null;
}

export function runWedge(a: WedgeArgs): number {
  const targets: { client: string; path: string }[] = [];
  if (a.config) {
    targets.push({ client: a.client ?? 'custom', path: a.config });
  } else {
    for (const c of CLIENTS) {
      if (a.client && c.id !== a.client) continue;
      for (const p of c.paths()) {
        try {
          readFileSync(p);
          targets.push({ client: c.id, path: p });
          break;
        } catch {
          // not present
        }
      }
    }
  }
  if (targets.length === 0) {
    const where = a.client ? CLIENTS.find((c) => c.id === a.client)!.paths() : CLIENTS.flatMap((c) => c.paths());
    process.stderr.write(`overgrant: no client configuration found. Looked in:\n${where.map((p) => `  ${p}`).join('\n')}\nPass --config <path> to name one.\n`);
    return 1;
  }

  const out: string[] = [];
  let matched = 0;
  for (const t of targets) {
    let doc: unknown;
    try {
      doc = JSON.parse(readFileSync(t.path, 'utf8'));
    } catch (err) {
      // Never echo the file: it may hold tokens.
      out.push(`${t.client}  ${t.path}`, `  cannot read as JSON (${(err as NodeJS.ErrnoException).code ?? 'parse error'}); skipped.`, '');
      continue;
    }
    const servers = serversOf(doc);
    out.push(`${t.client}  ${t.path}`);
    if (!servers || Object.keys(servers).length === 0) {
      out.push('  no MCP servers configured.', '');
      continue;
    }
    out.push('');
    for (const [name, entry] of Object.entries(servers)) {
      if (a.server && name !== a.server) continue;
      matched++;
      out.push(...wedgeEntry(name, entry ?? {}, a.profile ?? t.client, a.local));
    }
  }
  if (a.server && matched === 0) {
    process.stderr.write(`overgrant: no server named ${q(a.server)} in ${targets.map((t) => t.path).join(', ')}\n`);
    return 1;
  }
  out.push('Nothing was changed. Edit the file yourself, then restart the client.');
  if (a.local) out.push(`note: --local runs this checkout (${fileURLToPath(new URL('../cli.js', import.meta.url))}) and is not pinned to a published version.`);
  process.stdout.write(out.join('\n') + '\n');
  return 0;
}

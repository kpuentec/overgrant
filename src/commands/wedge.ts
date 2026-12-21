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

type Servers = Record<string, Entry>;

function mcpServersAt(doc: unknown, ...path: string[]): Servers | null {
  let cur: unknown = doc;
  for (const k of path) {
    if (!cur || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Servers) : null;
}

export interface ConfigLocation {
  path: string;
  /** Which of the client's configuration scopes this is. */
  scope: string;
  /** Where in the document the server map lives, for display. */
  key: string;
  select: (doc: unknown) => Servers | null;
  /** Documentation source and date checked, or null if the location is not documented. */
  source: string | null;
}

export interface ClientDef {
  id: string;
  locations: () => ConfigLocation[];
}

const CHECKED = '2026-12-21';
const MCP_LOCAL_SERVERS = 'https://modelcontextprotocol.io/docs/develop/connect-local-servers';
const CURSOR_MCP = 'https://cursor.com/docs/context/mcp (redirects to https://docs.grok.com/build/agents-window/mcp)';
const CLAUDE_CODE_MCP = 'https://code.claude.com/docs/en/mcp';

/**
 * Client configuration locations, each checked against the client's
 * documentation on the date given. A location with source null is not
 * documented: wedge still reads it if the file exists, and says so.
 */
export const CLIENTS: ClientDef[] = [
  {
    id: 'claude-desktop',
    locations: () => {
      const home = homedir();
      const path =
        process.platform === 'darwin'
          ? join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
          : process.platform === 'win32'
            ? join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
            : join(home, '.config', 'Claude', 'claude_desktop_config.json');
      // Same page lists all three OS paths; Linux is a beta platform
      // (https://support.claude.com/en/articles/10065433-installing-claude-desktop).
      return [{ path, scope: 'app', key: 'mcpServers', select: (d) => mcpServersAt(d, 'mcpServers'), source: `${MCP_LOCAL_SERVERS}, checked ${CHECKED}` }];
    },
  },
  {
    id: 'claude-code',
    locations: () => {
      const cwd = process.cwd();
      const user = join(homedir(), '.claude.json');
      return [
        { path: join(cwd, '.mcp.json'), scope: 'project', key: 'mcpServers', select: (d) => mcpServersAt(d, 'mcpServers'), source: `${CLAUDE_CODE_MCP}, checked ${CHECKED}` },
        {
          path: user,
          scope: `local (this directory)`,
          key: `projects[${JSON.stringify(cwd)}].mcpServers`,
          select: (d) => mcpServersAt(d, 'projects', cwd, 'mcpServers'),
          source: `${CLAUDE_CODE_MCP}, checked ${CHECKED}`,
        },
        // The docs say user-scope servers are "stored in ~/.claude.json" but
        // give no example of where in the file. A top-level mcpServers key is
        // an assumption, and wedge says so when it uses it.
        { path: user, scope: 'user', key: 'mcpServers', select: (d) => mcpServersAt(d, 'mcpServers'), source: null },
      ];
    },
  },
  {
    id: 'cursor',
    locations: () => [
      { path: join(process.cwd(), '.cursor', 'mcp.json'), scope: 'project', key: 'mcpServers', select: (d) => mcpServersAt(d, 'mcpServers'), source: `${CURSOR_MCP}, checked ${CHECKED}` },
      { path: join(homedir(), '.cursor', 'mcp.json'), scope: 'global', key: 'mcpServers', select: (d) => mcpServersAt(d, 'mcpServers'), source: `${CURSOR_MCP}, checked ${CHECKED}` },
    ],
  },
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

function readJson(path: string): { ok: true; doc: unknown } | { ok: false; why: string } | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? null : { ok: false, why: code ?? 'unreadable' };
  }
  try {
    return { ok: true, doc: JSON.parse(text) };
  } catch {
    // Never echo the file or the parser's message: either may quote a token.
    return { ok: false, why: 'not valid JSON' };
  }
}

export function runWedge(a: WedgeArgs): number {
  const locations: { client: string; loc: ConfigLocation }[] = [];
  if (a.config) {
    locations.push({
      client: a.client ?? 'custom',
      loc: { path: a.config, scope: 'named with --config', key: 'mcpServers', select: (d) => mcpServersAt(d, 'mcpServers') ?? mcpServersAt(d, 'servers'), source: 'named with --config' },
    });
  } else {
    for (const c of CLIENTS) if (!a.client || c.id === a.client) for (const loc of c.locations()) locations.push({ client: c.id, loc });
  }

  const out: string[] = ['Checked:'];
  const found: { client: string; loc: ConfigLocation; servers: Servers }[] = [];
  for (const { client, loc } of locations) {
    const r = readJson(loc.path);
    let status: string;
    if (r === null) status = 'not present';
    else if (!r.ok) status = `present, ${r.why}; skipped`;
    else {
      const servers = loc.select(r.doc);
      if (!servers) status = `present, no ${loc.key}`;
      else {
        status = `${Object.keys(servers).length} server(s) under ${loc.key}`;
        found.push({ client, loc, servers });
      }
    }
    const unverified = loc.source === null ? '  [location not documented by the client; assumed]' : '';
    out.push(`  ${client} ${loc.scope}: ${loc.path} - ${status}${unverified}`);
  }
  out.push('');

  let matched = 0;
  for (const { client, loc, servers } of found) {
    out.push(`${client} (${loc.scope})  ${loc.path}  ${loc.key}`);
    out.push(loc.source === null ? '  note: this location is not in the client\'s documentation. Check that the client reads it before editing.' : `  source: ${loc.source}`);
    out.push('');
    for (const [name, entry] of Object.entries(servers)) {
      if (a.server && name !== a.server) continue;
      matched++;
      out.push(...wedgeEntry(name, entry ?? {}, a.profile ?? client, a.local));
    }
  }

  if (found.length === 0) {
    process.stdout.write(out.join('\n') + '\n');
    process.stderr.write('overgrant: no client configuration with MCP servers found. Pass --config <path> to name one.\n');
    return 1;
  }
  if (a.server && matched === 0) {
    process.stdout.write(out.join('\n') + '\n');
    process.stderr.write(`overgrant: no server named ${q(a.server)} in the configurations above\n`);
    return 1;
  }
  out.push('Nothing was changed. Edit the file yourself, then restart the client.');
  if (a.local) out.push(`note: --local runs this checkout (${fileURLToPath(new URL('../cli.js', import.meta.url))}) and is not pinned to a published version.`);
  process.stdout.write(out.join('\n') + '\n');
  return 0;
}

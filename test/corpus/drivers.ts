/**
 * How each corpus case's sessions are produced. A driver names the server
 * and lists, per session, the tools/call requests the client sends. Running
 * a driver (record.ts) records each session through `overgrant record`, so
 * the session logs are the recorder's real output.
 */
import type { FakeConfig } from '../fixtures/fake-server.js';

export interface DriverCall {
  tool: string;
  arguments: Record<string, unknown>;
}

export type DriverServer =
  | { kind: 'fake'; config: FakeConfig }
  /** The real @modelcontextprotocol/server-filesystem, given the allowed directories. */
  | { kind: 'filesystem'; allowed: string[] };

export interface Driver {
  case: string;
  server: DriverServer;
  /** Session name -> calls, in order. Each session lists tools first. */
  sessions: Record<string, DriverCall[]>;
  /** For a real server: files to create before recording, path -> content. */
  workspace?: Record<string, string>;
  /** Era to negotiate. Default legacy. */
  era?: 'legacy' | 'modern';
}

const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });
const str = { type: 'string' };

/** DESIGN.md A3 worked example: the five tools, and the sessions of the example. */
const a3: Driver = {
  case: 'worked-example',
  server: {
    kind: 'fake',
    config: {
      tools: [
        { name: 'read_file', inputSchema: obj({ path: str }, ['path']) },
        { name: 'write_file', inputSchema: obj({ path: str, content: str }, ['path', 'content']) },
        { name: 'list_directory', inputSchema: obj({ path: str }, ['path']) },
        { name: 'delete_file', inputSchema: obj({ path: str }, ['path']) },
        { name: 'search_files', inputSchema: obj({ path: str, pattern: str }, ['path', 'pattern']) },
      ],
      argumentBehaviors: [{ tool: 'read_file', key: 'path', equals: '/w/app/secrets/.env', behavior: { kind: 'tool_error', text: 'permission denied' } }],
    },
  },
  sessions: {
    '1': [
      { tool: 'read_file', arguments: { path: '/w/app/src/a.ts' } },
      { tool: 'list_directory', arguments: { path: '/w/app/src' } },
      { tool: 'read_file', arguments: { path: '/w/app/src/a.ts' } },
      { tool: 'read_file', arguments: { path: '/w/app/secrets/.env' } },
    ],
    '2': [
      { tool: 'read_file', arguments: { path: '/w/app/src/a.ts' } },
      { tool: 'read_file', arguments: { path: '/w/app/src/b.ts' } },
      { tool: 'read_file', arguments: { path: '/w/app/src/util/c.ts' } },
      { tool: 'list_directory', arguments: { path: '/w/app/src' } },
    ],
    '3': [
      { tool: 'read_file', arguments: { path: '/w/app/src/util/d.ts' } },
      { tool: 'read_file', arguments: { path: '/w/app/package.json' } },
      { tool: 'read_file', arguments: { path: '/w/app/src/util/d.ts' } },
      { tool: 'list_directory', arguments: { path: '/w/app/src' } },
    ],
  },
};

export const DRIVERS: Driver[] = [a3];

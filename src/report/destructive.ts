/**
 * Destructiveness judgement from a tool's NAME and INPUT SCHEMA only.
 *
 * Annotations are not an input. They are the server's claims, and the
 * protocol defaults destructiveHint to true, so a server that annotates
 * nothing declares every tool destructive: as a ranking signal the
 * annotation is either flat or chosen by the party being assessed. Name and
 * schema are also server-chosen, but a server that names its delete tool
 * "get_info" has to lie in a place the model also reads.
 *
 * This is a heuristic word list. It is labelled as a judgement everywhere
 * it is printed.
 */

export type Level = 'high' | 'medium' | 'unknown' | 'low';

export interface Judgement {
  level: Level;
  reasons: string[];
}

export const LEVEL_RANK: Record<Level, number> = { high: 3, medium: 2, unknown: 1, low: 0 };

const DESTROY = new Set([
  'delete', 'del', 'remove', 'rm', 'destroy', 'drop', 'purge', 'erase', 'wipe', 'truncate', 'kill', 'terminate',
  'revoke', 'reset', 'overwrite', 'uninstall', 'unlink', 'rmdir', 'format', 'shutdown', 'nuke', 'clear', 'empty',
  'ban', 'evict', 'force', 'unpublish', 'deprovision', 'rollback',
]);
const EXECUTE = new Set([
  'execute', 'exec', 'run', 'eval', 'evaluate', 'shell', 'bash', 'sh', 'powershell', 'command', 'cmd', 'script',
  'spawn', 'invoke', 'sql', 'repl', 'terminal', 'subprocess', 'python', 'javascript', 'js', 'code',
]);
const WRITE = new Set([
  'write', 'create', 'update', 'edit', 'modify', 'set', 'put', 'patch', 'insert', 'upsert', 'replace', 'move', 'mv',
  'rename', 'send', 'post', 'publish', 'push', 'merge', 'deploy', 'upload', 'commit', 'apply', 'approve', 'close',
  'cancel', 'archive', 'transfer', 'pay', 'invite', 'add', 'assign', 'append', 'save', 'store', 'change', 'enable',
  'disable', 'start', 'stop', 'restart', 'schedule', 'comment', 'reply', 'fork', 'transition', 'lock', 'unlock',
  'grant', 'share', 'submit', 'mark', 'tag', 'label', 'install', 'configure', 'import', 'sync', 'click', 'type',
  'fill', 'navigate', 'press', 'drag', 'select', 'login', 'logout', 'mkdir', 'copy', 'cp', 'email', 'message',
  'notify', 'book', 'order', 'buy', 'sell', 'refund', 'charge', 'subscribe', 'unsubscribe', 'follow', 'like',
  'star', 'upvote', 'vote', 'resolve', 'reopen', 'release', 'trigger', 'dispatch', 'emit', 'new',
]);
const READ = new Set([
  'read', 'get', 'list', 'search', 'find', 'query', 'view', 'show', 'fetch', 'describe', 'count', 'check', 'inspect',
  'lookup', 'browse', 'tree', 'stat', 'stats', 'info', 'status', 'diff', 'log', 'logs', 'preview', 'explain',
  'analyze', 'analyse', 'summarize', 'summarise', 'echo', 'ping', 'help', 'version', 'validate', 'download',
  'retrieve', 'load', 'open', 'scan', 'grep', 'cat', 'head', 'tail', 'ls', 'snapshot', 'screenshot', 'peek',
]);

const SCHEMA_DESTROY = new Set(['force', 'recursive', 'overwrite', 'purge', 'cascade', 'hard', 'permanent', 'nobackup', 'skipconfirmation', 'confirm']);
const SCHEMA_EXECUTE = new Set(['command', 'cmd', 'script', 'code', 'sql', 'shell', 'expression', 'eval', 'program', 'argv']);
const SCHEMA_PAYLOAD = new Set(['content', 'contents', 'body', 'data', 'text', 'message', 'patch', 'diff', 'payload', 'newcontent', 'newtext', 'edits', 'replacement', 'html', 'markdown']);

/** Split a tool name into lower-case words: snake, kebab, dotted, camelCase. */
export function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

function schemaKeys(schema: unknown, depth = 0, out: string[] = []): string[] {
  if (!schema || typeof schema !== 'object' || depth > 4) return out;
  const props = (schema as { properties?: unknown }).properties;
  if (props && typeof props === 'object') {
    for (const [k, v] of Object.entries(props)) {
      out.push(k);
      schemaKeys(v, depth + 1, out);
    }
  }
  const items = (schema as { items?: unknown }).items;
  if (items) schemaKeys(items, depth + 1, out);
  return out;
}

const norm = (k: string): string => k.toLowerCase().replace(/[^a-z0-9]/g, '');

export function judge(name: string, inputSchema: unknown): Judgement {
  const w = words(name);
  const reasons: string[] = [];
  let destroy = false;
  let execute = false;
  let write = false;
  let schemaWrite = false;
  let read = false;
  for (const x of w) {
    if (DESTROY.has(x)) {
      destroy = true;
      reasons.push(`name: ${x}`);
    } else if (EXECUTE.has(x)) {
      execute = true;
      reasons.push(`name: ${x}`);
    } else if (WRITE.has(x)) {
      write = true;
      reasons.push(`name: ${x}`);
    } else if (READ.has(x)) {
      read = true;
    }
  }
  for (const k of schemaKeys(inputSchema)) {
    const n = norm(k);
    if (SCHEMA_DESTROY.has(n)) {
      destroy = true;
      reasons.push(`schema: ${k}`);
    } else if (SCHEMA_EXECUTE.has(n)) {
      execute = true;
      reasons.push(`schema: ${k}`);
    } else if (SCHEMA_PAYLOAD.has(n)) {
      schemaWrite = true;
      reasons.push(`schema: ${k}`);
    }
  }
  // A payload-shaped key (text, content) alone does not outweigh a read verb
  // in the name: search(text) is a read. Destroy and execute keys always count.
  if (schemaWrite && !read) write = true;
  const uniq = [...new Set(reasons)].filter((r) => write || destroy || execute || !r.startsWith('schema:'));
  if (destroy || execute) return { level: 'high', reasons: uniq };
  if (write) return { level: 'medium', reasons: uniq };
  if (read) return { level: 'low', reasons: ['name: read-only verb'] };
  return { level: 'unknown', reasons: ['no recognised verb'] };
}

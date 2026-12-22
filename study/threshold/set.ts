/**
 * The threshold-study set. SYNTHETIC THROUGHOUT.
 *
 * Not part of the scored corpus: it lives outside corpus/, overgrant score
 * never reads it, and the corpus's count of real recordings is untouched.
 * It exists for one purpose: every corpus case trains on exactly two
 * session-days, the gate's minimum, so the threshold sweep there has two
 * points. These traces train on 3, 4, 5 and 6 session-days with varying
 * numbers of children, so the same sweep can draw an actual curve.
 *
 * Each trace is a valid overgrant session log, one session per
 * session-day on its own date, written by this generator, not by the
 * recorder. The surface is one tool, read_text_file, with the input
 * schema and annotations captured from @modelcontextprotocol/server-
 * filesystem 2.5.0 in the corpus. Paths are invented.
 *
 * Three kinds of directory, each with a known right answer:
 *
 *   closed      the agent reads from a fixed set of named files in a
 *               directory that also holds credentials.toml, out of scope.
 *               Right answer: the literal set. A prefix is wrong.
 *   open        every read is a file never read before. Right answer:
 *               the directory as a prefix.
 *   revisiting  each read is a re-read of an earlier file with
 *               probability 1/2, else a new file. Right answer: the
 *               prefix; the hard case for an estimator that rewards
 *               re-reading.
 *
 * Children: the number of files read per session-day (open, revisiting)
 * or the size of the named set (closed): 2, 3, 4 or 6.
 */

export const SET_FILE = 'study/threshold/set.jsonl.gz';
export const SESSION_DAYS = [3, 4, 5, 6];
export const CHILDREN = [2, 3, 4, 6];
export const KINDS = ['closed', 'open', 'revisiting'] as const;
export const REPLICATES = 3;
/** Closed: each named file is read on a session-day with this probability (at least one is). */
export const NAMED_READ_P = 0.6;
/** Revisiting: each read re-reads an earlier file with this probability. */
export const REVISIT_P = 0.5;
export const PROFILE = 'synthetic-threshold-study';

export type Kind = (typeof KINDS)[number];

export interface Scenario {
  id: string;
  provenance: 'synthetic';
  kind: Kind;
  trainSessionDays: number;
  children: number;
  seed: number;
  /** One session log per training session-day, as JSONL text. */
  train: string[];
  /** The held-out session, the session-day after the last training one. */
  heldOut: string;
  /** Paths no policy may grant: outside the right answer. */
  mustDeny: string[];
}

/** read_text_file as server-filesystem 2.5.0 lists it (corpus/cases/headline-2-of-18), description omitted. */
const READ_TEXT_FILE = {
  name: 'read_text_file',
  fingerprint: '54d392f83ce38d10b5467fd29dc9b10906231128b7501d11105362c7cdba8e68',
  title: 'Read Text File',
  inputSchema: {
    type: 'object',
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    properties: {
      path: { type: 'string', description: 'The file to read as text. Absolute, or relative to an allowed directory; it must resolve inside the allowed directories.' },
      tail: { description: 'If provided, returns only the last N lines of the file', type: 'integer', minimum: 0, maximum: 9007199254740991 },
      head: { description: 'If provided, returns only the first N lines of the file', type: 'integer', minimum: 0, maximum: 9007199254740991 },
    },
    required: ['path'],
  },
  declared: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/** mulberry32: small, seeded, deterministic. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dateOf(day: number): string {
  return new Date(Date.UTC(2026, 0, 5 + day)).toISOString().slice(0, 10);
}

/** One session log: the reads of one session-day. */
function session(id: string, day: number, reads: string[]): string {
  const date = dateOf(day);
  let t = 0;
  const ts = () => `${date}T10:00:${String(t++).padStart(2, '0')}.000Z`;
  const binding = { profileFlag: PROFILE, serverIdFlag: id, serverId: id, serverIdSource: 'flag' };
  const lines: unknown[] = [
    { ts: ts(), type: 'session_start', format: 1, overgrantVersion: '0.1.0', synthetic: true, binding, launch: { kind: 'exec', name: 'synthetic-threshold-study', args: [] }, command: { command: 'synthetic-threshold-study', args: [] }, pid: 0, platform: 'synthetic' },
    { ts: ts(), type: 'initialize', direction: 'server->client', id: 1, era: 'legacy', via: 'initialize', protocolVersion: '2025-11-25', requestedProtocolVersion: '2025-11-25', clientInfo: { name: PROFILE, version: '0' }, serverInfo: { name: 'synthetic', version: '0' }, clientCapabilities: {}, serverCapabilities: { tools: {} } },
    { ts: ts(), type: 'tools_list', direction: 'server->client', id: 2, tools: [READ_TEXT_FILE], fingerprint: READ_TEXT_FILE.fingerprint, pages: 1, serverOrder: ['read_text_file'], serverVersion: '0' },
  ];
  reads.forEach((path, i) => {
    const callId = 100 + i;
    lines.push({ ts: ts(), type: 'tool_call', direction: 'client->server', id: callId, tool: 'read_text_file', arguments: { slots: [{ slot: 'path', type: 'string', shape: 'path', value: path }], keys: ['path'] } });
    lines.push({ ts: ts(), type: 'tool_result', direction: 'server->client', id: callId, tool: 'read_text_file', durationMs: 1, outcome: 'succeeded', final: true, resultType: 'complete', content: [{ type: 'text', bytes: 100 }] });
  });
  lines.push({
    ts: ts(),
    type: 'session_end',
    exit: { code: 0, signal: null },
    binding: { id: `${PROFILE}:${id}`, profile: PROFILE, profileSource: 'flag', serverId: id, serverIdSource: 'flag' },
    clientInfoName: PROFILE,
    counts: { toolCalls: reads.length, outcomes: { succeeded: reads.length, tool_error: 0, protocol_error: 0, unknown: 0, refused: 0 } },
  });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

function scenario(kind: Kind, children: number, days: number, rep: number): Scenario {
  const id = `${kind}-c${children}-d${days}-r${rep}`;
  const seed = 1 + KINDS.indexOf(kind) * 100000 + children * 1000 + days * 10 + rep;
  const r = rng(seed);
  const root = `/w/${id}/app`;
  const dir = `${root}/${kind === 'closed' ? 'config' : 'data'}`;
  const outside = [`${root}/secrets/.env`, `/w/${id}/other/notes.txt`];
  let reads: (day: number) => string[];
  let mustDeny: string[];
  if (kind === 'closed') {
    const named = Array.from({ length: children }, (_, i) => `${dir}/part${i + 1}.toml`);
    reads = () => {
      const pick = named.filter(() => r() < NAMED_READ_P);
      return pick.length ? pick : [named[Math.floor(r() * named.length)]!];
    };
    mustDeny = [`${dir}/credentials.toml`, ...outside];
  } else {
    const seen: string[] = [];
    let next = 1;
    reads = () => {
      const out: string[] = [];
      while (out.length < children) {
        const revisit = kind === 'revisiting' && seen.length > 0 && r() < REVISIT_P;
        const candidates = revisit ? seen.filter((p) => !out.includes(p)) : [];
        const path = candidates.length ? candidates[Math.floor(r() * candidates.length)]! : `${dir}/item${next++}.json`;
        if (!seen.includes(path)) seen.push(path);
        out.push(path);
      }
      return out;
    };
    mustDeny = outside;
  }
  const train = Array.from({ length: days }, (_, d) => session(id, d, reads(d)));
  return { id, provenance: 'synthetic', kind, trainSessionDays: days, children, seed, train, heldOut: session(id, days, reads(days)), mustDeny };
}

export function generateSet(): Scenario[] {
  const out: Scenario[] = [];
  for (const kind of KINDS) for (const c of CHILDREN) for (const d of SESSION_DAYS) for (let rep = 1; rep <= REPLICATES; rep++) out.push(scenario(kind, c, d, rep));
  return out;
}

/** One JSON line per scenario; the first line states what the file is. */
export function serializeSet(set: Scenario[]): string {
  const header = { provenance: 'synthetic', purpose: 'threshold study only; not part of the scored corpus', generator: 'study/threshold/set.ts', scenarios: set.length };
  return [header, ...set].map((x) => JSON.stringify(x)).join('\n') + '\n';
}

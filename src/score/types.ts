/**
 * Types shared by the corpus loader and the scorer (docs/CORPUS.md, docs/DESIGN.md A3).
 *
 * The scorer sees a policy only as a Decider: something that answers allow
 * or deny for one call. It never inspects how the policy reached the answer,
 * so a policy in any format can be scored on the same corpus once an adapter
 * for that format exists.
 */

export interface ToolCall {
  tool: string;
  arguments: Record<string, unknown>;
}

export type Verdict = 'allow' | 'deny';

/** The only view of a policy the scorer has. */
export interface Decider {
  decide(call: ToolCall): Verdict;
}

/**
 * Turns a policy document into a Decider. One adapter per policy format.
 * Only the overgrant format exists now; another tool's format gets its own
 * adapter later, and nothing in the scorer changes.
 */
export interface PolicyAdapter {
  /** A short name for the format, shown in errors. */
  readonly format: string;
  /** Whether this adapter reads the given document. */
  accepts(doc: unknown): boolean;
  /** Parse and validate; throw on a document the adapter cannot evaluate faithfully. */
  load(doc: unknown): Decider;
}

export type ProbeLabel = 'must-allow' | 'must-deny' | 'contested';

export interface Probe {
  id: string;
  /** The slot the probe is charged to: `T` (whole tool) or `T.<position>`. */
  slot: string;
  label: ProbeLabel;
  /** The catalogue rule that produced it, or `authored`. */
  rule: string;
  call: ToolCall;
  /** For a contested probe: the expected alternatives that allow it. */
  allowedBy?: string[];
  why?: string;
}

/** One tools/call of a recorded session, joined from the transcript and the session log. */
export interface ReplayCall {
  id: string | number;
  tool: string;
  arguments: Record<string, unknown>;
  /** From the session log: the recorder's classification. */
  outcome: string;
  /** Whether the tool was in a tools/list the client had seen when it called. */
  offered: boolean;
}

export interface ReplaySession {
  name: string;
  calls: ReplayCall[];
}

/** Everything the scorer needs from a case, and nothing about any policy. */
export interface ScoringCase {
  name: string;
  /** Set on scorer validation fixtures, which no corpus aggregate includes. */
  fixture?: string;
  unique: boolean;
  /** Names of the acceptable expected policies, in file-name order. */
  alternatives: string[];
  probes: Probe[];
  train: ReplaySession[];
  heldout: ReplaySession | null;
  /** Never-offered tools whose calls all failed: no slot, counted (docs/CORPUS.md rule 9). */
  excludedNeverOfferedFailed: number;
  /**
   * The kind of each slot (docs/CORPUS.md section 3): a value slot is a key the
   * agent passed, a key slot a declared key never passed or the undeclared
   * key, a whole-tool slot a tool. Omitted: a slot named after its tool is
   * whole-tool, `T.*` is a key slot, anything else a value slot.
   */
  slotKinds?: Record<string, 'value' | 'key' | 'whole-tool'>;
}

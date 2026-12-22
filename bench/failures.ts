/**
 * M5: run-phase failure classes and the funnel (bench/METHODOLOGY.md
 * section 8, "Run-phase failure classes" and "The funnel leads").
 * Aggregates only: nothing here names a server.
 */

export const FAILURE_CLASSES = [
  'outside-network',
  'mcp-sdk-drift',
  'undeclared-credential',
  'undeclared-path',
  'missing-system-library',
  'missing-module',
  'unsupported-platform',
  'arguments',
  'connect-failed',
  'no-stdio-answer',
  'silent-exit',
  'other',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

/** The fields of a harness row these functions read. */
export interface RunRow {
  built?: boolean;
  started?: boolean;
  initialized?: boolean;
  listed?: boolean;
  tools?: number;
  failedAt?: string | null;
  failure?: string | null;
  stderrTail?: string;
}

export function classifyFailure(_r: RunRow): FailureClass {
  throw new Error('not implemented');
}

/** Rule 1 alone, for servers that listed their tools anyway. */
export function outsideNetworkAttempt(_stderr: string | undefined): boolean {
  throw new Error('not implemented');
}

export interface Funnel {
  attempted: number;
  launchCommandDerived: number;
  containerBuilt: number;
  processStarted: number;
  respondedToInitialize: number;
  answeredToolsList: number;
  returnedAtLeastOneTool: number;
}

export function funnel(_rows: RunRow[]): Funnel {
  throw new Error('not implemented');
}

export interface RunPhase {
  /** Started and did not list: the rows classified. */
  failed: number;
  byClass: Record<FailureClass, number>;
  /** Listed their tools after a failed outside lookup (rule 1 on their stderr). */
  listedAfterOutsideNetworkAttempt: number;
  lowerBound: string;
}

export function runPhase(_rows: RunRow[]): RunPhase {
  throw new Error('not implemented');
}

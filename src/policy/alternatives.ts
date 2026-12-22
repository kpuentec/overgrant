/** M4 phase 4 (DESIGN.md B6): ordered alternatives. Types only, for now. */
export interface Candidate {
  constraint: 'literal' | 'prefix' | 'range' | 'scheme-and-host' | 'any-host' | 'schema-bounds' | 'any';
  summary: string;
  values?: unknown[];
  prefixes?: string[];
  minimum?: number;
  maximum?: number;
  covers: { calls: number; of: number };
  admits: string[];
  evidence: Record<string, unknown>;
  gated: boolean;
  gate: string;
}

export interface Alternatives {
  pick: Candidate;
  tighter: Candidate | null;
  tighterNone?: string;
  looser: Candidate | null;
  looserNone?: string;
}

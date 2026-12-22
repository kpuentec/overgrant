/**
 * A download-count row and its state (METHODOLOGY.md section 3, "Usable
 * signal"). No data is never zero. A row is in one of three stored states:
 *
 * - counted: the service returned a series. Its window sums may be 0, and
 *   only then is a package's count zero.
 * - absent: the service says it has no such package (a 404, or null for
 *   it inside an npm bulk 200). Whether the package exists on its own
 *   registry is checked separately (bench/exists.ts).
 * - failed: anything else, including a 429 that persisted or a timeout.
 *
 * A package with no row at all is unattempted. Only counted rows enter
 * coverage, the distribution or a ranking.
 */
export type Row = { package: string; found: boolean; early: number | null; late: number | null; days: number; error?: string };
export type StoredState = 'counted' | 'absent' | 'failed';
export type State = StoredState | 'unattempted';

/** How a response becomes a state. Only a 404, or a 200 without the package, is an absence. */
export function responseState(status: number, hasData: boolean): StoredState {
  if (status === 200) return hasData ? 'counted' : 'absent';
  return status === 404 ? 'absent' : 'failed';
}

export function stateOf(r: Row | undefined): State {
  if (!r) return 'unattempted';
  if (r.error) return 'failed';
  return r.found ? 'counted' : 'absent';
}

export const SET_FILE = 'study/threshold/set.jsonl.gz';
export const SESSION_DAYS = [3, 4, 5, 6];
export interface Scenario { id: string; provenance: 'synthetic'; kind: 'closed' | 'open' | 'revisiting'; trainSessionDays: number; children: number; seed: number; train: string[]; heldOut: string; mustDeny: string[] }
export function generateSet(): Scenario[] { throw new Error('not implemented'); }
export function serializeSet(_s: Scenario[]): string { throw new Error('not implemented'); }

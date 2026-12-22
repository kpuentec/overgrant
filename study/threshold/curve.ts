import type { Scenario } from './set.js';
import type { EstimatorSweep } from '../../src/score/sweep.js';
export const CURVE_FILE = 'study/threshold/curve.json';
export interface StudyCurve { provenance: 'synthetic'; scenarios: number; objective: string; overall: { counts: EstimatorSweep; goodTuring: EstimatorSweep }; bySessionDays: { trainSessionDays: number; scenarios: number; counts: EstimatorSweep; goodTuring: EstimatorSweep }[] }
export function studyCurve(_s: Scenario[]): StudyCurve { throw new Error('not implemented'); }

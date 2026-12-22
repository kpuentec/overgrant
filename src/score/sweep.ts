import type { LoadedCase } from './corpus.js';
import type { PrefixRule } from '../policy/derive.js';

export interface SweepPoint { threshold: string; recall?: number | null; overGrantValue: number | null; precisionValue?: number | null; breakageHeldOut: number | null }
export interface EstimatorSweep { estimator: string; points: SweepPoint[]; optimum: { index: number; atMinimum: boolean } }
export interface Sweep { floor: SweepPoint; phase2: SweepPoint; counts: EstimatorSweep; goodTuring: EstimatorSweep }
export interface Calibration { slots: { case: string; slot: string; predicted: number; observed: number }[]; bins: { slots: number }[] }

export function optimum(_points: SweepPoint[]): { index: number; atMinimum: boolean } { throw new Error('not implemented'); }
export function sweep(_cases: LoadedCase[]): Sweep { throw new Error('not implemented'); }
export function calibrate(_cases: LoadedCase[], _rule: PrefixRule): Calibration { throw new Error('not implemented'); }

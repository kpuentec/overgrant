import type { BindingReport, Warning } from '../report/build.js';
import type { StatusBinding } from '../report/status.js';
import type { Derivation } from '../policy/derive.js';

export interface InputFile { name: string; text: string }
export interface FileNote { file: string; empty: boolean; truncated: boolean; unreadableLines: number; skipped: boolean }
export interface BindingView { report: BindingReport; status: StatusBinding; derivation: Derivation | null; derivationError?: string }
export interface ViewModel { files: number; sessions: number; fileNotes: FileNote[]; warnings: Warning[]; notes: string[]; bindings: BindingView[]; error?: string }

export function analyse(_files: InputFile[]): ViewModel {
  throw new Error('not implemented');
}

import type { InputFile } from './model.js';

export interface ViewerElement { innerHTML: string; textContent: string | null; files?: unknown; addEventListener(type: string, f: (e: unknown) => void): void; classList: { add(c: string): void; remove(c: string): void } }
export interface ViewerDocument { getElementById(id: string): ViewerElement | null }
export interface Sample { id: string; title: string; description: string; files: InputFile[] }

export function start(_doc: ViewerDocument, _samples: Sample[]): void {
  throw new Error('not implemented');
}

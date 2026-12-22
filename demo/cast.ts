/**
 * The CLI demo's renderer: scenes of real command output, laid out on a
 * fixed terminal, written as an asciicast v2 file and as an animated SVG
 * that a README can show inline. Pure: no process is run here
 * (demo/build.ts runs the commands). Typing and pauses are synthetic; the
 * output is whatever the commands printed.
 */

export interface Scene {
  /** Shown as a comment line before the command. */
  comment?: string;
  command: string;
  output: string;
  /** Pause after the output, for reading. */
  holdMs?: number;
}

export interface Layout {
  cols: number;
  rows: number;
}

export interface Chunk {
  t: number;
  text: string;
  cls?: 'prompt' | 'comment';
}

export interface Timeline {
  /** Every screen row ever written, in order, each revealed chunk by chunk. */
  lines: Chunk[][];
  /** [time, index of the top row]: when the view scrolls. */
  scroll: [number, number][];
  /** asciicast output events. */
  events: [number, string][];
  duration: number;
}

export const TIMING = { charMs: 22, chunkChars: 3, commentCharMs: 8, enterMs: 350, lineMs: 12, pageHoldMs: 2600, betweenMs: 700, endHoldMs: 4000 };

export function wrap(_line: string, _cols: number): string[] {
  throw new Error('not implemented');
}

export function timeline(_scenes: Scene[], _layout: Layout): Timeline {
  throw new Error('not implemented');
}

export function castFile(_tl: Timeline, _layout: Layout, _title: string): string {
  throw new Error('not implemented');
}

export function svg(_tl: Timeline, _layout: Layout, _title: string): string {
  throw new Error('not implemented');
}

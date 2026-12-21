import type { Readable, Writable } from 'node:stream';

/** Receives a private copy of each chunk after it has been handed to the destination. */
export type ChunkObserver = (chunk: Buffer) => unknown;

/**
 * Forward every byte from source to dest unchanged, honouring backpressure,
 * and give the observer a copy of each chunk. Resolves when source has ended
 * and dest has accepted everything.
 */
export function tap(_source: Readable, _dest: Writable, _observe?: ChunkObserver): Promise<void> {
  throw new Error('not implemented');
}

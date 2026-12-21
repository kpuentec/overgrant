import type { Readable, Writable } from 'node:stream';

/** Receives a private copy of each chunk after it has been handed to the destination. */
export type ChunkObserver = (chunk: Buffer) => unknown;

export interface TapOptions {
  /** End the destination when the source ends (EOF propagation). Default false. */
  end?: boolean;
}

/**
 * Forward every byte from source to dest unchanged, honouring backpressure,
 * and give the observer a copy of each chunk.
 *
 * This is the whole data path. The order inside the data handler is the
 * design: the chunk is written to the destination first, exactly as the
 * source produced it, and only then is a copy offered to the observer. The
 * observer cannot reorder, delay, block or alter what is forwarded:
 *
 *  - it receives a copy, so mutating its argument changes nothing downstream;
 *  - a synchronous throw is caught and discarded;
 *  - a returned promise is never awaited, and its rejection is swallowed.
 *
 * Nothing the observer produces is ever written to the destination. There is
 * no parse-and-reserialise step anywhere on this path.
 *
 * Resolves when the source has ended and the destination has accepted every
 * byte (or has failed, after which the source is drained and discarded so
 * the writer upstream is never left blocked).
 */
export function tap(source: Readable, dest: Writable, observe?: ChunkObserver, opts: TapOptions = {}): Promise<void> {
  return new Promise<void>((resolve) => {
    let destBroken = false;
    let waitingForDrain = false;
    let lastWrite: Promise<void> = Promise.resolve();
    let finished = false;

    const finish = (): void => {
      if (finished) return;
      finished = true;
      source.off('data', onData);
      if (destBroken) return resolve();
      lastWrite.then(() => {
        if (!opts.end) return resolve();
        dest.end(() => resolve());
      });
    };

    const resumeSource = (): void => {
      waitingForDrain = false;
      source.resume();
    };

    function onData(chunk: Buffer): void {
      // 1. Forward. The destination receives the source's own buffer.
      if (!destBroken) {
        let ok: boolean;
        lastWrite = new Promise<void>((done) => {
          ok = dest.write(chunk, () => done());
        });
        if (!ok! && !waitingForDrain) {
          waitingForDrain = true;
          source.pause();
          dest.once('drain', resumeSource);
        }
      }

      // 2. Observe a copy. Nothing here can reach the destination.
      if (observe) {
        const copy = Buffer.from(chunk);
        try {
          const r = observe(copy) as { then?: unknown } | undefined;
          if (r && typeof r.then === 'function') {
            (r as Promise<unknown>).then(undefined, () => undefined);
          }
        } catch {
          // A recorder failure must never break the stream.
        }
      }
    }

    dest.on('error', () => {
      // EPIPE and friends: the reader has gone. Stop writing, keep draining
      // the source so the process upstream is not wedged on a full pipe.
      destBroken = true;
      lastWrite = Promise.resolve();
      if (waitingForDrain) {
        dest.off('drain', resumeSource);
        resumeSource();
      }
    });

    source.on('data', onData);
    source.once('end', finish);
    source.once('close', finish);
    source.once('error', finish);
  });
}

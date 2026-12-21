/**
 * Newline framing over the recorder's copy of the stream. This never touches
 * the forwarded bytes; it only decides what the recorder tries to parse.
 *
 * Memory is bounded by maxFrame: once a frame grows past it, buffered bytes
 * are dropped and the frame is only counted until its newline arrives.
 */
export interface Frame {
  /** The frame's bytes without the trailing newline, or null if oversized. */
  bytes: Buffer | null;
  /** Total size in bytes, excluding the newline. */
  size: number;
  /** True when the frame was cut by end of stream rather than a newline. */
  unterminated: boolean;
}

export class LineFramer {
  private parts: Buffer[] = [];
  private size = 0;
  private oversized = false;

  constructor(private readonly maxFrame: number) {}

  push(chunk: Buffer, emit: (f: Frame) => void): void {
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, start);
      if (nl === -1) {
        this.append(chunk.subarray(start));
        return;
      }
      this.append(chunk.subarray(start, nl));
      this.flush(emit, false);
      start = nl + 1;
    }
  }

  /** Emit whatever is buffered as a final, unterminated frame. */
  end(emit: (f: Frame) => void): void {
    if (this.size > 0 || this.parts.length > 0) this.flush(emit, true);
  }

  private append(b: Buffer): void {
    if (b.length === 0) return;
    this.size += b.length;
    if (this.oversized) return;
    if (this.size > this.maxFrame) {
      this.oversized = true;
      this.parts = [];
      return;
    }
    this.parts.push(b);
  }

  private flush(emit: (f: Frame) => void, unterminated: boolean): void {
    const frame: Frame = {
      bytes: this.oversized ? null : Buffer.concat(this.parts, this.size),
      size: this.size,
      unterminated,
    };
    this.parts = [];
    this.size = 0;
    this.oversized = false;
    emit(frame);
  }
}

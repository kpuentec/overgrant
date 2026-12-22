/**
 * M5: what of a server's stderr is stored (bench/METHODOLOGY.md section 8,
 * "Stored stderr"). The last STDERR_CAP characters, redacted by the
 * recorder's own rules before they are written anywhere.
 */

/** 16 KiB: enough for a full Python traceback. */
export const STDERR_CAP = 16_384;

export function storedStderr(_raw: string): { text: string; redactions: number } {
  throw new Error('not implemented');
}

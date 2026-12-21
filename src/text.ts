/**
 * Terminal-injection guard. Everything a server controls (tool names,
 * descriptions, serverInfo, error text) and every label derived from a
 * client's self-report passes through here before it is printed.
 *
 * Removed: ANSI/ECMA-48 escape sequences (CSI, OSC, DCS, SOS, PM, APC and
 * two-byte ESC sequences, in both 7-bit and 8-bit C1 forms), then every
 * remaining C0 and C1 control character and DEL. Bidirectional overrides
 * and isolates are removed too: they do not drive the terminal, but they
 * reorder what is displayed, which is the same attack on the reader.
 */

// String-terminated sequences: OSC, DCS, SOS, PM, APC. Terminated by BEL, ESC \ or 8-bit ST.
const STRING_SEQ = /(?:\u001b[\]PX^_]|[\u0090\u0098\u009d\u009e\u009f])[\s\S]*?(?:\u0007|\u001b\\|\u009c|$)/g;
// CSI: ESC [ or 8-bit CSI, parameters, intermediates, final byte.
const CSI_SEQ = /(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]?/g;
// Other ESC sequences: ESC, intermediates, final byte.
const ESC_SEQ = /\u001b[\u0020-\u002f]*[\u0030-\u007e]?/g;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Strip escape sequences and control characters; newlines and tabs become spaces. */
export function sanitize(s: string): string {
  return s
    .replace(STRING_SEQ, '')
    .replace(CSI_SEQ, '')
    .replace(ESC_SEQ, '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(CONTROLS, '')
    .replace(BIDI, '');
}

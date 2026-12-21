/**
 * Strict frame parsing for the recorder: UTF-8 must be valid, the JSON must
 * be valid, and no object may repeat a key. A frame with a duplicate key is
 * one that two parsers can read differently (JSON.parse keeps the last
 * value; other parsers keep the first or reject), so the recorder refuses
 * to interpret it rather than guess which reading the server used.
 */
const decoder = new TextDecoder('utf-8', { fatal: true });

export type ParseResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'invalid-utf8' | 'invalid-json' | 'duplicate-keys' | 'empty' };

export function parseFrame(bytes: Buffer): ParseResult {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return { ok: false, reason: 'invalid-utf8' };
  }
  if (text.trim() === '') return { ok: false, reason: 'empty' };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
  if (hasDuplicateKeys(text)) return { ok: false, reason: 'duplicate-keys' };
  return { ok: true, value };
}

/**
 * Scan already-valid JSON text for an object with a repeated key. Keys are
 * compared after unescaping, so "a" and "\u0061" collide, as they do for
 * any conforming parser.
 */
export function hasDuplicateKeys(s: string): boolean {
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) {
      let j = i + 1;
      let escaped = false;
      while (j < s.length) {
        const d = s.charCodeAt(j);
        if (d === 0x5c) {
          escaped = true;
          j += 2;
          continue;
        }
        if (d === 0x22) break;
        j++;
      }
      if (expectKey) {
        const key = escaped ? (JSON.parse(s.slice(i, j + 1)) as string) : s.slice(i + 1, j);
        const set = stack[stack.length - 1];
        if (set) {
          if (set.has(key)) return true;
          set.add(key);
        }
        expectKey = false;
      }
      i = j;
      continue;
    }
    switch (c) {
      case 0x7b: // {
        stack.push(new Set());
        expectKey = true;
        break;
      case 0x5b: // [
        stack.push(null);
        expectKey = false;
        break;
      case 0x7d: // }
      case 0x5d: // ]
        stack.pop();
        expectKey = false;
        break;
      case 0x2c: // ,
        expectKey = stack[stack.length - 1] instanceof Set;
        break;
    }
  }
  return false;
}

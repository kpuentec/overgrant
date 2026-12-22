/**
 * Slot naming (docs/CORPUS.md section 3). The position naming is the recorder's
 * (src/record/capture.ts): `.k` for an object key (no leading dot at the top
 * level), `[]` for every array element, `$` for a scalar root, and an empty
 * object or array as a leaf at its own name. A slot's full name is
 * `<tool>.<position>`; a whole-tool slot is `<tool>`.
 */

/** The position of keys a tool's schema does not declare: the slot `<tool>.*` (docs/CORPUS.md rule 10). */
export const UNDECLARED = '*';
/** The key rule 10 adds. Chosen so that no real schema declares it. */
export const UNDECLARED_KEY = 'overgrant_undeclared';

export interface Leaf {
  position: string;
  value: unknown;
}

export function leaves(args: unknown): Leaf[] {
  const out: Leaf[] = [];
  const walk = (v: unknown, pos: string): void => {
    const name = pos === '' ? '$' : pos;
    if (Array.isArray(v)) {
      if (v.length === 0) return void out.push({ position: name, value: v });
      for (const el of v) walk(el, `${name}[]`);
      return;
    }
    if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v);
      if (entries.length === 0) return void out.push({ position: name, value: v });
      for (const [k, child] of entries) walk(child, pos === '' ? k : `${pos}.${k}`);
      return;
    }
    out.push({ position: name, value: v });
  };
  walk(args, '');
  return out;
}

export function slotName(tool: string, position: string): string {
  return `${tool}.${position}`;
}

/** The top-level key a position belongs to, or null for `$`. */
export function topKey(position: string): string | null {
  if (position === '$') return null;
  return /^[^.[]+/.exec(position)?.[0] ?? null;
}

/**
 * Does `probe` differ from `base` only at `position` (or, for a key the base
 * lacks, only by adding that key)? Used by the case checker to confirm a
 * probe is charged to the one slot it changes.
 */
export function differsOnlyAt(base: Record<string, unknown>, probe: Record<string, unknown>, position: string): boolean {
  if (position === UNDECLARED) {
    // The probe is the base call plus exactly one key the base does not have.
    const extra = Object.keys(probe).filter((k) => !(k in base));
    return extra.length === 1 && Object.keys(base).every((k) => JSON.stringify(base[k]) === JSON.stringify(probe[k]));
  }
  const key = topKey(position);
  const keys = new Set([...Object.keys(base), ...Object.keys(probe)]);
  for (const k of keys) {
    if (k === key) continue;
    if (JSON.stringify(base[k]) !== JSON.stringify(probe[k])) return false;
  }
  if (key === null || !(key in base) || !(key in probe)) return true;
  // Same top-level key: every leaf outside the position must match.
  const outside = (args: Record<string, unknown>) =>
    leaves({ [key]: args[key] })
      .filter((l) => l.position !== position)
      .map((l) => JSON.stringify([l.position, l.value]));
  return JSON.stringify(outside(base)) === JSON.stringify(outside(probe));
}

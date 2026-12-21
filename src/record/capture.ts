import { createHmac } from 'node:crypto';
import { redactionReason, type RedactionReason } from './redact.js';

/**
 * Structured capture (the default, and in this version the only, level).
 *
 * Each scalar leaf of a call's arguments is one slot. For every slot the key
 * path, the JSON type and a shape class are always kept. The value itself is
 * kept only for paths, numbers, booleans and short enumerable strings; for
 * URLs only scheme and host are kept; everything else, and anything
 * redaction matches, is stored as a keyed hash plus length.
 */

export type Shape =
  | 'boolean'
  | 'integer'
  | 'number'
  | 'null'
  | 'empty'
  | 'path'
  | 'url'
  | 'uuid'
  | 'hex'
  | 'iso-date'
  | 'numeric-string'
  | 'email'
  | 'enum-like'
  | 'free-text'
  | 'long-string'
  | 'opaque'
  | 'empty-object'
  | 'empty-array';

export type JsonType = 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array';

export interface SlotRecord {
  /** Key path, e.g. "path", "options.recursive", "paths[]". "$" for a non-object root. */
  slot: string;
  type: JsonType;
  shape: Shape;
  /** Present only when the value is kept. */
  value?: string | number | boolean | null;
  /** For URLs: scheme and host only. */
  url?: { scheme: string; host: string };
  /** Keyed hash, when the value is not kept. */
  h?: string;
  /** Length in characters, when the value is not kept. */
  len?: number;
  redacted?: RedactionReason;
}

export interface CapturedArguments {
  slots: SlotRecord[];
  /** Top-level argument keys, in the order passed. */
  keys: string[];
  truncated?: true;
}

/** At most this many slots per call are recorded. */
export const MAX_SLOTS = 256;
/** Strings up to this length that match the enumerable pattern are kept. */
export const SHORT_STRING_MAX = 32;

const ENUMERABLE = /^[A-Za-z0-9][A-Za-z0-9_.:@+-]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{16,}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;
const ABS_PATH = /^(?:\/|~\/|~$|[A-Za-z]:[\\/]|\\\\)/;
const REL_PATH = /^\.{1,2}(?:[\\/]|$)/;

export function classifyString(s: string): Shape {
  if (s === '') return 'empty';
  if (URL_LIKE.test(s)) {
    try {
      new URL(s);
      return 'url';
    } catch {
      // fall through
    }
  }
  if (UUID.test(s)) return 'uuid';
  if (ISO_DATE.test(s)) return 'iso-date';
  if (NUMERIC.test(s)) return 'numeric-string';
  if (HEX.test(s)) return 'hex';
  if (EMAIL.test(s)) return 'email';
  if (ABS_PATH.test(s) || REL_PATH.test(s)) return /[\r\n]/.test(s) ? 'free-text' : 'path';
  if (!/\s/.test(s) && s.includes('/') && s.length <= 4096) return 'path';
  if (s.length <= SHORT_STRING_MAX && ENUMERABLE.test(s)) return 'enum-like';
  if (/\s/.test(s)) return 'free-text';
  if (s.length > SHORT_STRING_MAX) return 'long-string';
  return 'opaque';
}

const KEPT: ReadonlySet<Shape> = new Set<Shape>(['path', 'iso-date', 'numeric-string', 'enum-like', 'empty']);

export class Capturer {
  constructor(private readonly key: Buffer) {}

  hash(type: JsonType, value: string): string {
    return createHmac('sha256', this.key).update(`${type}:${value}`).digest('hex').slice(0, 32);
  }

  capture(args: unknown): CapturedArguments {
    const out: CapturedArguments = { slots: [], keys: [] };
    if (args !== null && typeof args === 'object' && !Array.isArray(args)) {
      out.keys = Object.keys(args);
    }
    this.walk(args, [], '', out);
    return out;
  }

  private walk(v: unknown, keyPath: string[], slot: string, out: CapturedArguments): void {
    if (out.slots.length >= MAX_SLOTS) {
      out.truncated = true;
      return;
    }
    const name = slot === '' ? '$' : slot;
    if (Array.isArray(v)) {
      if (v.length === 0) return void out.slots.push({ slot: name, type: 'array', shape: 'empty-array' });
      for (const el of v) this.walk(el, keyPath, `${slot === '' ? '$' : slot}[]`, out);
      return;
    }
    if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v);
      if (entries.length === 0) return void out.slots.push({ slot: name, type: 'object', shape: 'empty-object' });
      for (const [k, child] of entries) this.walk(child, [...keyPath, k], slot === '' ? k : `${slot}.${k}`, out);
      return;
    }
    out.slots.push(this.leaf(v, keyPath, name));
  }

  private leaf(v: unknown, keyPath: string[], slot: string): SlotRecord {
    if (v === null) return this.guard({ slot, type: 'null', shape: 'null', value: null }, keyPath, 'null');
    if (typeof v === 'boolean') return this.guard({ slot, type: 'boolean', shape: 'boolean', value: v }, keyPath, String(v));
    if (typeof v === 'number') {
      const shape: Shape = Number.isInteger(v) ? 'integer' : 'number';
      return this.guard({ slot, type: 'number', shape, value: v }, keyPath, String(v));
    }
    const s = String(v);
    const shape = classifyString(s);
    const reason = redactionReason(s, keyPath);
    if (reason) return { slot, type: 'string', shape, h: this.hash('string', s), len: s.length, redacted: reason };
    if (shape === 'url') {
      const u = new URL(s);
      return { slot, type: 'string', shape, url: { scheme: u.protocol.replace(/:$/, ''), host: u.host }, h: this.hash('string', s), len: s.length };
    }
    // Long digit strings (card numbers, phone numbers, account ids) are
    // enumerable in form only; keep them as hash and length.
    const longDigits = shape === 'numeric-string' && s.length > 12;
    if (KEPT.has(shape) && !longDigits) return { slot, type: 'string', shape, value: s };
    return { slot, type: 'string', shape, h: this.hash('string', s), len: s.length };
  }

  /** Non-string scalars are kept unless a sensitive key sits above them. */
  private guard(rec: SlotRecord, keyPath: string[], repr: string): SlotRecord {
    const reason = redactionReason('', keyPath);
    if (!reason) return rec;
    return { slot: rec.slot, type: rec.type, shape: rec.shape, h: this.hash(rec.type, repr), len: repr.length, redacted: reason };
  }
}

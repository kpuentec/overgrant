/**
 * Is a called tool name a near miss for a granted one?
 *
 * A small edit distance to a granted name (read_fiel, readFile) suggests a
 * model that hallucinated or misremembered the name. A name unrelated to
 * every granted name (exfiltrate_env, run_shell) suggests probing for a tool
 * the server does not offer. Both are judgements from names alone.
 */

/** Case, '_', '-', '.' and whitespace are ignored: readFile and read-file are read_file. */
export function normalizeToolName(name: string): string {
  return name.toLowerCase().replace(/[-_.\s]/g, '');
}

/** Optimal string alignment distance: insert, delete, substitute, swap adjacent. */
export function editDistance(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const d: number[][] = Array.from({ length: x.length + 1 }, (_, i) => Array.from({ length: y.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[x.length]![y.length]!;
}

/** Edits allowed for a near miss: one per four characters of the shorter name, at least 1, at most 3. */
export function nearMissBudget(a: string, b: string): number {
  return Math.min(3, Math.max(1, Math.floor(Math.min(a.length, b.length) / 4)));
}

export interface NearMiss {
  tool: string;
  /** Edit distance between the normalised names; 0 means they differ only in case or separators. */
  distance: number;
  /** 'prefixed': the called name is a granted name with something in front (fs_read_file). */
  via: 'edit-distance' | 'prefixed';
}

/** The closest granted name within the near-miss budget, or null. */
export function nearestGranted(called: string, granted: Iterable<string>): NearMiss | null {
  const c = normalizeToolName(called);
  let best: NearMiss | null = null;
  for (const g of granted) {
    const n = normalizeToolName(g);
    const distance = editDistance(c, n);
    if (distance <= nearMissBudget(c, n)) {
      if (!best || distance < best.distance || (distance === best.distance && g < best.tool)) best = { tool: g, distance, via: 'edit-distance' };
    } else if (n.length >= 4 && c.endsWith(n) && (!best || (best.via === 'prefixed' && n.length > normalizeToolName(best.tool).length))) {
      // An edit-distance match always wins; among prefixed matches, the longest granted name.
      best = { tool: g, distance, via: 'prefixed' };
    }
  }
  return best;
}

import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { checkCase, listCases, loadCase, scoringCase } from '../score/corpus.js';
import { aggregate, scoreCase, type CaseScore } from '../score/score.js';
import { UsageError } from './record.js';

/**
 * overgrant score: score policies against the corpus (DESIGN.md A3).
 *
 * With no generator yet (M4), the policies scored are the hand-written ones
 * each case carries: every expected alternative, as `expected:<name>`, and
 * every policy under validation/. The output is numbers only.
 */

export interface ScoreArgs {
  corpus: string;
  case?: string;
  policy?: string;
  json: boolean;
}

/** The corpus shipped in this checkout: <repo>/corpus, from dist/src/commands. */
export const DEFAULT_CORPUS = fileURLToPath(new URL('../../../corpus', import.meta.url));

export function parseScoreArgs(argv: string[]): ScoreArgs {
  const out: ScoreArgs = { corpus: DEFAULT_CORPUS, json: false };
  for (let i = 0; i < argv.length; i++) {
    const f = argv[i];
    const val = () => {
      const v = argv[++i];
      if (!v) throw new UsageError(`score: ${f} needs a value`);
      return v;
    };
    if (f === '--json') out.json = true;
    else if (f === '--case') out.case = val();
    else if (f === '--policy') out.policy = val();
    else if (f === '--corpus') out.corpus = val();
    else throw new UsageError(`score: unknown option ${f}`);
  }
  return out;
}

export interface ScoreRun {
  corpus: string;
  cases: { name: string; fixture?: string; provenance: string; unique: boolean; alternatives: string[] }[];
  /** Over non-fixture cases. */
  composition: { cases: number; nonUnique: number; nonUniqueFraction: number | null; provenance: Record<string, number> };
  scores: CaseScore[];
  /** Equal-weight over non-fixture cases. `expected` uses each case's first alternative. */
  aggregate: ReturnType<typeof aggregate>;
  excludedNeverOfferedFailed: number;
}

export function runScoring(a: ScoreArgs): ScoreRun {
  const names = listCases(a.corpus).filter((n) => a.case === undefined || n === a.case);
  if (a.case !== undefined && names.length === 0) throw new UsageError(`score: no case "${a.case}" in ${a.corpus}`);
  const scores: CaseScore[] = [];
  const cases: ScoreRun['cases'] = [];
  const forAggregate: CaseScore[] = [];
  let excluded = 0;
  for (const name of names) {
    const c = loadCase(join(a.corpus, 'cases', name));
    const problems = checkCase(c);
    if (problems.length) throw new Error(`case ${name} is broken:\n  ${problems.join('\n  ')}`);
    const sc = scoringCase(c);
    cases.push({ name, ...(sc.fixture ? { fixture: sc.fixture } : {}), provenance: c.meta.provenance, unique: sc.unique, alternatives: sc.alternatives });
    excluded += sc.fixture ? 0 : sc.excludedNeverOfferedFailed;
    const policies = [...[...c.expected].map(([n, d]) => [`expected:${n}`, d] as const), ...[...c.validation]];
    policies.forEach(([pname, d], i) => {
      if (a.policy !== undefined && pname !== a.policy && !(a.policy === 'expected' && pname.startsWith('expected:'))) return;
      const s = scoreCase(sc, pname, d);
      scores.push(s);
      if (pname.startsWith('expected:')) {
        if (i === 0) forAggregate.push({ ...s, policy: 'expected' });
      } else forAggregate.push(s);
    });
  }
  const corpusCases = cases.filter((c) => !c.fixture);
  const provenance: Record<string, number> = {};
  for (const c of corpusCases) provenance[c.provenance] = (provenance[c.provenance] ?? 0) + 1;
  const nonUnique = corpusCases.filter((c) => !c.unique).length;
  const composition = { cases: corpusCases.length, nonUnique, nonUniqueFraction: corpusCases.length ? nonUnique / corpusCases.length : null, provenance };
  return { corpus: a.corpus, cases, composition, scores, aggregate: aggregate(forAggregate), excludedNeverOfferedFailed: excluded };
}

const num = (x: number | null) => (x === null ? 'n/a' : x.toFixed(2));
const brk = (b: { denied: number; total: number; rate: number | null } | null) => (b === null ? 'n/a' : `${num(b.rate)} (${b.denied}/${b.total})`);

function table(rows: string[][]): string[] {
  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => [...r[i]!].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c + ' '.repeat(w[i]! - [...c].length))).join('  ').trimEnd());
}

export function renderScore(r: ScoreRun): string {
  const out: string[] = [];
  out.push(`overgrant score  ${r.cases.length} case${r.cases.length === 1 ? '' : 's'} in ${r.corpus}`, '');
  out.push(
    ...table([
      ['case', 'policy', 'scored-under', 'recall', 'over-grant', 'precision', 'breakage-in', 'breakage-held-out', 'worst-slot'],
      ...r.scores.map((s) => [
        s.fixture ? `${s.case} [${s.fixture}]` : s.case,
        s.policy,
        s.alternative ?? '-',
        num(s.recall),
        num(s.overGrant),
        num(s.precision),
        brk(s.breakageInSample),
        brk(s.breakageHeldOut),
        s.worstSlot ?? '-',
      ]),
    ]),
  );
  out.push('', 'aggregate (cases weighted equally; scorer-validation fixtures excluded)');
  out.push(
    ...table([
      ['policy', 'cases', 'recall', 'over-grant', 'precision', 'breakage-in', 'breakage-held-out', 'held-out-cases'],
      ...r.aggregate.map((g) => [g.policy, String(g.cases), num(g.recall), num(g.overGrant), num(g.precision), num(g.breakageInSample), num(g.breakageHeldOut), String(g.heldOutCases)]),
    ]),
  );
  const k = r.composition;
  out.push('', `corpus cases: ${k.cases}; ${Object.entries(k.provenance).sort().map(([p, n]) => `${p} ${n}`).join(', ')}`);
  out.push(`cases with more than one acceptable answer: ${k.nonUnique} of ${k.cases} (${num(k.nonUniqueFraction)})`);
  out.push(`never-offered tools excluded (calls only failed): ${r.excludedNeverOfferedFailed}`);
  return out.join('\n') + '\n';
}

export function runScore(a: ScoreArgs): number {
  const r = runScoring(a);
  process.stdout.write(a.json ? JSON.stringify(r, null, 2) + '\n' : renderScore(r));
  return 0;
}

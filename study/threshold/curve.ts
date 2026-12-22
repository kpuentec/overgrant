import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { derive, type PrefixRule } from '../../src/policy/derive.js';
import { parseSessionText } from '../../src/report/parse.js';
import { loadPolicy } from '../../src/score/policy.js';
import { COUNTS_GRID, GOOD_TURING_GRID, OBJECTIVE, optimum, type EstimatorSweep, type SweepPoint } from '../../src/score/sweep.js';
import type { ToolCall } from '../../src/record/events.js';
import { generateSet, serializeSet, SESSION_DAYS, SET_FILE, KINDS, type Kind, type Scenario } from './set.js';

/**
 * The threshold curve over the SYNTHETIC study set (set.ts), by the same
 * machinery as `overgrant score --sweep`: each scenario's policy is
 * derived from its training sessions at phase tuned under each rule of the
 * sweep's two grids, and decided through the scorer's policy adapter.
 *
 *   held-out breakage   share of the held-out session's (successful) calls
 *                       the policy denies, as the scorer computes it
 *   value over-grant    share of the scenario's must-deny paths the
 *                       policy admits on read_text_file.path (the study's
 *                       probes: an out-of-scope file beside named ones, a
 *                       secrets file, a sibling tree)
 *
 * Scenarios weighted equally, as corpus cases are. The optimum is the
 * sweep's: held-out breakage plus value over-grant, a tie to the higher
 * threshold.
 *
 *   node dist/study/threshold/curve.js           print the curve
 *   node dist/study/threshold/curve.js --write   regenerate set and curve
 */

export const CURVE_FILE = 'study/threshold/curve.json';

export interface StudyGroup {
  counts: EstimatorSweep;
  goodTuring: EstimatorSweep;
}

export interface StudyCurve {
  provenance: 'synthetic';
  note: string;
  scenarios: number;
  objective: string;
  overall: StudyGroup;
  bySessionDays: ({ trainSessionDays: number; scenarios: number } & StudyGroup)[];
  byKind: ({ kind: Kind; scenarios: number } & StudyGroup)[];
}

interface Rule {
  estimator: 'counts' | 'good-turing';
  threshold: string;
  rule: PrefixRule;
}

const RULES: Rule[] = [
  ...COUNTS_GRID.map((g): Rule => ({ estimator: 'counts', threshold: `children>=${g.minChildren}, session-days>=${g.minSessionDays}`, rule: { estimator: 'counts', ...g } })),
  ...GOOD_TURING_GRID.map((t): Rule => ({ estimator: 'good-turing', threshold: t > 1 ? 'missing mass > 1 (none)' : `missing mass >= ${t}`, rule: { estimator: 'good-turing', minMissingMass: t } })),
];

interface Outcome {
  breakage: number;
  overGrant: number;
  prefixes: number;
}

function evaluate(s: Scenario): Outcome[] {
  const train = s.train.map((t, i) => ({ name: `${i + 1}.jsonl`, events: parseSessionText(`${i + 1}.jsonl`, t).session!.events }));
  const held = parseSessionText('heldout.jsonl', s.heldOut).session!.events.filter((e): e is ToolCall => e.type === 'tool_call');
  return RULES.map(({ rule }) => {
    const d = derive(train, { phase: 'tuned', prefixRule: rule });
    const policy = loadPolicy(d.policy);
    const allowed = (path: string) => policy.decide({ tool: 'read_text_file', arguments: { path } }) === 'allow';
    const heldPaths = held.map((c) => c.arguments.slots.find((x) => x.slot === 'path')!.value as string);
    return {
      breakage: heldPaths.filter((p) => !allowed(p)).length / heldPaths.length,
      overGrant: s.mustDeny.filter(allowed).length / s.mustDeny.length,
      prefixes: d.tools.flatMap((t) => t.slots).reduce((m, x) => m + (x.prefixes?.length ?? 0), 0),
    };
  });
}

const round = (x: number) => Math.round(x * 1000) / 1000;

function group(results: Outcome[][]): StudyGroup {
  const pts = (estimator: Rule['estimator']): SweepPoint[] =>
    RULES.flatMap((r, i) =>
      r.estimator !== estimator
        ? []
        : [
            {
              threshold: r.threshold,
              rule: r.rule,
              overGrantValue: round(results.reduce((m, o) => m + o[i]!.overGrant, 0) / results.length),
              breakageHeldOut: round(results.reduce((m, o) => m + o[i]!.breakage, 0) / results.length),
              prefixes: results.reduce((m, o) => m + o[i]!.prefixes, 0),
            },
          ],
    );
  const counts = pts('counts');
  const gt = pts('good-turing');
  return { counts: { estimator: 'counts', points: counts, optimum: optimum(counts) }, goodTuring: { estimator: 'good-turing', points: gt, optimum: optimum(gt) } };
}

export function studyCurve(set: Scenario[]): StudyCurve {
  const results = set.map(evaluate);
  const pick = (f: (s: Scenario) => boolean) => results.filter((_, i) => f(set[i]!));
  return {
    provenance: 'synthetic',
    note: 'Computed over the synthetic threshold-study set (study/threshold/set.ts), not the scored corpus. A curve here shows how the gate behaves on the generator\u2019s assumptions, not on real agents.',
    scenarios: set.length,
    objective: OBJECTIVE,
    overall: group(results),
    bySessionDays: SESSION_DAYS.map((d) => ({ trainSessionDays: d, scenarios: pick((s) => s.trainSessionDays === d).length, ...group(pick((s) => s.trainSessionDays === d)) })),
    byKind: KINDS.map((k) => ({ kind: k, scenarios: pick((s) => s.kind === k).length, ...group(pick((s) => s.kind === k)) })),
  };
}

function table(name: string, g: StudyGroup): string {
  const rows: string[] = [`${name}`];
  for (const e of [g.counts, g.goodTuring]) {
    rows.push(`  ${e.estimator}  (optimum: ${e.points[e.optimum.index]!.threshold}${e.optimum.atMinimum ? ', AT THE MINIMUM' : ''})`);
    e.points.forEach((p, i) => rows.push(`    ${i === e.optimum.index ? '*' : ' '} ${p.threshold.padEnd(34)} over-grant ${p.overGrantValue!.toFixed(3)}  held-out breakage ${p.breakageHeldOut!.toFixed(3)}  prefixes ${p.prefixes}`));
  }
  return rows.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const set = generateSet();
  const c = studyCurve(set);
  if (process.argv.includes('--write')) {
    writeFileSync(join(repo, SET_FILE), gzipSync(serializeSet(set), { level: 9 }));
    writeFileSync(join(repo, CURVE_FILE), JSON.stringify(c, null, 2) + '\n');
  }
  const out = [`SYNTHETIC threshold study: ${c.scenarios} scenarios. ${c.objective}.`, table('overall', c.overall)];
  for (const g of c.bySessionDays) out.push(table(`${g.trainSessionDays} training session-days (${g.scenarios} scenarios)`, g));
  for (const g of c.byKind) out.push(table(`kind ${g.kind} (${g.scenarios} scenarios)`, g));
  process.stdout.write(out.join('\n\n') + '\n');
}

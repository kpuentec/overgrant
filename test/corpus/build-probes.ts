/**
 * Regenerate every case's probes.json: `npm run corpus:probes`. Probes are
 * generated, never hand-edited; a test asserts that the checked-in files
 * are what this produces.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCases, loadCase, probesFile } from '../../src/score/corpus.js';
import { caseProbes } from '../../src/score/catalogue.js';

const CORPUS = fileURLToPath(new URL('../../../corpus', import.meta.url));
for (const name of listCases(CORPUS)) {
  const c = loadCase(join(CORPUS, 'cases', name));
  const probes = caseProbes(c);
  writeFileSync(join(c.dir, 'probes.json'), probesFile(c, probes));
  process.stdout.write(`${name}: ${probes.length} probes\n`);
}

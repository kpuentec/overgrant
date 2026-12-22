#!/usr/bin/env node
import { parseStatusArgs, runStatus } from './commands/status.js';
import { VERSION } from './version.js';
import { createRecorder, parseRecordArgs, runRecord, UsageError } from './commands/record.js';
import { parseReportArgs, runReport } from './commands/report.js';
import { parseWedgeArgs, runWedge } from './commands/wedge.js';
import { parseScoreArgs, runScore } from './commands/score.js';
import { parsePolicyArgs, runPolicy } from './commands/policy.js';
import { parseEnforceArgs, runEnforce } from './commands/enforce.js';

const USAGE = `overgrant ${VERSION}

usage:
  overgrant record [--profile <label>] [--server-id <label>] -- <command> [args...]
  overgrant enforce [--policy <path> | --binding <id>] [--dry-run] [--approve-destructive]
                    [--resolve-pending-to-literal] [--profile <label>] [--server-id <label>] -- <command> [args...]
  overgrant report [--binding <id>] [--json]
  overgrant policy [--binding <id>] [--phase literal|prefix|tuned] [--json]
  overgrant score  [--case <name>] [--policy <name>] [--corpus <dir>] [--sweep] [--json]
  overgrant status [--json]
  overgrant wedge  [--client <name>] [--server <name>] [--config <path>] [--profile <label>] [--local]
  overgrant --version
`;

async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'record':
    {
      const args = parseRecordArgs(rest);
      await runRecord(args, createRecorder(args));
    }
      return;
    case 'enforce':
      process.exitCode = await runEnforce(parseEnforceArgs(rest));
      return;
    case 'report':
      process.exitCode = runReport(parseReportArgs(rest));
      return;
    case 'score':
      process.exitCode = runScore(parseScoreArgs(rest));
      return;
    case 'policy':
      process.exitCode = runPolicy(parsePolicyArgs(rest));
      return;
    case 'status':
      process.exitCode = runStatus(parseStatusArgs(rest));
      return;
    case 'wedge':
      process.exitCode = runWedge(parseWedgeArgs(rest));
      return;
    case '--version':
    case '-v':
      process.stdout.write(`${VERSION}\n`);
      return;
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(USAGE);
      return;
    default:
      throw new UsageError(`unknown command: ${cmd}`);
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  if (err instanceof UsageError) {
    process.stderr.write(`overgrant: ${err.message}\n\n${USAGE}`);
    process.exit(2);
  }
  process.stderr.write(`overgrant: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(70);
});

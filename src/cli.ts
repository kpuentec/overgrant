#!/usr/bin/env node
import { VERSION } from './version.js';

const USAGE = `overgrant ${VERSION}

usage:
  overgrant record [--profile <label>] [--server-id <label>] -- <command> [args...]
`;

process.stdout.write(USAGE);
process.exitCode = 2;

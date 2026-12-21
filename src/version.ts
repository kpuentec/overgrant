import { readFileSync } from 'node:fs';

// Read once from the package manifest so the wedge line and session_start
// always report the version that is actually running.
const manifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

export const VERSION: string = manifest.version;

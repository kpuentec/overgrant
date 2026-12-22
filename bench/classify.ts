/**
 * The definitions of bench/METHODOLOGY.md section 3, as code: one place,
 * so the crawl, the download query and the frame cannot disagree.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const DATA = fileURLToPath(new URL('../../bench/data/', import.meta.url));

export interface Flag { name: string | null; type: string | null; isRequired: boolean; isSecret: boolean }
export interface Package { registryType: string | null; identifier: string | null; version: string | null; transport: string | null; environmentVariables: Flag[]; packageArguments: Flag[]; runtimeArguments: Flag[] }
export interface Server { name: string; publisher: string; version: string | null; description: string | null; status: string | null; publishedAt: string | null; updatedAt: string | null; isLatest: boolean | null; remotes: (string | null)[]; packages: Package[] }

export const CREDENTIAL_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|BEARER|COOKIE|SESSION)/i;

export const locallyLaunchable = (s: Server) => s.packages.some((p) => p.transport === 'stdio');
/** The first stdio npm package, in registry order. */
export const npmPackage = (s: Server): Package | null => s.packages.find((p) => p.transport === 'stdio' && p.registryType === 'npm' && p.identifier) ?? null;
/** The package that would be launched: the npm one if any, else the first stdio package. */
export const launchPackage = (s: Server): Package | null => npmPackage(s) ?? s.packages.find((p) => p.transport === 'stdio') ?? null;

const declared = (p: Package) => [...p.environmentVariables, ...p.packageArguments, ...p.runtimeArguments];
/** No required declaration that is secret or named like a credential. */
export const credentialFree = (p: Package) => !declared(p).some((a) => a.isRequired && (a.isSecret || CREDENTIAL_NAME.test(a.name ?? '')));
/** Stricter: no required environment variable at all. */
export const credentialFreeStrict = (p: Package) => credentialFree(p) && !p.environmentVariables.some((a) => a.isRequired);

export function readSnapshot(file?: string): { header: Record<string, unknown>; servers: Server[]; file: string } {
  const f = file ?? `${DATA}${readdirSync(DATA).filter((x) => /^registry-.*\.jsonl\.gz$/.test(x)).sort().pop()}`;
  const lines = gunzipSync(readFileSync(f)).toString('utf8').trim().split('\n');
  return { header: JSON.parse(lines[0]!), servers: lines.slice(1).map((l) => JSON.parse(l)), file: f };
}

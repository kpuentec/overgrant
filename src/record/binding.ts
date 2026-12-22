import { sanitize } from '../text.js';

/**
 * The parts of binding resolution that need no Node built-ins, so the
 * trace viewer can resolve a profile exactly as the recorder does
 * (docs/DESIGN.md A1). identity.ts adds the launch hash, which needs a digest.
 */

export interface Binding {
  id: string;
  profile: string;
  profileSource: 'flag' | 'clientInfo' | 'default';
  serverId: string;
  serverIdSource: 'flag' | 'launch-hash';
}

export const UNKNOWN_CLIENT = 'unknown-client';

/** Strip control characters from a label; labels are printed later. */
export function cleanLabel(s: string): string {
  return sanitize(s).trim();
}

/** --profile flag, else clientInfo.name (without version), else "unknown-client". */
export function resolveProfile(profileFlag: string | undefined, clientInfoName: string | undefined): Pick<Binding, 'profile' | 'profileSource'> {
  if (profileFlag) return { profile: profileFlag, profileSource: 'flag' };
  if (clientInfoName && cleanLabel(clientInfoName) !== '') return { profile: cleanLabel(clientInfoName), profileSource: 'clientInfo' };
  return { profile: UNKNOWN_CLIENT, profileSource: 'default' };
}

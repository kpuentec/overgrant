/**
 * The entropy layer's known false positives, kept as a fixture so the
 * threshold is judged against them and not only against secrets
 * (M4 phase 0; docs/IMPLEMENTATION.md, measurements). Every value is invented in the shape
 * that was observed; none is copied from a real machine.
 *
 * `after` is the decided outcome: spared by the run rule, or still flagged
 * and accepted, with the reason.
 */
export interface FalsePositive {
  value: string;
  seen: string;
  after: 'spared' | 'flagged, accepted';
  why: string;
}

export const ENTROPY_FALSE_POSITIVES: readonly FalsePositive[] = [
  {
    value: 'mcp-server-git==2026.12.18',
    seen: 'recording mcp-server-git via uvx, 2026-12-21: the launch command argument',
    after: 'spared',
    why: "a pinned package spec; '==' is not base64 padding, so it splits the run",
  },
  {
    value: 'mcp-server-fetch==2026.12.18',
    seen: 'recording mcp-server-fetch via uvx, 2026-12-21',
    after: 'spared',
    why: 'as above',
  },
  {
    value: 'mcp-server-time==2026.12.18',
    seen: 'not observed; the same shape, added so the rule is not fitted to two names',
    after: 'spared',
    why: 'as above',
  },
  {
    value: '_rjnrmjj31lfpzwnz9v6005h0000gn',
    seen: 'the macOS per-user temp folder, /var/folders/<2 chars>/<this>/T, M2 recording',
    after: 'flagged, accepted',
    why: 'it is random: no entropy threshold that spares it keeps catching random tokens; per-segment redaction keeps the rest of the path',
  },
  {
    value: 'zz7k2m9q4w1x8c3v5b6n0000gn',
    seen: 'the same folder, a second invented instance of the shape',
    after: 'flagged, accepted',
    why: 'as above',
  },
];

/** Random identifiers that are not secrets and are flagged by design (hex rule). */
export const RANDOM_IDENTIFIERS: readonly string[] = [
  'ae3f1c9b2d7e4a6f8b0c1d2e3f4a5b6c7d8e9f0a', // a commit id
  '123e4567-e89b-42d3-a456-426614174000', // a UUID
  'c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f', // a sha256 digest
];

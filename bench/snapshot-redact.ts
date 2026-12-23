/** M5: redaction of a credential published in a registry description. Stub: implemented in the next commit. */
export interface SnapshotRedaction { field: 'description'; rule: 'entropy-after-credential-word'; redactions: number; date: string }

export function redactDescription(text: string): { text: string; redactions: number } {
  return { text, redactions: 0 };
}

export function redactSnapshotRow<T extends Record<string, unknown>>(row: T, _date: string): T & { redacted?: SnapshotRedaction } {
  return row;
}

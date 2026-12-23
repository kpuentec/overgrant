/** M5: redaction of a credential published in a registry description. Invented values. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactDescription, redactSnapshotRow } from '../bench/snapshot-redact.js';

const KEY = 'q7Rk2Lm9Xw4Tz8Bn3Vc6Hy1Jd5Fg0Ps2Ua7Ee9Ki3O';

test('a high-entropy run introduced by a credential word is redacted', () => {
  const r = redactDescription(`Gateway for a CMS. Demo key: ${KEY}`);
  assert.equal(r.text, 'Gateway for a CMS. Demo key: <redacted>');
  assert.equal(r.redactions, 1);
});

test('token, secret, password and api key count as credential words, up to three words back', () => {
  for (const cue of ['token', 'Secret:', 'password is', 'API key for the demo is']) {
    const r = redactDescription(`try it, ${cue} ${KEY}.`);
    if (cue === 'API key for the demo is') {
      assert.equal(r.redactions, 0, 'four words back is too far');
    } else {
      assert.equal(r.redactions, 1, cue);
      assert.match(r.text, /<redacted>\.$/, 'trailing punctuation is kept');
    }
  }
});

test('a high-entropy run with no credential word before it is left alone', () => {
  for (const d of [`Query ${KEY}`, 'Verdicts: SAFE/CAUTION/DANGER/UNKNOWN', 'check bearer auth and keys']) {
    assert.deepEqual(redactDescription(d), { text: d, redactions: 0 });
  }
});

test('a credential word followed by ordinary words is left alone', () => {
  const d = 'Rotate an API key: generates a replacement and revokes the old one';
  assert.deepEqual(redactDescription(d), { text: d, redactions: 0 });
});

test('a snapshot row is marked with the rule and date, and only when something changed', () => {
  const row = { name: 'io.example/gw', description: `Demo key: ${KEY}` };
  const out = redactSnapshotRow(row, '2026-12-22');
  assert.equal(out.description, 'Demo key: <redacted>');
  assert.deepEqual(out.redacted, { field: 'description', rule: 'entropy-after-credential-word', redactions: 1, date: '2026-12-22' });
  const plain = { name: 'io.example/fs', description: 'Read files' };
  assert.equal(redactSnapshotRow(plain, '2026-12-22'), plain);
  assert.equal(redactSnapshotRow(out, '2026-12-23'), out, 'running twice changes nothing');
});

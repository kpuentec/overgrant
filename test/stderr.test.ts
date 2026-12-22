/**
 * M5: stored stderr is capped at 16 KiB and redacted by the recorder's
 * rules. Every credential-shaped string here is invented or a vendor's
 * documented example.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { STDERR_CAP, storedStderr } from '../bench/stderr.js';
import { handshake } from '../bench/handshake.js';

test('the cap is 16 KiB and keeps the tail', () => {
  assert.equal(STDERR_CAP, 16_384);
  const raw = 'a'.repeat(20_000) + '\nRuntimeError: the line that matters';
  const { text } = storedStderr(raw);
  assert.ok(text.length <= STDERR_CAP, `stored ${text.length}`);
  assert.match(text, /RuntimeError: the line that matters$/);
});

test('a token shape is replaced', () => {
  const r = storedStderr('config loaded: aws key AKIAIOSFODNN7EXAMPLE from env');
  assert.doesNotMatch(r.text, /AKIAIOSFODNN7EXAMPLE/);
  assert.ok(r.redactions >= 1);
});

test('a value under a sensitive name is replaced, in shell, YAML-ish and JSON form', () => {
  const r = storedStderr('export SERVICE_API_TOKEN=s3cr3tvalue\napi_key: another-value\n{"client_secret": "third-value"}');
  assert.doesNotMatch(r.text, /s3cr3tvalue|another-value|third-value/);
  assert.match(r.text, /SERVICE_API_TOKEN=<redacted>/);
  assert.equal(r.redactions, 3);
});

test('non-sensitive names keep their values, so the classes still read', () => {
  const raw = 'max_tokens=512 lineno=1699\nurlopen error [Errno -3] Temporary failure in name resolution\nEXOMEM_VAULT_PATH is not set';
  const r = storedStderr(raw);
  assert.equal(r.text, raw);
  assert.equal(r.redactions, 0);
});

test('a high-entropy run is replaced', () => {
  const r = storedStderr('session started with nonce Zx9Qw2Lr7Kp4Vb8Nm3Jt6Hy1Gf5Dc0Sa');
  assert.doesNotMatch(r.text, /Zx9Qw2Lr7Kp4Vb8Nm3Jt6Hy1Gf5Dc0Sa/);
  assert.ok(r.redactions >= 1);
});

test('the handshake stores stderr through the cap and redaction', async () => {
  const script = `process.stderr.write('x'.repeat(30000) + '\\nexport SERVICE_API_TOKEN=s3cr3tvalue\\nfatal: no config\\n'); process.exit(1);`;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
  const r = await handshake(child as any, 10_000);
  assert.equal(r.funnel.initialized, false);
  assert.ok((r.stderrTail ?? '').length > 500 && (r.stderrTail ?? '').length <= STDERR_CAP, `stored ${(r.stderrTail ?? '').length}`);
  assert.match(r.stderrTail ?? '', /fatal: no config/);
  assert.doesNotMatch(r.stderrTail ?? '', /s3cr3tvalue/);
  assert.ok((r.stderrRedactions ?? 0) >= 1);
});

test('whether the tail was cut is recorded before redaction, because redaction shortens it', () => {
  // Longer than the cap, with the assignment inside the kept tail.
  const raw = 'pad '.repeat(100) + '\nexport SERVICE_API_TOKEN=' + 'v'.repeat(STDERR_CAP - 100);
  const r = storedStderr(raw);
  assert.equal(r.truncated, true);
  assert.ok(r.text.length < STDERR_CAP, 'the stored text is shorter than the cap after redaction');
  assert.equal(storedStderr('short').truncated, false);
});

test('each replacement is described for review by rule, name, length and character classes, never by value', () => {
  const r = storedStderr('export SERVICE_API_TOKEN=s3cr3tvalue\naws AKIAIOSFODNN7EXAMPLE\nnonce Zx9Qw2Lr7Kp4Vb8Nm3Jt6Hy1Gf5Dc0Sa');
  assert.equal(r.notes.length, r.redactions);
  assert.ok(r.notes.includes('assignment SERVICE_API_TOKEN: 11 chars, digit+lower'), r.notes.join(' | '));
  assert.ok(r.notes.some((n) => /^token aws-access-key-id$/.test(n)), r.notes.join(' | '));
  assert.ok(r.notes.some((n) => /^entropy: 32 chars, digit\+lower\+upper$/.test(n)), r.notes.join(' | '));
  for (const n of r.notes) assert.doesNotMatch(n, /s3cr3tvalue|AKIAIOSFODNN7EXAMPLE|Zx9Qw2/);
});

test('an exception line is not an assignment: SomeError: message keeps its message', () => {
  for (const line of [
    'google.auth.exceptions.DefaultCredentialsError: Your default credentials were not found.',
    'TokenExpiredException: token has expired',
    'CredentialsWarning: falling back to anonymous access',
    'AuthenticationError: Invalid API key provided',
  ]) {
    const r = storedStderr(line);
    assert.equal(r.text, line, line);
    assert.equal(r.redactions, 0, line);
  }
});

test('a secret after an exception name is still caught by the token and entropy rules', () => {
  const r = storedStderr('TokenError: rejected AKIAIOSFODNN7EXAMPLE\nSecretError: Zx9Qw2Lr7Kp4Vb8Nm3Jt6Hy1Gf5Dc0Sa');
  assert.doesNotMatch(r.text, /AKIAIOSFODNN7EXAMPLE|Zx9Qw2Lr7Kp4Vb8Nm3Jt6Hy1Gf5Dc0Sa/);
  assert.equal(r.redactions, 2);
});

test('assignments under sensitive names are still redacted after the narrowing', () => {
  const r = storedStderr('api_key: v4lue\nAUTH_TOKEN=abc123\n{"client_secret": "x9"}');
  assert.equal(r.redactions, 3);
});

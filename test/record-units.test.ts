import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { LineFramer, type Frame } from '../src/record/framer.js';
import { hasDuplicateKeys, parseFrame } from '../src/record/json.js';
import { REDACTED_SEGMENT, TOKEN_PATTERNS, highEntropyRun, redactPathSegments, isSensitiveKey, keySegments, matchTokenShape, redactArgs, redactionReason, scrubTokens } from '../src/record/redact.js';
import { Capturer, classifyString } from '../src/record/capture.js';
import { normalizeLaunch, resolveBinding, launchHash } from '../src/record/identity.js';
import { FAKE_SECRETS, NOT_SECRETS, SECRET_SAMPLES, randomChunks } from './helpers.js';


// ---------------------------------------------------------------- framer
test('framer: frames are identical under any chunking; CRLF, empty lines, trailing partial', () => {
  const s = Buffer.from('{"a":1}\r\n\n{"b":"é𝄞"}\n{"c":3}');
  const reference: string[] = [];
  const f0 = new LineFramer(1024);
  f0.push(s, (f) => reference.push(f.bytes!.toString('latin1')));
  f0.end((f) => reference.push(f.bytes!.toString('latin1')));
  assert.equal(reference.length, 4);
  for (let seed = 1; seed < 30; seed++) {
    const got: string[] = [];
    const f = new LineFramer(1024);
    for (const c of randomChunks(s, seed, 3)) f.push(c, (fr) => got.push(fr.bytes!.toString('latin1')));
    f.end((fr) => got.push(fr.bytes!.toString('latin1')));
    assert.deepEqual(got, reference);
  }
});

test('framer: oversized frames are counted, not buffered, and framing resumes', () => {
  const frames: Frame[] = [];
  const f = new LineFramer(100);
  f.push(Buffer.alloc(150, 0x61), (x) => frames.push(x));
  f.push(Buffer.from('aaa\n{"ok":1}\n'), (x) => frames.push(x));
  assert.equal(frames.length, 2);
  assert.equal(frames[0]!.bytes, null);
  assert.equal(frames[0]!.size, 153);
  assert.equal(frames[1]!.bytes!.toString(), '{"ok":1}');
});

// ---------------------------------------------------------------- json
test('parseFrame: invalid UTF-8, invalid JSON, duplicate keys (including escaped)', () => {
  assert.deepEqual(parseFrame(Buffer.from([0x7b, 0xff, 0x7d])), { ok: false, reason: 'invalid-utf8' });
  assert.deepEqual(parseFrame(Buffer.from('{"a":')), { ok: false, reason: 'invalid-json' });
  assert.deepEqual(parseFrame(Buffer.from('{"a":1,"a":2}')), { ok: false, reason: 'duplicate-keys' });
  assert.deepEqual(parseFrame(Buffer.from('{"a":1,"\\u0061":2}')), { ok: false, reason: 'duplicate-keys' });
  assert.deepEqual(parseFrame(Buffer.from('{"x":{"a":1,"a":2}}')), { ok: false, reason: 'duplicate-keys' });
  assert.equal(parseFrame(Buffer.from('{"a":{"b":1},"b":[{"b":2},"a"],"c":"\\"a\\""}')).ok, true);
  assert.equal(hasDuplicateKeys('[{},"a",{"a":1}]'), false);
  assert.equal(hasDuplicateKeys('{"k":{},"k2":"k"}'), false);
});

// ---------------------------------------------------------------- redaction
test('redaction: key-name rules match whole segments, case- and separator-insensitive', () => {
  assert.deepEqual(keySegments('access_token'), ['access', 'token']);
  assert.deepEqual(keySegments('apiKey'), ['api', 'key']);
  assert.deepEqual(keySegments('max_tokens'), ['max', 'tokens']);
  assert.deepEqual(keySegments('token_count'), ['token', 'count']);
  assert.deepEqual(keySegments('X-API-Key'), ['x', 'api', 'key']);
  // The four examples from the fix request, both directions.
  assert.equal(isSensitiveKey('access_token'), true);
  assert.equal(isSensitiveKey('apiKey'), true);
  assert.equal(isSensitiveKey('max_tokens'), false);
  assert.equal(isSensitiveKey('token_count'), true);
  for (const k of ['password', 'PASSWORD', 'db_password', 'client_secret', 'X-Api-Key', 'apikey', 'api_key', 'APIKey', 'Authorization', 'cookie', 'Set-Cookie', 'credentials', 'private_key', 'PrivateKey', 'accessToken', 'Token', 'secrets']) {
    assert.ok(isSensitiveKey(k), k);
  }
  for (const k of ['path', 'query', 'recursive', 'url', 'name', 'content', 'max_tokens', 'maxTokens', 'tokens', 'num_tokens', 'tokenizer', 'secretary', 'keyboard', 'api_version', 'author', 'key']) {
    assert.ok(!isSensitiveKey(k), k);
  }
});

test('redaction: key-name layer applies to string values only', () => {
  const c = new Capturer(Buffer.alloc(32, 1));
  const got = c.capture({ max_tokens: 100, token_count: 7, password: 'hunter2', api_key: true, secret: null, credentials: { user: 'alice', pin: 1234 } });
  const by = Object.fromEntries(got.slots.map((x) => [x.slot, x]));
  assert.equal(by.max_tokens!.value, 100);
  assert.equal(by.max_tokens!.redacted, undefined);
  assert.equal(by.token_count!.value, 7, 'a number under a sensitive key is kept');
  assert.equal(by.api_key!.value, true, 'a boolean under a sensitive key is kept');
  assert.equal(by.secret!.value, null);
  assert.equal(by['credentials.pin']!.value, 1234);
  assert.equal(by.password!.value, undefined);
  assert.equal(by.password!.redacted, 'key:password');
  assert.equal(by['credentials.user']!.value, undefined, 'string leaves under a sensitive ancestor are redacted');
  assert.equal(by['credentials.user']!.redacted, 'key:credentials');
});

test('redaction: a secret under an innocent key is still caught by shape or entropy', () => {
  const c = new Capturer(Buffer.alloc(32, 1));
  const got = c.capture({ max_tokens: FAKE_SECRETS['github-token'], note: 'q8Zr2LkX9vB4nM7pT1wY6sD3' });
  assert.equal(got.slots[0]!.redacted, 'token:github-token');
  assert.equal(got.slots[1]!.redacted, 'entropy');
});

test('redaction: every pattern has a documented format, source and check date', () => {
  for (const p of TOKEN_PATTERNS) {
    assert.ok(p.format.length > 20, p.name);
    assert.match(p.source, /https:\/\//, p.name);
    assert.match(p.checked, /^\d{4}-\d{2}-\d{2}$/, p.name);
    assert.ok(SECRET_SAMPLES.some((x) => x.name === p.name), `no synthetic sample for ${p.name}`);
  }
});

for (const sample of SECRET_SAMPLES) {
  test(`redaction: token shape ${sample.name} catches ${sample.note}`, () => {
    assert.equal(matchTokenShape(sample.value), sample.name, 'alone');
    assert.equal(matchTokenShape(`prefix ${sample.value} suffix`), sample.name, 'embedded in text');
    assert.ok(!scrubTokens(`x ${sample.value} y`).includes(sample.value), 'scrubbed from stored text');
  });
}

test('redaction: look-alikes that are not secrets match no token shape', () => {
  for (const n of NOT_SECRETS) assert.equal(matchTokenShape(n.value), null, `${n.note}: ${n.value}`);
  for (const n of NOT_SECRETS) assert.equal(scrubTokens(n.value), n.value, `scrub left ${n.note} alone`);
});

test('redaction: entropy test flags random tokens and spares identifiers', () => {
  const b62 = (n: number) => {
    const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    return [...randomBytes(n)].map((x) => a[x % 62]).join('');
  };
  let caught = 0;
  for (let i = 0; i < 500; i++) if (highEntropyRun(b62(32))) caught++;
  assert.ok(caught >= 490, `caught ${caught}/500 random 32-char tokens`);
  let hex = 0;
  for (let i = 0; i < 200; i++) if (highEntropyRun(randomBytes(20).toString('hex'))) hex++;
  assert.ok(hex >= 195, `caught ${hex}/200 hex digests`);
  assert.ok(highEntropyRun(randomUUID()));
  for (const ident of [
    'getUserProfileByIdentifier',
    'configuration_management_service',
    'the_quick_brown_fox_jumps',
    'PrimaryDatabaseConnectionPool',
    'application-settings-production',
    '/Users/someone/Documents/projects/overgrant/src/components/ButtonGroupWithDropdown.tsx',
    'where is the retry logic in the http client',
  ]) {
    assert.equal(highEntropyRun(ident), null, ident);
  }
});

test('redaction: order is key name, then token shape, then entropy', () => {
  assert.equal(redactionReason('plain', ['config', 'password']), 'key:password');
  assert.equal(redactionReason(FAKE_SECRETS['github-token']!, ['q']), 'token:github-token');
  assert.equal(redactionReason('a8F3kQ9zL2mX7vB1nC4pR6tY0wE5', ['q']), 'entropy');
  assert.equal(redactionReason('/w/app/src/a.ts', ['path']), null);
});

test('redaction: entropy in a path redacts only the failing segments', () => {
  const c = new Capturer(Buffer.alloc(32, 1));
  const R = REDACTED_SEGMENT;
  // A macOS per-user temp folder: one random segment, the rest kept.
  const mac = '/var/folders/_rjnrmjj31lfpzwnz9v6005h0000gn/T/x.ts';
  const [m] = c.capture({ path: mac }).slots;
  assert.equal(m!.value, `/var/folders/${R}/T/x.ts`);
  assert.equal(m!.redacted, 'entropy');
  assert.equal(m!.redactedSegments, 1);
  assert.equal(m!.len, mac.length);
  assert.ok(m!.h, 'hash of the whole value kept for distinct counting');

  // A random token in one segment of a project path.
  const tok = 'q8Zr2LkX9vB4nM7pT1wY6sD3';
  const [t] = c.capture({ path: `/srv/uploads/${tok}/report.pdf` }).slots;
  assert.equal(t!.value, `/srv/uploads/${R}/report.pdf`);
  assert.equal(t!.redactedSegments, 1);

  // A segment is replaced whole, extension included.
  assert.equal(redactPathSegments(`/srv/${tok}.json`).value, `/srv/${R}`);
  // Windows separators.
  assert.equal(redactPathSegments(`C:\\Users\\a\\${tok}\\b.txt`).value, `C:\\Users\\a\\${R}\\b.txt`);

  // A fully random path keeps only its separators and short pieces.
  // Seeded, so the test cannot fail on an unlucky draw: base64url with '-' and '_'
  // mapped to 'x' sometimes repeated a letter enough to fall under the threshold.
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const g = seeded(0x5eed);
  const r = () => [...g(22)].map((x) => A[x % 62]).join('') + '7Q';
  const [f] = c.capture({ path: `/${r()}/${r()}/${r()}` }).slots;
  assert.equal(f!.value, `/${R}/${R}/${R}`);
  assert.equal(f!.redactedSegments, 3);

  // Paths with no random segment are untouched and not marked redacted.
  const [p] = c.capture({ path: '/Users/someone/projects/overgrant/src/cli.ts' }).slots;
  assert.equal(p!.value, '/Users/someone/projects/overgrant/src/cli.ts');
  assert.equal(p!.redacted, undefined);
});

test('redaction: key-name and token-shape matches in a path still redact the whole value', () => {
  const c = new Capturer(Buffer.alloc(32, 1));
  const [k] = c.capture({ secret_path: '/etc/app/config.json' }).slots;
  assert.equal(k!.redacted, 'key:secret_path');
  assert.equal(k!.value, undefined);
  const [t] = c.capture({ path: `/tmp/${FAKE_SECRETS['github-token']}/x` }).slots;
  assert.equal(t!.redacted, 'token:github-token');
  assert.equal(t!.value, undefined);
});

test('redaction: URL hosts are redacted per label; entropy outside the host costs nothing', () => {
  const c = new Capturer(Buffer.alloc(32, 1));
  const R = REDACTED_SEGMENT;
  const [signed] = c.capture({ url: 'https://bucket.s3.amazonaws.com/k?X-Amz-Signature=q8Zr2LkX9vB4nM7pT1wY6sD3' }).slots;
  assert.deepEqual(signed!.url, { scheme: 'https', host: 'bucket.s3.amazonaws.com' });
  assert.equal(signed!.redacted, undefined);
  const [tunnel] = c.capture({ url: 'https://q8zr2lkx9vb4nm7pt1wy6sd3.tunnel.example.com:8443/x' }).slots;
  assert.deepEqual(tunnel!.url, { scheme: 'https', host: `${R}.tunnel.example.com:8443` });
  assert.equal(tunnel!.redacted, 'entropy');
  assert.equal(tunnel!.redactedSegments, 1);
  // A token in userinfo is a token shape: the whole value goes.
  const [ui] = c.capture({ url: `https://${FAKE_SECRETS['github-token']}@github.com/o/r.git` }).slots;
  assert.equal(ui!.url, undefined);
  assert.match(String(ui!.redacted), /^token:/);
});

test('redaction: launch arguments', () => {
  const out = redactArgs(['--api-key', 'hunter2', '--token=abc', '--root', '/w/app', FAKE_SECRETS['stripe-secret-key']!]);
  assert.deepEqual(out, ['--api-key', '[redacted:key]', '--token=[redacted:key]', '--root', '/w/app', '[redacted:token]']);
});

// ---------------------------------------------------------------- capture
test('capture: shape classes', () => {
  const cases: [string, string][] = [
    ['/w/app/src/a.ts', 'path'],
    ['./rel/x', 'path'],
    ['src/util/c.ts', 'path'],
    ['https://example.com/a?b=c', 'url'],
    ['main', 'enum-like'],
    ['README.md', 'enum-like'],
    ['fixme auth', 'free-text'],
    ['2026-12-21', 'iso-date'],
    ['2026-12-21T14:45:02.123Z', 'iso-date'],
    ['42', 'numeric-string'],
    [randomUUID(), 'uuid'],
    ['deadbeefdeadbeefdeadbeef', 'hex'],
    ['someone@example.com', 'email'],
    ['', 'empty'],
    ['x'.repeat(40), 'long-string'],
  ];
  for (const [v, shape] of cases) assert.equal(classifyString(v), shape, v);
});

test('capture: values kept only for paths, numbers, booleans and short enumerable strings', () => {
  const c = new Capturer(Buffer.alloc(32, 1));
  const got = c.capture({
    path: '/w/app/src/a.ts',
    n: 3,
    f: 1.5,
    b: false,
    mode: 'utf8',
    url: 'https://user.example.com:8443/private/path?q=secret',
    query: 'where is the retry logic',
    opts: { recursive: true, exclude: ['node_modules', 'dist'] },
    card: '4111111111111111',
    empty: {},
  });
  const by = Object.fromEntries(got.slots.map((s) => [s.slot, s]));
  assert.deepEqual(got.keys, ['path', 'n', 'f', 'b', 'mode', 'url', 'query', 'opts', 'card', 'empty']);
  assert.equal(by.path!.value, '/w/app/src/a.ts');
  assert.equal(by.n!.value, 3);
  assert.equal(by.f!.value, 1.5);
  assert.equal(by.b!.value, false);
  assert.equal(by.mode!.value, 'utf8');
  assert.deepEqual(by.url!.url, { scheme: 'https', host: 'user.example.com:8443' });
  assert.equal(by.url!.value, undefined);
  assert.equal(by.query!.value, undefined);
  assert.equal(by.query!.len, 24);
  assert.match(by.query!.h!, /^[0-9a-f]{32}$/);
  assert.equal(by['opts.recursive']!.value, true);
  assert.equal(got.slots.filter((s) => s.slot === 'opts.exclude[]').length, 2);
  assert.equal(by.card!.value, undefined);
  assert.equal(by.empty!.shape, 'empty-object');
  // Same value, same hash; different key, different hash.
  assert.equal(c.hash('string', 'x'), c.hash('string', 'x'));
  assert.notEqual(new Capturer(Buffer.alloc(32, 2)).hash('string', 'x'), c.hash('string', 'x'));
});

// ---------------------------------------------------------------- identity
test('identity: launch spec normalisation strips versions and environment', () => {
  assert.deepEqual(normalizeLaunch('npx', ['-y', '@modelcontextprotocol/server-filesystem@1.2.3', '/w/app']), {
    kind: 'npx',
    name: '@modelcontextprotocol/server-filesystem',
    version: '1.2.3',
    args: ['/w/app'],
  });
  assert.equal(launchHash(normalizeLaunch('npx', ['-y', 'pkg@1.0.0', '/a'])), launchHash(normalizeLaunch('/usr/local/bin/npx', ['--yes', 'pkg@2.0.0', '/a'])));
  assert.notEqual(launchHash(normalizeLaunch('npx', ['-y', 'pkg', '/a'])), launchHash(normalizeLaunch('npx', ['-y', 'pkg', '/b'])));
  assert.notEqual(launchHash(normalizeLaunch('npx', ['pkg', 'a', 'b'])), launchHash(normalizeLaunch('npx', ['pkg', 'b', 'a'])));
  assert.deepEqual(normalizeLaunch('uvx', ['mcp-server-git==0.6.2', '--repository', '/r']), {
    kind: 'uvx',
    name: 'mcp-server-git',
    version: '0.6.2',
    args: ['--repository', '/r'],
  });
  const d = normalizeLaunch('docker', ['run', '-i', '--rm', '-e', 'GITHUB_TOKEN=abc', '--env=X=1', '-v', '/h:/c', 'ghcr.io/org/img:1.4', 'serve']);
  assert.deepEqual(d, { kind: 'docker', name: 'ghcr.io/org/img', version: '1.4', args: ['-i', '--rm', '-v', '/h:/c', 'serve'] });
  assert.equal(normalizeLaunch('node', ['server.js']).kind, 'exec');
});

test('identity: binding resolution order', () => {
  const launch = normalizeLaunch('npx', ['pkg']);
  assert.equal(resolveBinding({ profileFlag: 'p', serverIdFlag: 's', clientInfoName: 'c', launch }).id, 'p:s');
  const b = resolveBinding({ clientInfoName: 'claude-ai', launch });
  assert.equal(b.profile, 'claude-ai');
  assert.equal(b.profileSource, 'clientInfo');
  assert.equal(b.serverIdSource, 'launch-hash');
  assert.equal(resolveBinding({ launch }).profile, 'unknown-client');
  assert.equal(resolveBinding({ clientInfoName: '\u001b[31m', launch }).profile, 'unknown-client');
});

// ---------------------------------------------------------------- entropy, re-derived (M4 phase 0)
import { ENTROPY_FALSE_POSITIVES, RANDOM_IDENTIFIERS } from './fixtures/entropy-samples.js';
import { SECRET_SAMPLES as TRUE_POSITIVES, prng as seeded } from './helpers.js';
import { shannonEntropy, ENTROPY_THRESHOLD } from '../src/record/redact.js';

test('entropy: each known false positive has its decided outcome', () => {
  for (const fp of ENTROPY_FALSE_POSITIVES) assert.equal(highEntropyRun(fp.value) !== null, fp.after !== 'spared', `${fp.value}: ${fp.after}`);
  for (const id of RANDOM_IDENTIFIERS) assert.ok(highEntropyRun(id), `${id}: random, flagged by design`);
  assert.deepEqual(redactArgs(['mcp-server-git==2026.12.18', '--repository', '/w/repo']), ['mcp-server-git==2026.12.18', '--repository', '/w/repo']);
});

test('entropy: every true-positive sample with a mixed run of 20 or more is still caught, padding included', () => {
  const eligible = TRUE_POSITIVES.filter((s) => (s.value.match(/[A-Za-z0-9+=_-]{20,}/g) ?? []).some((r) => /[A-Za-z]/.test(r) && /[0-9]/.test(r)));
  assert.equal(eligible.length, 28, 'the other 8 have no such run and are the token-shape layer alone');
  for (const s of eligible) assert.ok(highEntropyRun(s.value), `${s.name}: ${s.note}`);
  assert.ok(highEntropyRun('dXNlcjpwYXNzd29yZA=='), 'base64 padding counts toward the length');
});

test('entropy: no threshold separates random non-secrets from secrets (the claim in docs/IMPLEMENTATION.md)', () => {
  const best = (v: string) => Math.max(0, ...(v.match(/[A-Za-z0-9+_-]{20,}={0,2}/g) ?? []).filter((r) => /[A-Za-z]/.test(r) && /[0-9]/.test(r)).map(shannonEntropy));
  const accepted = ENTROPY_FALSE_POSITIVES.filter((f) => f.after !== 'spared').map((f) => best(f.value));
  const secrets = TRUE_POSITIVES.map((s) => best(s.value)).filter((h) => h > 0);
  assert.ok(Math.max(...accepted) > Math.min(...secrets), 'a random temp folder name scores above some secret');
  // Raising the threshold far enough to spare the temp folder would lose most random 20-character tokens.
  const rnd = seeded(7);
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const tokens = Array.from({ length: 2000 }, () => [...rnd(20)].map((x) => A[x % 62]).join(''));
  const above = (t: number) => tokens.filter((x) => /[A-Za-z]/.test(x) && /[0-9]/.test(x) && shannonEntropy(x) >= t).length / tokens.length;
  assert.ok(above(Math.max(...accepted) + 0.01) < 0.2, 'sparing the temp folders keeps under a fifth of random 20-char tokens');
  assert.ok(above(ENTROPY_THRESHOLD) > 0.95, 'the chosen threshold keeps over 95%');
});

// ---------------------------------------------------------------- short-string class, measured (M4 phase 1)
test('capture: git revision syntax is kept; other punctuation is not; no secret sample is kept', () => {
  const c = new Capturer(Buffer.alloc(32, 3));
  const one = (v: string) => c.capture({ q: v }).slots[0]!;
  for (const v of ['HEAD~1', 'HEAD^', 'HEAD^2', 'main~3', 'HEAD~2^2']) assert.equal(one(v).value, v, v);
  for (const v of ['p^ssw0rd', '*.ts', 'Summer2026#', 'letmein=1', 'hunter2!']) {
    assert.equal(one(v).value, undefined, v);
    assert.equal(one(v).withheld, 'unrecognised', `${v}: the backlog, not a secret`);
  }
  for (const s of TRUE_POSITIVES) assert.equal(one(s.value).value, undefined, `${s.name} kept in clear`);
});

test('capture: every withheld value says why', () => {
  const c = new Capturer(Buffer.alloc(32, 3));
  const one = (k: string, v: string) => c.capture({ [k]: v }).slots[0]!;
  assert.equal(one('password', 'plain').withheld, 'secret');
  assert.equal(one('q', 'a8F3kQ9zL2mX7vB1nC4pR6tY0wE5').withheld, 'secret');
  assert.equal(one('q', 'where is the retry logic').withheld, 'by-design');
  assert.equal(one('q', 'someone@example.com').withheld, 'by-design');
  assert.equal(one('q', '12345678901234567').withheld, 'by-design');
  assert.equal(one('q', 'x*y').withheld, 'unrecognised');
  assert.equal(one('q', 'main').withheld, undefined, 'kept values are not withheld');
});

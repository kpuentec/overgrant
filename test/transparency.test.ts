/**
 * M0 transparency suite. The invariant: what reaches the destination is
 * exactly what the source wrote, in both directions, whatever the chunking,
 * whatever the content, whatever the recorder does.
 *
 * Numbering follows the M0 specification (tests 1-14).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { tap } from '../src/wire/tap.js';
import { startProxy, type Observer } from '../src/proxy.js';
import {
  BYTE_CHILD,
  CLI,
  collect,
  floodBytes,
  mixedCorpus,
  prng,
  randomChunks,
  runCli,
  sha256,
  tempDir,
} from './helpers.js';

const node = process.execPath;

/** Every CLI run gets a private OVERGRANT_HOME so tests never touch ~/.overgrant. */
function env(): NodeJS.ProcessEnv {
  return { ...process.env, OVERGRANT_HOME: tempDir() };
}

function record(childArgs: string[]): string[] {
  return ['record', '--', node, BYTE_CHILD, ...childArgs];
}

/** A Readable that delivers exactly the given chunks, one per tick. */
function chunkSource(chunks: Buffer[]): Readable {
  let i = 0;
  return new Readable({
    read() {
      setImmediate(() => this.push(i < chunks.length ? chunks[i++] : null));
    },
  });
}

class Sink extends Writable {
  chunks: Buffer[] = [];
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: (e?: Error | null) => void): void {
    this.chunks.push(chunk);
    cb();
  }
  get bytes(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

async function tapThrough(chunks: Buffer[], observe?: (c: Buffer) => unknown): Promise<Buffer> {
  const sink = new Sink();
  await tap(chunkSource(chunks), sink, observe);
  return sink.bytes;
}

// ---------------------------------------------------------------- 1
test('1. byte-identical forwarding, both directions, over a seeded pseudorandom corpus', async () => {
  const corpus = mixedCorpus(0xc0ffee, 4 * 1024 * 1024);
  const r = await runCli(record(['echo']), { input: randomChunks(corpus, 1, 65536), env: env() });
  assert.equal(r.code, 0);
  assert.equal(sha256(r.stdout), sha256(corpus));

  // client->server alone: the child stores what it received.
  const dir = tempDir();
  const out = join(dir, 'received.bin');
  const c2s = await runCli(record(['sink', '--out', out]), { input: corpus, env: env() });
  assert.equal(c2s.code, 0);
  assert.equal(sha256(readFileSync(out)), sha256(corpus));

  // server->client alone: the child emits the corpus.
  const file = join(dir, 'corpus.bin');
  writeFileSync(file, corpus);
  const s2c = await runCli(record(['emit', '--stdout', file]), { env: env() });
  assert.equal(s2c.code, 0);
  assert.equal(sha256(s2c.stdout), sha256(corpus));
});

// ---------------------------------------------------------------- 2
test('2. partial reads: one byte at a time', async () => {
  const corpus = mixedCorpus(2, 64 * 1024);
  const oneByte = [...corpus].map((b) => Buffer.from([b]));
  const seen: number[] = [];
  const out = await tapThrough(oneByte, (c) => seen.push(c.length));
  assert.equal(sha256(out), sha256(corpus));
  assert.equal(seen.reduce((a, b) => a + b, 0), corpus.length);

  // Through the real process, each byte written in its own tick.
  const small = corpus.subarray(0, 4096);
  const r = await runCli(record(['echo']), { input: [...small].map((b) => Buffer.from([b])), separateWrites: true, env: env() });
  assert.equal(sha256(r.stdout), sha256(small));
});

// ---------------------------------------------------------------- 3
test('3. multiple complete messages in a single chunk', async () => {
  const msgs = Array.from({ length: 50 }, (_, i) => JSON.stringify({ jsonrpc: '2.0', id: i, method: 'ping' }) + '\n').join('');
  const one = Buffer.from(msgs);
  assert.deepEqual(await tapThrough([one]), one);
  const r = await runCli(record(['echo']), { input: one, env: env() });
  assert.deepEqual(r.stdout, one);
});

// ---------------------------------------------------------------- 4
test('4. one message split across many chunks, including inside a multi-byte UTF-8 character', async () => {
  const msg = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { text: 'aé€𝄞日本'.repeat(500) } }) + '\n', 'utf8');
  // Boundary inside the 4-byte U+1D11E: find it and cut after its first byte.
  const clef = msg.indexOf(Buffer.from('𝄞', 'utf8'));
  assert.ok(clef > 0);
  const forced = [msg.subarray(0, clef + 1), msg.subarray(clef + 1, clef + 3), msg.subarray(clef + 3)];
  assert.deepEqual(await tapThrough(forced), msg);
  for (let seed = 1; seed <= 20; seed++) {
    assert.deepEqual(await tapThrough(randomChunks(msg, seed, 7)), msg);
  }
  const r = await runCli(record(['echo']), { input: forced, separateWrites: true, env: env() });
  assert.deepEqual(r.stdout, msg);
});

// ---------------------------------------------------------------- 5
for (const size of [1024 * 1024, 16 * 1024 * 1024]) {
  test(`5. a single message larger than any internal buffer (${size / 1024 / 1024} MB)`, async () => {
    const body = 'x'.repeat(size);
    const msg = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { body } }) + '\n');
    const r = await runCli(record(['echo']), { input: msg, env: env(), timeoutMs: 120_000 });
    assert.equal(r.code, 0);
    assert.equal(r.stdout.length, msg.length);
    assert.equal(sha256(r.stdout), sha256(msg));
  });
}

// ---------------------------------------------------------------- 6
test('6. invalid UTF-8 forwarded unchanged, never replaced with U+FFFD', async () => {
  const bad = Buffer.from([
    0x7b, 0xff, 0xfe, 0x0a, // lone invalid bytes
    0xc0, 0xaf, 0x0a, // overlong encoding of '/'
    0x80, 0x80, 0x0a, // lone continuation bytes
    0xe2, 0x82, 0x0a, // truncated 3-byte sequence
    0xed, 0xa0, 0x80, 0x0a, // UTF-16 surrogate encoded in UTF-8
    0xf4, 0x90, 0x80, 0x80, // above U+10FFFF, no trailing newline
  ]);
  assert.deepEqual(await tapThrough(randomChunks(bad, 3, 3)), bad);
  const r = await runCli(record(['echo']), { input: randomChunks(bad, 4, 2), separateWrites: true, env: env() });
  assert.deepEqual(r.stdout, bad);
  assert.equal(r.stdout.includes(Buffer.from([0xef, 0xbf, 0xbd])), false);
});

// ---------------------------------------------------------------- 7
test('7. CRLF and bare LF line endings, empty lines, no trailing newline', async () => {
  const s = Buffer.from('{"a":1}\r\n{"b":2}\n\n\r\n\n{"c":3}\r\r\n{"d":4}');
  assert.deepEqual(await tapThrough(randomChunks(s, 5, 4)), s);
  const r = await runCli(record(['echo']), { input: randomChunks(s, 6, 3), separateWrites: true, env: env() });
  assert.deepEqual(r.stdout, s);
});

// ---------------------------------------------------------------- 8
test('8. stderr forwarded byte-identically and never appearing in stdout', async () => {
  const dir = tempDir();
  const outBytes = Buffer.concat([Buffer.from('STDOUT-ONLY\n'), prng(8)(256 * 1024)]);
  const errBytes = Buffer.concat([Buffer.from('STDERR-MARKER-7f3a\n'), prng(9)(256 * 1024), Buffer.from([0xff, 0x00, 0x1b])]);
  writeFileSync(join(dir, 'o'), outBytes);
  writeFileSync(join(dir, 'e'), errBytes);
  const r = await runCli(record(['emit', '--stdout', join(dir, 'o'), '--stderr', join(dir, 'e')]), { env: env() });
  assert.equal(r.code, 0);
  assert.deepEqual(r.stdout, outBytes);
  assert.deepEqual(r.stderr, errBytes);
  assert.equal(r.stdout.includes(Buffer.from('STDERR-MARKER-7f3a')), false);
});

// ---------------------------------------------------------------- 9
for (const code of [0, 1, 42]) {
  test(`9. exit code propagation: child exits ${code}`, async () => {
    const r = await runCli(record(['emit', '--exit', String(code)]), { env: env() });
    assert.equal(r.code, code);
    assert.equal(r.signal, null);
  });
}

// ---------------------------------------------------------------- 10
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  test(`10. ${sig} delivered to the parent reaches the child; child death by signal is reflected`, async () => {
    const child = spawn(node, [CLI, ...record(['wait-signal'])], { env: env(), stdio: ['pipe', 'pipe', 'pipe'] });
    const done = collect(child, 20_000);
    await waitForOutput(child, 'ready\n');
    child.kill(sig);
    const r = await done;
    assert.match(r.stdout.toString(), new RegExp(`got:${sig}`));
    assert.equal(r.signal, sig);
  });
}

test('10b. child killing itself with SIGKILL is reflected in the parent exit status', async () => {
  const r = await runCli(record(['self-signal', 'SIGKILL']), { env: env() });
  assert.equal(r.signal, 'SIGKILL');
});

// ---------------------------------------------------------------- 11
test('11. parent stdin closes -> child sees EOF', async () => {
  const dir = tempDir();
  const out = join(dir, 'got');
  const data = Buffer.from('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const r = await runCli(record(['sink', '--out', out]), { input: data, env: env() });
  assert.equal(r.code, 0);
  assert.equal(r.stdout.toString(), 'eof\n');
  assert.deepEqual(readFileSync(out), data);
});

// ---------------------------------------------------------------- 12
test('12. child exits while the parent still has buffered output -> all output is flushed', async () => {
  const dir = tempDir();
  const big = prng(12)(8 * 1024 * 1024);
  writeFileSync(join(dir, 'big'), big);
  const child = spawn(node, [CLI, ...record(['emit', '--stdout', join(dir, 'big'), '--exit', '3'])], {
    env: env(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.pause();
  const chunks: Buffer[] = [];
  const closed = new Promise<{ code: number | null }>((resolve) => child.on('close', (code) => resolve({ code })));
  // Do not read for a while: the child finishes writing and exits, the
  // proxy is left holding output the consumer has not taken.
  await new Promise((r) => setTimeout(r, 800));
  child.stdout.on('data', (c: Buffer) => chunks.push(c));
  child.stdout.resume();
  const { code } = await closed;
  assert.equal(code, 3);
  assert.equal(sha256(Buffer.concat(chunks)), sha256(big));
});

// ---------------------------------------------------------------- 13
const faulty: Record<string, Observer> = {
  'throws on every event': {
    onChunk() {
      throw new Error('recorder exploded');
    },
    onExit() {
      throw new Error('recorder exploded at exit');
    },
  },
  'returns a never-resolving promise': {
    onChunk() {
      return new Promise(() => undefined);
    },
    onExit() {
      return new Promise(() => undefined);
    },
  },
  'rejects asynchronously': {
    onChunk() {
      return Promise.reject(new Error('async failure'));
    },
    onExit() {
      return Promise.reject(new Error('async failure'));
    },
  },
  'mutates the chunk it was given': {
    onChunk(_d, chunk) {
      chunk.fill(0);
    },
  },
};

for (const [name, observer] of Object.entries(faulty)) {
  test(`13. fault injection: a recorder that ${name} does not affect forwarding or exit code`, async () => {
    const corpus = mixedCorpus(13, 512 * 1024);
    const stdout = new Sink();
    const stderr = new Sink();
    const handle = startProxy({
      command: node,
      args: [BYTE_CHILD, 'echo', '--exit', '42'],
      stdin: chunkSource(randomChunks(corpus, 13, 4096)),
      stdout,
      stderr,
      observer,
    });
    const status = await handle.done;
    assert.equal(status.code, 42);
    assert.equal(sha256(stdout.bytes), sha256(corpus));

    // And the tap alone, for both directions' code path.
    const out = await tapThrough(randomChunks(corpus, 14, 1000), (c) => observer.onChunk?.('server->client', c));
    assert.equal(sha256(out), sha256(corpus));
  });
}

// ---------------------------------------------------------------- 14
test('14a. backpressure: a slow destination bounds in-flight bytes and loses nothing', async () => {
  const total = 32 * 1024 * 1024;
  const chunk = 64 * 1024;
  let produced = 0;
  let consumed = 0;
  let maxInFlight = 0;
  const gen = prng(14);
  const expected: Buffer[] = [];
  const source = new Readable({
    read() {
      if (produced >= total) return void this.push(null);
      const b = gen(chunk);
      expected.push(b);
      produced += b.length;
      maxInFlight = Math.max(maxInFlight, produced - consumed);
      this.push(b);
    },
  });
  const got: Buffer[] = [];
  const slow = new Writable({
    highWaterMark: 16 * 1024,
    write(c: Buffer, _e, cb) {
      got.push(c);
      consumed += c.length;
      setTimeout(cb, 1);
    },
  });
  await tap(source, slow);
  assert.equal(consumed, total);
  assert.equal(sha256(Buffer.concat(got)), sha256(Buffer.concat(expected)));
  // Without backpressure the whole 32 MB would be in flight.
  assert.ok(maxInFlight <= 1024 * 1024, `in-flight bytes peaked at ${maxInFlight}`);
});

function psAvailable(): boolean {
  try {
    execFileSync('ps', ['-o', 'rss=', '-p', String(process.pid)], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

test('14b. backpressure through the process: slow consumer, bounded proxy memory', async (t) => {
  if (process.platform === 'win32' || !psAvailable()) return t.skip('needs ps(1) to sample the proxy RSS');
  const total = 256 * 1024 * 1024;
  const child = spawn(node, [CLI, ...record(['flood', '--bytes', String(total), '--seed', '77'])], {
    env: env(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let maxRssKb = 0;
  const sampler = setInterval(() => {
    try {
      const kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)]).toString().trim());
      if (kb > maxRssKb) maxRssKb = kb;
    } catch {
      // process gone
    }
  }, 50);
  const expected = floodBytes(total, 77);
  let offset = 0;
  let mismatch = -1;
  let sinceLastPause = 0;
  child.stdout.on('data', (c: Buffer) => {
    if (mismatch === -1 && !expected.subarray(offset, offset + c.length).equals(c)) mismatch = offset;
    offset += c.length;
    sinceLastPause += c.length;
    if (sinceLastPause >= 4 * 1024 * 1024) {
      sinceLastPause = 0;
      child.stdout.pause();
      setTimeout(() => child.stdout.resume(), 25);
    }
  });
  const code = await new Promise<number | null>((resolve) => child.on('close', (c) => resolve(c)));
  clearInterval(sampler);
  assert.equal(code, 0);
  assert.equal(offset, total);
  assert.equal(mismatch, -1, `first mismatch at byte ${mismatch}`);
  // Node's own baseline is ~50 MB. Buffering the stream would add ~256 MB.
  assert.ok(maxRssKb > 0 && maxRssKb < 160 * 1024, `proxy RSS peaked at ${maxRssKb} KB`);
});

// ---------------------------------------------------------------- helpers
function waitForOutput(child: ReturnType<typeof spawn>, text: string, timeoutMs = 10_000): Promise<void> {
  return new Promise((resolve, reject) => {
    let acc = '';
    const timer = setTimeout(() => reject(new Error(`no "${text.trim()}" within ${timeoutMs}ms`)), timeoutMs);
    child.stdout!.on('data', (c: Buffer) => {
      acc += c.toString();
      if (acc.includes(text)) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}


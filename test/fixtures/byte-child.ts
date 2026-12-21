#!/usr/bin/env node
/**
 * A byte-level child process for the transparency tests. It knows nothing
 * about MCP: the passthrough must not either.
 *
 *   echo [--exit N]                 copy stdin to stdout, exit N at EOF
 *   emit --stdout F [--stderr F] [--exit N]
 *                                   write file F to stdout (and stderr), then exit N
 *   sink --out F                    copy stdin to file F; at EOF print "eof\n" and exit 0
 *   wait-signal                     print "ready\n"; on SIGTERM/SIGINT print
 *                                   "got:<SIG>\n" and die by that signal
 *   self-signal <SIG>               print "ready\n" and kill itself with SIG
 *   flood --bytes N [--seed S]      write N pseudorandom bytes, honouring backpressure
 */
import { createWriteStream, readFileSync } from 'node:fs';

const [mode, ...rest] = process.argv.slice(2);

function opt(name: string): string | undefined {
  const i = rest.indexOf(name);
  return i === -1 ? undefined : rest[i + 1];
}

function writeThen(stream: NodeJS.WritableStream, data: Buffer | string, then: () => void): void {
  stream.write(data, () => then());
}

switch (mode) {
  case 'echo': {
    const code = Number(opt('--exit') ?? 0);
    process.stdin.pipe(process.stdout);
    process.stdin.on('end', () => {
      writeThen(process.stdout, Buffer.alloc(0), () => process.exit(code));
    });
    break;
  }
  case 'emit': {
    const code = Number(opt('--exit') ?? 0);
    const out = opt('--stdout');
    const err = opt('--stderr');
    const errDone = new Promise<void>((resolve) => {
      if (!err) return resolve();
      writeThen(process.stderr, readFileSync(err), resolve);
    });
    const outDone = new Promise<void>((resolve) => {
      if (!out) return resolve();
      writeThen(process.stdout, readFileSync(out), resolve);
    });
    Promise.all([errDone, outDone]).then(() => process.exit(code));
    break;
  }
  case 'sink': {
    const out = createWriteStream(opt('--out') as string);
    process.stdin.pipe(out);
    out.on('finish', () => writeThen(process.stdout, 'eof\n', () => process.exit(0)));
    break;
  }
  case 'wait-signal': {
    for (const sig of ['SIGTERM', 'SIGINT'] as const) {
      process.on(sig, () => {
        writeThen(process.stdout, `got:${sig}\n`, () => {
          process.removeAllListeners(sig);
          process.kill(process.pid, sig);
        });
      });
    }
    writeThen(process.stdout, 'ready\n', () => undefined);
    setInterval(() => undefined, 1000);
    break;
  }
  case 'self-signal': {
    const sig = (rest[0] ?? 'SIGTERM') as NodeJS.Signals;
    writeThen(process.stdout, 'ready\n', () => process.kill(process.pid, sig));
    setInterval(() => undefined, 1000);
    break;
  }
  case 'flood': {
    let remaining = Number(opt('--bytes') ?? 0);
    let state = Number(opt('--seed') ?? 1) >>> 0 || 1;
    const chunkSize = 64 * 1024;
    const next = (): void => {
      while (remaining > 0) {
        const n = Math.min(chunkSize, remaining);
        const buf = Buffer.allocUnsafe(n);
        for (let i = 0; i < n; i++) {
          // xorshift32: deterministic, so the test can regenerate the stream.
          state ^= state << 13;
          state ^= state >>> 17;
          state ^= state << 5;
          state >>>= 0;
          buf[i] = state & 0xff;
        }
        remaining -= n;
        if (!process.stdout.write(buf)) {
          process.stdout.once('drain', next);
          return;
        }
      }
      writeThen(process.stdout, Buffer.alloc(0), () => process.exit(0));
    };
    next();
    break;
  }
  default:
    process.stderr.write(`byte-child: unknown mode ${mode}\n`);
    process.exit(64);
}

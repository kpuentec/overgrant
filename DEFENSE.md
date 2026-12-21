# DEFENSE

Answers to the questions a skeptical reviewer should ask, written as the
work happens rather than after. Question 1 is answered from M0. The others
are stubs until the milestone that can answer them exists.

## 1. What was hard about byte transparency, what else was considered, and what does forward-first buy?

### What was hard

The invariant is simple to state: what reaches the destination is exactly
what the source wrote. The difficulty is that most of the obvious ways to
build a recording proxy violate it in ways that ordinary tests do not catch.

**The failures are invisible to observation.** FEASIBILITY.md measured a
40,535-byte `tools/list` frame on macOS arriving in a single chunk. Chunk
boundaries inside a frame, or inside a multi-byte UTF-8 character, are real
but do not show up when you watch a real server. So the suite forces them:
the tap is driven one byte at a time, at pseudorandom boundaries, and with a
cut placed deliberately after the first byte of a four-byte character. The
same inputs go through the real process with each chunk written in its own
tick.

**Anything that decodes text has already lost.** A `Buffer` to string to
`Buffer` round trip replaces invalid UTF-8 with U+FFFD. A line reader
normalises `\r\n`, drops empty lines, or loses whether the last line had a
newline. The specification says the stream is newline-delimited UTF-8 JSON,
but the proxy cannot assume that what arrives conforms, and the bytes a
non-conforming server sends must reach the client as sent so that the
client, not the proxy, decides what to do with them. Test 6 sends overlong
encodings, lone continuation bytes, an encoded UTF-16 surrogate and a code
point above U+10FFFF, and checks that no U+FFFD appears.

**Backpressure is where bytes are not lost but memory is.** The naive tee,
`source.on('data', c => dest.write(c))`, loses nothing. It ignores `write()`
returning false, so a slow client makes the proxy buffer the server's entire
output. This was checked by disabling the pause in the tap: the in-process
test then saw 33 MB in flight against a 1 MB bound, and the process-level
test saw the proxy's RSS reach 298 MB while relaying 256 MB to a slow reader.
With the pause both stay bounded. FEASIBILITY.md called this "the most likely
source of a real-world mis-buffered byte", and it is the one property a
byte-for-byte comparison cannot see, because the bytes all arrive.

**Process semantics are part of transparency.** A client decides what
happened to its server from the exit status. The proxy has to exit with the
child's code, or die by the child's signal. It re-raises the signal on
itself, falling back to 128 + n for signals Node ignores (SIGPIPE), and it
must not exit until every byte of the child's stdout and stderr has been
accepted downstream: `process.exit()` with asynchronous pipe writes pending
truncates output on macOS. Test 12 makes the child write 8 MB and exit while
the consumer is not reading.

**stderr belongs to the server.** The proxy cannot print its own diagnostics
to stderr without breaking test 8, because the client may log or parse
stderr. Recorder failures go to the session file as `recorder_error` events
or nowhere.

### Alternatives considered

**Read a line, parse it, re-serialise it, write it.** Rejected, as the brief
required, and for reasons that are concrete rather than stylistic:
`JSON.stringify(JSON.parse(x))` is not the identity. It moves
integer-like keys to the front of an object (`{"b":1,"10":2}` comes back as
`{"10":2,"b":1}`), drops whitespace, rewrites `1.0` as `1` and `1e2` as
`100`, loses precision on integers above 2^53 (`12345678901234567890` comes
back as `12345678901234567000`), changes escape sequences (`\u00e9` becomes
`é`), and for a frame with a duplicate key forwards only the last value,
which means the proxy would silently pick one side of a parser differential
and hide the other from the server. Every one of those is a change the
client did not make. Worse, the design makes every future parser change a
data-path change.

**`readline` or a line splitter on the forwarding path, writing each line
plus `\n`.** Rejected: it decodes, it normalises line endings, and it cannot
reproduce a final line with no newline. It also delays every byte until its
newline arrives, which is a latency change on a long frame.

**`source.pipe(dest)` plus a second `'data'` listener for the recorder.**
Closest to what was built, and it would mostly work. Rejected because the
invariant would rest on listener registration order (pipe's listener must
run first) and on the recorder receiving the same `Buffer` object the
destination may still be holding in its write queue, so a recorder that
mutated its input would corrupt the stream. One of the fault-injection
tests is exactly that recorder. `pipe()` also leaves the source paused
forever when the destination errors, which wedges the child on a full pipe
after the client disconnects.

**Recorder in a worker thread or a separate process.** Considered, not
built. It would isolate the data path from a recorder that loops
synchronously, which the current design does not (see THREAT_MODEL.md).
The cost is copying every chunk across a thread boundary and a second
failure domain to manage. The recorder's per-chunk work is bounded by
construction (linear framing, parsing capped at 8 MiB per frame), so this
was deferred rather than rejected.

### What forward-first buys

The tap writes each chunk to the destination exactly as the source
produced it, and only then hands a private copy to the observer. The
observer's exceptions are discarded, its promises are not awaited, and
nothing it returns is ever written. So:

- The parser, the redaction rules and the event format can change in any
  later milestone without any risk to the stream. The data path
  (`src/wire/tap.ts`, about seventy lines of code) imports nothing from
  them.
- Recorder failure is not a special case. A recorder that throws, hangs,
  rejects, mutates its input, cannot open its directory or loses its file
  mid-session produces the same forwarded bytes as no recorder; each is a
  test.
- Hostile frames cannot affect delivery. An oversized, malformed or
  ambiguous frame is forwarded in full; only the recorder's view of it is
  limited.

What it does not buy, and this matters for later: forward-first is the
right design for recording and the wrong one for enforcement. An enforcer
must decide before forwarding, so for the `tools/call` frames it gates it
must parse first and fail closed. What carries over is the rule that the
bytes forwarded for a permitted frame are the original bytes, never a
re-serialisation of what the parser understood.

## 2. Narrowing on absence: why is it safe to remove what was never called?

Stub. To be answered with M4, against DESIGN.md D2 and MCPProxy issue #1700.

## 3. Why should anyone trust the accuracy numbers?

Stub. To be answered with M3: probe design, the adequacy (mutation) test on
the corpus, and the per-case table.

Known limitation, recorded now: in M3 there is no generator, so a held-out
breakage figure is computed for a hand-written policy that stands for a
derived one. That is an assumption. M4 must recompute held-out figures
against policies actually derived from the training sessions
(OPEN_QUESTIONS.md 17).

## 4. Why no language model anywhere?

Stub.

## 5. Is (profile, server) the right binding?

Stub. Depends on open question 1 (a week of real traces across two clients).

---

## Appendix: measurements referenced from code

### Entropy thresholds (src/record/redact.ts)

Shannon entropy in bits per character, 2,000 random samples per class,
measured 2026-12-21 with a throwaway script (not committed):

| Class | min | 5th pct | median | max |
|---|---|---|---|---|
| random base62, 20 chars | 3.48 | 3.78 | 4.02 | 4.32 |
| random base62, 24 chars | 3.62 | 4.00 | 4.25 | 4.58 |
| random base62, 32 chars | 4.02 | 4.30 | 4.54 | 4.94 |
| random base64, 32 chars | 4.08 | 4.33 | 4.54 | 4.94 |
| random hex, 32 chars | 3.12 | 3.38 | 3.62 | 3.95 |
| random hex, 64 chars | 3.52 | 3.69 | 3.83 | 3.97 |
| UUID v4 | 3.14 | 3.50 | 3.72 | 4.00 |

Single identifiers: `getUserProfileByIdentifier` 3.73,
`application-settings-production` 3.72, `PrimaryDatabaseConnectionPool`
3.80, `ButtonGroupWithDropdown.tsx` 3.87, `the_quick_brown_fox_jumps` 4.16.

Entropy alone does not separate the classes: an English identifier can
score above a short random token. The rule therefore also requires a run of
at least 20 characters to contain both a letter and a digit, with a
threshold of 3.5 bits per character, or 3.0 for runs that are hex digits and
hyphens only. The samples are synthetic; how the rule behaves on real
argument traffic is not known.

In a path, the test is applied per segment and only failing segments are
replaced, because a path is the input to path constraints and one random
directory name (the macOS per-user temp folder `/var/folders/<random>/T`)
otherwise destroyed every path recorded under it. The same applies per label
to a URL host. Key-name and token-shape matches still redact the whole value.

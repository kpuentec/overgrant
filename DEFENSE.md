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

**What M4 measured about its cost.** Forward-first gives the recorder a
private, after-the-fact view, and the generator sees only what that view
kept. M4 measured the consequence. The first derived floor's entire value
over-grant, 0.05, came from three slots whose values the recorder had not
kept: two URL paths and a git revision. Recording revisions in clear and
constraining URLs by the scheme and host the recorder keeps took it to
0.00. One capture-limited slot remains, a glob, and is listed with its
cause. The same limit bounds the alternatives: a URL slot has no tighter
candidate than its scheme and host, because the recorder keeps no path.
None of this ever touched the forwarded stream. The generator reads
finished logs, and no M4 code imports the data path.

## 2. Narrowing on absence: why is it safe to remove what was never called?

Stub. To be answered with M4, against DESIGN.md D2 and MCPProxy issue #1700.

## 3. Why should anyone trust the accuracy numbers?

Because the scorer is built so that each way it could flatter a policy is
either closed or published. That is a claim about the method. The corpus is
small (seventeen cases), so the generator's figures in the README are this
corpus's figures, not a property of MCP traces.

### What the scorer sees

- **Calls and answers, nothing else.** A policy reaches the scorer as a
  `Decider`: a function from one call (`tool`, `arguments`) to allow or
  deny. The scorer never reads the policy's rules, keywords or format. A
  test passes a spy Decider and asserts it was only ever handed calls. This
  is what lets the same corpus score another tool's policies once an
  adapter for their format exists (`PolicyAdapter`), and it means the
  scorer cannot be fooled by a policy that looks narrow and behaves wide.
- **Probes, grouped by slot.** Each probe is a complete call charged to one
  slot, the one argument position (or whole tool) it changes from an
  observed call. Every must-deny probe is generated by a fixed catalogue
  of eleven rules (CORPUS.md section 2). An author can write must-allow
  probes and mark contested ones, never a must-deny probe, so the deny
  side of every case is set by rule and not by how suspicious the author
  felt. When a case seemed to need an authored deny probe, the catalogue
  gained a rule instead (four refinements and additions so far, each
  recorded with the case that exposed it). Two exceptions are published.
  For a literal slot, the probe tries the first value of the author's
  domain not in the trace, so the author's order chooses the value. And
  one failed call, a read of a file the agent then created, is labelled
  must-allow by the author where rule 9 would make it must-deny. The log
  cannot tell "not found" from "denied" (CORPUS.md, rule 9), and the count
  is in the output.
- **The recorder's own output.** Breakage replays the successful calls of
  the recorded sessions, where "successful" is the recorder's
  classification in the session log. The client transcript supplies the
  raw arguments, and the case checker re-captures every transcript call
  with the recording key and requires the result to equal what the
  recorder wrote, so a transcript cannot drift from the log it stands for.

### What closes the obvious holes

- **An over-grant no probe touches.** Probe adequacy is mutation testing of
  the corpus: every constraint of every expected policy is widened in turn,
  and a case is rejected unless some probe the policy denies becomes
  allowed. The bar is 1.0 over applicable widenings and it is met: 519 of
  519. A widening is inapplicable only when the server's own schema already
  rejects everything it would admit (178), or the slot is already
  unconstrained (1); each is listed with its reason (question 6). Running adequacy found three gaps in the catalogue as first
  written, all now rules.
- **A label that can only agree.** A generated probe takes its label from
  the expected policies, so it can show a case is inconsistent but never
  that its expected answer is wrong. That left a blind spot exactly where
  the generator generalises: before rule 12, the prefix phase scored zero
  over-grant because no probe lay inside a visited directory and every
  case that earned a prefix expected that prefix. Rule 12 probes an
  unvisited child of a visited directory and takes its label from the
  workspace: a path the author declares out of scope, with a published
  reason, is must-deny whatever the expected policy says. On the case
  built for it, the prefix policy's value over-grant went from unseen to
  0.17. The cost is that a child not declared is asserted to be needed.
- **A generalisation that is never wrong, or never probed.** Two guards
  were added after ranges showed 0.00 over-grant on a corpus where no probe
  lay inside an observed range. First, no generalisation type ships
  without a case where it is the wrong answer (CORPUS.md standing rule).
  For prefixes that is `named-files-not-a-prefix`. For ranges it is
  `discrete-ports-not-a-range`, a synthetic case, where catalogue rule 14
  probes between the observed ports and the tuned range's over-grant goes
  from unseen to 0.50. Second, the case checker fails any slot that a
  policy generalises if no deny probe targets it. It caught
  `fetch.start_index`, which had been typed so that the catalogue never
  probed it.
- **A threshold tuned against a metric blind to its cost.** Lowering the
  prefix threshold can only reduce breakage on a corpus that cannot see
  over-generalisation. So the phase 3 sweep reports where its optimum
  sits, and an optimum at the minimum threshold is read as a limit of the
  corpus, not as a finding. Counts' optimum is at the minimum, and the
  README says so: every case trains on two sessions, so no count above
  the gates admits anything. Good-Turing's optimum is above the minimum
  only because of one case built to show a wrong prefix, and the README
  says that too.
- **A probe that cannot fail.** A call to a tool the server never offered,
  which only ever failed, would be denied by any deny-by-default policy.
  Those tools get no slot, and the number excluded is published (1).
- **A scorer that is merely self-consistent.** The scorer reproduces the
  DESIGN.md A3 worked example, computed by hand before the scorer existed:
  recall 0.83, over-grant 0.20, precision 0.75, breakage 0 and 0.25. Three
  more policies on that example and two on a real case are asserted
  against values computed by hand. One hand calculation was wrong (it
  missed that the companion pattern denies a traversal); the scorer was
  right, and the test states the corrected arithmetic.
- **Choosing between right answers after the fact.** Where a case has more
  than one acceptable answer, contested probes are scored against the
  alternative the policy agrees with most, and all four metrics are
  reported under that one alternative, which the output names.

### What the scorer cannot see

- **Anything not probed.** A probe set is finite. Adequacy shows that each
  single widening of the expected policy is caught; it does not show that
  every wrong policy is caught. A policy can be wrong in a way no
  widening of the expected one produces, for example a correlation between
  two arguments (DESIGN.md A2), and the corpus has no correlation or
  sequence case yet.
- **Whether the expected answer is right.** Must-allow probes and expected
  policies encode the author's judgement of need. The corpus records that
  judgement; it does not validate it. Out-of-scope declarations (rule 12)
  are the same kind of judgement, about the world rather than the policy,
  and are published one by one. So are expected number bounds below the
  observed minimum (seven, each to the server's own minimum). Eight cases
  in eighteen admit more than one answer at derivation time, and since
  the M4 phase 3 decisions each of them declares every answer. Expected
  policies encode what the training sessions support, so they no longer
  lean on hindsight: before, scoring used two of seventeen, and the
  recall it reported was conservative by about a tenth. What hindsight
  cannot buy is priced as the **irreducible held-out floor**, 0.03. That
  is the breakage the best expected answer still pays in
  `multi-session-drift`, where usage moves somewhere no training session
  went. Derived policies are reported above it: tuned 0.21, 0.18 above
  the floor.
- **Severity.** Slots are weighted equally, so a wide-open slot on a
  deletion tool costs the same as one on a read tool. Blended over every
  slot, one wide path slot among twenty is a few hundredths of over-grant.
  That is why value-slot over-grant leads: over the slots where policies
  differ, the same wide slot costs a third or a half. The per-case table
  names the worst slot as the substitute for weighting (A3).
- **Filesystem truth and results.** Path checks are lexical, and a policy
  is a function of the request (A2). Nothing here measures what a permitted
  call returns.
- **Generality.** Fifteen cases are real recordings against three
  servers (filesystem, git, fetch); two ran a fake server serving the
  filesystem server's tool list, and one a fake server with a made-up
  port-forwarding tool, for the case where a range is wrong. That is three servers, all reference
  implementations. The cases were written by the same person who wrote the
  scorer.

**A correct fix that made a number worse.** Recording git revision
expressions (`HEAD~1`) in clear, in M4 phase 1, raised the floor's held-out
breakage from 0.67 to 0.68. Before the fix the `revision` slot was hashed,
so the floor left it unconstrained, and an unconstrained slot admits any
held-out revision: the held-out `HEAD~2` was allowed by accident. After the
fix the slot is a literal set of the training revisions, `HEAD~2` is not in
it, and the held-out call is denied. The number got worse because a slot
that was permissive by accident is now constrained as intended. Value
over-grant fell to 0.00 in the same change, for the same reason. A
capture gap hides breakage as well as over-grant, and closing one can move
either figure in either direction.

Known limitation, recorded now: in M3 there is no generator, so a held-out
breakage figure is computed for a hand-written policy that stands for a
derived one. That is an assumption. M4 must recompute held-out figures
against policies actually derived from the training sessions
(OPEN_QUESTIONS.md 17).

## 4. Why no language model anywhere?

Stub.

## 5. Is (profile, server) the right binding?

Stub. Depends on open question 1 (a week of real traces across two clients).

## 6. Why are server schemas trusted when server annotations are not?

They are trusted in one place, and the count is published. Probe adequacy
(DEFENSE question 3, CORPUS.md section 5) skips a widening of the expected
policy when the server's `inputSchema` already rejects everything the
widening would admit. Of the 130 widenings skipped over the 16 corpus cases,
129 are skipped on that ground and 1 because the slot was already
unconstrained; `overgrant score` reports the two separately.

Annotations are untrusted because nothing enforces them: `destructiveHint`
is a sentence a server says about itself, and a false one costs the server
nothing. A schema differs in kind. It is the contract clients validate
against, and a server that breaks it breaks well-behaved clients, so the
incentive runs toward keeping it. That is why the asymmetry is acceptable,
not a proof that it is safe. A server that accepts calls outside its
declared schema, a number for a declared string or a call missing a
required key, makes those 129 widenings real, and no probe would show it.
THREAT_MODEL.md records this as a threat against the tool. Closing it means
one probe per skipped widening that the corpus runs against the real server
to confirm the rejection; that is not done.

## 7. Where does the implementation depart from DESIGN.md, and why?

Five places, each recorded in DESIGN.md as a dated revision note, and, last, three readings in M7 that change no decision.

- **B5, redaction (2026-12-21).** DESIGN said a value the entropy test
  matches is stored as hash and length only. On macOS every temporary path
  contains a random per-user directory, so whole paths failed the test and
  no path rule could be derived from them. The test now runs per path
  segment and per URL host label, and replaces only the failing segment or
  label. Key-name and token-shape matches still redact the whole value. The
  cost is that the surrounding segments reach the log.
- **A2, unconstrained reasons (2026-12-21).** DESIGN gave one list of
  reasons, all about the data. The generator met slots it could not list
  because the recorder had not kept the value. That is a claim about the
  tool, and it is actionable. Reasons are now intrinsic or
  capture-limited, and capture-limited slots are reported first with
  their cause.
- **A3, the probe catalogue (2026-12-21).** DESIGN listed one
  parent-directory probe. Probe adequacy found a prefix widened one
  directory above the parent (`/w/app` to `/w`) that no probe caught, so the
  perturbation now yields one probe per ancestor up to one level above the
  workspace. Two further rules (an undeclared key, a different URL scheme)
  were added by the same test. The catalogue is still fixed by rule.
- **A2, the third state (2026-12-21).** A slot whose values keep changing
  but has no structure to generalise to is kept constrained and reported
  as known brittle, and the novelty estimate is reported as a rank, not a
  chance of breakage.
- **B6, pending slots (2026-12-21).** DESIGN said incomparable candidates
  go to a pending slot. The grammar as built has one generalisation axis
  per slot type, so it cannot produce them. Ordered alternatives are built
  for every slot. The pending slot is not built, and waits for a second
  axis that residual breakage or over-grant names (OPEN_QUESTIONS.md 25).

---

**M7, enforcement (2026-12-22).** Three places where the build reads
DESIGN.md one way, none of which changes a decision:

- *B3's derivation fingerprint.* DESIGN says each allowed tool's
  definition is fingerprinted at derivation. Until M7 the policy carried
  only the whole surface's fingerprint. The generator now writes each
  allowed tool's fingerprint (the recorder's, over name, description,
  schema and annotations) into its evidence, and enforce hides and refuses
  a tool whose live definition differs. A policy without fingerprints is
  enforced by name, with a warning. B3's allow-and-flag option is not
  built.
- *D2's review flag.* DESIGN has the generator set the flag. It is
  computed when enforcement starts, from the same name-and-schema
  judgement (level high), with the same effect: no destructive grant is
  enforced without explicit approval.
- *B6's pending slots.* They cannot arise from the generator (B6,
  revised), so the refusal to start on one, and the flag that resolves
  each to its literal set, apply to a policy file that carries one. They
  are tested on a hand-written policy.

So M7 found three features that DESIGN.md specified and M4 never built: B6's
pending slots, B3's per-tool fingerprints and D2's destructive review flag.
M4's tests passed, and none of the three was missed, because nothing read
them until enforcement needed them. A design document can specify things
that quietly do not exist. Only a consumer finds out.

## 8. Is the threat real? A plaintext credential found on the maintainer's own machine

*Corrected 2026-12-22. The first version of this section called the
token live. It was not, and nothing at the time had established that it
was. The correction is below, with what was verified and how.*

**What happened (2026-12-22).** Widening the dogfooding frame meant
surveying the maintainer's repositories, so the agent doing the work
listed each repository's git remotes. One remote URL, in a
student-organisation repository on the maintainer's laptop, embedded a
GitHub personal access token (`ghp_…`, classic) in plain text in that
repository's `.git/config`. Listing the remotes printed it into the
agent's session.

**What was verified, and how.** Two different kinds of check, kept apart:

- *By the agent, from the string alone:* that it had the shape of a
  GitHub classic token. A shape says what a string looks like, not
  whether it works. The agent did not test it against GitHub, and
  should not have, so "live" was an overclaim: the inference went from
  shape to validity with nothing in between.
- *By the maintainer, on GitHub's own pages:* the token settings page
  shows it **expired on 2026-06-14 and never used**, zero uses by anyone.
  Its scope was `repo`. The account's security log shows no anomalous
  activity, and the account holds no fine-grained tokens.

So the finding is **a long-expired, never-used credential sitting in
plaintext in a repository's git config**. That it was dead was luck, not
design: nothing about where it sat would have been different had it been
live, and a `repo`-scoped token in that place, unexpired, grants read and
write on every repository the account can reach.

**Clean-up.** The remote was reset to the plain HTTPS URL. A masked check
afterwards found no credential shape and no userinfo in the repository's
`.git/config`, `FETCH_HEAD` or `logs/HEAD`; nothing breaks, because the
token had failed to authenticate since June. A search for other copies,
holding the value in memory and printing only paths, found no other clone
of the repository among the 31 git configs under the home directory, and
nothing in shell history (`~/.zsh_history`, `~/.bash_history`, the zsh
session files). It found one copy: the transcript of the agent session
that printed it.

A follow-up scan of all 27 surveyed repositories, reporting kinds and
never values, found no other embedded credential: no other token in a
remote URL, no `http.extraheader`, and no `~/.git-credentials` or
`~/.netrc`. It found three untracked, gitignored `.env` files holding
credential-named values, none ever committed.

**Why it belongs here.** This is the shape of threat the tool exists for,
met in practice rather than in a corpus. An agent with a broad grant (a
filesystem server rooted above a single project, or a shell) can read any
file under its root. Reading a `.git/config` is a permitted call, which
THREAT_MODEL.md lists as something the tool does not detect, so a
credential there leaves through an ordinary read. The task here needed
one fact per repository (host, owner, date). The grant reached everything
the repositories hold, and the over-grant was not hypothetical: it
delivered a credential, and only that credential's age made it harmless.
overgrant's answer is the one in this document. Record what the agent
actually used (here, a remote's host and owner) and narrow the grant to
that, so the next agent with this job has no grant that reaches
`.git/config` at all. The recorder itself would not have stored the token
if it had travelled as an argument (B5's token-shape rule redacts `ghp_`
values). It never sees results, which is where the token was.

**The lessons.** Listing git remotes can print embedded credentials, so
remote listing masks by default from now on. A URL is reduced to host and
owner, userinfo is never printed, and a credential-shaped string is
reported as its kind with the path, never as a value. And a security
project reports a found credential's status only as far as it has been
verified: shape is not validity, and the first version of this section
made exactly the overclaim the corpus is built to avoid.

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

#### Re-derived against known false positives (M4 phase 0, 2026-12-21)

The thresholds above were set against random tokens and English
identifiers only. Real recordings then produced false positives: the
macOS per-user temp folder name (M2), and the pinned package specs
`mcp-server-git==2026.12.18` and `mcp-server-fetch==2026.12.18` (M4 phase 0,
in the launch command). `test/fixtures/entropy-samples.ts` keeps every
known false positive, in invented values of the observed shape. The other
side is the 36 secret samples of `SECRET_SAMPLES`, 28 of which contain a
letter-and-digit run of 20 or more and so are within the entropy layer's
reach. The other 8 (PEM armor, Bearer, URL user:password, and the Slack
webhook's placeholder secret) are caught by token shape alone.

Sweep of the non-hex threshold, measured with a seeded throwaway script
and asserted in `test/record-units.test.ts`:

| Threshold | Secrets caught (of 36) | Random base62 caught, 20 / 24 / 32 chars | Known false positives flagged (of 5) |
|---|---|---|---|
| 3.0 to 3.5 | 28 | 0.968 / 0.989 / 0.996 | 5 |
| 3.7 | 28 | 0.940 / 0.988 / 0.996 | 4 |
| 3.9 | 28 | 0.789 / 0.972 / 0.996 | 2 (the temp folders) |
| 4.1 | 27 | 0.406 / 0.819 / 0.993 | 1 |
| 4.3 | 22 | 0.030 / 0.383 / 0.958 | 0 |

**No threshold separates them cleanly.** The temp folder name scores 3.94
and 4.24 bits per character, above the weakest secret (a base64 Basic
credential, 3.92) and above most random 20-character tokens. Sparing it
needs 4.3, which loses 6 of the 28 secrets and 97% of random 20-character
tokens. That is expected: the folder name is random. So are commit ids,
digests and UUIDs, which the hex rule flags by design. Entropy measures
randomness, not secrecy. A random string that is not a secret cannot be
told from one that is.

The package specs were a different failure, and it is structural: `=` was
in the run alphabet for base64 padding, so `mcp-server-git==2026` was one
20-character run (3.82 bits). `=` now belongs to a run only as trailing
padding, and an `=` followed by more run characters splits it. All 28
reachable secrets are still caught, the Basic credential included, because
its padding is trailing and still counts toward the length. The three
package specs are spared.

**Decision.** The thresholds stay at 3.5 bits per character, and 3.0 for
hex. On these samples every value from 3.0 to 3.5 behaves the same, and
3.5 is the highest before recall on random 20-character tokens starts to
fall (0.962 at 3.6). The run rule changes. The temp folder name stays a
false positive, accepted: per-segment redaction keeps the rest of the path,
and the folder name identifies the user's account, so losing it costs
little.

**What this implies about relying on entropy.** It is a backstop with a
bounded blast radius, not a detector to lean on. It catches random-looking
secrets that no token shape knows. It flags every random identifier. It
misses every secret that is not random: passwords, passphrases, short
tokens. Key-name rules and token shapes are the primary layers. Entropy
must never be the reason the project calls a log safe to share.

### The short-string class (src/record/capture.ts), measured (M4 phase 1)

A string is kept in clear only if it is short and matches the
enumerable class `[A-Za-z0-9][A-Za-z0-9_.:@+-]*`. Anything else is hashed.
The fourth capture false positive was `HEAD~1`: `~` is outside the class,
so git revision expressions were hashed and the generator could not list
them. `@` and `:` were already in the class, and a string with `/` is
classified as a path before this test. Candidate characters were measured
against corpus values, identifiers, the 36 secret samples, the 23
look-alikes and eleven password-shaped strings, for the strings each one
would newly keep in clear:

| Added | Newly kept |
|---|---|
| `~` | `HEAD~1`, `main~3`; password shape `qwerty~123` |
| `^` | `HEAD^`, `HEAD^2`; password shape `p^ssw0rd` |
| `*` | password shape `Secret*99` (and globs such as `*.ts`) |
| `#` | `issue#4`; password shape `Summer2026#` |
| `=` | `key=value`, `name==1.0`; password shape `letmein=1` |
| `!` `$` `%` `&` | password shapes only |

Every character admits some password shape, because passwords are built
from exactly this punctuation. That is the cost of keeping a value in
clear. None of the 36 secret samples is newly kept by any of them, because
the token-shape and entropy layers redact them first. So `~` and `^` are
not added to the class. They are admitted only in their git position: an
enumerable ref followed by `~n` or `^n` operators (`HEAD~1`, `HEAD^2`,
`HEAD~2^2`). That still keeps `qwerty~123`, which has the same shape as
`main~123`, and rejects `p^ssw0rd`. Globs stay hashed, so the corpus's one
remaining capture-limited slot is a search pattern, `*.ts`. That slot is
free text by declaration and has no deny probe. Note that the class
already kept `P@ssw0rd`, as `@` is in it: a short, low-entropy password
under an innocent key is kept in clear. The README's redaction paragraph
names it as the concrete example. It is the entropy ceiling (above) in one
value, and it is not closed by more shape analysis.

In a path, the test is applied per segment and only failing segments are
replaced, because a path is the input to path constraints and one random
directory name (the macOS per-user temp folder `/var/folders/<random>/T`)
otherwise destroyed every path recorded under it. The same applies per label
to a URL host. Key-name and token-shape matches still redact the whole value.

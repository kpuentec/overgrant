# Threat model

Ported from DESIGN.md section D3, with the status of each item in this
version (M0 to M2) and one requirement D3 did not have, on the benchmark
(M5). Where this file and DESIGN.md disagree, DESIGN.md is authoritative
and this file is wrong.

Status labels: **implemented** (in this version, with tests), **partial**,
**deferred** (a later milestone), **not addressed**.

## What the tool detects

**Over-provisioned servers.** The gap between granted and exercised, per
binding, at tool and argument level. This is the primary output.
*Implemented at tool level, and at argument level as evidence (argument keys,
distinct values per slot, optional keys never passed). Argument-level
policy is M4.*

**Unexercised destructive capability.** Granted tools never called, ranked by
a judgement from tool name and schema that the server does not control, with
the server's annotations shown beside it as claims. Because `destructiveHint`
defaults to true, a server that annotates nothing is declaring everything
destructive, so the annotation cannot be the ranking signal.
*Implemented.*

**Mid-session tool injection.** Detected by comparing successive
`tools/list` results. The `list_changed` notification corroborates but is not
relied on, since in the current protocol it reaches only clients that
subscribed.
*Implemented: within-session changes are reported as a rug-pull signal at
high severity, with whether a notification was seen.*

**Changed tool definitions.** A description or schema that differs from the
one fingerprinted at derivation, which is how a tool-poisoning payload would
arrive after approval.
*Partial: per-tool fingerprints (name, description, schema, annotations) are
recorded and changes between sessions are reported and graded as update or
rug-pull signal. Comparison against a derivation-time fingerprint needs a
policy, which is M4.*

**Suspicious first-seen descriptions.** Invisible or bidirectional Unicode,
phrases from a fixed catalogue of instruction-like text, references to other
servers' tools, unusual length. Heuristics, labelled as such.
*Deferred. Descriptions are recorded in full so this can be computed later
from existing logs.*

**Reverse-direction requests.** A server that answers a tool call by requiring
input from the client (modern era, `input_required`), recorded with the kinds
requested, and server-initiated requests from legacy-era servers.
*Implemented, both channels.*

**Annotation mismatches.** A tool claiming to be read-only whose name or schema
suggests writing.
*Implemented, for `readOnlyHint=true` against a write, destroy or execute
judgement, and `destructiveHint=false` against a destroy or execute
judgement.*

## What the tool does not detect

It does not detect misuse inside a permitted call. It does not see what a call
returns, so it cannot detect a permitted read that delivers objects outside
the grant (OverReach, arXiv:2612.04826). It does not see what a server
does with the arguments it receives: a server with few, innocuous tools
can still send data to a third party, and the proxy sees the call, not the
server's own network traffic (LIMITATIONS.md, "What a server does with
what it receives"). It does not constrain free-text
arguments, which remain a channel for exfiltration to any allowed tool that
accepts them. It cannot tell a server whose code changed from one whose code
did not if the tool list is the same. It does not see servers reached over
HTTP in the first version. It does not defend against a compromised client or
a second configuration entry that reaches the same server without the proxy.

It offers no protection during recording. While it records, the agent holds
everything the server grants and every byte is forwarded.

## Threats against the tool

The recorder sits on the stream that carries every argument of every tool
call.

**The log as a target.** An attacker who reads the session directory learns
which servers and tools the user's agents use, the file paths and hostnames
they touch, the timing of their work, and whatever secrets redaction missed.
Session directories are created with mode 0700 and files with 0600 (set
explicitly, not left to umask, and tightened on an existing directory),
results are never stored, and the default capture level stores no free text.
This limits the loss. It does not make the directory safe to share or back up
carelessly.
*Implemented. The raw capture level does not exist in this version.*

**The log records attempts, not only accesses.** A call's arguments are
captured when the request passes, before the outcome is known, so the log
holds the paths and hosts of calls that failed as well as those that
succeeded: a read of `/etc/hosts` the server refused is in the log as
`/etc/hosts`. An attacker reading the log learns what the agent tried to
reach, not only what it reached, and that includes paths an injection
steered it toward and paths the server's own access controls denied. The
report excludes failed calls from argument evidence; the log does not.
*By design: dropping arguments once the outcome is known would need the
recorder to buffer each call until its response, and the attempt itself is
evidence (calls to tools not on offer are reported from it). The same file
modes and the same redaction apply as to every other argument.*

**Policy poisoning during recording.** A malicious server cannot make calls,
but it can return content that induces the model to make them, and calls made
during recording become evidence. An injection that causes a destructive call
in two sessions can earn that call a place in the policy. The cross-session
gate raises the cost, the destructive-tool review flag forces a human look,
and the policy document shows the evidence for each grant. The residual risk
is that a patient attacker's induced behaviour is indistinguishable from the
user's own.
*Partial. The cross-session gate and the evidence per grant are built
(M4). The review flag is applied when enforcement starts (M7): an allowed
tool judged destructive stops `overgrant enforce` unless
`--approve-destructive` is given.*

**Log tampering.** An attacker who can write to the session directory can add
observations and so widen the next derived policy. Such an attacker already
runs as the user. Out of scope; review of the derived policy is the only
control.

**Parser differentials.** The proxy and the server each parse the same bytes.
If a frame has a duplicate key, or a tool name that differs from an allowed
one only in a look-alike character, two parsers can disagree about which tool
is being called; under enforcement a disagreement is a bypass. Under
enforcement, any frame the proxy cannot parse unambiguously is refused, and
tool names are compared byte for byte.
*Partial. In record mode the recorder refuses to interpret frames with
duplicate keys (compared after unescaping), invalid UTF-8 or invalid JSON,
and records them as malformed; they are still forwarded, because record mode
must not change the stream. Under enforcement (M7) such frames are
refused: invalid UTF-8 or JSON, duplicate keys, batches, oversized
frames, and a tools/list naming one tool twice. Tool names are compared
as exact strings, and a look-alike is a different tool. Tested, with the
fixture's duplicate-key frame and a Cyrillic look-alike name.*

**Hostile frames.** A very large or malformed frame aimed at the recorder. The
forward-first design means the passthrough does not depend on the parser. The
recorder caps what it will parse and records the rest as an oversized frame,
without truncating what it forwards.
*Implemented. Cap: 8 MiB per frame; beyond it bytes are counted and not
buffered. Tested at 1 MB, 16 MB, with invalid UTF-8, one byte at a time and
with a recorder that throws or hangs.*

**Terminal injection.** Tool names and descriptions are server-controlled
text that `report` prints. Control characters and escape sequences are
stripped before printing.
*Implemented, also for serverInfo, argument key names, schema-derived
reasons and client-reported names. Bidirectional overrides are removed as
well. `--json` output is escaped by JSON encoding instead.*

**The tool's own supply chain.** The wedge line runs this package on every
launch. The printed line pins the version, each dependency is justified in
its commit, and the dependency count is kept small because each one runs on
this stream.
*Implemented. Runtime dependencies: zero.*

**Exported policies failing open.** A consumer using a stock JSON Schema
validator ignores extension keywords. Every restricting extension keyword is
paired with a standard keyword.
*Deferred (M4, and the Rego exporter).*

**Failure modes.** If the recorder fails while recording, the proxy keeps
forwarding, since recording must never break the client. If the enforcer
fails while enforcing, the proxy stops forwarding. A control that fails open
is not a control.
*Recording half implemented: setup failure, write failure, internal
exceptions, a recorder that never resolves, and a recorder that mutates its
input all leave forwarding byte-identical (tests 13 and the M1 failure
tests). The recorder writes nothing to stderr, which belongs to the server.
Enforcing half implemented (M7): a gate that throws stops forwarding in
both directions, stops the server and exits 70, while a recorder that
throws under enforcement still leaves enforcement and forwarding running.
Both are tested. Enforce parses before forwarding and forwards permitted
frames as their original bytes (IMPLEMENTATION.md, byte transparency).*

**A server that accepts calls outside its declared schema.** Not in D3.
The project treats server annotations (`destructiveHint`, `readOnlyHint`)
as untrusted claims: they are shown, never acted on. It does trust server
schemas in one place. Corpus probe adequacy (CORPUS.md section 5) counts a
widening of an expected policy as inapplicable when the server's own
`inputSchema` already rejects everything the widening admits: dropping a
`required` key the server also requires, removing a `type` the server
declares. No probe tests those widenings. A server whose handler accepts
what its schema forbids, a number where it declares a string or a call
missing a required key, would honour calls that no probe in the corpus
checks a policy denies. 129 of the 130 inapplicable widenings in the corpus
rest on this. The asymmetry is deliberate: an annotation is a claim about
behaviour with no mechanism behind it, while a schema is published for
clients to validate against and is the server's contract. It is still a
trust assumption, and a policy derived by this tool repeats the server's
constraints only where the trace shows them.
*Accepted for the corpus, counted separately in `overgrant score`. Not yet
tested against any real server's handler.*

**Recorder denial of service by synchronous work.** Not in D3. A recorder bug
that loops synchronously would block the event loop and therefore
forwarding, because both run on one thread. Per-chunk work is bounded
(linear framing, parsing capped at 8 MiB) but nothing enforces that bound.
*Not addressed. Moving the recorder to a worker thread would close it; see
IMPLEMENTATION.md, byte transparency.*

## Requirement on M5: the benchmark runs untrusted code

D3 is about the recorder on a user's machine. The benchmark (M5) is a
different exposure that D3 does not cover: it launches third-party packages
from the registry, which means executing arbitrary install scripts and server
code chosen by strangers, thousands of times, on the measurement machine.

M5 must therefore run every launched server inside container isolation with:

- no host mounts (no home directory, no source tree, no SSH agent or Docker
  socket, no credentials of any kind);
- no network access except to the package registry needed to install it,
  and nothing on the host's local network;
- a wall-clock timeout per server, after which the container is killed;
- a fresh container per server, so one package cannot persist into the next.

FEASIBILITY.md recommends remote `tools/list` enumeration over HTTP as the
primary benchmark path because it launches no third-party code. That
recommendation stands; the isolation requirement applies to the stdio path.

## Met in practice: a plaintext credential on the maintainer's own machine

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

**Why it matters for this threat model.** This is the shape of threat the tool exists for,
met in practice rather than in a corpus. An agent with a broad grant (a
filesystem server rooted above a single project, or a shell) can read any
file under its root. Reading a `.git/config` is a permitted call, which
is listed above as something the tool does not detect, so a
credential there leaves through an ordinary read. The task here needed
one fact per repository (host, owner, date). The grant reached everything
the repositories hold, and the over-grant was not hypothetical: it
delivered a credential, and only that credential's age made it harmless.
overgrant's answer is the one in this repository. Record what the agent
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

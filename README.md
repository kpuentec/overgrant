# overgrant

An MCP server grants an agent every tool it lists. The agent usually needs a
few of them. Overgrant sits between an MCP client and a stdio server,
records which tools the agent actually calls and with what kinds of
arguments, reports what it was granted and never used, and derives the
narrower policy the evidence supports.

## The problem

A filesystem server offers reading, writing, moving and deleting. A coding
agent configured with it may only ever read files under one directory. The
grant is the server's whole tool list; the need is a small part of it, and
nothing in the client tells you which part. The gap between the two is
standing permission that a prompt injection, a confused model or a later
malicious server update can use.

It turned up on the maintainer's own machine while this project's
dogfooding was being set up. A survey that needed one fact per repository,
a remote's host and owner, listed the remotes, and one remote URL carried
a GitHub token in plain text. The task needed two strings; the grant
reached the whole git config, and the token came with it. It had expired
months before and was never used, which was luck, not design (docs/THREAT_MODEL.md, "Met in
practice").

Overgrant measures that gap from what the agent does, not from what the
server says about itself. Server annotations such as `readOnlyHint` are
recorded and shown, but only as claims. The specification says so itself:

> NOTE: all properties in `ToolAnnotations` are **hints**. They are not
> guaranteed to provide a faithful description of tool behavior (including
> descriptive properties like `title`). Clients should never make tool use
> decisions based on `ToolAnnotations` received from untrusted servers.

## What it does

- **Records.** `overgrant record` wraps a stdio server. It is
  byte-transparent: everything client and server send each other is
  forwarded unchanged, before the recorder parses anything, and if
  recording fails, forwarding continues. Sessions go to
  `~/.overgrant/sessions/` (or `$OVERGRANT_HOME/sessions/`), one JSONL file
  per server process, directory mode 0700, files 0600.
- **Reports** per binding, a (profile, server) pair: tools granted against
  tools exercised (called successfully at least once); the unexercised
  tools ranked by a judgement from each tool's name and input schema, with
  the server's annotations beside them as claims; calls to tools the
  server never offered, labelled near miss (suggesting hallucination),
  unrelated (suggesting probing) or vanished; changes to the tool surface,
  graded update or rug-pull signal; and per exercised tool, its argument
  slots, distinct values, and optional keys never passed. The ranking
  cannot use annotations: the protocol defaults `destructiveHint` to true,
  so a server that annotates nothing has declared every tool destructive,
  and one that annotates is grading itself.
- **Derives a policy** from the recorded sessions: deny by default, a tool
  allowed only after a successful call while on offer, each value slot a
  literal set unless the evidence earns a path prefix or a numeric range.
  Each constrained slot carries a confidence rank (settled, mixed, all
  new, unrated), which is an order and never a probability, and its next
  tighter and looser alternative.
- **Enforces** a policy (`overgrant enforce`): the server's tool list is
  cut to the allowed tools before the client sees it, each allowed tool's
  schema is narrowed to its derived constraint, every call is checked, and
  a refused call is answered with the rule that refused it. If the
  enforcer fails, forwarding stops.
- **Scores policies** against a public corpus of recorded cases, and says
  how often a derived policy is wrong in each direction.
- **Shows it in a browser**: `viewer/overgrant-viewer.html` is one static
  page that computes the report, status and policy from session files
  dropped on it, with the CLI's own modules. Nothing leaves the browser.
  Its Content-Security-Policy forbids every network request and every
  script but its own.

### Enforcing a policy

`overgrant enforce` runs the server behind a policy, read from a file
(`--policy`) or derived from a binding's recorded sessions (`--binding`).

**It filters at `tools/list`, not only at call time.** Before the server's
tool list reaches the client, every tool the policy does not allow is
removed. This is strictly stronger than refusing calls after the fact,
because call-time checking is kept and filtering adds to it. Every call is
still decided, so anything post-hoc denial would refuse is still refused.
On top of that, a tool the model never sees is not in its context. Its
description, the tool-poisoning channel, is never read. It cannot be the
target an injection steers the model towards by name, and the model plans
its work with the tools it actually has, instead of reaching for one and
learning from a refusal that it is gone.

**It narrows the schema too.** Each allowed tool's `inputSchema` is
replaced by its derived constraint, with the server's descriptions kept.
The model reads `path: one of /w/app/src/a.ts, /w/app/src/b.ts` where it
reads the tool's interface. This is the second of docs/DESIGN.md A2's reasons
for writing constraints as a JSON Schema subset.

**It fails closed.** If the recorder fails, forwarding continues, as in
record mode. If the enforcer fails, the proxy stops forwarding in both
directions, stops the server and exits with status 70. A control that
fails open is not a control.

**Forward-first does not apply.** The recorder forwards every byte before
parsing anything. An enforcer cannot: it has to parse a frame to decide
it. What carries over is that a permitted frame is forwarded as its
original bytes, never re-serialised from what the parser understood. The
only bytes enforce writes itself are filtered `tools/list` results and its
own error replies to refused requests (docs/IMPLEMENTATION.md, byte transparency).

**It refuses what it cannot parse unambiguously.** That covers invalid
UTF-8 or JSON, a duplicate key, a batch, an oversized frame, and a
`tools/list` naming one tool twice. Tool names are compared exactly,
never normalised, so a name with a look-alike character is a different,
unlisted tool. A call made before any `tools/list` has been seen is
refused, because the tool's definition cannot yet be checked. An allowed
tool whose definition (name, description, schema, annotations) has
changed since the policy was derived is hidden and refused until
reviewed (docs/DESIGN.md B3).

**It will not start on a policy that is not ready.** A pending slot stops
it unless `--resolve-pending-to-literal` resolves each to its literal set,
the always-available smallest candidate. A grant of a tool judged
destructive stops it unless `--approve-destructive`, because a destructive
grant learned from a recording may be an attack the recording captured
(docs/DESIGN.md D2). A policy derived from a binding that pools several working
directories is over-granted by design and should not be enforced.

**Refusals become a review queue.** A refused call is recorded with
outcome `refused` and the rule that denied it. `report` lists refusals as
a review queue, each with the smallest change that would admit it: a
literal value added, a key allowed, a tool allowed. That is the widening
direction, and it is a review aid that is never applied automatically.

### What gets recorded

For each session: the binding and the inputs it was derived from, the
launch command with secrets redacted, the protocol handshake (either era),
every complete `tools/list` result including descriptions, schemas and
annotations, every tool call and its outcome, tool surface changes,
`list_changed` notifications, server-to-client requests, and frames that
could not be parsed.

For each tool call argument, the key, JSON type and a shape class are kept.
The value itself is kept only for paths, numbers, booleans and short
enumerable strings. URLs keep scheme and host only. Free text, long strings
and anything that looks secret are stored as a keyed hash and a length.
Tool results are never stored, only the outcome and the result's content
block types and sizes. Environment variables are never recorded.

## See it run

![overgrant in a terminal: wedge prints a config edit, record is shown to be byte-transparent, report shows 18 tools granted and 2 exercised, policy shows each slot with its alternatives, and enforce --dry-run logs two calls it would refuse](demo/overgrant-demo.svg)

Every command shown was run, as shown, by `npm run demo` (`demo/build.ts`)
against the corpus case `headline-2-of-18`: a real recording through the
real filesystem server, with invented files. The output is what the
commands printed, except that the session store's temporary path is shown
as `~/.overgrant`. `overgrant` there is this repository at `v0.1.0`, which
packs byte-identical to the published `overgrant@0.1.0`. Typing speed and
pauses are synthetic. `demo/overgrant-demo.cast` is the same recording in
asciicast v2, for `asciinema play`.

## Measured

### The headline: servers declare 15.5 to 23 tools; the recorded sessions use about 2

**Declared.** In the benchmark's four heads, the median server that listed
its tools declares **15.5 to 23 tools**: PyPI 15.5 and 23, npm 16 and 17,
for the primary and MCP-primary heads (bench/RESULTS.md section 3.1). That
is the declared surface, read from `tools/list` alone, never usage. The
heads are *MCP servers attached to the most-installed packages*, not the
most-installed MCP servers, because a download count cannot separate a
library install from a server install. They are the top 100 by downloads
on npm and on PyPI among credential-free, locally launchable registry
servers. Those servers are 27.7% of the registry, and nothing here
describes remote servers.

**Exercised.** In this project's corpus, the 11 recordings through the
real filesystem server (18 tools) exercise **1 to 3 tools each, median
2**. The 3 git recordings exercise 3 to 7 of 15. These are scripted tasks
run through the real servers with invented files, not free agent use. No
recording of real agent use with tool calls exists yet
(docs/OPEN_QUESTIONS.md, "What the dogfood frame can answer").

**Neither half stands alone.** The benchmark shows what servers offer and
cannot show what anything uses. The corpus shows use, but scripted, on
three servers. Together they show that the surfaces servers declare are
many times the size the recorded tasks needed.

The figures below are from `overgrant score` on the corpus in `corpus/`,
cases weighted equally, except where they are marked as the benchmark's.
docs/MEASUREMENTS.md has the account phase by phase, with each table as it
was measured.

### The corpus metric is value-slot over-grant

A value slot is an argument the agent actually passed: a path, a branch
name, a URL, a page size. That is where policies differ, and value-slot
over-grant (the share of must-deny probes on those slots that a policy
admits) is the headline. Key slots (an optional key never passed, a key the
server does not declare) and whole-tool slots (a tool never used) are
correctness indicators, not results: any closed, deny-by-default policy
denies them, so their over-grant is near zero for every sane policy, and
blending them in mostly counts how many unused tools the server has. A
filesystem case has sixteen of them beside two or three value slots.

### The generator

Policies derived from each case's training sessions, scored on its probes
and on its held-out session:

| Derived policy, 18 cases | Recall | **Over-grant, value** | Precision, value | Breakage, held-out (17 cases) | Held-out, above the 0.03 floor |
|---|---|---|---|---|---|
| literal (the floor) | 0.78 | **0.00** | 1.00 | 0.60 | 0.57 |
| prefix (counts at the gates) | 0.82 | **0.01**\* | 0.98 | 0.25 | 0.22 |
| tuned (Good-Turing 0.3, with ranges; the default) | 0.85 | **0.03**\*\* | 0.98 | 0.21 | **0.18** |

\* All from `named-files-not-a-prefix`, the case built to show a wrong
prefix. \*\* All from `discrete-ports-not-a-range`, the case built to show a
wrong range: 0.50 there, 0 in every other case. Both are evidence that the
metric can see the error, not estimates of how often it happens.

**Held-out breakage is reported against a floor of 0.03, not zero.** The
floor is what the best expected answer per case still pays when usage
moves (all of it in `multi-session-drift`, whose held-out session drifts
somewhere no training session went). No policy derived from the same
evidence can do better. The tuned generator is 0.18 above it, the literal
floor 0.57.

**On the corpus, the threshold is a limit, not a curve.** Every case trains
on exactly two session-days, the gate's minimum, so the prefix threshold
sweep has two points and its optimum sits at the minimum by construction.
That says nothing about whether a low threshold is good.

A separate, **synthetic** threshold-study set (study/threshold/, not part
of the scored corpus) trains on 3 to 6 session-days with varying child
counts, so the same sweep can draw a curve:

| Good-Turing threshold, **synthetic set** (144 generated scenarios) | Value over-grant | Held-out breakage |
|---|---|---|
| 0 (the gates alone) | 0.111 | 0.000 |
| 0.1 (the optimum) | 0.028 | 0.006 |
| 0.3 (shipped) | 0.002 | 0.103 |
| none (the literal floor) | 0.000 | 0.520 |

On synthetic traces the optimum moves away from the minimum, for counts as
well, so with more than two session-days the gate does work the evidence
supports. The shipped 0.3 sits on the conservative side, paying in
breakage where an agent re-reads files in a directory that should be a
prefix. Where the optimum falls depends on the mix of directory kinds,
which the generator chose, so the shipped threshold is not changed on
this evidence. study/threshold/README.md has the method and every point.

### Probe adequacy

**1.0: 519 of 519 applicable widenings of the expected policies are
caught by at least one must-deny probe.** The case checker enforces this
per case. Each constraint of an expected answer is widened in turn: a
denied tool allowed, a prefix moved one directory up, a value set or bound
removed, a set of paths generalised to the directory they share, the
argument object opened, a required key dropped. Each widening must let
through at least one probe the answer denies, or the case fails the
checker (docs/CORPUS.md section 5). That invariant is what makes a zero
over-grant mean something. A too-wide policy cannot score clean by widening
where no probe looks. A slot that carries a prefix or a range must also
have a deny probe. 178 widenings are skipped because the server's own
schema rejects what they would admit, which trusts the schema (see
Limitations).

### The benchmark's pre-registered prediction failed

The benchmark classifies why servers fail to start. Its rules were written
from PyPI's failures. Before any npm server ran, they were frozen, and a
prediction was fixed in bench/METHODOLOGY.md: if the rules generalise,
npm's unclassified share (`other`) is comparable to PyPI's 8.3%, at most
twice it, with a one-sided Fisher exact test not finding it larger.

**It failed.** npm's `other` was **23 of 38 failures, 60.5%** (95% Wilson
interval 44.7 to 74.4%), with **p = 1.8 × 10⁻⁶**. The rules describe PyPI
and do not generalise. Rules extended afterwards from npm's own failures
still leave 34.2% unclassified (p = 0.007), and that figure is post hoc, a
description and not a test. Silent exits did generalise (7.9% against
13.9%, p = 0.89). So npm's failing servers left evidence as often as
PyPI's, and the rules did not read it. Every failure-class count in
bench/RESULTS.md carries this beside it.

### The corpus

- **18 cases, 15 of them real recordings, against 3 servers**:
  `@modelcontextprotocol/server-filesystem` 2.5.0 (18 tools), and from PyPI
  `mcp-server-git` 2026.12.18 (15 tools) and `mcp-server-fetch`
  2026.12.18. Two cases ran a test server serving a captured real tool
  list, and one, `discrete-ports-not-a-range`, is synthetic. The files and
  values in every case are invented. A nineteenth case, docs/DESIGN.md A3's
  worked example, validates the scorer and is excluded from every
  aggregate.
- **Non-uniqueness: 8 of 18 cases (0.44) have more than one acceptable
  answer at derivation time**, from the training sessions alone, and every
  one is literal versus prefix. Each declares all its answers and is
  scored under whichever the policy agrees with. In hindsight, with the
  held-out session in view, the corpus once counted 2 of 17: that figure
  made the expected answer the one that happened to work, and is kept only
  beside this one. Both describe how this corpus was authored, not MCP
  traces in general.

### Redaction: the entropy ceiling

The recorder redacts by key name, by token shape (prefixes checked against
vendor documentation), and as a backstop by entropy. **Entropy measures
randomness, not secrecy.** A random string that is not a secret cannot be
told from one that is: the macOS per-user temp folder name scores 4.24 bits
per character, above the weakest secret sample (3.92), and no threshold
separates them. Sparing the folder costs 6 of 28 secrets in reach.
Entropy is therefore never the reason a log is safe to share. It catches
some random-looking secrets that the other rules miss, and docs/IMPLEMENTATION.md has the
sweep.

### The benchmark (M5)

M5 measured what real MCP servers declare, from `initialize` and
`tools/list` alone. Each server ran in a container with no network, and
no tool was ever called. Every figure is in bench/RESULTS.md with its
denominator, and the method is in bench/METHODOLOGY.md, fixed before the
data. Besides the headline and the failed prediction above:

- **Funnel:** 296 servers attempted across both heads and ecosystems,
  and 191 listed at least one tool. Tool figures are over those 191, per
  head.
- **About half the most-downloaded packages are not primarily MCP
  servers:** 48 of the PyPI top 100 and 56 of npm's are. The 100th
  MCP-primary package sits at download rank 213 on PyPI and 187 on npm.
- **The hypothesis that libraries with an MCP server attached expose
  larger surfaces than purpose-built servers was refuted** pooled
  (medians 14.5 against 17, p = 0.83) and on PyPI. It was inconclusive on
  npm.
- **Annotations are claims.** 27.0 to 30.9% of tools per combined head
  carry neither `readOnlyHint: true` nor a `destructiveHint`, so they
  declare themselves destructive by the protocol's default. A read-only
  or non-destructive claim disagrees with the tool's name and schema, as
  overgrant's heuristic judges them, for 12.8 to 17.6% of tools.
- **57.5 to 67.6% of input schemas accept keys they do not declare.**
- **Injection indicators matched 8 tools, and every one was read.** None
  appears malicious. One instructs the model to withhold information
  from the user, and two steer which tool the model calls.

## How to run it

Requires Node 20 or later. overgrant is on npm and has no runtime
dependencies; `npx` fetches it, so there is nothing to install.

Print the edit that puts the recorder in front of a server. This reads your
client's configuration and changes nothing:

```sh
npx -y overgrant@0.1.0 wedge --client claude-desktop
# or name the file:  npx -y overgrant@0.1.0 wedge --config ~/path/to/mcp.json
```

It prints, for each stdio server, the `command` and `args` lines to replace,
their replacement, and the lines that undo it. Make the edit yourself and
restart the client. A wrapped entry looks like this:

```json
"command": "npx",
"args": ["-y", "overgrant@0.1.0", "record", "--profile", "claude-desktop",
         "--server-id", "filesystem", "--", "npx", "-y",
         "@modelcontextprotocol/server-filesystem", "/Users/me/work"]
```

The version is pinned on purpose: an unpinned `npx -y overgrant` in a client
config would run whatever is published next, in front of your server, with
no review (docs/DESIGN.md).

Use the client normally. Then:

```sh
npx -y overgrant@0.1.0 status        # sessions and session-days per binding
npx -y overgrant@0.1.0 report        # granted against exercised
npx -y overgrant@0.1.0 policy        # the derived policy (--json for the document)
```

When a policy looks right, check it before trusting it. **The first step is
always a dry run**, which forwards everything unchanged and records what it
would have refused:

```sh
npx -y overgrant@0.1.0 policy --json > policy.json   # review it
# in the client config, in place of the record line:
#   npx -y overgrant@0.1.0 enforce --dry-run --policy /path/to/policy.json -- <server command>
npx -y overgrant@0.1.0 report                         # the REVIEW QUEUE shows what would have been refused
```

Then drop `--dry-run`.

Or open `viewer/overgrant-viewer.html` in a browser and drop the files
from `~/.overgrant/sessions` on it. It opens on an example, so it shows
something with no input.

```
overgrant record [--profile <label>] [--server-id <label>] -- <command> [args...]
overgrant report [--binding <id>] [--json]
overgrant enforce [--policy <path> | --binding <id>] [--dry-run] [--approve-destructive]
                  [--resolve-pending-to-literal] [--profile <label>] [--server-id <label>] -- <command> [args...]
overgrant status [--json]
overgrant policy [--binding <id>] [--phase literal|prefix|tuned] [--json]
overgrant wedge  [--client <name>] [--server <name>] [--config <path>] [--profile <label>] [--local]
overgrant score  [--case <name>] [--policy <name>] [--corpus <dir>] [--sweep] [--json]
```

To work on overgrant itself, run it from a checkout: `npm ci && npm run
build`, then `node dist/src/cli.js <command>`. `wedge --local` prints a
replacement that runs the checkout instead of the published package.
`npm test` builds and runs the tests; `npm run viewer` rebuilds the page;
`npm run demo` regenerates the demo above.

## Prior art

Deriving policy from observed calls is not new, and neither is doing it for
MCP.

- **MCPProxy** ships `mcpproxy access suggest` (merged October 2026), which
  reads refused calls from its audit log and proposes the change that would
  admit each. It works in the widening direction and never proposes removing
  a grant.
- **TensorGreed/l2m** merged a feature that suggests least-privilege rules
  from recorded calls. Its source has not been read for this project; this
  description comes from its pull request.
- **karanb192/mcp-least-privilege** has a script that turns a trace into a
  deny-by-default policy allowing only the tools that were used, which is
  narrowing. It grants on a single call, generalises every path to its
  top-level directory, lets failed calls grant, and trusts the server's
  annotations.
- **mcp-seatbelt** builds a behavioural baseline from audit logs for anomaly
  notes. It derives no policy.
- **AgentGuardian** (arXiv:2601.10440) learns argument patterns from staging
  traces with help from a language model. **MiniScope** (arXiv:2512.11147)
  mines permission hierarchies from past executions.
- The structural ancestors are `audit2allow` for SELinux and `audit2rbac` for
  Kubernetes, and the policy-mining literature from role mining through Xu and
  Stoller's attribute-based mining (IEEE TDSC 2014).

What this project adds: generalisation gated on evidence across
session-days, failed calls that grant nothing, annotations treated as
claims, ordered alternatives where the evidence supports more than one
answer, and a public corpus and scorer that report how often a derived
policy is wrong, against an irreducible floor. It uses no language model.
See docs/DESIGN.md and docs/CORPUS.md.

## Limitations

The short list. [docs/LIMITATIONS.md](docs/LIMITATIONS.md) has the long form:
how far the accuracy figures can be trusted, what the scorer cannot see,
and how to tell when a derived policy is wrong.

- **Enforcement covers tools only.** Resources, prompts and
  server-to-client requests pass through unchanged. It covers stdio
  servers only, and only a client that reaches the server through it.
  A client that sends calls before the `tools/list` answer arrives has
  them refused.
- **No protection during recording.** While it records, the agent holds
  every grant the server offers and every byte is forwarded. Overgrant
  describes behaviour for the next session; it is never a safeguard for
  the session it records.
- **A recorder stuck in a synchronous loop would block forwarding.**
  Forwarding happens before parsing, but both run on one thread. Per-chunk
  work is bounded (linear framing, parsing capped at 8 MiB), and nothing
  enforces that bound. Moving the recorder to a worker thread would close
  it; that is not done.
- **Policy poisoning during recording.** A malicious server cannot make
  calls, but it can return content that induces the model to make them,
  and calls made during recording become evidence. The cross-session gate
  raises the cost and the policy shows the evidence for every grant, but a
  patient attacker's induced behaviour is indistinguishable from the
  user's own.
- **Narrowing on absence removes rare legitimate operations.** A tool or
  value the agent needs once a quarter, and did not need while recording,
  is denied. Held-out breakage measures how often that bites on the
  corpus; on real use it is unmeasured until dogfooding traces exist.
- **Schemas are trusted where annotations are not.** Probe adequacy skips
  the 178 widenings a server's input schema already rejects. A server that
  accepts calls outside its declared schema makes those widenings real,
  and no probe would show it. The asymmetry rests on incentive (clients
  validate against schemas; nothing checks an annotation), not on proof.
- **Redaction misses things, by name.** `{"label": "P@ssw0rd"}` is recorded
  in clear: eight characters of the enumerable class under an innocent
  key, so it is kept as a short string. Under `password` it would be
  redacted. No threshold separates short passwords from the identifiers
  the generator needs. Paths, hostnames and anything else redaction missed
  stay in the log, and hashed values are keyed with a key stored beside
  it, so anyone who can read the log can test guesses. Treat the session
  directory as sensitive as the most sensitive thing any of your agents
  handles.
- It does not see what a call returns, so it cannot tell that a permitted
  read delivered something outside what you meant to grant. It does not
  constrain free-text arguments, which remain an open channel.
- Server identity is a hash of the launch command unless you give
  `--server-id`. Unpinned packages, wrapper scripts and mutable image tags
  change the server without changing the identity; ephemeral arguments
  such as a port change the identity on every launch, and `report` warns.
- It does not record servers reached over HTTP, and it does not cover a
  second configuration entry that reaches the same server without it.
- The destructiveness ranking is a word list over names and schema keys. A
  server can name a destructive tool innocently.
- Session-days count a client's start-up probe as a session (Claude Code
  connects twice per launch), so the observed line of the report can
  count high (docs/OPEN_QUESTIONS.md 2). The policy gates count only
  session-days with calls and are unaffected.

See docs/THREAT_MODEL.md for the full list.

## Documentation

- [docs/DESIGN.md](docs/DESIGN.md): the design, and the authority on every decision.
- [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md): byte transparency, where the build departs from the design, and measurements that code cites.
- [docs/LIMITATIONS.md](docs/LIMITATIONS.md): what it gets wrong, and how to tell.
- [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md): what it detects, what it does not, threats against it, and one met in practice.
- [docs/CORPUS.md](docs/CORPUS.md): the scored corpus, its probe catalogue and its rules.
- [docs/MEASUREMENTS.md](docs/MEASUREMENTS.md): the generator and scorer, phase by phase.
- [docs/FEASIBILITY.md](docs/FEASIBILITY.md): what was checked before building.
- [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md): what is not settled.
- [bench/METHODOLOGY.md](bench/METHODOLOGY.md): the benchmark's method, fixed before its data.
- [study/threshold/README.md](study/threshold/README.md): the threshold study on a synthetic set.

## Status

0.1.0 is published on npm, tagged `v0.1.0` here. M0 to M4 are
implemented: byte-transparent passthrough, recording, the
report, the corpus and scorer, and the policy generator. M6, the trace
viewer, and M7, enforcement, are implemented. M5, the benchmark, is
measured (bench/RESULTS.md); its narrative writeup is not written yet. The design and the reasoning behind every choice are in
docs/DESIGN.md; questions that need data are in docs/OPEN_QUESTIONS.md.

## License

MIT

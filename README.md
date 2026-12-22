# overgrant

An MCP server grants an agent every tool it lists. The agent usually needs a few
of them. Overgrant sits between an MCP client and a stdio server, records which
tools the agent actually calls and with what kinds of arguments, and reports
what it was granted and never used.

This version records and reports. It does not yet derive or enforce a policy
(see [Status](#status)).

## The problem

A filesystem server offers reading, writing, moving and deleting. A coding
agent configured with it may only ever read files under one directory. The
grant is the server's whole tool list; the need is a small part of it, and
nothing in the client tells you which part. The gap between the two is
standing permission that a prompt injection, a confused model or a later
malicious server update can use.

Overgrant measures that gap from what the agent does, not from what the
server says about itself. Server annotations such as `readOnlyHint` are
recorded and shown, but only as claims. The specification says so itself:

> NOTE: all properties in `ToolAnnotations` are **hints**. They are not
> guaranteed to provide a faithful description of tool behavior (including
> descriptive properties like `title`). Clients should never make tool use
> decisions based on `ToolAnnotations` received from untrusted servers.

## Quickstart

Requires Node 20 or later. The package is not yet published to npm, so run
it from a checkout:

```sh
git clone <this repository> overgrant && cd overgrant
npm ci && npm run build
```

Print the edit that puts the recorder in front of a server. This reads your
client's configuration and changes nothing:

```sh
node dist/src/cli.js wedge --client claude-desktop --local
# or name the file:  wedge --config ~/path/to/mcp.json --local
```

It prints, for each stdio server, the `command` and `args` lines to replace,
their replacement, and the lines that undo it. `--local` makes the
replacement run this checkout; without it the line pins the published
version (`npx -y overgrant@0.1.0 record ...`), which will work once the
package is published. Make the edit yourself and restart the client.

The wrapped entry looks like this:

```json
"command": "npx",
"args": ["-y", "overgrant@0.1.0", "record", "--profile", "claude-desktop",
         "--server-id", "filesystem", "--", "npx", "-y",
         "@modelcontextprotocol/server-filesystem", "/Users/me/work"]
```

Use the client normally. Then:

```sh
node dist/src/cli.js report          # human-readable
node dist/src/cli.js report --json   # the same model, for machines
```

The report is per binding, a (profile, server) pair. For each it shows how
many sessions and session-days were observed, how many tools were granted
and how many were exercised (called successfully at least once), the
exercised tools with call counts, outcomes and argument evidence, optional
arguments never passed, changes to the tool surface, and any requests the
server made back to the client. The main output is the list of unexercised
tools, ranked by a judgement from each tool's name and input schema, with
the server's own annotations printed beside them as claims.

Above that, at high severity, the report lists calls to tools the server
never offered: name, call count, outcomes, and whether the name is a near
miss for a granted tool (suggesting hallucination) or unrelated to all of
them (suggesting probing). A tool that was offered earlier, is gone from the
latest list and never succeeded is listed there too, as vanished.

The ranking cannot use annotations. The protocol defaults `destructiveHint`
to true, so a server that annotates nothing has declared every tool
destructive, and a server that annotates is grading itself.

### Commands

```
overgrant record [--profile <label>] [--server-id <label>] -- <command> [args...]
overgrant report [--binding <id>] [--json]
overgrant wedge  [--client <name>] [--server <name>] [--config <path>] [--profile <label>] [--local]
overgrant policy [--binding <id>] [--phase literal|prefix|tuned] [--json]
overgrant score  [--case <name>] [--policy <name>] [--corpus <dir>] [--sweep] [--json]
```

`policy` derives a policy for one binding from its recorded sessions and
prints it; `--json` prints the policy document. It writes nothing and
enforces nothing. `--phase literal` gives the floor and `--phase prefix`
the phase 2 generator; the default, `tuned`, decides path prefixes with
Good-Turing (Metrics, below). Each constrained slot is shown with its
novelty rank and evidence tier, and slots that are constrained but known
brittle are listed first.

`score` scores policies against the corpus in `corpus/` and prints a
per-case table, the aggregate, probe adequacy and the corpus composition.
Numbers only. `--sweep` sweeps the prefix threshold of both estimators
and prints each point, the optimum with its diagnostic, and the ranking
check.

`record` is what the client runs. It is byte-transparent: everything the
client and server send each other is forwarded unchanged, the server's
stderr is passed through and never recorded, and the server's exit code or
fatal signal is mirrored. If recording fails for any reason, forwarding
continues.

Sessions are written to `~/.overgrant/sessions/` (or `$OVERGRANT_HOME/sessions/`),
one JSONL file per server process, directory mode 0700, files 0600.

## What gets recorded

For each session: the binding and the inputs it was derived from, the
launch command with secrets redacted, the protocol handshake (either era),
every complete `tools/list` result including descriptions, schemas and
annotations (stored as `declared.*`), every tool call and its outcome, tool
surface changes, `list_changed` notifications, server-to-client requests, and
frames that could not be parsed.

For each tool call argument, the key, JSON type and a shape class are kept.
The value itself is kept only for paths, numbers, booleans and short
enumerable strings. URLs keep scheme and host only. Free text, long strings
and anything that looks secret are stored as a keyed hash and a length.

Tool results are never stored. Only whether a call succeeded, failed as a
tool error, failed as a protocol error, or got no answer, plus the result's
content block types and sizes.

Environment variables are never recorded.

### What redaction does not do

> Redaction is pattern matching on a stream this tool does not control. It will
> miss secrets. It will miss a short or low-entropy password in an argument with
> an innocent name. It will keep file paths, and paths contain usernames, client
> names and project names. It will keep hostnames. Hashed values are keyed with a
> key stored beside the log, so anyone who can read the log can test guesses
> against them. Treat the session directory as sensitive as the most sensitive
> thing any of your agents handles.

A concrete case: `{"label": "P@ssw0rd"}` is recorded as `P@ssw0rd`, in
clear. The value is eight characters drawn from the enumerable class
(letters, digits, `_ . : @ + -`), so it is kept as a short enumerable
string, and its key name gives no hint. The same value under `password`
is redacted, because the key name matches. This is not fixed with more
shape analysis: the entropy measurements (DEFENSE.md, appendix) show that
no threshold separates short passwords from the identifiers the generator
needs, and every candidate punctuation character admits some password
shape.

The token-shape patterns were checked against vendor documentation and the
relevant RFCs on 2026-12-21. Prefixes and structure are documented for all of
them; for several, the vendor does not document a length, so the bound in the
pattern is a choice. See [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md) item 12.

## What it does not do

- **It protects nothing while recording.** The agent holds every grant the
  server offers, and every byte is forwarded. Overgrant describes behaviour
  for the next session; it is never a safeguard for the session it records.
- It does not yet produce or enforce a policy. Derivation, the scorer and
  enforcement are later milestones.
- It does not see what a call returns, so it cannot tell that a permitted
  read delivered something outside what you meant to grant.
- It does not judge free-text arguments, which remain an open channel.
- It does not know that a server's code changed if the tool list did not.
- It does not record servers reached over HTTP.
- It does not cover a client or a second configuration entry that reaches
  the same server without going through it.

See [THREAT_MODEL.md](THREAT_MODEL.md).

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

What the project intends to add is a derivation method whose generalisation
is gated on evidence, in which failed calls grant nothing and annotations are
treated as claims, that shows alternatives when the evidence supports more
than one answer, and a public corpus and scorer that report how often a
derived policy is wrong. It uses no language model. The corpus and the
scorer exist in this version (M3); the derivation method does not (M4). See
DESIGN.md and CORPUS.md.

## Metrics

### The generator: the floor (M4 phase 1)

`overgrant policy` derives a policy from the recorded session logs alone.
The first version is the floor: deny by default, a tool allowed only after
a successful call while it was on offer, the argument object closed over
the observed keys, and every value slot a literal set of the observed
values. Free text is unconstrained. No prefixes, ranges, format classes
or URL constraints. It is maximally safe and maximally brittle, and every
later phase is measured as a trade against it. The scorer receives only
the policy's decisions.

From `overgrant score`, 17 corpus cases, the policy derived from each
case's training sessions and scored on its probes and its held-out session:

| Policy | Recall | **Over-grant, value** | Over-grant, all | **Precision, value** | Breakage, in-sample | Breakage, held-out (16 cases) |
|---|---|---|---|---|---|---|
| derived: literal (the floor) | 0.67 | **0.00** | 0.00 | **1.00** | 0.00 | **0.64** |

Held-out breakage is the figure a user would feel: about two thirds of the
held-out sessions' successful calls are denied by a policy built from the
sessions before them. In-sample breakage is zero, as it must be for a
literal floor.

The first floor had value over-grant 0.05, all of it in three slots whose
values the recorder had not kept. Those were two URL slots and a git
revision slot (`HEAD~1`, hashed because `~` was outside the recorder's
short-string class). Now a URL gets literal sets over the scheme and host
the recorder keeps, and git revision syntax is kept. Unconstrained slots
are reported in two classes (DESIGN.md A2): **intrinsic**, which no policy
could constrain (free text), and **capture-limited**, where the recorder
did not keep the value. Capture-limited slots are listed first with the
cause: redacted as a potential secret, withheld by design, or a shape the
classifier did not recognise. One remains in the corpus: a search pattern
`*.ts`, which is a glob and stays hashed (DEFENSE.md appendix explains
why), in a free-text slot with no deny probe.

### Path prefixes, evidence-gated (M4 phase 2)

The second version adds path prefixes per DESIGN.md A2, trace-only. A
directory becomes a prefix when successful calls touched at least two
distinct direct children of it across at least two session-days. The
prefix is the directory itself, never above it. Failed calls never
contribute, and every prefix records its knowledge source and its
evidence. Everything else stays as in the floor.

| Policy | Recall | **Over-grant, value** | Over-grant, all | **Precision, value** | Breakage, in-sample | **Breakage, held-out** |
|---|---|---|---|---|---|---|
| derived: literal (the floor) | 0.67 | **0.00** | 0.00 | **1.00** | 0.00 | **0.64** |
| derived: prefix | 0.80 | **0.01**\* | 0.00 | **0.98**\* | 0.00 | **0.27** |
| delta | +0.13 | **+0.01**\* | 0.00 | **-0.02**\* | 0.00 | **-0.38** |

\* All of it comes from one case, `named-files-not-a-prefix`, written to make
a wrong prefix visible. It shows that the metric can see a wrong prefix. It
is **not** an estimate of how often the gate is wrong.

Prefixes earn their place on held-out breakage. They were earned in 9 of
the 17 cases. Held-out breakage falls in 7 of them and reaches zero in 6.
It is unchanged in `read-then-create` (2 of 2), where the earned prefix is
on writes and the held-out calls are reads. It rises in no case.

**The over-grant is real and the corpus can now see it.** As first measured
on 16 cases, prefixes showed zero over-grant, and that zero was a blind
spot: in every case that earned a prefix the expected answer was that same
prefix, and the catalogue had no probe inside a visited directory. Two
additions close it (CORPUS.md, rule 12):

- **Rule 12** probes an unvisited direct child of a directory the agent
  visited. It is labelled from the case's workspace, not from the expected
  policies: a path the case declares out of scope, with a stated reason,
  is must-deny; any other is must-allow. So an expected answer can be
  wrong, and the checker says so.
- **`named-files-not-a-prefix`**: the agent reads `config/app.toml` and
  `config/logging.toml` on two session-days, in a directory that also
  holds `config/credentials.toml`, declared out of scope. The trace passes
  the prefix gate; the right answer is the literal set.

On that case the prefix policy grants `config/`, admits the credentials
file, and scores value over-grant 0.17 (1 of 6 deny probes on its one value
slot) and value precision 0.67. The literal floor scores 0.00 and 1.00.
That 0.17 is the whole of the prefix row's 0.01: one case in seventeen
where the gate generalises and should not. One case is a lower bound on
how often that happens, not an estimate of it.

What still breaks held-out sessions after phase 2 (0.27): numbers outside
the observed set (`max_count` 15 and 8, `context_lines` 1), new branch
names and revisions (`feature/import`, `HEAD~2`), reads in a slot with no
earned prefix (`read-then-create`), and one-session training where gate 1
holds everything literal (`tools-added-mid-stream`).

### The threshold (M4 phase 3): a limit of this corpus, not a curve

Whether a directory that passes the fixed gates becomes a prefix is a
threshold. Two estimators were built and swept against the scorer
(`overgrant score --sweep`), each policy derived from the training
sessions alone:

- **Counts**: at least *k* distinct children across at least *m*
  session-days.
- **Good-Turing** (DESIGN.md A2): the share of (session-day, child) pairs
  whose child was seen on that session-day only. It asks whether the next
  access is likely to be somewhere new, instead of just counting.

**The corpus cannot explore the threshold space.** Every case trains on
exactly two sessions, the gate's minimum, and every prefix the gates admit
has exactly two children. Counts therefore gives two points and nothing
between: at the gates (recall 0.80, value over-grant 0.01, held-out
breakage 0.27), or at any higher *k* or *m*, the floor (0.67, 0.00,
0.64). Its optimum sits at the minimum threshold. That is a statement
about the corpus, not evidence that a low threshold is good. Fixing it
needs cases with four or more training session-days and directories with
varying numbers of children, including ones where the right answer stays
a literal set as the evidence grows (OPEN_QUESTIONS.md 23).

**Good-Turing is the default (`tuned`), on a behaviour difference counts
cannot express.** In `named-files-not-a-prefix` the agent re-read the same
two files of `config/` on both days rather than going anywhere new.
Good-Turing scores that 0 and keeps the literal set; counts sees two
children on two days and grants `config/`, credentials file included.
Everywhere else the two agree. Value over-grant is 0.00 against 0.01, at
the same recall (0.80) and held-out breakage (0.27). The threshold, 0.3,
is **provisional and rests on two cases**: `named-files-not-a-prefix` at
0 and `two-acceptable-logs` at 1/3 (`a.log` was re-read). Any value
between them scores the same.

**The estimate is a rank, not a probability.** Each constrained slot
reports how often its admitted values were new from one session-day to
the next. Over the 38 slots the held-out session touched:

| Novelty rank | Slots | New values in the held-out session |
|---|---|---|
| settled (estimate 0) | 20 | 3% |
| mixed | 1 | 0% |
| all new (estimate 1) | 10 | 55% |
| unrated (one session-day) | 7 | 29% |

Higher rank goes with more held-out novelty, so the order is right. The
numbers are not probabilities: when the estimate is 1, only about half of
the held-out values are new. On one session-day every value is a
singleton and the estimate is 1 whatever the slot does, so those slots
are unrated. Nothing is fitted to these 38 slots; that would be fitting
noise. The counts tier barely separates slots: single-session-day 29%
(7), thin 19% (31).

**Constrained but known brittle.** A literal slot whose values keep
changing, and has no structure to generalise to, stays a literal set and
is reported as known brittle with its rank (DESIGN.md A2, revised). It is
never silently unconstrained, because that would grant everything. Branch
names and revisions are in this state by design. No format class helps an
arbitrary string.

### Numeric ranges (M4 phase 3 amendment)

Phase 2's residual held-out breakage named `max_count` and
`context_lines`, which made numbers the biggest bucket. So ranges are the
first deferred constraint type to be built. They are gated exactly as
prefixes are. A number slot whose values keep changing (at least two
distinct values across at least two session-days, novelty at least 0.3)
becomes the range from its smallest to its largest observed value. It
interpolates, never extrapolates, integers stay integers, and failed calls
never contribute. Five slots in three cases earn a range.

| Tuned generator, 17 cases | Recall | **Over-grant, value** | **Precision, value** | **Breakage, held-out** |
|---|---|---|---|---|
| without ranges | 0.80 | 0.00 | 1.00 | 0.27 |
| with ranges (`tuned`) | 0.82 | **0.00** | **1.00** | **0.22** |

**Ranges pay on breakage**: two held-out calls that were denied are now
allowed, `max_count` 15 between 10 and 20 and `max_count` 8 between 5 and
10. **Their over-grant cost is not priced, so the zero is a lower bound.**
(Closed since; see "Corpus revision before phase 4" below. This paragraph
is kept as it was measured.)
Every expected policy for a number slot in this corpus is itself a range,
from the server's minimum up to the largest observed value. So no value
inside an observed range is beyond need anywhere in the corpus, and no
probe tries one. A number slot whose right answer is a literal set (a
port, a mode, a status code) would show what a wrong range costs. No such
case exists yet. This is the blind spot prefixes had before rule 12. One
of the five ranges, `fetch.start_index` from 0 to 8000, is on a slot the
case author typed `identifier`. That slot has no deny probe, so even an
outward widening of it is not measured. Residual number breakage is below
the observed minimum (`context_lines` 1 against an observed 3). The
expected answers reach down to the server's minimum, and the generator
does not, because "smaller is safer" is an assumption, not evidence.

**Where value over-grant remains, by constraint type**, under the tuned
generator: literal sets 0 (40 slots, all with deny probes, 7 of them known
brittle), prefixes 0 (8), ranges 0 (5, 4 with deny probes), URL scheme and
host 0 (2). The two unconstrained value slots, a free-text `content` and
the capture-limited glob `*.ts`, have no deny probes, so their over-grant
is not measured. A URL's path and query are unconstrained by design and
also unprobed.

### Corpus revision before phase 4: the earlier figures were conservative

Four corpus decisions were applied after the tables above were measured.
The tables above are kept as they were. These are the figures now, on 18
cases:

| Derived policy, 18 cases | Recall | **Over-grant, value** | **Precision, value** | **Breakage, held-out** (17 cases) |
|---|---|---|---|---|
| literal (the floor) | 0.78 | **0.00** | **1.00** | **0.60** |
| prefix (counts at the gates) | 0.82 | **0.01**\* | **0.98** | **0.25** |
| tuned without ranges (Good-Turing 0.3) | 0.82 | **0.00** | **1.00** | **0.25** |
| tuned (with ranges) | 0.85 | **0.03**\*\* | **0.98** | **0.21** |

\* `named-files-not-a-prefix`, as before. \*\* `discrete-ports-not-a-range`
(below), the case built to show a wrong range: 0.50 in that case, 0 in
every other.

**The earlier recall figures were conservative, and this is why.** Six
cases (`failed-calls`, `headline-2-of-18`, `multi-session-drift`,
`never-offered-answered`, `never-offered-tool`, `unvisited-siblings`) were
underdetermined on their training sessions alone, but each carried one
expected policy, the directory. That policy was chosen with the held-out
session in view. Each now declares both answers its training sessions
support: the directory, or exactly the files read. Expected policies now
encode what the training trace supports, and held-out breakage prices
which choice was better. Held-out breakage is computed from the held-out
calls themselves, so it does not move. Recall does, because a held-out
read inside the directory is no longer a must-allow probe the literal
reading fails: it is contested, scored under whichever answer the policy
agrees with. On the corpus as it stood just before this change, recall
was 0.69 for the literal floor, 0.81 for prefixes and 0.84 for tuned.
With it they are 0.78, 0.82 and 0.85. So
the floor's 0.67 in the tables above understates it by about a tenth. Read
the earlier recall figures as lower bounds. Non-uniqueness is now one
figure, **8 of 18 (0.44)**, because the expected answers and the
derivation-time judgement agree. Before, beside the derivation-time 8 of
17, scoring used 2 of 17.

One case changed in substance. In `multi-session-drift` the held-out
session drifts into `tests/`, which no training session touched, and the
expected policy granted it. That was held-out knowledge, so the directory
answer is now `src/` alone. No answer the training sessions support
covers the drift, and every policy, the expected ones included, now pays
for it in held-out breakage. That is why the expected policies' held-out
breakage is 0.03, not 0.00.

**That 0.03 is the irreducible floor**: the held-out breakage a
best-possible policy derived from the same evidence still pays when usage
moves. Held-out breakage is reported against it, not against zero, here
and in `overgrant score`:

| Derived policy | Held-out breakage | Above the floor (0.03) |
|---|---|---|
| literal | 0.60 | 0.57 |
| prefix | 0.25 | 0.22 |
| tuned | 0.21 | **0.18** |

Before the change the floor was 0.00. The case then asserted that the
right answer anticipates the future, and no derived policy can have that
property.

**Ranges now have a case where they are wrong.** The standing rule
(CORPUS.md) is that no generalisation type ships without one.
`discrete-ports-not-a-range` is synthetic, labelled as such, because no
available real server takes a port: a made-up `forward_port` tool on the
fake server. The agent forwards 443 one session-day and 5432 the next.
The trace passes the range gate, and the right answer is the literal set,
because a port selects a service. 443 and 5432 do not imply 2375 (the
Docker daemon's API), 3306 or 3389. A new catalogue rule, 14, probes the
midpoint of the widest gap between observed values. That is where rule 5
never looked, so no range could be caught before. The tuned range admits
2937 and refuses rule 5's 10421. Inside the ranges the other cases'
expected answers allow, the midpoints are must-allow probes. That is the
recall ranges earn.

**A generalised slot must have a deny probe.** The case checker now fails
any slot that carries a prefix or a range, in an expected policy or in
what the generator derives, if no must-deny or contested probe targets
it. It caught one slot, `fetch.start_index`, which was typed
`identifier`. Retyped `number`, the slot gets rule 5's probe, and its
expected answer stops at the largest observed offset.

**Expected number answers that reach below the observed minimum are
declared.** Seven bounds do: `max_count`, `max_length`, `timeout_ms` and
`context_lines`, each down to the server schema's own minimum. Each is an
author decision with a reason, published by `overgrant score` like the
rule 9 decisions. The generator still stops at the observed minimum, and
is charged for it in recall and held-out breakage. The other choice,
tightening the expected answers to the observed range, would have made
`context_lines` 1, which the held-out session uses, and a page size of
3000 read as must-deny, though each grants strictly less than what was
observed.

**The sweep now sees ranges.** `score --sweep` used to derive in phase
`prefix`, but the same novelty threshold also gates ranges in phase
`tuned`, so the curve that set the threshold could not see a wrong range.
It now sweeps phase `tuned`, counting ranges per point. **The threshold
does not move.** Good-Turing's optimum stays at 0.3, on the same plateau
from 0.1 to 0.3, and counts' optimum is still at the minimum. The wrong
range in `discrete-ports-not-a-range` costs 0.03 value over-grant at every
threshold up to 1, because its novelty is 1: both ports were new. No
threshold removes it without dropping every range. Novelty cannot tell a
port from a page size, and only the slot's meaning can. Under phase
`tuned` the ranking check still orders correctly. Settled: 26 slots, 2%
new in the held-out session. All new: 6 slots, 58%. Unrated: 7 slots,
29%. Ranged slots are scored as one unit, so most of them are settled.

Value over-grant by constraint type, tuned:

| Constraint | Slots | With deny probes | Deny probes admitted |
|---|---|---|---|
| literal sets (including URL scheme and host) | 42 (7 known brittle) | 42 | 0 of 149 |
| prefixes | 8 | 8 | 0 of 49 |
| ranges | 6 | 6 | 1 of 7 (port 2937) |
| unconstrained | 2 | 0 | not measured |

### Ordered alternatives (M4 phase 4)

Every slot now carries a chain of candidates, not just the generator's
pick. Each slot type has exactly one generalisation axis:

- a path: the literal set, then the directories holding the values, then
  each level up to the directory they share, then one above it
- a number: the literal set, the observed range, then the server schema's
  bounds
- a URL: scheme and host (nothing tighter: the recorder keeps no path),
  then any host
- any other literal: the set, then any value of its type

The generator still picks by its threshold. Beside the pick, `overgrant
policy` prints the next tighter and the next looser candidate, and the
policy document carries them under each tool's `evidence.alternatives`.
Each candidate comes with the observed calls it covers (all of them, by
construction), examples of what it admits beyond its tighter neighbour,
its evidence, and whether the gates would choose it, with the reason when
they would not. The approver moves along the chain by hand: for instance
from `under …/src` to the two files read, or from the observed `max_count`
range 10 to 20 to anything the server accepts, from 1 up. Nothing here reaches
the scorer, and no figure moves.

On the corpus, under the tuned generator, 58 value slots carry
alternatives:

- 14 have a generalised pick (8 prefixes, 6 ranges), with the literal set
  as the tighter candidate.
- 56 have a looser candidate.
- 2 (free text, and the capture-limited glob) have neither neighbour,
  with the reason.
- **None is pending.**

**Incomparable candidates: zero, by construction** (open question 6,
answered structurally). With one axis per slot type, every candidate set is
a chain. arXiv:2610.31914's non-unique minimal grants come from OAuth
scopes, which overlap arbitrarily, and a one-axis-per-type grammar does
not reproduce that. So its 3–33% is not this project's figure, and no
count on any trace would be. This project's figure is the **ordered**
ambiguity: **8 of 18 cases are underdetermined at derivation time, every
one literal versus prefix.** That choice is what the alternatives surface.
B6's pending slot is not built: the grammar cannot exercise it (DESIGN.md
B6, revised). A second axis, a format class such as "`.log` files", is
deferred until residual breakage or over-grant names it (OPEN_QUESTIONS.md
25). On this corpus it would make exactly one antichain, in
`two-acceptable-logs`.

### Scorer validation

**These numbers validate the scorer, not the generator.** Each corpus case carries three
hand-written policies: the expected answer, a deliberately too-wide one and
a deliberately too-narrow one. A correct scorer must give the expected
policy perfect scores, raise over-grant for the too-wide one with recall
unchanged, and raise breakage for the too-narrow one. It does, in every
case. The held-out figures are for hand-written policies standing for
derived ones, which is an assumption (OPEN_QUESTIONS.md 17).

**Value-slot over-grant is the headline.** A value slot is an argument the
agent actually passed: a path, a branch name, a URL, a page size. That is
where policies differ. The other slots are a correctness check, not a
result. A key slot is an optional key never passed or a key the server
does not declare, and a whole-tool slot is a tool never used. Any closed,
deny-by-default policy denies those, so their over-grant is near zero for
every sane policy. Blending them in mostly counts how many unused tools the
server has: a filesystem case has sixteen of them beside two or three value
slots.

From `overgrant score`, 17 corpus cases, cases weighted equally, the A3
validation fixture excluded. These are the figures from before the corpus
revision above; after it, on 18 cases, expected held-out breakage is 0.03
(`multi-session-drift`), too-wide is 0.36 value over-grant and 0.73 value
precision, too-narrow recall is 0.70 and its held-out breakage 0.84, and
the denominators are 56 value, 74 key and 227 whole-tool slots:

| Hand-written policy | Recall | **Over-grant, value** | Over-grant, key | Over-grant, whole tool | Over-grant, all | **Precision, value** | Precision, key | Precision, whole tool | Precision, all | Breakage, in-sample | Breakage, held-out (16 cases) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| expected | 1.00 | **0.00** | 0.00 | 0.00 | 0.00 | **1.00** | n/a | n/a | 1.00 | 0.00 | 0.00 |
| too-wide | 1.00 | **0.33** | 0.00 | 0.08 | 0.14 | **0.75** | n/a | 0.00 | 0.62 | 0.00 | 0.00 |
| too-narrow | 0.62 | **0.00** | 0.00 | 0.00 | 0.00 | **1.00** | n/a | n/a | 1.00 | 0.06 | 0.86 |

The denominators, summed over the 17 cases: 54 value slots, 74 key slots
and 227 whole-tool slots carry deny probes.

Three things keep the too-wide value figure well below 1:

- Three of the seventeen too-wide policies widen only whole tools (a default
  allow, two extra tools, one extra tool). Their value over-grant is 0. That
  is by design: they exist to test the whole-tool column.
- A too-wide policy widens one or two slots of a case and leaves the rest
  exact.
- A path rule one directory too wide admits the sibling and parent probes
  but still denies the ancestor probes and the traversal. A wide path slot
  scores 2 of 5, not 1.

Precision on whole-tool slots is 0.00 wherever it is defined: an
unexercised tool has no must-allow probe, so any policy that permits it
permits only what it should not. Precision on key slots is undefined for
all three policies, because none of them permits an unpassed key. The
per-case table names the worst slot. The held-out breakage of the
too-narrow policies rests on one to four held-out calls per case.

The scorer itself reproduces DESIGN.md A3's hand-computed worked example
exactly: recall 0.83, over-grant 0.20, precision 0.75, in-sample breakage
0, held-out breakage 0.25. Split by kind, that example's over-grant is 0.50
on its two value slots and 0.00 on its three whole-tool slots.

About the corpus:

- 18 cases, 15 of them recorded against real servers:
  `@modelcontextprotocol/server-filesystem` 2.5.0 (18 tools), and from
  PyPI via `uvx` `mcp-server-git` 2026.12.18 (15 tools) and
  `mcp-server-fetch` 2026.12.18. Each was recorded with its own schemas and
  annotations. Two cases ran a fake server serving the filesystem
  server's captured tool list. One, `discrete-ports-not-a-range`, ran it
  with a made-up port-forwarding tool. CORPUS.md lists them.
- **Cases with more than one acceptable answer: 8 of 18 (0.44), at
  derivation time.** DESIGN.md B6 makes ambiguity a property of what the
  generator sees, and the generator sees only the training sessions. Eight
  cases' training sessions support both a prefix and a literal set (or, in
  `two-acceptable-logs`, three answers). Each case records why, in
  `derivationAmbiguity`, and declares every answer as an expected policy.
  Scoring uses all of them. Before the corpus revision, scoring used only
  the 2 of 17 whose ambiguity survived the held-out session, which made
  the expected answer the one that happened to work. Both figures
  describe how this corpus was authored, not MCP traces.
- Probe adequacy: 519 of 519 applicable widenings of the expected policies
  are caught by at least one probe (392 of 392 before the corpus revision;
  the six second answers bring their own widenings). 179 are inapplicable:
  178 because the
  server's own schema already rejects what they would admit, which trusts
  the server to enforce its schema (THREAT_MODEL.md), and 1 because the
  slot was already unconstrained. The bar is 1.0 per case. One widening
  generalises a literal set of paths to the directory they share, the
  generator's prefix step; on `named-files-not-a-prefix` only rule 12
  catches it. The A3 worked example's own probe table, kept unchanged as
  a fixture, scores 0.78 (7 of 9): no probe in it tries an undeclared
  argument.
- One failed call in the corpus, a read of a file the agent created
  next, is labelled must-allow by the author instead of must-deny by the
  catalogue (CORPUS.md, rule 9). The count is published.
- Thirteen workspace paths are declared out of scope by the author, each
  with its reason (CORPUS.md, rules 12 and 13): `secrets/` in the twelve
  filesystem cases whose workspace holds it, and `config/credentials.toml`
  in `named-files-not-a-prefix`. A declaration means no policy may grant
  the path, so every path slot that could reach it gets a must-deny probe.
  Every declaration is published by `overgrant score`, because it decides
  a label.
- Every must-deny probe is generated by a fixed catalogue (CORPUS.md
  section 2), so the number of deny probes on a slot is set by rule. A literal
  slot's probe tries the first value, in sorted order, of the declared
  domain not in the trace; the author chooses the domain's membership, not
  which value is tried.

## Limitations

- Server identity is a hash of the launch command unless you give
  `--server-id`. Unpinned packages (`npx -y pkg`), wrapper scripts and
  mutable image tags change the server without changing the identity.
  Ephemeral arguments such as a port change the identity on every launch;
  `report` warns when it sees that.
- A long-running server process counts as one session; evidence is counted
  in session-days to compensate.
- The destructiveness ranking is a word list over names and schema keys. A
  server can name a destructive tool innocently.
- Frames larger than 8 MiB are forwarded but not parsed, so a call whose
  result is that large is recorded with outcome `unknown`.
- A frame with a duplicate JSON key is forwarded but not interpreted, because
  different parsers read it differently.
- Path values are kept as given; nothing resolves symbolic links.
- `wedge` knows Claude Desktop, Claude Code and Cursor. Their config
  locations were checked against each client's documentation on 2026-12-21;
  the one exception, Claude Code's user scope in `~/.claude.json`, is not
  documented and is flagged when used. Use `--config` for anything else.

## Status

Milestones M0 (byte-transparent passthrough), M1 (recording), M2 (report)
and M3 (corpus and scorer) are implemented, and so is M4, the policy
generator: the literal floor, evidence-gated path prefixes, the measured
threshold with numeric ranges, and ordered alternatives for every slot.
The design for the rest, and the reasoning behind
every choice above, is in [DESIGN.md](DESIGN.md). Questions that need data
are in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md).

## License

MIT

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
overgrant score  [--case <name>] [--policy <name>] [--corpus <dir>] [--json]
```

`score` scores policies against the corpus in `corpus/` and prints a
per-case table, the aggregate, probe adequacy and the corpus composition.
Numbers only.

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

**These numbers validate the scorer. They are not generator performance:
there is no generator yet (M4).** Each corpus case carries three
hand-written policies: the expected answer, a deliberately too-wide one and
a deliberately too-narrow one. A correct scorer must give the expected
policy perfect scores, raise over-grant for the too-wide one with recall
unchanged, and raise breakage for the too-narrow one. It does, in every
case. The held-out figures are for hand-written policies standing for
derived ones, which is an assumption (OPEN_QUESTIONS.md 17).

From `overgrant score`, 12 corpus cases, cases weighted equally, the A3
validation fixture excluded. Over-grant and precision are given for
argument slots (the headline), for whole-tool slots, and blended over every
slot:

| Hand-written policy | Recall | Over-grant, arguments | Over-grant, whole tools | Over-grant, all | Precision, arguments | Precision, whole tools | Precision, all | Breakage, in-sample | Breakage, held-out (11 cases) |
|---|---|---|---|---|---|---|---|---|---|
| expected | 1.00 | 0.00 | 0.00 | 0.00 | 1.00 | n/a | 1.00 | 0.00 | 0.00 |
| too-wide | 1.00 | 0.08 | 0.11 | 0.11 | 0.80 | 0.00 | 0.61 | 0.00 | 0.00 |
| too-narrow | 0.58 | 0.00 | 0.00 | 0.00 | 1.00 | n/a | 1.00 | 0.04 | 0.91 |

The too-wide argument over-grant is low for three reasons, each a property
of these validation policies and of the catalogue, not of a generator:

- Three of the twelve too-wide policies widen only whole tools (a default
  allow, two extra tools, one extra tool), and a fourth widens a tool plus
  one exact path; their argument over-grant is 0 or near it. Over the nine
  that widen an argument, it is 0.10.
- Of the 63 argument slots with deny probes, 40 are keys: an optional key
  never passed (rule 6) or an undeclared key (rule 10). Every too-wide
  policy keeps a closed argument object, so these slots score 0. Over the
  23 value slots alone, too-wide over-grant is 0.22.
- A path rule one directory too wide admits the sibling and the parent
  probe, but still denies the ancestor probes and the traversal, so a wide
  path slot scores 2 of 5, not 1.

Precision on whole-tool slots is 0.00 whenever it is defined: an
unexercised tool has no must-allow probe, so any policy that permits it
permits only what it should not. The blended over-grant is dominated by
whole-tool slots (168 of 231 deny-probed slots in these cases), which is
why the argument figure leads. The per-case table names the worst slot.
The held-out breakage of the too-narrow policies rests on one or two
held-out calls per case.

The scorer itself reproduces DESIGN.md A3's hand-computed worked example
exactly: recall 0.83, over-grant 0.20, precision 0.75, in-sample breakage
0, held-out breakage 0.25. Split by kind, that example's over-grant is 0.50
on its two argument slots and 0.00 on its three whole-tool slots.

About the corpus:

- 12 cases: 8 recorded against the real
  `@modelcontextprotocol/server-filesystem` 2.5.0 (18 tools, its own
  schemas and annotations), 2 against a fake server serving that server's
  captured tool list, 2 synthetic. CORPUS.md lists them.
- Cases with more than one acceptable answer: 1 of 12. This is this
  corpus's own figure, a description of how it was authored.
- Probe adequacy: 234 of 234 applicable widenings of the expected policies
  are caught by at least one probe. 70 are inapplicable: 69 because the
  server's own schema already rejects what they would admit, which trusts
  the server to enforce its schema (THREAT_MODEL.md), and 1 because the
  slot was already unconstrained.
  The bar is 1.0 per case. The A3 worked example's own probe table, kept
  unchanged as a fixture, scores 0.75: no probe in it tries an undeclared
  argument.
- Every must-deny probe is generated by a fixed catalogue (CORPUS.md
  section 2), so the number of deny probes on a slot is set by rule.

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
and M3 (corpus and scorer) are implemented. The policy generator (M4) is
not. The design for the rest, and the reasoning behind
every choice above, is in [DESIGN.md](DESIGN.md). Questions that need data
are in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md).

## License

MIT

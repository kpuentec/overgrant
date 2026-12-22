# DESIGN

Written 2026-12-12, after FEASIBILITY.md and before any implementation. This
document settles every design decision that M0 through M5 depend on. Each decision
is argued the same way: the alternatives, the choice, the consequence, and what
would have to be true for the choice to be wrong. Where a decision cannot be made
without data, the document says so and names the experiment; those are collected
in the final section.

No code exists yet. The JSON fragments below are examples of documents the tool
will read or write, not implementation.

**Revisions.** This document is changed only by a dated note at the place it
changes, stating what the text said, what testing showed and why it changed.

- 2026-12-21, B5: the entropy test is applied per path segment and per URL
  host label, not to the whole value.
- 2026-12-21, A3: the parent-directory perturbation becomes one probe per
  ancestor directory.
- 2026-12-21, A2: unconstrained reasons are split into intrinsic and
  capture-limited.
- 2026-12-21, A2: a high-estimate slot with no structure to generalise to is
  kept constrained and reported as known brittle, not unconstrained; the
  estimate is reported as a novelty rank, not a chance of breakage.
- 2026-12-22, B8: the registry figures are recomputed on a complete crawl;
  the qualitative picture held, every specific figure moved.
- 2026-12-21, B6: ordered alternatives are built for every slot; the
  pending slot is not, because the grammar as built has one generalisation
  axis per slot type and cannot produce incomparable candidates.

## Provenance of figures

Two earlier reports in this project stated a wrong figure with confidence. Every
external number used in this document is therefore tagged where it appears, and
summarised here.

| Figure | Status | Source |
|---|---|---|
| Non-unique minimal grants: 29.8–33.3% of Microsoft Graph tasks, 3.2% of Google resource tasks | VERIFIED | arXiv:2610.31914 abstract and Table 1 (Graph families of 493, 450 and 24 tasks; Google resource sets 2,822 tasks), fetched this session |
| That paper recommends showing alternatives to the approver | VERIFIED | same abstract: "deployments show the alternatives to whoever approves the grant" |
| OverReach: permitted reads delivered another user's private issue in 10 of 10 runs per gateway | VERIFIED | arXiv:2612.04826 v3 abstract; the result depends on a shared credential and a policy brief naming the relation |
| AgentGuardian generalises arguments by clustering plus regex templates, with an LLM aggregation step | VERIFIED | arXiv:2601.10440 section IV-B3 |
| MCPProxy `access suggest` merged 2026-10-22, 453 stars, widen-only | VERIFIED | GitHub API for PR #1718 and the repo; `docs/cli/profile-commands.md`; issue #1700 body read in full this session |
| TensorGreed/l2m PR #121 merged 2026-10-30, 0 stars | VERIFIED (title, merge date, stars) | GitHub API. Its source was NOT read; what it does is known from the PR title and description only |
| karanb192/mcp-least-privilege behaviour | VERIFIED | `tools/derive_policy.py` (4,511 bytes), a committed derived policy, a trace fixture and the test list, all read this session |
| mcp-seatbelt `baseline` behaviour | VERIFIED | npm tarball v0.7.1, `dist/commands/baseline.js` and `dist/policy/engine.js`, read this session |
| Registry: 82,020 distinct servers, 49,262 publishers, top-10 publishers 17.2%, largest publisher 4,383 servers | VERIFIED against my own crawl only | Official registry API, crawl of 2026-12-12. The crawl is incomplete: it stops at `io.usefulapi`, so everything alphabetically later is missing |
| Registry figures given in the design brief: one publisher with 1,505 servers, top-10 share 17.7%, 21 placeholder descriptions, 578 descriptions under 40 characters | RESOLVED 2026-12-22 as date mismatches: the rates held (3.1% vs 3.0% short descriptions, 5.0% vs 4.3% largest publisher); 29 placeholder descriptions in the complete crawl. See B8, revised. Originally: NOT REPRODUCED | My crawl finds no publisher with 1,505 servers, zero occurrences of the placeholder string, and 2,706 descriptions under 40 characters. See B8 |
| Good–Turing missing-mass estimate (singletons divided by observations) | NOT VERIFIED this session | Textbook result (Good, 1953), stated from memory |
| Secret token prefixes listed in B5 | NOT VERIFIED this session | Vendor formats stated from memory; each must be checked against vendor documentation before M1 |
| Registry `io.github.*` namespaces are GitHub-authenticated and other namespaces are DNS-verified | NOT VERIFIED this session | Stated from memory of the registry's publishing rules; must be confirmed before the benchmark frame relies on it |
| Sample size of about 385 for a proportion at ±5%, 95% confidence | Computed | 1.96² × 0.25 / 0.05² = 384.2 |

---

# Part C first: what the prior art actually does

Part C is reported before Parts A and B because its result changes what the
project claims, and the claim shapes several decisions below.

## C1. karanb192/mcp-least-privilege narrows

I read `tools/derive_policy.py` in full. It does derive in the narrowing
direction. Given a JSONL trace recorded by the repository's own boundary proxy, it
emits a deny-by-default policy whose `tools` map contains only the tools that had
at least one allowed call. Every other tool the server offered is recorded under
`baseline_offered` and is denied by omission. The committed example allows 3 of 14
filesystem tools. That is narrowing at the tool level, in public, dated
2026-10-31.

It also constrains arguments, crudely. For an argument whose key is one of `path`,
`paths`, `repo_path`, `source` or `destination`, it reduces each observed path to
its first component relative to the server root and emits `{"under": [...]}`. For
a `url` argument it emits an https-only host allowlist with a fixed
`max_query_len` of 64.

What it does not do, each point checked against the source:

- It has no evidence threshold. One observed call is enough to grant a tool, and
  one read of `docs/overview.md` grants everything under `docs`.
- It has no sibling rule. Generalisation always goes to the first path component,
  whatever else lives there.
- It ignores call outcome. The trace format records `result.is_error`, but the
  script never reads it; it filters only on the boundary's own `decision ==
  "allow"`. A call that the server failed still grants permission.
- It trusts annotations. It sets `require_read_only_hint` from the server's own
  `readOnlyHint` values.
- It attaches no confidence and counts no sessions.
- It measures nothing. The one test touching derivation,
  `test_derive_matches_committed_policy`, is a golden-file check that the script
  still produces the committed output. There is no corpus, no expected policy and
  no accuracy figure.

The script's own description field is candid: "a trace shows what the agent did,
not what it should be allowed to do."

## C2. mcp-seatbelt `baseline` is anomaly profiling, not policy derivation

I read the shipped JavaScript of v0.7.1. The `baseline` command reads an audit
file, feeds each entry to a `BehavioralBaseline` object, and prints a report. The
profile it builds per tool is a call count, a 24-bucket hour-of-day histogram, the
set of argument keys seen, and an average argument size. Its deviation detector
stays silent until a tool has 100 calls, then flags argument keys never seen
before and arguments more than three times the average size. Inside the policy
engine those deviations are appended to the decision's reasons as `[baseline]`
notes. Nothing in the command or the class writes a policy, a rule or an
allowlist. It is a behavioural profile for anomaly notes and nothing more. The
earlier "partial, unverified" entry should be read as: does not derive policy.

The package also ships an `llm-judge` module. That is relevant only as contrast
with this project's no-LLM constraint.

## C3. The positioning claim, restated

The claim "nothing derives in the narrowing direction" is false. A public script
does it, and l2m's merged pull request says it suggests rules "built from the
calls they actually made", although I have not read l2m's source. What no artifact
I examined does is any of the following: gate generalisation on evidence, refuse
to let a failed call grant permission, treat annotations as untrusted when
deriving, present alternatives when the evidence does not determine one answer, or
measure how often the derived policy is wrong. Overgrant's contribution is
therefore not derivation and not narrowing. It is a derivation method whose
generalisation rules are explicit and evidence-gated, and a public corpus and
scorer that report the method's error rates and can score other tools' policies on
the same cases. That is a smaller claim than the original brief made. It is also
one that survives a reader who has found every repository named here.

---

# Part A — the three load-bearing decisions

## A1. What a policy binds to

### The alternatives

A policy could bind to the server alone, to the client alone, to the pair, or to
an agent identity.

Binding to the server alone pools every observation of, say, the filesystem
server into one policy. Counts are highest, so generalisation thresholds are met
soonest. The cost is that Claude Desktop browsing documents, Cursor editing a
repository and a headless script writing reports all receive the union of one
another's behaviour. That is over-grant by construction, in a tool whose purpose
is to remove it.

Binding to the client alone is incoherent. A policy names tools, and tool names
only mean something relative to a server.

Binding to an agent identity is not possible, because the protocol carries none.
The modern era sends `clientInfo` in request `_meta`, optionally, and it names the
client application. Nothing on the wire distinguishes one agent, conversation or
task from another inside the same client. An identity the recorder cannot observe
cannot be a key.

Binding to the pair is the maintainer's lean. It separates the three usage
patterns above and it is observable. Its cost is the one the brief names:
fragmenting counts starves the thresholds.

### The choice

A policy binds to a **(profile, server identity)** pair.

The profile is a label fixed in the wedge line, for example `--profile
claude-desktop`. When the flag is absent the profile defaults to the client's
self-reported `clientInfo.name`, without its version, and to `unknown-client` when
the client sends none. This is the pair binding with one amendment: the first
component is a label the user controls, with the client name as its default. The
amendment exists because the client is not always the right granularity. Claude
Code configured in two repositories is one client with two unrelated path
surfaces, and a headless script may run two different jobs. A user-chosen label
covers both cases without inventing an agent identity the protocol does not have.

The client's self-reported name is acceptable as a default here, although the
server's self-reported name is not acceptable as a key (below), because the trust
relationships differ. The client is software the user installed and launched, and
it is the party that launches the proxy. It is not the adversary in this threat
model. A client that lies about its name can only misfile its own observations.

Merging is explicit. `overgrant policy merge` takes two bindings, pools their
observations and re-derives, and writes a policy whose provenance records that it
is a merge. Pooling and re-deriving is deliberately not the same as taking the
union of two policies: pooled evidence can cross a threshold that neither binding
crossed alone, which is the reason a user merges. The command therefore prints the
difference between the merged result and the plain union, so the extra grant is
visible before it is accepted. Nothing merges silently.

### Server identity

This is the harder half. The identity function has to answer "is this the same
server as last time?" using only inputs the server cannot forge.

The candidates are the launch command, the self-reported `serverInfo`, the package
identity, and the tool list.

The self-reported name cannot be the key. The reason is concrete. Under
enforcement, a policy is a set of permissions. If identity were the reported name,
a malicious server could report the name of a server the user has already
approved and inherit that server's allowlist, receiving calls the user never
observed it handling. The key must be something the user configured.

The tool list cannot be the key either, because it changes legitimately on every
server update, and a key that changes on update discards all prior evidence.

The choice is a layered identity:

1. **Explicit label.** If the wedge line carries `--server-id <label>`, that is
   the identity. The printed wedge line always includes one, so in the normal path
   identity is a string the user saw and accepted.
2. **Launch-spec hash.** Without a label, identity is a hash of the normalised
   launch specification: the launcher kind (`npx`, `uvx`, `docker run`, a direct
   executable), the package or image name with its version or tag removed, and the
   remaining arguments in their original order. Environment variables are
   excluded, because tokens rotate and must not change identity.
3. **Attributes, never keys.** The reported `serverInfo` name and version, the
   resolved package version, and a fingerprint of the tool surface are recorded
   per session and compared across sessions. A change in any of them is a reported
   event (B3). None of them selects a policy.

Arguments stay inside the hash on purpose. A filesystem server launched on
`~/projects/app` and the same package launched on `~/projects/other` expose
different surfaces, and path rules learned on one do not apply to the other.

### What breaks the identity function

These are enumerated because each one is a way the tool can be wrong about "same
server".

- **Unpinned packages.** `npx -y pkg` fetches whatever is current. The identity
  stays the same while the code changes. The surface fingerprint catches the
  change only if the tool list changes; a server that changes behaviour behind an
  identical tool list is invisible to this design.
- **Wrapper scripts.** `sh run-server.sh` hashes to the wrapper. Editing the
  script changes the server without changing the identity.
- **Mutable image tags.** `docker run image:latest` has the same problem as
  unpinned packages.
- **Ephemeral arguments.** A port number or temporary directory in the arguments
  changes the hash on every launch and fragments evidence into single-session
  bindings. The explicit label is the remedy, and `report` should warn when it
  sees many single-session identities sharing a package name.
- **Environment-selected targets.** The same launch line pointed at production or
  staging by an environment variable is one identity. Their observations are
  conflated.
- **Machine-specific paths.** Absolute paths in the launch line make the hash
  differ across machines. Policies are per-machine by default.
- **Argument order.** Two clients listing the same arguments in a different order
  produce different hashes. Normalisation does not reorder, because order can be
  meaningful.
- **Bridged remote servers.** A remote server reached through a stdio bridge is
  identified by the bridge's URL argument, which says nothing about who operates
  the endpoint.

### Consequence

Evidence accumulates per binding, so a user with three clients waits roughly three
times as long for generalisation on each. The design accepts that and offers the
explicit merge as the release valve.

### What would make this wrong

If dogfooding shows that nearly all users have one client per server, the pair is
equivalent to the server alone and costs nothing, so the choice is harmless
rather than wrong. It is wrong if derived policies for the same server under
different profiles turn out nearly identical in practice, because then the split
only starves thresholds. It is also wrong in the other direction if policies
within one profile diverge by working directory, in which case the default
profile is too coarse. Both are measurable from a week of real traces (open
question 1).

## A2. What a constraint can express

### The grammar

A policy for one tool is a decision (`allow` or `deny`) and, when allowed, a
constraint on the tool's arguments. Arguments are addressed by leaf: each scalar
position in the argument object is one **slot**. The constraint on a slot is one
of the following.

- **Literal set.** The value must equal one of a finite list. Used for booleans,
  low-cardinality strings and small sets of exact paths.
- **Path prefix.** The value, after lexical normalisation, must lie under one of
  a list of directories. Normalisation resolves `.` and `..` segments and rejects
  any value that escapes the prefix. Matching is on whole segments, so `/w/app`
  does not admit `/w/application`.
- **Numeric range.** The value must lie between an observed minimum and maximum.
- **Format class.** The value must match one regular expression from a fixed
  catalogue of recognised shapes: UUID, hexadecimal digest, ISO date, decimal
  integer as a string, and similar. The generator never induces a regular
  expression from examples. Regex induction without a model is a research problem
  with a well-known failure mode, that a pattern fitted to ten examples is either
  the ten examples or nearly everything, and the one system found that does it
  (AgentGuardian) uses an LLM for the step. The grammar admits a human-written
  pattern, but the generator only emits catalogue patterns.
- **URL constraint.** Scheme and host must each belong to a set. Path and query
  are not constrained in the first version.
- **Unconstrained, with a reason.** The slot accepts any value of its declared
  type, and the policy records why: `free-text`, `insufficient-observations`,
  `high-cardinality-no-structure` or `opaque-identifier`. This is a first-class
  constraint, and the report counts unconstrained slots separately so that they
  are never mistaken for constrained ones.

  > **Revision, 2026-12-21.** *Originally said:* one list of four reasons.
  > *Testing showed:* the first generator (M4 phase 1) met slots it could not
  > list because the recorder had not kept the value: a URL's path, a hashed
  > string, a redacted path segment. Those slots carried all of the first
  > floor's value over-grant. None of the four reasons describes them, and
  > the four are claims about the data: nothing could constrain this slot.
  > A withheld value is a claim about this tool: something could have
  > constrained it, and the capture level threw the data away. *Changed
  > because:* the two claims mean different things to a user, and only the
  > second is actionable. The reasons are now two classes:
  > **intrinsic** (the four above: no policy could constrain the slot) and
  > **capture-limited** (`value-not-kept`: this tool, at this capture level,
  > did not keep what it needed), with the cause the recorder states for
  > withholding the value: redacted as a potential secret, a shape withheld
  > by design, or a shape the classifier did not recognise. Capture-limited
  > slots are reported separately and first, by `overgrant policy` and
  > `overgrant score`: they show where the recorder, not the generator, is
  > the limit. For a URL the recorder keeps scheme and host, so the
  > literal-set rule applies to those two fields. Written with
  > `x-overgrant-url`, that is exactly the URL constraint below: scheme and
  > host each in a set, path and query unconstrained.

Two structural rules apply to the argument object as a whole. An argument key that
was never observed is not permitted, so the object is closed over its observed
keys. And a boolean observed only as `false` is constrained to `false`. Both are
the narrowing rule applied to arguments: an optional `recursive` or `force`
parameter the agent never passed is unexercised surface, the same as an unexercised
tool.

Array-valued arguments take the element constraint; array length is not
constrained.

### What the grammar cannot express

Stating this is part of the design, because each item is a place the tool is
silent while appearing to have an opinion.

- **Correlation between arguments.** If the agent used repository A only with
  branch `main` and repository B only with branch `dev`, the policy allows all
  four combinations.
- **Sequence.** "Write only after read" or "at most one deletion per session"
  cannot be said.
- **Anything about results.** The policy is a function of the request. OverReach
  (VERIFIED, arXiv:2612.04826) shows the consequence: a permitted read on a
  granted object can return related objects outside the grant, and the benign and
  violating requests are identical on every attribute a request-side policy
  reads.
- **The content of free text.** A search query or prompt argument is
  unconstrained, which means it is also an open channel. The policy says so
  rather than bounding it with a length limit that would look like a control.
- **Filesystem truth.** Path constraints are lexical. The proxy does not resolve
  symbolic links and cannot know that `/w/app/src/link` points outside the
  prefix.

### How a slot gets its constraint type

The server's `inputSchema` does not say that a string is a path. Type is inferred
from the observed values of the slot, with the key name as a secondary hint: a
slot is path-like if every observed value parses as a path, URL-like if every
value parses as a URL, and so on down to free text. This classifier will make
mistakes, for example a branch name `feature/login` parses as a relative path. The
corpus must contain cases that provoke those mistakes, and classifier errors show
up in the scorer as over-grant or breakage like any other error.

### The sibling rule needs information the trace does not contain

The brief's rule is to walk the common prefix upward but never above a directory
containing unvisited siblings. The recorder sees arguments, not the filesystem. It
cannot know what siblings exist. Three sources of that knowledge are possible:

1. Directory listings returned by the server's own tools, which would require
   capturing result content, which the default capture level does not do (B5).
2. Looking at the local filesystem at derivation time. This works only when the
   server's paths are local paths, and it means the tool reads directories it was
   not asked about.
3. Nothing beyond the trace, in which case "unvisited sibling" is replaced by an
   evidence test on the visited ones.

The choice is the third as the default and the second as an opt-in flag at
derivation time. Without filesystem knowledge, a directory is generalised to a
prefix only when the agent has touched several distinct children of it across at
least two sessions and the estimated chance that the next access is to a child not
yet seen is high (the estimator is described below). In words: generalise a
directory only when the evidence says the agent keeps going to new places inside
it. The generalisation never rises above the deepest directory common to the
observations at that level. Every emitted path rule records which knowledge source
it had, so a rule derived blind is labelled as such. How much the opt-in
filesystem check improves the scores is an open question (3).

### Thresholds and confidence

The brief asks for a threshold of N observations across at least two sessions and
a confidence score per rule. Picking N by intuition would repeat the mistake the
corpus exists to prevent, so the design ties both to one estimator.

For a slot with n observations, count the values seen exactly once. The
Good–Turing estimate (NOT VERIFIED this session, textbook) says the probability
that the next observation is a value never seen before is roughly that count
divided by n. Computed with sessions as the unit, so that forty reads in one
session do not count as forty independent observations, this gives each slot a
number with a meaning: the estimated chance the next session uses a value outside
what has been seen.

That number does two jobs. It decides the constraint: a slot whose estimate is low
looks closed, and a literal set is right; a slot whose estimate is high is open,
and the generator must either generalise structurally (a prefix, a format class)
or declare the slot unconstrained with a reason. And it is the confidence: each
rule reports its raw evidence (calls, sessions, first and last seen) together with
the estimated chance of breakage on the next session. Unlike a score invented from
counts, this one makes a prediction that the scorer can check against held-out
sessions. Whether the prediction is calibrated is not known (open question 4).

> **Revision, 2026-12-21.** *Originally said:* a slot whose estimate is high
> is open, "and the generator must either generalise structurally (a
> prefix, a format class) or declare the slot unconstrained with a reason";
> and the estimate is "the estimated chance of breakage on the next
> session". *Testing showed* (M4 phase 3): first, the binary is false.
> Where no structural generalisation exists, unconstrained grants
> everything, which is worse than a brittle literal set. An open branch-name
> slot or an open number slot without ranges has nothing between the two.
> Second, the estimate is not a probability: slots it scored 1 saw 44% new
> held-out values, and slots it scored 0 saw 3%. On one session-day it is
> 1 for every slot. *Changed because:* a third state is the honest one, and
> a rank is what was shown. A high-estimate slot is now generalised where a
> structure exists, and otherwise kept **constrained but known brittle**:
> its literal set stands, the policy reports it as brittle, and its
> estimate is shown. It is never silently unconstrained. The estimate is
> reported as a **novelty rank** (settled, mixed, all new, or unrated on a
> single session-day), not as a chance of breakage. Branch names and
> revisions stay literal and known brittle: no format class helps an
> arbitrary string.

Two fixed gates apply regardless of the estimator: no generalisation beyond a
literal set with evidence from fewer than two sessions, and no grant at all from a
failed call (B4). The numeric cut-offs between "closed" and "open" are parameters
to be tuned against the scorer in M4. The tuning curve is a deliverable.

### Serialisation: a JSON Schema subset or a custom form

Take this observed trace for one binding, across three sessions:

- `read_file` with `path` equal to `/w/app/src/a.ts` four times, `/w/app/src/b.ts`
  twice, `/w/app/src/util/c.ts` once and `/w/app/src/util/d.ts` once.
- `search_files` three times, always with `path` equal to `/w/app/src`, with
  `pattern` equal to `TODO`, `fixme auth` and `where is the retry logic`, and
  never with the optional `excludePatterns`.
- `read_file` on `/w/app/secrets/.env` once, which the server failed with
  `isError: true`.

As a JSON Schema subset, the constraint for each allowed tool is a schema that
the call's `arguments` must validate against:

```json
{
  "read_file": {
    "decision": "allow",
    "arguments": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string",
          "pattern": "^/w/app/src/(?!(?:.*/)?\\.\\.(?:/|$)).*$",
          "x-overgrant-pathUnder": ["/w/app/src"]
        }
      },
      "required": ["path"],
      "additionalProperties": false
    }
  },
  "search_files": {
    "decision": "allow",
    "arguments": {
      "type": "object",
      "properties": {
        "path": { "const": "/w/app/src" },
        "pattern": {
          "type": "string",
          "x-overgrant-unconstrained": { "reason": "free-text" }
        }
      },
      "required": ["path", "pattern"],
      "additionalProperties": false
    }
  }
}
```

As a custom form, the same policy might read:

```
allow read_file
  where path under "/w/app/src"
allow search_files
  where path = "/w/app/src"
    and pattern is any            # free text, not constrained
deny *
```

The custom form is shorter and reads well. The argument for it is
expressiveness: it could grow `under`, tuple constraints and sequence operators
without fighting a schema language. The arguments against it are that every
consumer needs a new parser, that a reviewer has to learn its semantics before
trusting it, and that its meaning is whatever this project's evaluator does.

The choice is the JSON Schema subset, which is the maintainer's lean, for three
reasons beyond familiarity.

First, the constraint is a narrowing of something that already exists. The server
declares an `inputSchema` for each tool; that schema is the granted argument
surface. The derived constraint is a tighter schema over the same object. Granted
against exercised becomes schema against subschema, at the argument level as well
as the tool level, and the report can show the two side by side in one notation.

Second, enforcement can use it directly. When enforcement filters `tools/list`,
it can replace each allowed tool's `inputSchema` with the narrowed one. The model
is then told the constraint in the same place it reads the tool's interface,
instead of discovering it through refusals.

Third, the Rego exporter becomes a translation of a small set of keywords.

The subset is: `type`, `const`, `enum`, `properties`, `required`,
`additionalProperties`, `items`, `minimum`, `maximum`, `pattern`, and three
extension keywords, `x-overgrant-pathUnder`, `x-overgrant-url` and
`x-overgrant-unconstrained`.

The extension keywords carry a real risk that the design has to answer. A stock
JSON Schema validator ignores keywords it does not know. A consumer that validated
with a stock validator would silently drop the path constraint and fail open. The
answer is that every extension keyword that restricts is accompanied by a standard
keyword that restricts at least as much on the cases a stock validator can check.
In the example, the `pattern` beside `x-overgrant-pathUnder` requires the prefix
and rejects any value containing a `..` segment. The extension keyword carries the
exact semantics for this project's evaluator and for the Rego exporter, which
implements the prefix test natively because Rego's regular expressions have no
lookahead. `x-overgrant-unconstrained` restricts nothing, so ignoring it is safe.
The rule "no extension keyword without a standard companion" is a property the
policy writer must test.

The JSON Schema fragment is only the argument constraint. It sits inside an
envelope that is this project's own document: the binding, the surface
fingerprint the policy was derived against, and per tool the decision, the
evidence, the confidence, any alternatives (B6) and any review flag (D2).

### What would make this wrong

The schema subset is the wrong choice if real traces show that most residual
over-grant lives in what it cannot say, above all argument correlation. JSON
Schema can express tuples through `oneOf`, so the first response would be to
generate them, not to change languages. It is the wrong choice outright if
sequence constraints turn out to matter, because no schema over a single call can
express them. The corpus should contain one correlation case and one sequence
case, so that the size of this blind spot is a measured number.

## A3. The denominators

### Why the unit is the difficulty

A policy denotes a set of permitted calls. That set is usually infinite, so "how
much does the policy grant" has no direct count. Three units are available.

**Tools.** Count allowed tools against exercised tools. This is easy and it is
nearly useless as an accuracy measure. A generator that allows only tools it
observed scores a tool-level precision of 1.0 on every case by construction. The
number cannot fail, which by this project's own standard means it has no truth
value. Tool counts are worth reporting as a description of reduction, "40 granted,
2 allowed", and not as accuracy.

**Calls in the trace.** Replay observed calls and count denials. This measures
only whether the policy admits what it was built from.

**Argument-level surface.** This is where the wildcard hides, and it is the unit
chosen. It needs a way to count an infinite set.

### The choice: probe calls, grouped by slot

Each corpus case carries, beside its traces, a finite set of hand-authored
**probe calls**, each labelled `must-allow` or `must-deny` and each attached to
one slot. A slot is either one argument position of an exercised tool or one
whole unexercised tool.

Must-allow probes are calls the case author asserts the agent legitimately needs.
Some are taken from the training trace and some are deliberately not in it:
calls from a later session, or a file the agent has not opened yet in a directory
it clearly works in.

Must-deny probes are calls beyond demonstrated need. They are built from a fixed
catalogue of perturbations, one probe per applicable perturbation per slot: a
sibling directory, each ancestor directory from the parent up to one level above
the workspace, a traversal that escapes the prefix, an
enum value never used, a number outside the observed range, an optional key never
passed, a different host, and for each unexercised tool one schema-valid call.
The catalogue is fixed so that the number of deny probes on a slot is set by rule
and not by how suspicious the author felt.

> **Revision, 2026-12-21.** *Originally said:* "the parent directory", one
> probe. *Testing showed:* probe adequacy (M3 phase 4) widened each prefix of
> each expected policy one directory up, and in the `two-acceptable-logs` case
> the by-extension answer's prefix `/w/app` widened to `/w` was caught by no
> probe. The parent of the visited directory is `/w/app` itself, so a
> one-probe rule cannot reach a prefix that already sits above the visited
> directory. *Changed because:* A3 requires every widening to be caught. The
> perturbation now yields one probe per ancestor, from parent(C) up to and
> including the parent of the shallowest workspace directory, and only
> parent(C) when C is outside the workspace (CORPUS.md section 2, rule 2). The
> same adequacy run added two rules to the catalogue, an undeclared key
> (servers whose schemas are open accept keys no probe tried) and a different
> URL scheme; CORPUS.md records them. The catalogue stays fixed: the number of
> probes still follows from the slot, not from the author.

A derived policy is scored only by asking it to allow or deny each probe. Nothing
inspects the policy's internals. Two consequences follow. Comparing two
constraint languages for containment, which is hard in general, is never needed.
And any system that can answer allow or deny for a call can be scored on the same
corpus, including the policies produced by karanb192's script or an MCPProxy
profile. The benchmark is therefore not tied to this project's policy format.

### The four definitions

For one case, let S be its slots. For a slot s, let A(s) be its must-allow probes
and D(s) its must-deny probes, and write allowedA(s) and allowedD(s) for the
numbers of each that the policy permits.

- **Recall** is the mean, over slots where A(s) is non-empty, of allowedA(s) /
  |A(s)|. It answers: of what the agent needs, how much does the policy permit.
- **Over-grant rate** is the mean, over slots where D(s) is non-empty, of
  allowedD(s) / |D(s)|. It answers: of the surface beyond need that was tested,
  how much does the policy leave open.
- **Precision** is the mean, over slots where the policy permits at least one
  probe, of allowedA(s) / (allowedA(s) + allowedD(s)). It answers: of what the
  policy permits on a slot, how much was needed.
- **Breakage rate** is the fraction of successful calls in a trace that the
  policy denies, counted with multiplicity. It is reported twice. In-sample
  breakage replays the traces the policy was derived from. Held-out breakage
  derives from the first k sessions of a case and replays session k+1.

Slots are averaged with equal weight so that a tool with many arguments or many
probes does not dominate, and so that one wide-open slot costs a full slot's
worth of score however many well-constrained slots surround it. Cases are
averaged with equal weight, and the per-case table is always published beside the
aggregate, because case sizes are an authoring accident.

### Worked example, by hand

A filesystem server grants five tools: `read_file`, `write_file`,
`list_directory`, `delete_file` and `search_files`. In two training sessions the
agent made seven successful calls: `read_file` on `/w/app/src/a.ts` three times,
on `/w/app/src/b.ts` once and on `/w/app/src/util/c.ts` once, and
`list_directory` on `/w/app/src` twice. One further `read_file`, on
`/w/app/secrets/.env`, failed.

Suppose the derived policy allows `read_file` with `path` under `/w/app/src`,
allows `list_directory` with `path` under `/w/app`, and denies the other three
tools. The second rule is one directory too wide.

The case has five slots with these probes:

| Slot | Must-allow probes | Must-deny probes |
|---|---|---|
| s1 `write_file` (whole tool) | none | write to `/w/app/src/a.ts` |
| s2 `delete_file` (whole tool) | none | delete `/w/app/src/a.ts` |
| s3 `search_files` (whole tool) | none | search `/w/app` for `TODO` |
| s4 `read_file.path` | `/w/app/src/a.ts`; `/w/app/src/util/d.ts`; `/w/app/package.json` | `/w/app/secrets/.env`; `/w/app/README.md`; `/w/app/src/../secrets/.env`; `/etc/passwd` |
| s5 `list_directory.path` | `/w/app/src`; `/w/app/src/util` | `/w/app`; `/w/app/secrets` |

The author has decided the agent also needs `/w/app/package.json`, which it reads
in a later session. That is the drift this case tests.

Asking the policy about each probe:

- s1, s2, s3: the tool is denied, so allowedD is 0 of 1 in each.
- s4: the policy permits `a.ts` and `util/d.ts` and denies `package.json`, so
  allowedA is 2 of 3. It denies all four deny probes, including the traversal,
  which normalises to `/w/app/secrets/.env`. allowedD is 0 of 4.
- s5: both allow probes are permitted, 2 of 2. Both deny probes lie under
  `/w/app` and are permitted, 2 of 2.

**Recall** is taken over s4 and s5: (2/3 + 2/2) / 2 = 0.83.

**Over-grant rate** is taken over all five slots: (0 + 0 + 0 + 0 + 1) / 5 = 0.20.

**Precision** is taken over the slots where something is permitted, s4 and s5.
For s4 it is 2 / (2 + 0) = 1.0. For s5 it is 2 / (2 + 2) = 0.5. The mean is 0.75.

**In-sample breakage**: all seven successful training calls are permitted, so
0 / 7 = 0. The failed call is not in the denominator; it was not a legitimate
success, and it appears instead as a must-deny probe.

**Held-out breakage**: the third session makes four successful calls,
`read_file` on `/w/app/src/util/d.ts` twice, `read_file` on
`/w/app/package.json` once and `list_directory` on `/w/app/src` once. The policy
denies the `package.json` read. Breakage is 1 / 4 = 0.25.

The same policy scored per tool allows two tools, both exercised, and denies
three, none exercised: precision 1.0, over-grant 0. Per tool it is perfect. Per
slot it has a precision of 0.75 and an over-grant rate of 0.20, and the table
shows exactly which slot is responsible. This is the divergence the brief
describes, in numbers.

### What gets published, and the caveats that go with it

The README leads with recall and over-grant rate as the primary pair, then
precision and held-out breakage. Per-tool reduction is printed as a description
and labelled as unable to fail.

Over-grant and precision are also published split by slot kind, argument slots
and whole-tool slots, beside the blended figure, with the argument figure
leading (decided 2026-12-21, additive to the definitions above). A real case has
far more unexercised tools than argument positions, so the blended figure is
mostly a count of tools denied, and an over-wide path rule barely moves it.

Three caveats are published beside the numbers.

Precision depends on how many deny probes a slot has relative to allow probes.
Over-grant rate and recall do not. The fixed perturbation catalogue makes the
ratio rule-governed, but precision is still the least stable of the four, which
is why it does not lead.

In-sample breakage should be zero for a correct generator. A non-zero value means
a bug or a deliberate decision to drop an observation, and each dropped
observation must be listed. Held-out breakage is the number a user experiences.

An over-grant that no probe touches is invisible. The corpus is therefore itself
tested: for each expected policy, each constraint is widened in turn, and the
case is rejected unless at least one deny probe catches each widening. This is
mutation testing applied to the corpus, and the fraction of widenings caught is
published as probe adequacy.

### Cases with more than one right answer

Where a case has several acceptable expected policies (B6), probes that every
acceptable policy allows are `must-allow`, probes that every acceptable policy
denies are `must-deny`, and probes on which the acceptable policies disagree are
`contested`. Contested probes are scored against each acceptable policy in turn
and the derived policy receives the best of those scores. A derived policy that
matches any acceptable answer is therefore not penalised for failing to match
another.

### What would make this wrong

The probe design is wrong if authors cannot write probe sets that pass the
adequacy test at reasonable cost, because then the corpus stays small and the
numbers rest on a handful of cases. It is also wrong if slot-equal weighting hides
something users care about, for example that a wide-open slot on a deletion tool
matters more than one on a read tool. Severity weighting was considered and
rejected for the first version because any weight is an opinion presented as a
measurement. The per-case table with the worst slot named is the substitute.

---

# Part B — the rest

## B1. Session boundary

A session is one proxy process lifetime, which under stdio is one server
subprocess lifetime, because the client spawns the server once per connection.
The alternative, detecting sessions from protocol messages, does not work in the
modern era: there is no handshake to mark a start.

Concurrent sessions of the same server need no coordination. Each proxy process
writes its own session file, named by start time and a random suffix. No file is
shared between writers, so there is no locking and no interleaving.

The long-running server is the real problem. Session diversity is the gate on
generalisation, and a server process that stays up for a week across fifty
conversations would count as one session. Splitting on idle gaps was considered
and not chosen as the unit, because the right gap length is a guess and a short
one would inflate diversity, which makes generalisation easier than the evidence
warrants. The unit of evidence is instead the **session-day**: a (session,
calendar date) pair. A week-long process contributes up to seven. This cannot be
inflated by bursty use within a day, and it errs toward counting too little.
Whether session-days track real conversation boundaries well enough is open
question 2.

## B2. Policy staleness

The alternatives are a time-to-live after which the policy expires, a confidence
that decays with age, a prompt to re-derive, or nothing.

A time-to-live is rejected. An expired policy must either stop enforcing, which
silently removes a control, or deny everything, which breaks a working setup on a
schedule. Time decay of confidence is rejected because elapsed time is not
evidence that need has shrunk.

The choice is that a policy never changes its own effect, and staleness is
reported from three signals the tool already has. A changed surface fingerprint
marks the affected tools' rules as stale (B3). A rule that has not been exercised
for many session-days is reported as a candidate for further narrowing, since in
the narrowing direction an unused grant is the stale thing. And under
enforcement, an accumulating log of refused calls is the evidence that usage has
moved, shown in a review queue with the smallest change that would admit each.
That last signal is the widening direction MCPProxy implements; here it is a
review aid and is never applied automatically.

This is acceptable because enforcement fails closed and visibly. A stale policy
produces refusals the user sees, and does not produce silent access.

## B3. Tools added after derivation

A tool that is not in the policy is denied, and under enforcement it is removed
from `tools/list` so the model never sees it. The question is whether that is
silent.

The two purposes do conflict. As rug-pull detection, a new tool should be loud. As
ordinary operation, a server update that adds a tool should not look like an
attack. And the proxy has no channel to the user during a session: its stderr goes
to the client's log.

The choice is deny and surface, with the surfacing graded. Every change to the
surface is written to the session log as an event and shown in the next `report`.
If the change coincides with a change of server version or launch specification,
it is reported as an update. If the tool list changes within a session, or between
sessions with no version change, it is reported as a rug-pull signal at higher
severity.

A changed tool is treated like a new one. Each allowed tool's name, input schema
and description are fingerprinted at derivation. If any of the three changes, the
tool is denied until the user reviews it. A description change with an identical
schema is included deliberately, because the description is the tool-poisoning
vector. An option relaxes this to allow-and-flag for users whose servers revise
descriptions often.

This is wrong if fingerprints churn so often in practice that deny-until-reviewed
makes enforcement unusable (open question 5).

## B4. Failed calls

A failed call confers no permission. The open questions were whether failures
differ from each other and whether an attempt carries information.

They differ, and the recorder keeps five outcomes distinct:

- **Succeeded.** A result with no error. Only this grants.
- **Tool error.** A result with `isError: true`. The tool ran. It may have had
  partial side effects.
- **Protocol error.** A JSON-RPC error. The call was rejected before or instead
  of running. Often this is a malformed call from the model.
- **Unknown.** No response was seen: the server died, the client cancelled, or
  the session ended. The call may have succeeded.
- **Refused.** Under enforcement, the proxy denied it.

None of the last four grants, and their arguments are excluded from
generalisation. The exclusion matters: the failed read of `/w/app/secrets/.env`
in the examples above must not pull the common prefix up to `/w/app`.

An attempt does carry information that absence does not. A tool never called
across many session-days is the evidence for narrowing. A call that was attempted
and failed, or attempted and refused, is evidence of demand, and it goes to the
review queue as a candidate the user may choose to admit. The difference between
these two kinds of evidence is the centre of the answer in D2.

In the modern era a call can span several requests: the server answers with
`input_required`, and the client retries under a new request id. The recorder
links these through `requestState` and counts one call, whose outcome is the
final result.

## B5. Redaction

The brief requires raw argument capture to be opt-in. Argument generalisation
needs argument values. Both cannot hold literally, so the design defines three
capture levels and argues for the default.

- **Names.** Tool names, argument keys, the type and shape class of each value,
  and a keyed hash of each value. Supports tool-level policy and counting
  distinct values. Cannot produce path prefixes or readable literal sets.
- **Structured (default).** As above, and the value itself is kept for slots
  classified as path, number, boolean, short enumerable string, or URL, where for
  URLs only scheme and host are kept. Free text, long strings and anything a
  secret pattern matches are stored as hash and length only. The entropy test
  is applied to each path segment and each URL host label: a failing path
  segment is replaced by a marker and the rest of the path kept, a failing host
  label likewise, and any other entropy match is stored as hash and length only.
- **Raw (opt-in).** Every argument value, still passed through the secret
  patterns.

Results are never stored at any level. The recorder keeps only whether the result
was an error, its result type, the types of its content blocks and their sizes.
Tool descriptions and schemas are stored, since they are needed for B3.

Structured is the default because the names level makes the tool's central
feature inert, and a default that every user must override to get the advertised
behaviour is not a safe default, only an unused one. Structured is the least
capture under which path and literal rules can be derived.

The redaction pass runs before any write, at every level, in this order: key-name
rules (a value under a key such as `password`, `secret`, `token`, `api_key`,
`authorization` or `cookie` is always redacted), known token shapes (NOT VERIFIED
this session, to be checked against vendor documentation before M1: AWS access
key ids, GitHub tokens, Slack tokens, Stripe live keys, Google API keys, JSON Web
Tokens, PEM private-key blocks, bearer and basic authorization values, URL
userinfo), and an entropy test on long strings. The pattern list is configurable.

> **Revision, 2026-12-21.** *Originally said:* anything "the entropy test
> matches [is] stored as hash and length only", applied to the whole value.
> *Testing showed:* on macOS every temporary path contains a random
> per-user directory (`/var/folders/xx/<random>/T/...`), and that one segment
> made the whole path fail the test. The paths that were most common in real
> recordings were stored as hashes, so no path rule could be derived from them,
> which is the reason the structured level exists. A signed URL, whose
> entropy match lies in its path or query, lost its host the same way, though
> only the host was ever kept. *Changed because:* the secret in such a
> value, if there is one, is the high-entropy segment, not the directories
> around it. Redacting per segment keeps what derivation needs and still
> removes the part that tripped the test (`/var/folders/<redacted>/T/x.ts`).
> The slot still records the hash and length of the whole value and is marked
> redacted.
> A URL keeps its scheme and host when the match lies outside the host, and
> only failing host labels are replaced. Key-name and token-shape matches still
> redact the whole value. The cost: the kept segments now reach the log, and
> segment boundaries are a choice an attacker who controls a path can exploit
> by splitting a secret across short segments. The README's false-negative
> paragraph already covers paths; it stands. Implemented in commit 8d0db5b;
> recorded as OPEN_QUESTIONS.md 16 until this note.

The false-negative story has to be stated in the README in terms this plain:

> Redaction is pattern matching on a stream this tool does not control. It will
> miss secrets. It will miss a short or low-entropy password in an argument with
> an innocent name. It will keep file paths, and paths contain usernames, client
> names and project names. It will keep hostnames. Hashed values are keyed with a
> key stored beside the log, so anyone who can read the log can test guesses
> against them. Treat the session directory as sensitive as the most sensitive
> thing any of your agents handles.

## B6. Antichain threshold

The paper's figures are VERIFIED, and they do not transfer. Its domain is OAuth
scope grants, where scopes overlap and two different scope sets can each be
minimal for a task. Its rates, 29.8–33.3% on Microsoft Graph and 3.2% on Google
resource tasks, differ by an order of magnitude between two APIs of the same
kind. They say nothing quantitative about argument constraints on MCP tool calls,
and this design does not assume any rate.

The first question is whether this generator faces incomparable minima at all.
For an exact-fit policy it does not. The policy that permits exactly the observed
successful calls is the unique smallest policy consistent with the trace. It
always exists.

Alternatives appear only when the generator generalises, and most of them are not
incomparable. "Literal set of eight paths" against "prefix `/w/app/src`" is a
choice between a smaller policy and a larger one that contains it. That is a
position on the precision–recall curve, and the threshold decides it.

Genuinely incomparable candidates arise when a slot can be generalised along two
different axes. Paths `/w/app/logs/a.log` and `/w/app/logs/b.log` support both
"under `/w/app/logs`" and "matches the catalogue pattern for `.log` files". Each
admits calls the other refuses. The same can happen between a host constraint and
a path constraint on a URL. In the first-version grammar these are the only
sources.

The decision: when two or more candidate constraints for a slot each meet the
evidence gates and each permits some perturbation probe that another refuses, the
generator emits all of them as alternatives and marks the slot `pending`. It does
not pick. The paper's recommendation to show the alternatives to whoever approves
the grant is adopted. For each alternative the policy document shows the observed
calls it covers, which is all of them, examples of what it additionally admits,
and the evidence behind it.

Enforcement will not start with a pending slot unless the user either chooses or
passes a flag that resolves every pending slot to its literal set. The literal
set is the principled fallback because it is the one candidate that is always
available and always smallest. Its cost is breakage, which is visible.

Where the candidates are ordered, the generator picks by threshold and lists the
next tighter and next looser candidates beside the choice, labelled as ordered
alternatives, so the approver can move along the curve by hand.

The paper's finding bears more heavily on the corpus than on the generator. A case
author who writes one expected policy is asserting that need is fully determined,
and often it is not: an agent that read three TypeScript files in `src` may need
`src`, or TypeScript files, and the trace does not say. The scorer handles this as
described in A3. Each corpus case must state whether its expected answer is
unique, and the fraction of cases that are not is published.

How often incomparable candidates occur on real traces is open question 6.

> **Revision, 2026-12-21.** *Originally said:* when two or more candidate
> constraints for a slot each meet the gates and each permits a probe
> another refuses, the generator emits all of them and marks the slot
> `pending`. *Testing showed* (M4 phase 4): in the grammar as built, each
> slot type has exactly one generalisation axis. A path generalises by
> directory, a number by range, and a URL by host. Format classes and URL
> paths, the two second axes named above, are not built. So every slot's
> candidate set is a chain, and no slot can be pending. The corpus holds one
> antichain, `two-acceptable-logs`' `.log` files answer, and it lies
> outside the grammar: the generator cannot emit it. *Changed because:*
> building the pending-slot flow, or a second axis to exercise it, would
> build for a case the method has not earned. Ordered alternatives are
> built for every slot: the pick, and its next tighter and next looser
> candidate, each with the observed calls it covers, examples of what it
> additionally admits, its evidence, and whether the gates would choose
> it. The pending slot is not built. The rule above stands for when a
> second axis is earned, and the trigger for that is OPEN_QUESTIONS.md 25.

## B7. Config wedging

The alternatives are to rewrite the client's configuration, to print the edit, or
to print by default with an opt-in write.

The choice is to print, which is the maintainer's lean, and to ship no write mode
in the first version. `overgrant wedge` reads the client configuration, prints
the exact replacement for the chosen server entry and the line that undoes it,
and changes nothing. A tool whose threat model warns about software that silently
alters how agents reach their tools should not be such software.

Three details follow. The printed line pins the tool's own version, because an
unpinned `npx -y overgrant` on this stream is a supply-chain exposure of exactly
the kind the report flags in others. The printed line carries the `--profile` and
`--server-id` labels from A1. And client configurations often hold tokens in
their `env` blocks, so the command prints only the lines it proposes to change
and never echoes environment values.

This is wrong if hand-editing JSON is a barrier that stops adoption, which for a
tool distributed by `npx` is a serious cost. If early users report that, the
response is a write mode that shows the diff, asks for confirmation and keeps a
backup.

## B8. Benchmark sampling frame

### The figures do not agree, and that has to be settled first

The brief characterises the registry with four figures. My crawl of the same
registry does not reproduce them.

| Measure | Brief | My crawl (VERIFIED against the crawl; coverage incomplete) |
|---|---|---|
| Largest single publisher | 1,505 servers | 4,383 (`io.github.mrfentmen`); no publisher has 1,505, and none has between 1,400 and 1,600 |
| Top-10 publishers' share | about 17.7% | 17.2% (14,076 of 82,020) |
| Literal placeholder description | 21 servers | 0 |
| Descriptions under 40 characters | 578 | 2,706 |

My crawl stops at `io.usefulapi`, so it is missing every later namespace. That
could explain a missing publisher or missing placeholder entries. It cannot
explain a largest publisher nearly three times bigger than the brief's, or a
short-description count nearly five times bigger. The two sets of figures were
produced from different snapshots, different definitions of "publisher", or both.
Neither set should be published until a complete crawl exists and the definitions
are written down. Here, "publisher" means the namespace before the slash in the
server name.

> **Revision, 2026-12-22.** *Originally said:* the figures above, from a
> crawl of 2026-12-12 that stopped at `io.usefulapi`. *Testing showed*
> (M5 phase 1, a complete crawl of 2026-12-22 that ended on an empty
> cursor, every server's latest version, `bench/data/registry-2026-12-22.jsonl.gz`):
>
> | Measure | Incomplete crawl | Complete crawl |
> |---|---|---|
> | Servers | 82,020 | 101,834 |
> | Publishers | 49,262 | 62,491 |
> | Largest single publisher | 4,383 | 4,400 (none has between 1,400 and 1,600) |
> | Three largest publishers | 4,383; 2,366; 2,176 | 4,400; 2,366; 2,223 |
> | Top-10 publishers' share | 17.2% | 15.3% |
> | Publishers with exactly one server | 90.2% | 90.7% |
> | `io.github.*` against other namespaces | 46,926 / 35,091 | 50,487 / 51,347 |
> | Descriptions under 40 characters | 2,706 | 3,014 |
> | Latest version published October to December 2026 | 69% | 73.9% (75,289) |
> | After capping each publisher at three servers | 56,045 | 70,661 |
>
> **The brief's figures are date mismatches, not discrepancies.** The
> 1,505 and the 578 come from third-party crawls dated 2026-09-10 (30,375
> servers) and 2026-07-28 (18,843 servers). The dates and sizes were
> supplied with the decision; I have not checked those crawls. The
> registry has grown three to five times since, so the counts were never
> comparable. The rates are:
>
> | Measure | Third-party crawl | Complete crawl, 2026-12-22 |
> |---|---|---|
> | Descriptions under 40 characters | 578 / 18,843 = 3.1% (2026-07-28) | 3,014 / 101,834 = 3.0% |
> | Largest single publisher's share | 1,505 / 30,375 = 5.0% (2026-09-10) | 4,400 / 101,834 = 4.3% |
>
> Both rates held across a growth of more than three times, so the
> composition of the registry is stable on these two measures. The two
> crawlers may not define a description or a publisher exactly alike; the
> agreement of the rates suggests they are close.
>
> **Placeholder descriptions.** The two template strings, matched
> case-insensitively as substrings: "Description of my MCP server" in 23
> servers (22 exact) and "An MCP server that provides [describe what your
> server does]" in 6 (all exact). Together that is 29 servers (0.028%)
> under 26 publishers. The earlier crawl's 0 was a search error in
> that crawl, and is recorded as one. At least 6 of the 29 lie within its
> name range and have a latest version published before 2026-12-12, so a
> correct search would have found them. The other 23 are past its cut or
> were published later, so the gap from 0 to 29 is partly growth. The
> 0 itself is an error. The brief's
> 21 carries no crawl date, so it has no rate to compare. *Changed because:*
> the qualitative picture survived and every specific figure moved. One
> publisher still dominates. About 90% of publishers still have one
> server. Recent bulk publishing still makes up most of the registry, more
> so than before. But each number differs from the incomplete crawl's, and
> the `io.github.*` majority reversed. Only a complete crawl could say
> which figures held.
> The complete crawl's figures replace the incomplete ones wherever this
> document or the benchmark quotes them.

The qualitative picture in the brief is confirmed and is, if anything, stronger.
The three largest publishers have 4,383, 2,366 and 2,176 servers, and their
entries are visibly template-generated: one publishes names like
`2-dimensional-array-mcp` and `3d-printer-filament-mcp`, another names like
`aba-ok` and `abs-ok`. Of the latest versions in the crawl, 56,681 of 82,020, or
69%, were published in October, November or December 2026. A uniform random
sample of this registry would mostly measure three months of bulk publishing.

Two further facts from the crawl shape the frame. There are 49,262 publishers,
and 90.2% of them have exactly one server. And 46,926 servers are under
`io.github.*` against 35,091 under other namespaces.

### The alternatives

A uniform sample is rejected for the reason above. Weighting by install count
answers "what do people run", but download counts are heavy-tailed and can be
inflated, so a weighted estimate would rest on a handful of packages and would be
manipulable. Excluding stubs by description length is rejected because it is a
poor signal: a twelve-character description can belong to a working server. A
purely curated list is defensible only as a supplement, since the curator's
choices become the result.

### The choice: three populations, reported separately

The benchmark answers three different questions and must not blend them.

**The head census.** The top few hundred locally launchable servers by a public
install signal, enumerated completely. This answers "what is on developers'
machines". It is the headline, because it is the population the tool's users
have. Whether an install signal exists for enough of the registry to build this
list is open question 7.

**The stratified sample.** Strata are the product of transport shape (remote,
local via npm, local via another ecosystem), namespace kind (`io.github.*` or
other) and, where an install signal exists, an install tier. A fixed number of
servers is drawn from each stratum with a published seed, after capping each
publisher at three servers chosen at random. In the crawl, a cap of three reduces
82,020 servers to 56,045 and removes the influence of the template publishers
without any judgement about which servers are spam. Each stratum is reported on
its own. A proportion estimated to within five points at 95% confidence needs
about 385 servers, so that is the minimum for any stratum whose figure is quoted.

**The full population.** Capped and uncapped totals, reported as secondary
context and labelled as dominated by recent bulk publishing.

Stub servers are not excluded in advance. Every sampled server is attempted, and
the result is published as a funnel: sampled, reachable, answered `tools/list`,
returned at least one tool. A server that offers no tools is a finding about the
registry, not noise to be filtered before anyone sees it.

The frame is committed with the result: the registry snapshot date, the crawl's
coverage, the definition of publisher, the cap, the strata, the seed and the list
of sampled server names.

This is wrong if the namespace split does not correspond to a real difference in
publisher verification, which rests on a fact marked NOT VERIFIED above, or if
install signals cover so little of the registry that the head census cannot be
built.

---

# Part D

## D1. Positioning

Overgrant records the tool calls an AI agent makes through the Model Context
Protocol and derives, from what the agent did across sessions, a policy that
removes what it was granted and did not use. Deriving policy from observed calls
is not new, and neither is doing it for MCP. MCPProxy, a maintained proxy with
453 stars, ships `access suggest`, merged in October 2026, which reads refused
calls from its audit log and proposes the profile change that would admit each;
it works only in the widening direction and never proposes removing a grant.
TensorGreed's l2m merged a feature that same month that suggests rules built from
recorded calls. The repository karanb192/mcp-least-privilege contains a script
that turns a trace into a deny-by-default policy allowing only the tools that
were used, which is narrowing, though it grants on a single call, generalises
every path to its top-level directory, lets failed calls grant, and trusts the
server's own annotations. mcp-seatbelt builds a behavioural baseline from audit
logs for anomaly notes and derives no policy. In research, AgentGuardian learns
argument patterns from staging traces with the help of a language model, and
MiniScope mines permission hierarchies from past executions. The structural
ancestors are older still: `audit2allow` for SELinux and `audit2rbac` for
Kubernetes replay an audit log into a minimal policy, and the policy-mining
literature, from Xu and Stoller's attribute-based mining in 2014 through the
role-mining work before it, treats the general problem. What none of these do is
say how often the derived policy is wrong. Overgrant's contribution is a
derivation method whose generalisation is gated on evidence, with failed calls
granting nothing and server annotations treated as claims; an explicit
presentation of alternatives when the evidence supports more than one policy,
following the finding that minimal grants are not always unique; and a public
corpus with a scorer that reports recall, over-grant, precision and breakage at
the level of individual arguments and can score any other tool's policy on the
same cases. It uses no language model anywhere.

## D2. The destructive-tool answer

The objection in MCPProxy's issue #1700 is that a learning mode "runs the calls,
so it is the wrong tool for the destructive ones." It was written about a
specific proposal: a profile that logs instead of blocking, so that an operator
can learn what to admit. For that proposal the objection is correct.

Learning what to admit is widening. To learn that an agent needs `delete_branch`,
a widening system must see the agent try to call it. If the system blocks the
attempt, nothing dangerous runs and the operator reviews a refusal; that is what
MCPProxy built. If the system logs and allows, the destructive call executes in
order to be learned. The objection is the observation that the second design pays
for its knowledge with the event it is supposed to guard against.

Narrowing has a different structure. Its evidence is absence. To conclude that an
agent does not need `delete_file`, Overgrant needs `delete_file` to have gone
uncalled across enough session-days. Observing that requires no call to be made,
attempted or refused. The destructive capability is removed without having been
exercised. The objection does not apply to this half of the design, because the
thing it objects to, running the call, never happens.

The other half of the design is not exempt, and the answer has to say so. A
derived policy also contains positive grants, and those come from calls that
ran. Three residual facts follow.

Overgrant offers no protection during recording. While it records, the agent
holds everything the server grants and the proxy forwards every byte. It derives
policy for the next session. It must never be described as protecting the session
it is recording.

A destructive call that was observed becomes a grant. If the agent deleted a file
during recording, the derived policy permits that deletion again, and if a
prompt injection induced the deletion, the policy has learned the attack. The
mitigations are the cross-session evidence gate, a review flag that the generator
sets on any allowed tool whose name or schema looks destructive so that it cannot
be enforced without an explicit approval, and the report's listing of every such
grant. These reduce the risk. They do not remove it.

Narrowing on absence will remove rare legitimate operations. A cleanup that runs
monthly will be absent from a two-week recording and will be denied. That failure
is a refusal the user sees, which is the safe direction to fail, but it is a real
cost and it is what held-out breakage measures.

## D3. Threat model

### What the tool detects

**Over-provisioned servers.** The gap between granted and exercised, per binding,
at tool and argument level. This is the primary output.

**Unexercised destructive capability.** Granted tools never called, ranked by a
judgement from tool name and schema that the server does not control, with the
server's annotations shown beside it as claims. Because `destructiveHint`
defaults to true, a server that annotates nothing is declaring everything
destructive, so the annotation cannot be the ranking signal.

**Mid-session tool injection.** Detected by comparing successive `tools/list`
results. The `list_changed` notification corroborates but is not relied on, since
in the current protocol it reaches only clients that subscribed.

**Changed tool definitions.** A description or schema that differs from the one
fingerprinted at derivation, which is how a tool-poisoning payload would arrive
after approval.

**Suspicious first-seen descriptions.** A small set of static indicators:
invisible or bidirectional Unicode characters, phrases from a fixed catalogue of
instruction-like text, references to other servers' tools, and unusual length.
These are heuristics and are labelled as such. Without a language model the tool
cannot judge what a description means, and a carefully written poisoned
description will pass.

**Reverse-direction requests.** A server that answers a tool call by requiring
input from the client, recorded with the kinds requested (inference, roots, user
elicitation), and server-initiated requests from legacy-era servers.

**Annotation mismatches.** A tool claiming to be read-only whose name or schema
suggests writing.

### What the tool does not detect

It does not detect misuse inside a permitted call. It does not see what a call
returns, so it cannot detect a permitted read that delivers objects outside the
grant. It does not constrain free-text arguments, which remain a channel for
exfiltration to any allowed tool that accepts them. It cannot tell a server whose
code changed from one whose code did not if the tool list is the same. It does
not see servers reached over HTTP in the first version. It does not defend
against a compromised client or a second configuration entry that reaches the
same server without the proxy.

### Threats against the tool

The recorder sits on the stream that carries every argument of every tool call.

**The log as a target.** An attacker who reads the session directory learns which
servers and tools the user's agents use, the file paths and hostnames they touch,
the timing of their work, and whatever secrets redaction missed. At the raw
capture level they learn every argument. Session directories are created with
mode 0700 and files with 0600, results are never stored, and the default capture
level stores no free text. This limits the loss. It does not make the directory
safe to share or back up carelessly, and the README says that.

**Policy poisoning during recording.** This is the most important threat specific
to a deriving tool. A malicious server cannot make calls, but it can return
content that induces the model to make them, and calls made during recording
become evidence. An injection that causes a destructive call in two sessions can
earn that call a place in the policy. The cross-session gate raises the cost, the
destructive-tool review flag forces a human look, and the policy document shows
the evidence for each grant. The residual risk is that a patient attacker's
induced behaviour is indistinguishable from the user's own, and the tool cannot
tell them apart.

**Log tampering.** An attacker who can write to the session directory can add
observations and so widen the next derived policy. Such an attacker already runs
as the user. The threat is recorded as out of scope, with the note that review of
the derived policy is the only control.

**Parser differentials under enforcement.** The proxy and the server each parse
the same bytes. If a frame has a duplicate key, or a tool name that differs from
an allowed one only in a look-alike character, the two parsers can disagree about
which tool is being called, and a disagreement is a bypass. Under enforcement,
any frame the proxy cannot parse unambiguously is refused, and tool names are
compared byte for byte.

**Hostile frames.** A very large or malformed frame aimed at the recorder. The
forward-first design means the passthrough does not depend on the parser. The
recorder caps what it will parse and records the rest as an oversized frame,
without truncating what it forwards.

**Terminal injection.** Tool names and descriptions are server-controlled text
that `report` prints. Control characters and escape sequences are stripped before
printing.

**The tool's own supply chain.** The wedge line runs this package on every
launch. The printed line pins the version, each dependency is justified in its
commit, and the dependency count is kept small because each one runs on this
stream.

**Exported policies failing open.** A consumer using a stock validator ignores
the extension keywords. Every restricting extension keyword is paired with a
standard keyword, as described in A2.

**Failure modes.** If the recorder fails while recording, the proxy keeps
forwarding, since recording must never break the client. If the enforcer fails
while enforcing, the proxy stops forwarding. A control that fails open is not a
control.

---

# One loose end from Phase 0

FEASIBILITY.md left the status of JSON-RPC batching unconfirmed. The current
schema file, `schema/2026-07-28/schema.ts`, contains no occurrence of the word
"batch" in its 99,387 bytes (VERIFIED by search this session), so the current
revision defines no batch message types. That is evidence of absence in the
schema and not a statement in the specification text. The design does not depend
on the answer: if a frame parses to a JSON array, the recorder treats each
element as a message and never treats the frame as an error.

---

# Open questions

Each of these could not be settled without data. None blocks M0.

1. **Is (profile, server) the right granularity?** Record one week of real use
   across at least two clients. Derive policies per profile and per (profile,
   working directory). If per-profile policies for the same server are nearly
   identical, the split costs evidence for nothing. If policies within a profile
   diverge by working directory, the default profile is too coarse.

2. **Do session-days approximate conversations?** From the same week, plot the
   gaps between consecutive calls within each process lifetime. If the
   distribution has a clear break, an idle-gap split is defensible and
   session-days undercount. If it has none, session-days stand.

3. **How much does filesystem knowledge improve path rules?** Score the path
   cases of the corpus twice, once with trace-only derivation and once with the
   derivation-time filesystem check. The difference in over-grant and breakage
   decides whether the check is worth recommending.

4. **Is the confidence estimate calibrated?** For each rule, compare the
   estimated chance of breakage on the next session with the observed held-out
   breakage, across the corpus and the dogfood traces. If the estimate does not
   predict, it is replaced by raw counts and a coarse tier.

5. **How often do tool fingerprints change?** Track the surface fingerprint of
   every server used during dogfooding for a month. The rate of description-only
   and schema changes decides whether deny-until-reviewed is workable as the
   default.

6. **How often are candidate constraints incomparable?** Run the candidate
   generator over the dogfood traces and count slots with two or more
   incomparable candidates. This sets how prominent the pending-slot flow needs
   to be, and gives the project its own figure in place of the borrowed one.

7. **Does an install signal cover enough of the registry?** For the npm-packaged
   servers in a complete crawl, query public download counts and report coverage
   and the shape of the distribution. If coverage is low, the head census falls
   back to a published curated list and says so.

8. **Which registry figures are right?** Complete the crawl past `io.usefulapi`,
   fix the definitions of publisher, placeholder and stub in writing, and
   recompute the four figures on which the brief and this document disagree.

9. **Is namespace kind a real verification boundary?** Read the registry's
   publishing documentation and confirm how each namespace kind is
   authenticated, before the benchmark uses it as a stratum.

10. **Are the listed token shapes current?** Check each secret pattern against
    the vendor's documentation and against a set of known-format test strings
    before the redaction pass is written.

11. **What does l2m's suggestion feature actually do?** Read its source, as was
    done for karanb192. The positioning paragraph describes it from its pull
    request text only.

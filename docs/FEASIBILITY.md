# FEASIBILITY — Phase 0

Written 2026-12-12. Two questions gate the build: is the protocol stable enough to
wedge into, and is there a reachable public server population large enough to
benchmark against. Both are answered below from live sources and from a throwaway
probe run on this machine. Neither answer came from model training data; the
protocol has moved materially since mid-2026 and the assumptions in the build
brief are partly out of date as a result.

Verdict up front:

- **Protocol: feasible, but the brief's capture list must change.** stdio framing is
  simple and stable. However the current revision (2026-07-28) **deleted the
  `initialize` handshake**, **deprecated sampling**, and **removed server-initiated
  requests entirely**. Two protocol eras are live in the wild simultaneously — of 10
  real servers that responded, 5 spoke the modern era and 5 only the legacy one.
- **Benchmark: feasible by a very large margin.** **13,273 distinct npx-launchable,
  credential-free stdio servers** are enumerable programmatically with a fully
  derivable launch command, from a crawl of 82,020 distinct servers. The gate was
  100. It is passed by two orders of magnitude, with no extrapolation.
- **On the premise:** Streamable HTTP does lead, but not overwhelmingly — **60.7% of
  distinct servers are remote-only, 38.7% ship as a locally launchable package.** A
  stdio recorder addresses a large minority of the registry and the clear majority of
  what runs on a developer's machine. stdio is the right M0 target.
- **The positioning claim is false and must be rewritten.** "None DERIVE one" is
  refuted by a merged, documented feature of a 453-star MCP proxy, plus two smaller
  projects and two academic systems. What survives: no *commercial* gateway derives,
  nothing derives in the *narrowing* direction, and **nobody measures accuracy**. The
  third is the real contribution. Details and the revised framing are below.
- **One specified milestone has a methodological bug.** M3's single hand-authored
  expected policy per case is unsound: the minimal sufficient grant is provably
  non-unique for ~30% of realistic cases. The corpus must score against a set of
  acceptable minima. Fix in design, before writing the scorer.

---

## 0.1 Protocol

### Source and method

Read the live specification at `modelcontextprotocol.io/specification/2026-07-28/*`
and the authoritative `schema/2026-07-28/schema.ts` from the `modelcontextprotocol`
GitHub repository. Then verified behaviour empirically by launching 14 real npm MCP
servers over stdio and speaking both eras to them. Raw probe output is in the
scratchpad, not this repo.

### Current revision

`2026-07-28` is current. The versioning page states: "The **current** protocol
version is 2026-07-28". The lifecycle documentation calls this the "Modern" era and
calls `2025-11-25` and earlier "Legacy". `2024-11-05` still appears as a supported
value in error examples.

### Framing — stdio (confirmed in spec and on the wire)

Quoted from the 2026-07-28 stdio transport page:

- "Messages are delimited by newlines, and **MUST NOT** contain embedded newlines."
- "The server **MUST NOT** write anything to its `stdout` that is not a valid MCP message."
- "The client **MUST NOT** write anything to the server's `stdin` that is not a valid MCP message."
- "The server **MUST NOT** write JSON-RPC *requests* to `stdout`."
- stderr: "The server **MAY** write UTF-8 strings to `stderr` for any logging purposes."
  The client "**MAY** capture, forward, or ignore" it and "**SHOULD NOT** assume
  `stderr` output indicates error conditions."

Measured against `@modelcontextprotocol/server-everything`: a `server/discover` plus
`tools/list` exchange produced **45,921 bytes of stdout containing exactly 2 newline
bytes in 2 frames**. The `tools/list` reply alone was a **single 40,535-byte line**.

One empirical result worth recording because it contradicts the obvious assumption:
that 40 KB frame was delivered by the OS in **one** 40,536-byte chunk, not split. So
mid-frame fragmentation is real in principle but **does not reliably appear by
observation** on macOS at these sizes. The transparency test must therefore *force*
adversarial chunk boundaries synthetically; it cannot wait to witness them. This is
the single most important design note for M0.

The spec says nothing about ordering, buffering, or batching on the stdio page, and
I could not confirm from the pages read whether JSON-RPC batching is permitted,
deprecated, or removed. **Open gap**, flagged rather than guessed.

### The handshake is gone (modern era)

This is the largest change and it invalidates part of the brief's capture plan.

> "There is no negotiation handshake. Every request carries its protocol version,
> and the server accepts or rejects each request independently."

Every request must carry `_meta` keys:

| `_meta` key | Required? |
|---|---|
| `io.modelcontextprotocol/protocolVersion` | REQUIRED on every request |
| `io.modelcontextprotocol/clientCapabilities` | REQUIRED on every request |
| `io.modelcontextprotocol/clientInfo` | optional; clients SHOULD send on every request |

Server identity moved too. There is **no top-level `serverInfo`** in the modern era;
it lives in each result's `_meta["io.modelcontextprotocol/serverInfo"]`, which
servers SHOULD include on **every** result. For a recorder this is easier, not
harder — identity is available continuously rather than once at startup.

Discovery replaces the handshake. Servers **MUST** implement `server/discover`;
clients **MAY** call it:

```ts
export interface DiscoverResult extends CacheableResult {
  supportedVersions: string[];
  capabilities: ServerCapabilities;
  instructions?: string;
}
```

`CacheableResult` adds required `ttlMs` and `cacheScope`. All results now carry a
required `resultType` field; absent `resultType` **MUST** be treated as `"complete"`
for backward compatibility.

Version mismatch is now `UnsupportedProtocolVersionError`, code **-32022**, with
`data.supported` and `data.requested`. Legacy used `-32602`.

### Both eras are live — measured

A recorder cannot assume an era. Fourteen current npm servers, launched fresh today
with no credentials:

| Server | Era that answered | Tools listed | Tools annotated |
|---|---|---|---|
| `@modelcontextprotocol/server-everything` | modern (`server/discover`) | 23 | 23 |
| `@modelcontextprotocol/server-filesystem` | modern | 16 | 16 |
| `@modelcontextprotocol/server-memory` | modern | 9 | 9 |
| `@modelcontextprotocol/server-sequential-thinking` | modern | 1 | 1 |
| `@upstash/context7-mcp` | modern | 2 | 2 |
| `@modelcontextprotocol/server-github` | legacy (`initialize`) | 26 | **0** |
| `@modelcontextprotocol/server-puppeteer` | legacy | 7 | **0** |
| `@playwright/mcp` | legacy | 25 | 25 |
| `firecrawl-mcp` | legacy | 28 | 28 |
| `exa-mcp-server` | legacy | 2 | 2 |
| `@modelcontextprotocol/server-brave-search` | — | — | hard-fails: `BRAVE_API_KEY` required |
| `@modelcontextprotocol/server-slack` | — | — | hard-fails: `SLACK_BOT_TOKEN` required |
| `@modelcontextprotocol/server-google-maps` | — | — | hard-fails: `GOOGLE_MAPS_API_KEY` required |
| `@modelcontextprotocol/server-git` | — | — | npm 404, no longer published |

**5 modern / 5 legacy** among responders. The spec's own guidance is to probe
`server/discover` first and fall back to `initialize`, and that "The fallback
**MUST NOT** be keyed to one specific error code."

Implication for the proxy: it must be **era-agnostic and purely observational**. It
cannot know which era the client and server will settle on, so it must never
participate in negotiation, never inject `_meta`, and never rewrite. This argues for
the forward-first architecture described below.

### Reverse direction: rewritten, and it is now a better signal

The brief treats `sampling/createMessage` as a server-initiated request. That no
longer exists. The multi-round-trip page states server-initiated requests "are no
longer supported" and calls it a breaking change. Sampling itself is **deprecated as
of 2026-07-28** (migration: "Integrate directly with LLM provider APIs"), alongside
**roots**, **logging**, and **Dynamic Client Registration**. Nothing is removed yet —
earliest removal is the first revision on or after 2027-07-28.

A server now escalates by answering a `tools/call` with:

```ts
export interface InputRequiredResult extends Result {
  inputRequests?: InputRequests;   // CreateMessageRequest | ListRootsRequest | ElicitRequest
  requestState?: string;           // opaque; client MUST NOT interpret
}
```

`resultType` becomes `"input_required"`. The client satisfies the requests and
**retries the original call with a new JSON-RPC id**, plus `inputResponses` keyed
identically and `requestState` echoed verbatim. Only `prompts/get`, `resources/read`
and `tools/call` may do this.

This is a **more** interesting capture target than the old sampling request, not
less: a server demanding inference, filesystem roots, or a user prompt *in the middle
of a tool call* is a privilege escalation that is now visible as a property of that
specific call. M1 should capture `resultType == "input_required"` and the kinds inside
`inputRequests`, and keep legacy server-initiated request capture for legacy servers.

### `tools/list_changed` no longer broadcasts

Shape:

```json
{ "jsonrpc": "2.0", "method": "notifications/tools/list_changed",
  "params": { "_meta": { "io.modelcontextprotocol/subscriptionId": "listen-1" } } }
```

It requires the `tools.listChanged` capability, and is delivered **only to clients
that have opened a `subscriptions/listen` stream with `toolsListChanged: true`**. A
client that never opens one never receives it.

**Design consequence:** rug-pull detection must not depend on this notification. The
recorder should **diff successive `tools/list` responses itself** and treat the
notification as a corroborating signal. That is era-independent, works for clients
that never subscribe, and is strictly more robust. The spec also helpfully states the
tool list "**MUST NOT** vary per-connection or as a side effect of other requests on
the connection" but "**MAY** vary by the authorization presented" — so a diff that
*does* move is either a legitimate update or a violation, and both are reportable.

### Tool annotations: still present, and the defaults are the story

`ToolAnnotations` survives unchanged in 2026-07-28 and is not deprecated. Verbatim
from `schema.ts`:

> NOTE: all properties in `ToolAnnotations` are **hints**. They are not guaranteed to
> provide a faithful description of tool behavior (including descriptive properties
> like `title`). Clients should never make tool use decisions based on
> `ToolAnnotations` received from untrusted servers.

That sentence is the project's licence to treat annotations as claims, quoted from
the spec itself. It belongs in the README verbatim.

| Field | Default |
|---|---|
| `readOnlyHint` | `false` |
| `destructiveHint` | **`true`** (meaningful only when `readOnlyHint == false`) |
| `idempotentHint` | `false` |
| `openWorldHint` | **`true`** |

**`destructiveHint` defaults to `true`.** This breaks the brief's M2 plan as written.
"Rank unexercised tools by declared destructiveness" assumes absence means unknown.
Per spec, absence means **destructive and open-world**. My probe found 8 of 10
servers annotate every tool and 2 annotate none — `server-github` declares 26 tools
with zero annotations, `server-puppeteer` 7 with zero. Under spec defaults all 33 are
"destructive". So for those servers the ranking is flat and carries no information.

M2 must therefore rank on a signal the server does not control — tool name and input
schema shape — and print the server's claim beside it, explicitly labelled as an
unverified claim. That turns "annotations as claims" from a README disclaimer into
load-bearing logic. It also makes M5's most quotable metric possible: *servers
asserting `readOnlyHint: true` on tools whose names and schemas suggest otherwise* is
measurable only across the ~80% that annotate at all.

### `tools/call` error model (matters for the "failed call grants nothing" rule)

Two distinct mechanisms, and the brief's invariant depends on catching both:

1. **Protocol error** — JSON-RPC `error` object. Causes: unknown tool, malformed
   request, server error.
2. **Tool execution error** — a normal `result` with `isError: true`. Causes: API
   failure, input validation, business logic.

A recorder that only checks for JSON-RPC `error` will treat every failed-but-
well-formed call as a success and grant permission for it. Both paths must mark the
observation as non-granting.

---

## 0.2 Benchmark feasibility

### Method

Crawled the official registry's public REST API, `GET
https://registry.modelcontextprotocol.io/v0/servers?limit=100`, cursor-paginated, no
authentication, identifying the client honestly in the user-agent. Read access needed
no credentials. The registry is in **preview** status with no published rate limits;
its aggregator guidance suggests pulling "on a regular but infrequent basis (for
example, once per hour)", and this was a single one-off crawl.

**Coverage caveat, stated plainly:** the crawl ran 3,100 pages and hit my own page
cap, not the end of the registry. It covers the alphabetical range `a` through
`io.u`, which includes the dominant `ai.*`, `com.*`, `io.github.*` namespaces.
**These are floors, not a whole-registry census.** 35 of 3,127 page bodies failed
JSON parsing (raw control characters inside response strings), so ~1.1% of fetched
pages are missing from the counts.

**A correction worth recording, because it is a lesson about this dataset.** My first
pass covered only `a`–`com.s` and produced a 90.1% remote / 9.6% local split. The
full crawl gives **60.7% / 38.7%**. The alphabetical prefix was badly unrepresentative:
remote SaaS vendors cluster in early namespaces, and `io.github.*` — overwhelmingly
local packages — sorts late. Cursor-paginated alphabetical sampling of this registry
is not a random sample, and any figure drawn from a prefix of it should be assumed
skewed. I had published the 90% number one iteration earlier; it was wrong.

A second caveat that matters more than the first: **registry composition measures
publisher behaviour, not install base.** Remote SaaS vendors have a strong incentive
to list; the stdio servers developers actually run locally are under-represented.
Every percentage here describes the registry, not what is on anyone's laptop.

### What the registry contains

From 3,092 successfully parsed pages:

| Measure | Count |
|---|---|
| Entries returned (one per **version**) | 309,100 |
| **Distinct server names** | **82,020** |
| Active | 80,762 |
| Deprecated | 1,258 |

Entry count overstates servers by **3.8x**: the API returns every published version as
its own entry. The worst offenders are extreme —
`io.github.brilliantdirectories/brilliant-directories-mcp` has **1,358** entries,
`ai.bowmark/bowmark` 1,189, `io.github.devantler-tech/ksail` 1,054. Any count that
does not dedupe by name is inflated several-fold, which is worth knowing because the
widely-quoted "how many MCP servers exist" figures are mostly undeduped.

### Transport shape

| Shape of distinct server | Count | Share |
|---|---|---|
| `remotes` only (HTTP endpoint) | 49,783 | **60.7%** |
| `packages` only (locally launchable) | 25,804 | **31.5%** |
| Both | 5,884 | 7.2% |
| Neither (unusable metadata) | 549 | 0.7% |

| Declared transport | Count |
|---|---|
| Remote: `streamable-http` | 56,421 |
| Remote: `sse` (deprecated transport) | 1,080 |
| Package: `stdio` | 34,182 |
| Package: `streamable-http` | 714 |
| Package: `sse` | 34 |

Streamable HTTP leads, but the honest answer to the brief's question is **no, it has
not displaced stdio**. Locally launchable servers are 38.7% of the registry, and when
a server ships as a local package it is stdio by a factor of 48 (34,182 vs 714). The
two transports serve different niches rather than competing: hosted servers were never
local to begin with.

Package ecosystems: npm 22,227, pypi 6,463, mcpb 3,082, oci 2,755, cargo 204, nuget
199. npm is the clear majority, which suits a TypeScript tool distributed by npx.

### The reachable population — the number that gates Layer 3

| Population | Count |
|---|---|
| Locally launchable distinct servers (`packages` present) | 31,688 |
| …declaring a secret (API key / token) | 11,427 (36.1%) |
| …**declaring no secret** | **20,261 (63.9%)** |
| Credential-free **and** stdio | 20,160 |
| Credential-free, stdio, **npm → npx-launchable** | **13,273** |

Launch commands are fully machine-derivable. Sampled output:

```
npx -y @achromat-ai/mcp-server@0.1.6     # ai.achromat/mcp-server
npx -y @adeu/mcp-server@1.7.1            # ai.adeu/adeu
npx -y @agentutility/mcp-compose@0.13.0  # ai.agentutility/mcp-compose
```

**13,273 against a gate of 100.** The benchmark is feasible by two orders of
magnitude and Layer 3 does not need to be rebalanced into a qualitative study. The
practical constraint on M5 is not finding servers, it is choosing a defensible sample
and rate-limiting politely — which is a sampling-design problem, not a feasibility
problem.

For the ~20 server sample the brief asked for, I used real launches rather than
README reading. Of 14 well-known servers: **14/14 spawned**, **10/14 returned a
complete `tools/list` with no credentials**, **3/14 hard-failed at startup on a
missing API key**, **1/14 is no longer published on npm**. Notably
`@modelcontextprotocol/server-github` listed all **26** tools with no token at all —
`tools/list` is routinely available even when `tools/call` would not be. That is
exactly the asymmetry the benchmark needs, and it is what makes the brief's ethics
rule ("enumerate declared capabilities only") practical rather than limiting.

### A safer and larger benchmark path

Remote servers: 55,667, of which only **9,544 (17.1%)** declare a secret header. The
remaining **46,123** are candidates for `tools/list` enumeration **over HTTP without
launching any third-party code**. That is more than triple the stdio path and carries
materially less risk — no arbitrary npm `postinstall` scripts executing on the
measurement machine. OAuth-gated endpoints will cut into that figure; I have not
measured how far and am not estimating it.

Recommendation: make **remote HTTP enumeration the primary benchmark path** and the
13,273 npx-able stdio servers the secondary one, sampled rather than exhausted. Both
populations are large enough that the ethics constraints in the brief cost nothing —
declared-capability enumeration alone yields a bigger dataset than any invocation-based
approach would, which is a convenient alignment of safety and sample size.

One blocking detail: **the registry does not carry tool lists.** Essentially no entry
declares its tools anywhere; the server object exposes `name`,
`description`, `title`, `version`, `websiteUrl`, `repository`, `icons`, `remotes`,
`packages`, `_meta` and nothing about tools. Every tool-count statistic in M5 must
come from actually connecting. There is no shortcut dataset.

### Secondary directories

Not needed for the gate, and not relied on. Third-party directories self-report
Glama ~124k, PulseMCP ~21.5k, mcp.so ~20.8k as of late 2026, and one survey puts the
distinct total at 13–19k. That survey figure is now clearly too low: the official
registry alone yields **82,020 deduplicated distinct servers from an incomplete
crawl**, so it is larger than every directory except Glama's self-reported count.
Smithery is shutting down its proxy service and is unreliable as a source. The
official registry is sufficient on its own and is the only one with a clean,
unauthenticated, cursor-paginated API.

---

## Prior art — the brief's positioning claim is false as stated

The brief asserts: "Every one of them ENFORCES a policy supplied to it. None DERIVE
one." **That is false, and it has to be corrected before a line of code is written,**
because a reviewer who finds the counter-examples after reading an unqualified claim
will discount everything else in the repo.

I verified each counter-example directly against the GitHub API and raw docs rather
than taking a research summary's word for it.

### Confirmed counter-examples

| Artifact | What it does | Verified | Scale |
|---|---|---|---|
| **MCPProxy** `mcpproxy access suggest` | Reads its own audit log, groups profile refusals, prints the command that would admit each blocked tool. `--patch` emits a merged profile document. | PR #1718 **merged 2026-10-22**, commit `fa75d60`; command documented in `docs/cli/profile-commands.md` | **453 stars, 84 forks — a real project** |
| **TensorGreed/l2m** PR #121 | "Least privilege from real runs: simulate MCP tool rules on recorded calls and suggest least-privilege rules." Simulate-on-history, derive-from-actual-calls, shadow mode. | **merged 2026-10-30** | 0 stars |
| **karanb192/mcp-least-privilege** | `tools/derive_policy.py` reads a trace and "emits a deny-by-default policy allowing exactly what was used." The literal thesis. | exists, pushed 2026-11-01 | 2 stars, 0 forks |
| **@kryptosai/mcp-seatbelt** | `baseline` subcommand: "Generate a behavioral baseline from audit logs"; `audit` mode documented as a learning mode. | package v0.7.1 exists; **whether `baseline` emits an enforceable policy or only an anomaly profile is unverified** | npm |

Academic work already does policy learning from agent traces: **AgentGuardian**
(arXiv:2601.10440) "monitors execution traces to learn legitimate agent behaviors"
and "derives adaptive policies that regulate tool calls"; **MiniScope**
(arXiv:2512.11147) mines a permission hierarchy from past task executions via role
mining. A 2025 survey (arXiv:2511.20920) names the exact gap as an open problem.

### What survives, in descending strength

1. **No major or commercial MCP gateway derives tool policy from observed traffic.**
   Solid. Docker MCP Gateway, Microsoft APIM/Agent 365, Kong AI Gateway, Cloudflare
   MCP portals, Teleport, Lunar.dev MCPX, IBM ContextForge, Obot, Pomerium, Solo.io
   agentgateway, Bifrost, Auth0, WorkOS — all enforce hand-authored policy; nearly all
   record tool calls richly enough to derive one; none do. Two vendors had the
   machinery in adjacent products and **killed it** rather than extend it to MCP:
   Teleport Access Monitoring (deprecated v19, removed v20) and Microsoft Entra
   Permissions Management with its Permission Creep Index (retired 2025-11-01). That
   is a more interesting motivation than an empty-space claim.
2. **Nothing derives in the *narrowing* direction.** MCPProxy is **widen-only** — it
   derives from *refusals*, suggests what to admit, and explicitly "never offers to
   widen a deny rule." Removing granted-but-never-exercised surface is absent from
   every product checked. Kong, Obot and Cloudflare surface tool-usage frequency but
   never turn it into a tightening suggestion. Since AWS IAM Access Analyzer is
   specifically a narrowing mechanism, **this is the sharpest surviving framing and
   the one closest to the pitch.**
3. **Nobody measures.** This is the real differentiator and it is the one the brief
   already demands. None of MCPProxy, l2m, karanb192 or mcp-seatbelt ships a corpus
   of traces with hand-authored expected policies and publishes precision, recall,
   over-grant and breakage numbers. The M3-before-M4 ordering is the defensible
   contribution: not "we derive policies" but "we derive policies and here is how
   often we are wrong."

**Revised positioning for the README:** cite MCPProxy, l2m, karanb192 and
AgentGuardian up front, by name, then claim the narrowing direction and the
measurement. Do not claim novelty of derivation.

### Structural ancestors to cite instead of only IAM Access Analyzer

`audit2allow` (SELinux) and `audit2rbac` (Kubernetes) are the canonical "replay the
audit log, emit the minimal policy" tools and are closer structural ancestors than
IAM Access Analyzer. Also expected: Xu & Stoller, *Mining Attribute-Based Access
Control Policies* (IEEE TDSC 2014); RBAC role mining (Vaidya RoleMiner, Molloy, Li);
Bui & Stoller on ReBAC mining; Netflix RepoKid/Aardvark; GCP IAM Recommender.
Omitting the policy-mining literature reads as not knowing the field.

### Two papers that attack the method — and one changes M3

- **"Incomparable Minima in Agent Tool Authorization"** (arXiv:2610.31914) finds the
  minimal sufficient grant is **not unique for 29.8–33.3% of Microsoft Graph tasks**.
  **This is a methodological bug in M3 as specified.** "Hand-authored EXPECTED
  POLICIES" presumes one right answer per case. For roughly a third of realistic
  cases there are several incomparable correct answers, so scoring a derived policy
  against a single expected document would penalise correct output. The corpus must
  express expected policy as a **set of acceptable minima, or an equivalence class
  with explicit over/under-grant bounds**, and the scorer must credit any member.
  Resolve this in M3's design, not after.
- **"OverReach"** (arXiv:2612.04826) finds least-privilege policies keyed on tool name
  plus arguments still "permitted calls that delivered objects outside the grant" —
  a known failure mode for exactly the argument-generalization M4 proposes. It belongs
  in the limitations section and should have a corpus case.

### The strongest objection to the project, from a competitor

MCPProxy's issue #1700 rejects a learning mode on safety grounds: *"A 'learning mode'
profile that logs instead of blocking. Faster to tune but it runs the calls, so it is
the wrong tool for the destructive ones."* That objection is correct and must be
answered in DESIGN.md D2, not dodged. The partial answer: Overgrant records what an
agent *already does* under grants the user has already given, and grants nothing new —
but it is still true that the first session is unprotected, and that a destructive
call observed once becomes a permission. The honest framing is that Overgrant derives
policy for the *next* session, and should never be described as a safeguard for the
session it is recording.

---

## Recommended architecture

### Principle: forward first, parse second

Byte transparency should be **structural, not tested-for**. The tap writes bytes
downstream *before* any parser sees a copy; parsing happens on a clone and can never
block, reorder, buffer, or mutate the forwarded stream. If the parser throws, bytes
keep flowing. A recorder that parses-then-forwards has already lost the invariant and
is only one malformed frame away from killing the client.

```
overgrant/
  src/
    wire/
      framer.ts        # newline framing over a byte clone; offset-based, never rewrites
      tap.ts           # passthrough-first duplex tap
    transport/
      stdio.ts         # subprocess wedge (M0 only)
                       # http.ts deferred — interface exists, implementation does not
    protocol/
      era.ts           # observational era detection: modern | legacy | unknown
      events.ts        # normalized, era-independent event model
    record/
      redact.ts        # redaction before write
      session.ts       # JSONL writer, 0600 files / 0700 dirs
    report/ policy/ enforce/
  corpus/ scorer/
```

### The normalized event model is the key abstraction

Two live protocol eras must not leak past the protocol layer, or every later
milestone branches on era. Normalize:

| Wire observation (either era) | Normalized event |
|---|---|
| `initialize` result, or `server/discover` result, or `_meta` serverInfo on any result | `ServerIdentity` |
| `tools/list` result (either era, paginated) | `GrantedSurface` |
| `tools/call` request | `Exercised` |
| JSON-RPC `error` **or** `result.isError == true` | `ExerciseFailed` (never grants) |
| `resultType == "input_required"` + `inputRequests`, or a legacy server→client request | `ReverseRequest` |
| diff of successive `GrantedSurface`, with `list_changed` as corroboration | `SurfaceChanged` |

M2 through M5 consume only these. That is what makes the dual-era mess a Phase-0
problem rather than a permanent tax.

### M0 test plan (write before the feature)

The invariant is byte transparency, so the test must attack buffering directly:

1. **Golden bytes, both directions.** Scripted fake server replays a recorded byte
   sequence; assert SHA-256 of bytes in == bytes out, each way.
2. **Forced fragmentation.** Drive the same bytes through the tap at every chunk
   boundary from 1 byte upward, including splits *inside a frame* and *inside a
   multi-byte UTF-8 sequence*. Property-based, because observation alone will not
   produce these — the 40 KB frame measured above arrived intact in one chunk.
3. **Large frames.** The real 40,535-byte `tools/list` frame, plus a synthetic 10 MB
   frame.
4. **Hostile stdout.** Invalid JSON, non-UTF8 bytes, bare `\r\n`, a server that
   violates the spec and prints a log line to stdout. All must pass through unchanged
   and be recorded as unparsed, never dropped, never crash the proxy.
5. **stderr.** Byte-identical passthrough, never interleaved into stdout.
6. **Process semantics.** Exit codes (0, 1, 42), death by SIGTERM/SIGKILL, stdin EOF
   propagation, and the proxy not outliving its child.
7. **Backpressure.** A slow downstream reader must cause neither loss nor reordering:
   `write()` returning `false` must be respected. *The brief does not mention this,
   and it is the most likely source of a real-world "mis-buffered byte."*

### Scope decisions

- **Build M0 for stdio only.** It is where the config-edit wedge works and where
  local agents run. Keep `wire/` and `protocol/` transport-agnostic so Streamable
  HTTP can be added later without touching them — but write no HTTP code in M0.
- **Benchmark enumeration is a separate code path from the recorder.** It talks HTTP
  to remote servers and does not need the proxy at all. Do not couple them.
- **`overgrant` is available on npm** (as are `mcp-overgrant` and `overgrant-mcp`).
  Claiming it early is cheap insurance for a tool whose distribution is the point.
- **No standard MCP policy schema exists.** Each gateway defines its own Rego input
  shape (Kuadrant keys on Keycloak roles, Maverics on `input.request.mcp.type`,
  EnforceAuth on `input.method` plus tool name, Dapr on the raw JSON-RPC body). The
  common pattern is default-deny `allow`, keyed on method, tool name and principal.
  So "canonical JSON plus a Rego exporter" is the right call, and the exporter should
  target at least one real consumer's documented input shape rather than an invented
  one.

### Risks carried into M1

- JSON-RPC batching status is unconfirmed. If batching is permitted, one frame may
  contain several messages and every "one frame = one message" assumption breaks.
  Resolve before M1.
- Sampling, roots and logging are deprecated with removal no earlier than 2027-07-28.
  Capture them, but behind the normalized `ReverseRequest` event so their removal is
  a protocol-layer edit, not a refactor.
- `server/discover` results are cacheable (`ttlMs`, `cacheScope`). A client that
  caches may never re-issue discovery, so the recorder must not rely on seeing it
  within any given session.

### Risks carried into M3 and M4

- **Ground truth is not single-valued** (arXiv:2610.31914). Design the corpus so each
  case carries a set of acceptable minimal policies, plus explicit over-grant and
  under-grant bounds, and have the scorer credit any member of the set. If this is
  deferred, every number M3 produces is measuring the wrong thing.
- **Argument-level grants leak** (arXiv:2612.04826). Name-plus-argument policies have
  a demonstrated failure mode where permitted calls return objects outside the grant.
  Add a corpus case for it and state it in limitations rather than discovering it in
  review.
- **The observation paradox.** Deriving policy from behaviour requires letting the
  behaviour happen first. Overgrant must never be positioned as protecting the session
  it records.

---

## Status

Both Phase 0 gates pass: the protocol is tractable, and the reachable server
population exceeds the 100-server threshold by more than two orders of magnitude.

Three corrections to the brief came out of this probe and should be settled before
M0: the capture list must follow the 2026-07-28 message shapes rather than the
`initialize`/`sampling` era, the prior-art claim must be narrowed to the narrowing
direction plus measurement, and M3's ground-truth model must allow multiple correct
answers.

No implementation code has been written. The only code produced was a throwaway
protocol probe kept in a scratch directory outside this repository.

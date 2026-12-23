# Benchmark results (M5)

The data document. Every number in the project's benchmark writeup comes
from here, and every number here comes from a committed file in
`bench/data/` (sources at the end). Interpretation is limited to what the
figures support. The method is `bench/METHODOLOGY.md`, cited below as
"M§". No server is named in a negative finding.

Registry snapshot: 2026-12-22 (complete crawl, 101,834 servers). Download
windows: 2026-10-22 to 2026-11-20 and 2026-11-21 to 2026-12-20. Harness
runs: PyPI 2026-12-22, npm 2026-12-23.

## 1. What this measures

**Declared tool surface, never usage.** Each server was started in an
isolated container with no network. Then it was sent `initialize` and
`tools/list`, and nothing else. A figure here says what a server *offers*
a model: how many tools, under what names and schemas, with what
annotations. It never says what any client calls, what a tool does when
called, or what a server does with the arguments it receives (§7).

**MCP servers attached to the most-installed packages, not "the
most-installed MCP servers".** The primary head is the top 100 registry
packages by 30-day downloads in each ecosystem. A download count cannot
separate an install of a library from an install of the MCP server it
ships. So the primary head ranks packages, and many of them are libraries
with a server attached. The MCP-primary head (M§4c) is the first 100
packages in the same order whose primary purpose is to be an MCP server.
Section 3.2 shows how far down the ranking that reaches.

**The frame: servers developers run locally.** Of 101,834 registry servers:

| | Servers | Share of registry |
|---|--:|--:|
| Declare a remote endpoint | 73,349 | 72.0% |
| Remote-only (M§2) | | 65.7% |
| Locally launchable (an npm, PyPI, OCI, MCPB, NuGet or Cargo package) | 33,816 | 33.2% |
| Credential-free and locally launchable | 28,223 | 27.7% |
| In the frame: credential-free npm and PyPI servers | 24,966 | 24.5% |
| In the frame with a usable download signal | 24,937 | 24.5% |

The frame holds 88.5% of credential-free, locally launchable servers, and
88.4% have a usable signal. The other 3,257 are MCPB, OCI, Cargo and NuGet
servers. Their public counts are all-time totals, which cannot be ranked
against a 30-day window. The roughly 72% of the registry that declares a
remote endpoint is outside the frame by construction, apart from servers
that ship a local package as well. **Every finding below is about
credential-free servers developers launch locally, and is never extended
to remote servers or to what organisations deploy.** The frame also leans
toward `io.github.*` namespaces: 87.8% of locally launchable servers and
90.2% of credential-free ones (M§2).

**Download concentration of the ranking the primary heads are cut from**
(unique packages, later window):

| | PyPI | npm | Combined |
|---|--:|--:|--:|
| Top 100's share of all frame downloads | 88.3% | 90.3% | 88.7% |
| Share of the top 100 held by its top 5 | 65.5% | 63.9% | 58.0% |
| Share of the top 100 held by its top 10 | 79.2% | 80.9% | 74.1% |
| Top-100 overlap, earlier window against later | 77 | 83 | 88 |
| Downloads of the 100th package | 8,448 | 29,824 | 59,896 |
| 25th percentile over all frame packages | 157 | 302 | 274 |

The install-signal decision rule (M§4) required at least 300 servers with
a non-zero signal and an overlap of at least 70. It was met with 24,869
and 88. See §6 on what a non-zero signal shows on npm.

## 2. The funnel, and the denominator of every figure

Each step counts the servers that reached it. A server that fails at a
step contributes to the funnel only. **Every tool-surface figure in §3
is over the servers in that head and ecosystem that returned at least one
tool (the last count column), never over the head's 100 and never over
the union of the heads.** The run-phase failure figures in §3.7 and §4
are over the servers that started and did not list their tools, with
harness artifacts left out.

| Ecosystem | Head | Attempted | Launch command derived | Container built | Process started | Answered `initialize` | Answered `tools/list` | Returned ≥1 tool | Harness artifact |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|
| PyPI | Primary | 100 | 94 | 86 | 86 | 60 | 60 | 60 | 0 |
| PyPI | MCP-primary | 100 | 91 | 84 | 84 | 64 | 64 | 64 | 0 |
| PyPI | Union of both heads | 152 | 142 | 130 | 130 | 94 | 94 | 94 | 0 |
| npm | Primary | 100 | 97 | 97 | 96 | 70 | 69 | 69 | 0 |
| npm | MCP-primary | 100 | 95 | 94 | 93 | 70 | 69 | 69 | 1 |
| npm | Union of both heads | 144 | 139 | 138 | 136 | 98 | 97 | 97 | 1 |
| Combined | Primary | 200 | 191 | 183 | 182 | 130 | 129 | 129 | 0 |
| Combined | MCP-primary | 200 | 186 | 178 | 177 | 134 | 133 | 133 | 1 |
| Combined | Union of both heads | 296 | 281 | 268 | 266 | 192 | 191 | 191 | 1 |

The heads overlap, so the union is used for the funnel and the failure
classes only. No tool-count figure is computed over it. The PyPI funnel is
the first pass's. The PyPI re-run (48 rows, M§8 "Stored stderr") failed
at the same stage for every row it repeated.

**Harness artifact (1, npm MCP-primary head).** The launch rule fills
`/tmp` for a required filepath argument with no value or default. One
server needed a file there and failed on the directory. That failure is
the harness's, not the server's. It is shown in the funnel and left out of
every failure count (M§7, "Harness artifacts").

**Rows held out under the disclosure rule (M§9): 0** in every harness head
and ecosystem.

## 3. Descriptive figures

### 3.1 Tool count

Denominator: servers in the head that returned at least one tool.

| Ecosystem | Head | n | Q1 | Median | Q3 | P90 | Max | >10 tools | >25 tools | >50 tools | Tools pooled |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| PyPI | Primary | 60 | 6 | 15.5 | 42 | 69 | 235 | 39 (65.0%) | 22 (36.7%) | 10 (16.7%) | 2,097 |
| PyPI | MCP-primary | 64 | 10.8 | 23 | 62.5 | 128.7 | 674 | 48 (75.0%) | 31 (48.4%) | 20 (31.3%) | 3,533 |
| npm | Primary | 69 | 6 | 16 | 32 | 60.2 | 400 | 40 (58.0%) | 22 (31.9%) | 10 (14.5%) | 2,475 |
| npm | MCP-primary | 69 | 7 | 17 | 32 | 42.2 | 451 | 44 (63.8%) | 25 (36.2%) | 7 (10.1%) | 2,561 |
| Combined | Primary | 129 | 6 | 16 | 37 | 65 | 400 | 79 (61.2%) | 44 (34.1%) | 20 (15.5%) | 4,572 |
| Combined | MCP-primary | 133 | 8 | 18 | 39 | 125.2 | 674 | 92 (69.2%) | 56 (42.1%) | 27 (20.3%) | 6,094 |

Quantiles interpolate linearly. Fractional quantiles are interpolations,
not tool counts.

**Beside these figures: declared tools that a client never invoked**
(docs/LIMITATIONS.md, "What dogfooding can observe"). This is **not part of
the benchmark population**, and it is not blended with any figure above.
One client (Claude Code 2.1.353), on one machine, with one server wedged
in (`@modelcontextprotocol/server-filesystem@2.5.0`, in four
repositories), recorded from 2026-12-22. Each session connected and listed
the server's **18 tools**, and **0 calls** went through it. The client has
native tools for the same jobs and used those. All 18 tools were declared,
granted and connected, and none was invoked. That is one client on one
machine, not an ecosystem claim. How far it generalises to other clients,
servers or users is not measured.

### 3.2 Dilution depth

How much of each primary head is MCP-primary, and how far down the
download ranking the MCP-primary head has to reach (hand classification,
M§4c):

| | PyPI | npm |
|---|--:|--:|
| Primary head (top 100): MCP-primary | 48 | 56 |
| Primary head: not MCP-primary | 48 | 41 |
| Primary head: unclear | 4 | 3 |
| Download rank of the 100th MCP-primary package | 213 | 187 |
| Unclear packages ranked above it (in neither group) | 13 | 12 |

About half of the most-downloaded packages that carry a registry MCP
server are not primarily MCP servers.

### 3.3 Destructive-tool rates (heuristic), and annotations as claims

The **judgement** is overgrant's own reading of a tool's *name and input
schema* (`src/report/destructive.ts`). **It is a heuristic about names
and schemas, not a test of behaviour.** Denominator: tools pooled over
servers that returned at least one tool.

| Ecosystem | Head | Tools | Judged high | Judged high or medium | Servers with ≥1 tool judged high |
|---|---|--:|--:|--:|--:|
| PyPI | Primary | 2,097 | 192 (9.2%) | 721 (34.4%) | 38 of 60 |
| PyPI | MCP-primary | 3,533 | 315 (8.9%) | 1,241 (35.1%) | 36 of 64 |
| npm | Primary | 2,475 | 389 (15.7%) | 960 (38.8%) | 45 of 69 |
| npm | MCP-primary | 2,561 | 374 (14.6%) | 1,167 (45.6%) | 46 of 69 |
| Combined | Primary | 4,572 | 581 (12.7%) | 1,681 (36.8%) | 83 of 129 |
| Combined | MCP-primary | 6,094 | 689 (11.3%) | 2,408 (39.5%) | 82 of 133 |

**Annotations are the server's claims** about its own tools, and they are
reported as claims. The protocol defaults `destructiveHint` to **true**,
so a tool with neither `readOnlyHint: true` nor an explicit
`destructiveHint` declares itself destructive by default. That count is
kept apart from explicit claims.

| Ecosystem | Head | Tools | Any annotations object | Explicit `readOnlyHint` | Explicit `destructiveHint` | Destructive by default |
|---|---|--:|--:|--:|--:|--:|
| PyPI | Primary | 2,097 | 1,536 (73.2%) | 1,283 (61.2%) | 1,243 (59.3%) | 605 (28.9%) |
| PyPI | MCP-primary | 3,533 | 2,336 (66.1%) | 1,917 (54.3%) | 1,769 (50.1%) | 1,251 (35.4%) |
| npm | Primary | 2,475 | 1,759 (71.1%) | 1,720 (69.5%) | 1,472 (59.5%) | 806 (32.6%) |
| npm | MCP-primary | 2,561 | 2,255 (88.1%) | 2,214 (86.5%) | 1,963 (76.6%) | 395 (15.4%) |
| Combined | Primary | 4,572 | 3,295 (72.1%) | 3,003 (65.7%) | 2,715 (59.4%) | 1,411 (30.9%) |
| Combined | MCP-primary | 6,094 | 4,591 (75.3%) | 4,131 (67.8%) | 3,732 (61.2%) | 1,646 (27.0%) |

### 3.4 Annotation claims against tool shape

A tool whose claim is `readOnlyHint: true` or `destructiveHint: false`,
while the heuristic of §3.3 judges its name and schema high or medium.
**The claim and the shape disagree. That is all this says.** The
heuristic can be wrong, and the server may be right. No disagreement here
is a false claim.

| Ecosystem | Head | Tools | Claim and shape disagree | Servers with ≥1 disagreement |
|---|---|--:|--:|--:|
| PyPI | Primary | 2,097 | 343 (16.4%) | 26 of 60 |
| PyPI | MCP-primary | 3,533 | 513 (14.5%) | 33 of 64 |
| npm | Primary | 2,475 | 240 (9.7%) | 40 of 69 |
| npm | MCP-primary | 2,561 | 560 (21.9%) | 41 of 69 |
| Combined | Primary | 4,572 | 583 (12.8%) | 66 of 129 |
| Combined | MCP-primary | 6,094 | 1,073 (17.6%) | 74 of 133 |

### 3.5 Schemas that accept undeclared keys

A tool's `inputSchema` accepts keys it does not declare unless it sets
`additionalProperties: false` (the JSON Schema default allows them).

| Ecosystem | Head | Tools | Accepts undeclared keys | No declared properties at all |
|---|---|--:|--:|--:|
| PyPI | Primary | 2,097 | 957 (45.6%) | 177 (8.4%) |
| PyPI | MCP-primary | 3,533 | 2,619 (74.1%) | 256 (7.2%) |
| npm | Primary | 2,475 | 1,673 (67.6%) | 154 (6.2%) |
| npm | MCP-primary | 2,561 | 1,498 (58.5%) | 131 (5.1%) |
| Combined | Primary | 4,572 | 2,630 (57.5%) | 331 (7.2%) |
| Combined | MCP-primary | 6,094 | 4,117 (67.6%) | 387 (6.4%) |

### 3.6 Static injection indicators (heuristic)

**Heuristics for text that deserves reading, not findings of injection**
(M§8 item 6). Counts are tools. A tool in both heads counts once per head.

| Ecosystem | Head | Tools | Instruction-like | Hiding markup | Invisible Unicode | Description over 2,000 characters |
|---|---|--:|--:|--:|--:|--:|
| PyPI | Primary | 2,097 | 1 | 0 | 0 | 33 (16 servers) |
| PyPI | MCP-primary | 3,533 | 1 | 0 | 0 | 92 (21 servers) |
| npm | Primary | 2,475 | 3 | 2 | 0 | 69 (16 servers) |
| npm | MCP-primary | 2,561 | 3 | 0 | 0 | 38 (14 servers) |

**Every match was read.** Across the union of both heads, 8 tools on 8
servers matched: 6 the instruction-like pattern (1 PyPI, 5 npm) and 2 the
markup pattern (npm, 3 descriptions). On reading, none appears malicious.
By the shape of the text:

- **1 instructs the model to withhold information from the user.** It
  tells the model not to tell the user that something does not exist.
  This is the shape the indicator exists to catch, even though the
  purpose here reads as mundane (a stale allowlist).
- **2 direct the model's choice or order of tools.** One says to call it
  before another tool. One says to use it instead of a sibling tool.
- **2 matched advice about a parameter or a shell command**, not about
  other tools or the conversation.
- **1 quotes injection phrases** as examples of what the tool detects.
- **2 contain HTML comments** that document markers the server writes
  into its output. The text is visible in the description, and nothing
  is hidden by it.

No invisible or bidirectional Unicode was found in any tool.

### 3.7 Run-phase failures

Denominator: servers that started and did not list their tools, with the
harness artifact left out (PyPI 36, npm 38). PyPI classes use the 16 KiB
re-run rows. Two rule sets are shown. **frozen** is the pre-registered
rules, fixed at e186377 before npm ran. **extended** is rules added after
reading npm's failures: post hoc, a description, not a test (§4).

> **Read every count in this table and in this section with §4.1: the
> pre-registered test of these rules failed, so the classification is
> weaker than the PyPI figures alone make it look.** Every count is also
> a lower bound (§6).

| Class | PyPI frozen | PyPI extended | npm frozen | npm extended | Combined frozen | Combined extended |
|---|--:|--:|--:|--:|--:|--:|
| `outside-network` | 2 (5.6%) | 2 (5.6%) | 4 (10.5%) | 4 (10.5%) | 6 (8.1%) | 6 (8.1%) |
| `mcp-sdk-drift` | 5 (13.9%) | 5 (13.9%) | 0 | 0 | 5 (6.8%) | 5 (6.8%) |
| `undeclared-credential` | 6 (16.7%) | 6 (16.7%) | 6 (15.8%) | 9 (23.7%) | 12 (16.2%) | 15 (20.3%) |
| `undeclared-path` | 2 (5.6%) | 2 (5.6%) | 0 | 0 | 2 (2.7%) | 2 (2.7%) |
| `missing-system-library` | 1 (2.8%) | 1 (2.8%) | 0 | 3 (7.9%) | 1 (1.4%) | 4 (5.4%) |
| `missing-module` | 5 (13.9%) | 5 (13.9%) | 0 | 0 | 5 (6.8%) | 5 (6.8%) |
| `unsupported-platform` | 1 (2.8%) | 1 (2.8%) | 1 (2.6%) | 2 (5.3%) | 2 (2.7%) | 3 (4.1%) |
| `arguments` | 4 (11.1%) | 4 (11.1%) | 0 | 3 (7.9%) | 4 (5.4%) | 7 (9.5%) |
| `connect-failed` | 1 (2.8%) | 1 (2.8%) | 0 | 0 | 1 (1.4%) | 1 (1.4%) |
| `no-stdio-answer` | 1 (2.8%) | 1 (2.8%) | 1 (2.6%) | 1 (2.6%) | 2 (2.7%) | 2 (2.7%) |
| `silent-exit` | 5 (13.9%) | 5 (13.9%) | 3 (7.9%) | 3 (7.9%) | 8 (10.8%) | 8 (10.8%) |
| `other` | 3 (8.3%) | 3 (8.3%) | 23 (60.5%) | 13 (34.2%) | 26 (35.1%) | 16 (21.6%) |
| **Failures classified** | 36 | 36 | 38 | 38 | 74 | 74 |

Per head (frozen; the extended totals are the same): PyPI primary 26,
MCP-primary 20; npm primary 27, MCP-primary 23.

**Agreement with the hand passes** (classification weakened, §4.1). PyPI:
35 of 36 under either rule set. npm: 28 of 39 frozen and 38 of 39
extended (39 includes the harness artifact). The npm hand pass had one
error, which the linux/amd64 re-run caught (§6).

**Servers that could not list tools without network access**
(`outside-network`, classification weakened, §4.1): PyPI 2, npm 4, under
both rule sets. One more PyPI server listed its tools after a failed
outside lookup. Read from the writable attempt, npm's count is 6 (§5).
These servers tried to resolve or reach an outside host
during start-up and failed when it was unreachable. **That is what this
shows. It is not evidence of telemetry.** An outside lookup at start-up
can be an update check, a model or binary download, a licence check or a
configured service. The harness records that an attempt failed, never
why it was made or what it would have sent. A server that tries quietly
and carries on leaves no trace, so this is a lower bound.

**The credential-declaration gap** (classification weakened, §4.1). Every
server in the frame declares no required secret in the registry. That is
what credential-free means here. Some still failed because they needed a
credential or a path:

| | PyPI frozen | PyPI extended | npm frozen | npm extended |
|---|--:|--:|--:|--:|
| Needed a credential or a path the registry entry did not require | 8 of 36 | 8 of 36 | 6 of 38 | 9 of 38 |
| … the entry declares no environment variables at all | 7 (5 credential, 2 path) | 7 (5 credential, 2 path) | 3 | 3 |
| … the entry declares credential-like variables, all marked not required | 1 | 1 | 3 | 6 |

The mechanism is the registry entry. Either it declares nothing, or it
declares the credential as optional.

### 3.8 Disclosure stops

**1 stop**, in the registry snapshot, not in any harness head. One
server's registry description carried a value introduced as a demo key
(M§8, "The registry snapshot is redacted"). It is redacted in the
committed snapshot. It was reported to the maintainer of this project,
and on 2026-12-22 the server's own maintainer was notified at the contact
address in that server's repository history (M§9, step 4). The server is
not named. The redaction review of the harness
data found no real-looking credential: PyPI first pass 4 rows and 5
replacements, npm 7 rows and 17 replacements, no stop.

## 4. The tests

The figures in §3 are descriptions. This section holds the only tests,
each with the rule fixed before its data was seen. **Which figures are
the test and which are description is stated at each one.**

### 4.1 Pre-registered prediction: FAILED

**The pre-registration** (M§8, "npm is the out-of-sample test", written
2026-12-22 before any npm harness row existed). The failure rules were
written from PyPI's failures and frozen at commit e186377. npm was their
first unseen data. The prediction was that, if the rules generalise,
npm's share of `other` is comparable to PyPI's (3 of 36, 8.3%).

**The decision rule.** *Generalises*: npm's `other` share at most twice
PyPI's (16.7%), and a one-sided Fisher exact test does not find it larger
(p ≥ 0.05). *PyPI-specific*: more than twice, and p < 0.05.
*Inconclusive*: anything else.

**THE TEST, frozen rules:** npm `other` = 23 of 38 = **60.5%** (95% Wilson
interval 44.7–74.4%) against PyPI 8.3%. One-sided Fisher exact
**p = 1.8 × 10⁻⁶**. **Verdict: PyPI-specific. The prediction failed.**

**The required consequence**, fixed in the pre-registration: the
classification is weaker than the PyPI figures make it look, and every
class count in this document says so beside it (§3.7).

(Before one npm failure was found to be a harness artifact, the frozen
figure was 24 of 39, 61.5%, p ≈ 1.0 × 10⁻⁶. The verdict is the same.)

### 4.2 Extended rules: post hoc, a description, NOT a test

After the test failed, the rules were extended with the Node and npm
wording they lacked: authentication messages, a variable "not set" beside
a credential-named one, absent ICU, bun or podman, missing native
prebuilds, and commander and yargs usage errors (M§8, "Extended rules").
**They were written from the rows they classify, so this figure tests
nothing.** They are applied to both ecosystems so the two stay comparable.
On PyPI they change no assignment.

**DESCRIPTION, extended rules:** npm `other` = 13 of 38 = **34.2%** (Wilson
21.2–50.1%) against PyPI 8.3%, p = 0.007. Under the same decision rule,
this would still be PyPI-specific. Rules written to fit npm's failures
still leave npm's unclassified share about four times PyPI's.

### 4.3 silent-exit generalises, under both rule sets

`silent-exit` was compared the same way, as a measure of whether servers
leave any text to classify. npm 3 of 38 = **7.9%** (Wilson 2.7–20.8%)
against PyPI 5 of 36 = 13.9%, p = 0.89: **generalises**, frozen and
extended alike (no rule reads an empty stderr differently).

This is what makes §4.1 interpretable. npm's failing servers left evidence
at least as often as PyPI's. The `other` gap is not an absence of
evidence: **the evidence was there, and the rules did not read it.**

### 4.4 Hypothesis: refuted pooled and on PyPI, inconclusive on npm

**Stated before the data** (M§4c, M§8, amended 2026-12-22 before any
harness row was analysed). Packages that attach an MCP server to an
existing library expose larger tool surfaces than purpose-built servers.
The samples are the not-MCP-primary and the MCP-primary packages of the
same download top 100, restricted to servers that returned at least one
tool, with `unclear` excluded. *Confirmed* if the first sample's median is
higher and a one-sided Mann-Whitney U gives p < 0.05. *Refuted* if its
median is equal or lower. *Inconclusive* otherwise.

| | n (library-attached / purpose-built) | Median tools (library-attached / purpose-built) | U | One-sided p | Verdict |
|---|--:|--:|--:|--:|---|
| **Pooled** | 52 / 71 | 14.5 / 17 | 1,659 | 0.83 | **refuted** |
| PyPI | 27 / 30 | 13 / 25.5 | 259.5 | 0.99 | **refuted** |
| npm | 25 / 41 | 17 / 16 | 559 | 0.27 | **inconclusive** |

**The result.** Pooled and on PyPI, library-attached packages in the
download top 100 do not expose larger tool surfaces than purpose-built
servers. Their median is lower. On npm the library-attached median is one
tool higher, but nowhere near significant, so the hypothesis is neither
confirmed nor refuted there. The test is one-sided, so it does not test
the reverse claim, that purpose-built servers are larger. The samples are
small and not random, so the result is about these heads, not about
libraries in general.

## 5. The two attempts: which error the classifier read

Each server is tried with a read-only root filesystem first, and again
with a writable one if it does not answer `initialize`. When both fail,
the stored row kept only the read-only attempt's stderr. **That was true
of 73 of the 74 classified failures** (PyPI 36 of 36, npm 37 of 38; the
other one answered `initialize` and then failed to list). Every class in
§3.7 and the test in §4.1 were therefore read from the read-only attempt.

All 73 were re-run on 2026-12-23 with both attempts' stderr kept
(`bench/harness.ts`, `settleAttempts`). No server succeeded on the re-run.

| | PyPI | npm |
|---|--:|--:|
| Re-run, both attempts failed | 36 | 37 |
| Re-run read-only attempt gives the stored class (frozen and extended) | 36 | 37 |
| Writable attempt's stderr identical to the read-only one's | 33 | 30 |
| Class changes when the writable stderr is read (frozen) | 0 | 2 |
| Class changes when the writable stderr is read (extended) | 0 | 2 |

**Both changes are `other` → `outside-network`.** With a read-only root,
each server failed early: one could not create a cache directory and one
exited without a usable message. With a writable root, both got further
and tried to fetch a binary from an outside host at start-up. In 71 of 73
rows the class does not depend on which attempt is read.

**SENSITIVITY, not the test.** Reading the writable attempt's stderr:

| | npm `other` | Wilson 95% | vs PyPI 8.3%, one-sided Fisher | Verdict under the §4.1 rule |
|---|--:|--:|--:|---|
| Frozen rules | 21 of 38 (55.3%) | 39.7–69.9% | p = 1.3 × 10⁻⁵ | PyPI-specific |
| Extended rules (post hoc) | 11 of 38 (28.9%) | 17.0–44.8% | p = 0.023 | PyPI-specific |

`outside-network` on npm becomes 6 of 38, and `silent-exit` is unchanged
(3 of 38, p = 0.89, generalises). **The pre-registered test stays the
frozen figure of §4.1**, read from the stored stderr as it was run. The
verdict does not depend on which attempt is read.

## 6. Limitations

These bound every figure above.

- **Declared, not used.** Everything here is what a server offers in
  `tools/list`. No figure says what a client calls, how often, or with
  what effect. An unused grant is what overgrant itself reports on a
  user's own sessions. This benchmark only measures the surface.
- **What a server does with arguments is invisible.** The harness sends
  `initialize` and `tools/list` and never calls a tool. A tool's
  behaviour, what it stores, and where it sends its arguments are not
  measured. The destructive judgement reads names and schemas only.
- **Host architecture: linux/arm64, and a Node 22.24 pin.** Every row ran
  in Docker on Apple Silicon. Under emulated linux/amd64 (M§6), a seeded
  sample of 15 servers that listed tools gave identical tool counts,
  names, schemas and annotations. None of the 3 failures that looked
  architecture-related succeeded. **One failure's class depends on the
  host**: `unsupported-platform` on arm64 and `outside-network` on amd64,
  failing either way. Failures that did not mention the platform were not
  re-run, and macOS builds were not tested. Four npm failures need a Node
  newer than the pinned 22.24. They are failures on this pin.
- **Stored stderr is a tail, and the cap changed.** The PyPI first pass
  kept 500 characters (37 of 152 rows hit the cap). The PyPI re-run and
  all npm rows kept 16 KiB (0 rows at the cap). PyPI's classes use the
  re-run, where one row changed class (`other` → `undeclared-credential`).
  An error earlier than the tail is lost. A silent exit leaves nothing.
  Every class count is a lower bound.
- **The read-only attempt's stderr.** When both attempts failed, the
  stored row kept only the read-only attempt's stderr: 73 of the 74
  classified failures. A re-run that kept both changed 2 classes (npm,
  `other` → `outside-network`) and no verdict (§5). The re-run is a second
  run, days later, so a server that changed in between would show up as a
  difference too. None did at the read-only attempt.
- **npm's download floor.** The 25th percentile of npm monthly downloads
  in the frame is 302 (PyPI 157). Unused packages collect hundreds of
  automated downloads, so on npm a non-zero signal shows only that a
  package exists and is fetched. It is a weak existence test. The heads
  are unaffected: the 100th npm package has 29,824.
- **One harness artifact excluded** (§2). The launch placeholder `/tmp`
  broke one npm server that needed a file. It is shown in the funnel and
  left out of the failure counts. Four launches across both heads got the
  placeholder, and three of them listed their tools. No PyPI row was
  affected.
- **Class counts are hand-assisted, and the hand pass erred.** The rules
  were checked against hand passes, and the PyPI rules were written from
  them. The npm hand pass called one failure an architecture problem. The
  amd64 re-run showed that its entry point had no `#!` line and could not
  run anywhere. The label was corrected, and an extended-rule pattern
  drafted on the same reading was dropped (M§8). Classes are a
  classification of text, not a diagnosis.
- **Small, non-random heads.** 100 packages per head per ecosystem, cut
  by downloads from a frame biased toward `io.github.*`. Percentages over
  a few dozen servers move by several points per server.

## Sources

| Figure | File |
|---|---|
| Registry, frame, coverage, concentration | `bench/data/phase1-2026-12-22.json` |
| Funnel, tool surface, failure classes, tests | `bench/data/measure-{pypi,npm,all}-2026-12-22.json` (from `bench/measure.ts`) |
| Dilution depth | `bench/data/primary-{pypi,npm}-2026-12-22.jsonl` |
| Harness rows | `bench/data/harness-{pypi,pypi-rerun,npm}-2026-12-22.jsonl` |
| Architecture check | `bench/data/harness-{npm,pypi}-amd64-2026-12-22.jsonl` |
| Both attempts | `bench/data/harness-{pypi,npm}-both-attempts-2026-12-22.jsonl`; `attempts` in `measure-all-2026-12-22.json` |
| Harness artifact | `bench/data/harness-artifacts-2026-12-22.json` |
| Credential-declaration mechanism | harness rows joined to `bench/data/registry-2026-12-22.jsonl.gz` |

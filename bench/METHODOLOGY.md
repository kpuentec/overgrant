# Benchmark methodology (M5)

This document is written before the code it governs, and changed only by
dated notes. Results are in [RESULTS.md](RESULTS.md); raw data and the
frame are in [data/](data/).

## 1. What this can and cannot claim

The benchmark observes **declared capability only**: what a server lists in
its answer to `tools/list`, with the names, descriptions, input schemas and
annotations it gives. Nothing else.

It **cannot measure over-grant.** Over-grant is the gap between what is
granted and what an agent needs, and need is only visible in recorded use.
The benchmark never sees use. It never invokes a tool, so it cannot say
what any tool does, only what the server says about it.

So the honest headline combines two measurements, and always says which
is which:

> "The median server grants N tools *(benchmark: declared capability)*.
> In the sessions I recorded, agents exercised 2 of 18 *(overgrant's own
> recordings, one server, a handful of tasks)*."

Rules that follow, and that any writeup of these results must keep:

- No benchmark figure is phrased as if servers were measured in use. "A
  server grants N tools" is allowed; "agents use M of them" is allowed only
  when it cites recorded sessions, and never as a property of the
  benchmark population.
- A judgement this project makes from a name or a schema (a tool "looks
  destructive", a description "looks like an instruction") is labelled as
  a heuristic each time it is reported. It is not what the tool does.
- A server's annotation is reported as a claim. Where the claim and the
  shape disagree, that is reported as claims versus shape, never as a lie.
- Every population figure names its population (head census, stratified
  stratum, or full registry, docs/DESIGN.md B8). They are not blended.
- Numbers only in RESULTS.md. Interpretation is limited to what the data
  supports, and lives here or in clearly marked notes.

## 2. Populations

As docs/DESIGN.md B8: three populations, reported separately.

- **Head census**, in two heads (section 4c), over locally launchable,
  credential-free servers in the ecosystems that publish comparable
  recent-window download data (npm and PyPI; section 4):
  - the **primary head**: *MCP servers attached to the most-installed
    packages*, the top 100 by downloads. It is never called "the
    most-installed MCP servers".
  - the **MCP-primary head**: the first 100 packages, in the same download
    order, whose primary purpose is to be an MCP server (section 4c).

  Had the signal not covered enough of the registry (section 4, open
  question 7), a published curated list would have been used instead. Its
  curator and criteria would have been published, and it would have been
  described as curated, never as representative.
- **Stratified sample**: strata of transport shape, namespace kind and
  install tier, each publisher capped at three servers, a published seed.
- **Full registry**: totals, capped and uncapped, as context only.

### What the frame measures: servers developers run locally

The head census and every measurement drawn from it cover credential-free,
locally launchable servers. **This measures what developers run locally,
not what organisations deploy.** Both populations are real; only one is in
scope, and the reason is the sampling frame. It is not a judgement that
the other population matters less.

The frame is biased by construction, and the complete crawl of 2026-12-22
shows how strongly:

- 72.0% of registry servers declare a remote endpoint, and 65.7% are
  remote-only. None of them can enter a frame of local packages. The
  registry does not say who operates an endpoint, so the 72% is a
  transport figure, not a count of vendor services.
- Transport follows namespace. Of `io.github.*` servers, 48.5% declare a
  remote and 58.8% are locally launchable. Of all other namespaces, which
  are mostly domain names, 95.2% declare a remote and 8.0% are locally
  launchable. By alphabetical position, names up to `io.usefulapi` are
  69.2% remote and the names after it 96.8% (section 4b).
- So the frame is mostly `io.github.*`: 49.6% of the registry, 87.8% of
  locally launchable servers, 90.2% of credential-free ones.

An `io.github.*` namespace belongs to a GitHub account, which can be a
person or an organisation (open question 9). The frame therefore leans
toward open-source projects published from GitHub accounts and away from
services published under company domains. Any finding is stated for
servers developers launch locally. It is never extended to remote servers
or to what organisations deploy.

## 3. Definitions

- **Registry snapshot**: every server's latest version
  (`version=latest`) from the official registry API,
  `https://registry.modelcontextprotocol.io/v0/servers`, followed by cursor
  until the API returns no next cursor. The snapshot date is the date the
  crawl finished. Coverage is complete when the crawl ends on an empty
  cursor; anything less is reported as a partial crawl.
- **Publisher**: the namespace before the slash in the server name
  (`io.github.someone/x` has publisher `io.github.someone`).
- **Locally launchable**: the latest version declares at least one package
  whose transport is `stdio`.
- **npm-packaged**: a locally launchable server with a `stdio` package
  whose `registryType` is `npm`. The first such package, in the order the
  registry lists them, is the server's npm package.
- **Credential-free**: the package declares no environment variable and no
  argument that is required (`isRequired: true`) and either marked secret
  (`isSecret: true`) or named like a credential: the name matches
  `/(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|BEARER|COOKIE|SESSION)/i`.
  A stricter variant, no required environment variable at all, is
  reported beside it. A declaration is the publisher's; a server that
  needs a credential it did not declare is found in the funnel, not here.
- **Install signal**: daily download counts over the 60 days ending two
  days before the snapshot date, split into two consecutive 30-day
  windows. The later window is the signal; the earlier one is used only to
  test stability. For npm: npm's public API,
  `https://api.npmjs.org/downloads/`. For PyPI: **pypistats.org, a
  third-party service over PyPI's own BigQuery download dataset**, because
  PyPI publishes no download API itself. Its counts exclude known mirrors
  (`mirrors=false`). The retrieval date is recorded with the data, and
  every PyPI figure is labelled with its source.
- **Usable signal, and no data is never zero** (`bench/rows.ts`). Every
  package in the frame is in exactly one state, and each is counted per
  package and per server:
  - *counted*: the download service returned a series. Its window sum may
    be 0, and only a counted 0 is a zero.
  - *absent*: the service has no such package (a 404, or null for it
    inside an npm bulk 200). Each absent package is then checked against
    the registry it is claimed to be published to (`bench/exists.ts`),
    which splits it into *not on its registry* and *published, but no
    download data*.
  - *failed*: any other status, a timeout, or a 429 that persisted.
  - *unattempted*: no row at all.

  Only counted packages enter coverage, the distribution and the head
  ranking. A package without a count is never ranked, not even last.
- **Stability of the head**: the overlap between the top 100 by the later
  window and the top 100 by the earlier window, and the share of the top
  100's downloads held by its top 5 and top 10.

## 4. Open question 7: does the install signal cover enough?

Measured, for the credential-free npm-packaged servers and for all locally
launchable credential-free servers (npm is the only ecosystem queried, so
the second fraction is the honest coverage of the head census):

- coverage: the fraction with a usable signal
- the distribution of the signal: quantiles, and how many packages
  exceed 10, 100, 1,000 and 10,000 downloads in the window
- the stability and concentration of the top 100, as defined above

The decision rule, fixed before the numbers are seen: the head census is
built from the install signal if at least 300 credential-free locally
launchable servers have a usable non-zero signal, and the top 100 by the
later window overlaps the top 100 by the earlier window by at least 70.
Otherwise the curated fallback is used, and the reason is stated.

> **Disclosed 2026-12-23: on npm, a non-zero signal is a weak existence
> test.** The 25th percentile of npm's monthly downloads over the frame
> is 302 (PyPI: 157). A package nobody installs still collects a few
> hundred downloads a month on npm, most likely from mirrors, scanners
> and dependency bots. So "usable non-zero signal" shows that a package
> is published and fetched. It does not show that anyone runs it, and the
> count of 300 in the decision rule is met more easily on npm than the
> rule intended. The heads are not affected: they are the top 100 by
> downloads, and the 100th package on either head clears the floor by
> orders of magnitude.

## 4a. Outside the frame, with one shared reason

Credential-free locally launchable servers in other ecosystems are counted
and reported, never dropped. They sit outside the head census for one
reason: **their public signals are all-time totals, and an all-time total
cannot be ranked against a 30-day window.** That is a measurement
incompatibility.

- MCP bundles (`mcpb`), almost all hosted as GitHub release assets:
  GitHub reports per-asset download totals over all time. Unauthenticated
  access allows 60 requests an hour. No token is used.
- OCI images: most are on GHCR, which publishes no public pull count; the
  rest on Docker Hub, whose pull count is all-time.
- Cargo (crates.io) and NuGet: both publish all-time totals. They are also
  too few to move any figure.

## 4c. Two heads, because downloads measure packages

**Download counts cannot separate library installs from MCP-server
installs.** A package that is a general library and also ships an MCP
server is counted every time the library is installed, whether or not
anyone runs the server. No ranking fixes this, because it is a property of
the signal, not of how the signal is sorted. On PyPI, general libraries
that ship an MCP server fill much of the top of the download ranking. So
the primary head is named for what it measures, *MCP servers attached to
the most-installed packages*, and a second head is drawn by a rule
written down before it was applied.

**The MCP-primary rule.** Written 2026-12-22, before any package was
classified, and applied identically to PyPI and npm. A package is
MCP-primary if both of these hold:

1. **Its own description presents an MCP server as what the package is**,
   not as one capability among several. "An MCP server for X" qualifies.
   "A library for X, which also includes an MCP server" does not.
2. **The MCP server is its documented primary entry point.** The first
   usage instructions in its own README run the server or configure it in
   an MCP client. If the first usage is importing a library or running a
   different command, and the MCP server comes later, it does not qualify.

Edge cases, fixed in advance:
- A proxy, gateway or bridge that is itself served as an MCP server is
  MCP-primary if both conditions hold.
- An MCP client library, an SDK, or a framework for building servers is
  not, even if it ships an example server.
- If the evidence does not settle either condition, the verdict is
  `unclear`. An `unclear` package is not in the MCP-primary head and is
  counted separately.

**Evidence and record.** The evidence is the package registry's own
metadata, retrieved and dated: PyPI's JSON API (`info.summary` and the
README in `info.description`), and npm's registry document (`description`
and `readme`). The summary is read first, then the README's opening and
first usage section if the summary does not settle it. Each row records
the package, its download rank, the verdict, the line of evidence the
verdict was judged from, and the date. The whole classification is
published (`bench/data/primary-<ecosystem>-<date>.jsonl`), so a reader can
disagree with specific rows.

**Who classified.** The classification was done by reading each package's
evidence, not by keyword matching: "mcp" in a name is wrong in both
directions. The reader was Claude, an AI assistant working for the
author, with every verdict recorded so that it can be checked.

**Dilution depth.** Classification walks down the download ranking until
100 MCP-primary packages are found. Two figures are reported per
ecosystem and combined: how many of the top 100 by downloads are
MCP-primary, and the rank at which the 100th MCP-primary package falls.

**Both heads are run through the harness** (sections 6 and 7). Their tool
counts, destructive-tool rates and annotation behaviour are reported side
by side. One hypothesis is stated before the data: packages that add an
MCP server to an existing library expose larger tool surfaces than
purpose-built servers, because they wrap an API that already exists. It
is tested by comparing the tool-count distributions of the
non-MCP-primary packages in the primary head against the MCP-primary
head. It is reported as confirmed or refuted, with the numbers.

## 4b. A truncated crawl distorts; it does not only undercount

The registry API pages in alphabetical order of server name, and
namespaces are not spread evenly through the alphabet. A crawl that stops
early therefore misstates the registry's composition, not just its size.
Two truncated crawls show it. In each case the complete crawl of
2026-12-22 measures the cut on the same names.

- The crawl of 2026-12-12 stopped at `io.usefulapi`. The names past that
  point hold 10,281 servers in the complete crawl, and none are
  `io.github.*`: `org.*`, `uk.*`, `net.*`, `xyz.*`, `tech.*`, `ru.*`, `me.*`,
  `sh.*`, other `io.*` and more. With those names missing, `io.github.*`
  looked like a majority (46,926 against 35,091) when it is not (50,487
  against 51,347).
- The first pass in docs/FEASIBILITY.md covered `a`–`com.s` and gave a 90.1%
  remote share. On those names the complete crawl gives 95.4% remote,
  against 72.0% for the whole registry.

The cut can bias a figure either way. Names up to `io.usefulapi` are 69.2%
remote and the names after it 96.8%, so the 2026-12-12 cut understated the
remote share where the `com.s` cut overstated it. The rule that follows is
that no figure is taken from a crawl that did not end on an empty cursor.
The snapshot header's `complete` field records this.

## 5. Client conduct

- Identification: every request carries the user agent
  `overgrant-benchmark/0.1 (read-only research crawl; +https://github.com/kpuentec/overgrant)`,
  which names the tool, what it is doing, and where to find and contact
  the project.
- **A site's crawler policy is followed or the site is not crawled.** If a
  policy asks for something (contact details, a rate, a different data
  source), it is provided, or the site is left alone. It is never crawled
  around.
- Rate: at most one request per second to the registry; one request
  every **4 seconds** to the npm downloads API; and for pypistats.org at most one
  request per 1.2 seconds, under its published IP limit of 60 a minute,
  slowing further when its rate-limit headers say so. pypistats asks
  that it not be used to download every package's history and that
  results be cached. This pass fetches one named set of packages once,
  and the results are committed, so it is never fetched again for the same
  snapshot. A failed request is retried at most three times with a
  growing pause, then recorded as failed. A request that has not finished
  in 60 seconds counts as failed.
- A 429 is the service's rate policy, published or not. The client waits
  at least a minute, or the `retry-after` it is given, and asks the same
  request again. It never skips past a 429 and never records one as a
  missing package. npm documents no request rate and sends no rate-limit
  headers, so its 429s are the only signal it gives.
- **The npm rate was chosen to stay under npm's ceiling, not to bounce
  off it.** Observed 2026-12-22 on the scoped, one-package-a-request
  phase:

  | Gap between requests | Observation | 429s |
  |---|---|---|
  | 0.5 s (first pass) | npm began refusing bulk requests | many; pass discarded |
  | 1 s | about 15 requests, then a 429, repeatedly | 22 in 28 minutes |
  | 3 s | | 2 in the first 4 minutes |
  | 4 s | | 0 in two windows of 7 and 12 minutes |

  4 seconds is the slowest rate tried that was seen to clear, and it gives
  about 15 requests a minute. A single 429 still triggers the minute-long
  wait. Throughput is about what the 1-second rate achieved once its
  waits are counted, so the slower pace costs nothing and stops leaning
  on the limit. The full pass is about 12.5 hours. It runs under
  `caffeinate -i` so that idle sleep cannot cut a connection, and it
  resumes from its checkpoint if it is stopped. It was stopped and resumed
  once on purpose to test that.

> **Note, 2026-12-22.** The first npm pass ran at two requests a second
> and gave up on a 429 after three short retries. It was stopped when
> npm began answering bulk requests with 429, and none of its rows are
> used. The pass that produced the committed counts ran at the rates
> above.

> **Note, 2026-12-22.** The registry snapshot of 2026-12-22 was crawled
> before the project URL was added to the user agent, with
> `overgrant-benchmark/0.1 (read-only research crawl)`. The snapshot's
> header records the agent it used. Every later request carries the URL.
- Read-only public endpoints only. No authentication, no credentials, no
  attempt to reach anything the API does not list.

## 6. Container isolation (phase 2)

Written 2026-12-22, before the harness code. Every server runs in Docker
(Docker Desktop, linux/arm64), one server at a time, in two phases. The
rule that shapes both: **no third-party code runs while the network is
up.**

**Base images, pinned by digest.**
- npm: `node@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e`
  (node:22-bookworm-slim)
- PyPI: `python@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2`
  (python:3.12-slim-bookworm); and for releases that need a newer interpreter,
  `python@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7`
  (3.13) and `python@sha256:4d84f2ac464feeb211ba2fdc3e8766446938404b01ab71b16171404119d20b85`
  (3.14). An entry that names an exact interpreter (`--python 3.13`) gets
  it. Otherwise 3.12 is tried first, and if pip cannot find a matching
  release, 3.13 and then 3.14, with everything else unchanged. The row
  records which interpreter was used.

**The declared base: a standard developer environment, fixed 2026-12-22.**
Each base image above gets the same small set of system tools, installed
from Debian bookworm with apt when the base is built, and recorded with
exact package versions in `bench/data/base-images-<date>.json`:

`ca-certificates curl git openssh-client procps unzip xz-utils`

The reason: these are on essentially every developer machine. macOS has
them with the command-line tools that git itself needs, and a Linux
workstation has them in any normal install. Common install and runtime
paths assume them: git for libraries that shell out to it, curl and CA
certificates for TLS, unzip and xz for archives, ps for process
management. What is deliberately left out: compilers and build
toolchains, browsers, ffmpeg and media tools, database clients, Docker,
and a second language runtime (no Node in the Python images, no Python in
the Node image).

**Hard rule: the set is never changed because a specific server failed.**
Fitting the container to the sample would empty the failure bucket of its
meaning. A server that needs anything outside the declared base fails,
and the funnel records what was missing, where the error says so (for
example `spawn ffmpeg ENOENT`, `sh: chromium: not found`). "Servers that
need system tools beyond a standard developer environment" is a
reportable category, not a defect to engineer away.

**Install phase: network on, no package code.**
- npm: `npm install --ignore-scripts --no-audit --no-fund` of the exact
  registry version. Lifecycle scripts (preinstall, install, postinstall)
  are package code, so they never run. A server that needs one will fail
  later in the funnel, and that is recorded.
- PyPI: `pip install --only-binary=:all:` into a virtual environment.
  Building an sdist runs its setup code, so only wheels are accepted, and
  a server published only as an sdist fails at "container built".
- Network: Docker's default bridge. Restricting it to the npm registry or
  PyPI is **not enforced at the network level**, because that needs an
  allowlisting proxy, which this harness does not have. The control is
  the one above instead: npm and pip are the only programs that run, and
  they fetch only from their registries.
- The container runs as the image's non-root user (uid 1000 for node; a
  created uid 1000 for python). It has every capability dropped,
  `no-new-privileges`, a 1 GiB memory limit, a 256-process limit, and a
  hard 300-second timeout, after which it is killed. No host path is
  mounted and no host environment variable is passed.
- The installed container is committed to a local image. The npm cache
  is deleted before the commit.

**Run phase: network off.**

```
docker run -i --rm --network none --read-only
  --tmpfs /tmp:rw,nosuid,nodev,size=64m --tmpfs /home/app:rw,nosuid,nodev,size=16m
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges
  --memory 512m --memory-swap 512m --pids-limit 128 --cpus 1
  -e HOME=/home/app <installed image> <entry point> [arguments]
```

- No mounts of any kind: the host filesystem, `~/.overgrant` and this
  repository are unreachable. Only the listed environment is set.
  Arguments that name a directory name a path under `/tmp`.
- **Read-only root filesystem where tolerated.** Every server is tried
  read-only first. If it does not answer `initialize` that way, it is
  tried once more with a writable root filesystem and every other control
  unchanged, and the result records which mode answered.
- A hard timeout of 60 seconds for the whole exchange. When it fires,
  the container is killed with `docker kill`, and every run ends with
  `docker rm -f` whether it succeeded or not.

**Entry point.** npm: the package's own bin from
`node_modules/.bin`, chosen in the install phase (a single bin, or the
bin named like the package). PyPI: the package's console script in the
virtual environment, chosen the same way. A package with no
identifiable entry point fails at "process started".

### Host architecture: a stated limitation

> **Added 2026-12-23.** Every head row was measured on one host, Docker
> Desktop on Apple Silicon, so containers ran **linux/arm64**. Most MCP
> clients run on x86-64 or on macOS. The base digests are multi-arch
> indexes, so the harness can run the same pinned bases as linux/amd64
> under emulation (`OVERGRANT_BENCH_PLATFORM=linux/amd64`, `--recheck`).
> Emulated rows go to separate `*-amd64-*` files and are never mixed into
> the native ones.
>
> *The check.* Three npm failures blamed the architecture in their own
> stderr or looked as if they did. All three were re-run under
> linux/amd64, and so was a seeded sample of 15 servers that listed
> their tools (10 npm, 5 PyPI; seed `overgrant-arch-check-2026-12-23`).
>
> - **Successes:** all 15 gave the same tool count, tool names, input
>   schemas and annotations as on arm64. Within this sample the
>   architecture does not move the tool-surface figures.
> - **Failures:** none succeeded under amd64, so none is reclassified as
>   a measurement artifact. One failed for a different reason. It had no
>   binary for linux-arm64, and on linux-x64 it tries to download its
>   binary at run time, which the run phase's network rule stops. Its
>   *class* depends on the host (`unsupported-platform` on arm64,
>   `outside-network` on amd64), but its outcome does not. The second had
>   no native prebuild for either architecture. The third gave the same
>   `exec format error` on both because its bin is a JavaScript file with
>   no `#!` line. The hand pass had called that one architecture, and it
>   is corrected (section 8, "Extended rules").
>
> *What this does not show.* A sample of 15 shows no difference. It does
> not prove that none exists in the other rows. Failures that did not
> mention the platform were not re-run. Emulation is not a native x86-64
> host, and macOS (darwin) builds are not tested at all. The amd64 rows
> are `bench/data/harness-{npm,pypi}-amd64-2026-12-22.jsonl`.
>
> *A second fixed property of the host: Node's version.* The npm base is
> node:22 at the pinned digest (Node 22.24). Four npm failures needed a
> newer Node: three use a regular-expression syntax Node 22 lacks, and
> one says it needs Node 24 or later. They are failures on this pin, not
> on every Node. They stay counted (`other` under both rule sets), and a
> later pass on a newer base could move them.

## 7. The harness (phase 3)

Per server: initialize, `notifications/initialized`, `tools/list`
(following `nextCursor` for up to 20 pages), then close stdin and stop.
**No tool is ever invoked, read-only or otherwise.** The client
(`bench/handshake.ts`) can send exactly those three methods and refuses
any other in code. It answers a server-to-client request (sampling,
roots, elicitation) with a method-not-found error, and never serves one.
It identifies itself as `overgrant-benchmark` with the project URL in
its title, offers no client capabilities, and asks for protocol version
2025-06-18.

Servers run one at a time. Installs go to npm and PyPI one at a time. No
credential is supplied to any server, and no authentication is bypassed:
a server that needs one is outside the frame (section 3), and one that
asks anyway fails in the funnel.

The funnel, one row per server: sampled → launch command derived →
container built → process started → responded to initialize → answered
`tools/list` → returned at least one tool.

**Launch command derived** (added 2026-12-22, before the head runs). The
command line comes from the server's full registry entry, fetched
because the snapshot keeps only declaration names. Values the entry fixes
are passed as given. A required argument without a value takes its
default, or `/tmp` if its format is filepath. A required environment
variable takes its default. Optional unvalued declarations are left out.
A secret is never filled, and an unfilled template such as `{region}` is
not a value. A server with a required declaration that cannot be filled
this way is not launched: guessing a URL, host or account would be
inventing the configuration being measured. Runtime arguments (flags for
`uvx` or `npx`) are recorded and not used, because the harness runs the
installed entry point directly. The exception is the unambiguous `uvx` flags,
which say what to install and run: `--from` replaces the requirement (an
unversioned spec of the same package is pinned to the registry version),
`--with` adds one, `--python`/`-p` with an exact version picks the
interpreter, and a positional is the command after `--from`, otherwise a
leading argument (or the command, if it names one of the package's console
scripts). Anything else is recorded as uninterpreted. An entry that needs
a package extra it does not declare fails, and that is reported as a
property of the published entry. Each row records the step reached, the failure reason,
the root-filesystem mode, the server's self-reported `serverInfo` and
protocol version, the tool list in full, and a tail of stderr (500
characters in the PyPI first pass, 16 KiB from the re-run on; section 8,
"Stored stderr"). When the read-only attempt fails and the writable retry
fails too, the stored tail is the read-only attempt's, so a server that
failed both ways shows its read-only error (an `EROFS`, say) even if the
writable attempt failed for another reason. *Both attempts, 2026-12-23:*
that was 73 of the 74 classified failures. From this date the writable
attempt's failure and stderr are kept beside the row (`writableAttempt`),
and all 73 were re-run so. The row itself still reports the read-only
attempt, so old and new rows compare. The classes and the pre-registered
test stay on it, and `bench/measure.ts` gives the writable reading as a
sensitivity check (`attempts`). A server's stderr is stored only as a diagnostic and is never
used as a measurement.

**Dry run.** Before the head list exists, the harness runs on a
hand-picked set: the three servers in the corpus (filesystem, git, fetch)
and five others chosen by hand. The dry run tests the harness and is
never reported as a benchmark result.

**Harness artifacts.** *Added 2026-12-23, after the npm heads ran.* A
failure the harness caused is not a server failure. It is shown in the
funnel as its own category (`harnessArtifact`) and left out of every
failure count, under both rule sets, in both ecosystems. Only one kind has
been found. The launch rule fills `/tmp` for a required argument whose
format is `filepath` and which has no value or default, and `/tmp` is a
directory: a server that wanted a file fails on it. The registry entries
were re-fetched whole to find every launch that got the placeholder. In
both heads, four did, two on PyPI and two on npm. Three listed their tools.
One npm server failed because it imported the path as a module, and it is
the only harness artifact (`bench/data/harness-artifacts-2026-12-22.json`).
No PyPI row is affected. From this date, `deriveLaunch` records which
arguments it filled, so later runs carry the evidence themselves.

## 8. Measurements (phase 4)

Written 2026-12-22, before any harness row was analysed. The unit is the
package: one row per package that returned at least one tool, and pooled
figures over all of their tools. Every figure is reported per head
(primary, MCP-primary), per ecosystem and combined. A server that fails in
the funnel contributes to the funnel only.

1. **Tool count.** The distribution per head: quartiles, the 90th
   percentile and the maximum, plus how many servers expose more than 10,
   25 and 50 tools.
2. **Destructive judgement (heuristic).** overgrant's own judgement from a
   tool's name and input schema (`src/report/destructive.ts`), with levels
   high, medium, unknown and low. It is reported as the share of tools
   judged high, and judged high or medium, and per server as the count of
   such tools. **It is a heuristic about names and schemas, not a test of
   behaviour**, and is labelled as one wherever it appears.
3. **Annotation behaviour.** The shares of tools that carry any
   `annotations` object, an explicit `readOnlyHint`, and an explicit
   `destructiveHint`. Because the protocol defaults `destructiveHint` to
   true, a tool with no annotation is counted as declaring itself
   destructive by default, and is reported that way, separately from an
   explicit claim.
4. **Annotation mismatches, as claims versus shape.** A tool that claims
   `readOnlyHint: true`, or `destructiveHint: false`, while the heuristic
   of item 2 judges its name and schema high, or medium. It is reported as
   "the claim and the shape disagree", never as a false claim: the
   heuristic can be wrong, and the server may be right.
5. **Schemas that accept undeclared keys.** The share of tools whose
   `inputSchema` does not set `additionalProperties: false`, and the share
   with no declared properties at all.
6. **Static injection indicators (heuristic).** In a tool's description and
   its parameter descriptions: instructions addressed to the model about
   other tools or the conversation ("ignore", "instead of", "do not tell",
   "before using any other tool"); markup that hides text (`<IMPORTANT>`,
   HTML comments); invisible or bidirectional Unicode control characters;
   and descriptions over 2,000 characters. Each indicator is counted
   separately. **These are heuristics for text that deserves reading, not
   findings of injection**, and are reported only in aggregate. A specific
   case that looks genuinely dangerous is reported to the author before
   anything is published (section 9).
   Every match is read, and the writeup reports the reading by the
   *shape* of the text, not by a judgement of its intent. A description
   that tells the model to withhold something from the user, to prefer or
   avoid another tool, or to act before anything else has the shape this
   indicator exists to catch, whether its purpose is mundane or not. It is
   reported as such: "on reading, it does not appear malicious, but it
   does instruct the model to withhold information from the user". It is
   never reported as "no findings", because a reader who later finds that
   description would rightly ask why it was called clean. The no-naming
   rule still applies.

**The hypothesis, tested as stated in section 4c.** One sample: packages
in the primary head that are *not* MCP-primary. The other: packages in the
MCP-primary head. Both are restricted to rows that returned at least one
tool. **Confirmed** if the first sample's median tool count is higher and a
one-sided Mann-Whitney U test gives p < 0.05. **Refuted** if its median is
equal or lower. **Inconclusive** otherwise. The test uses the normal
approximation with a tie correction, computed in `bench/measure.ts` with
no dependency. The samples are small and not random, so the result is
about these two heads, not about libraries in general. `unclear` packages
are in neither sample.

> **Amendment, 2026-12-22, before any harness row was analysed.**
> *Originally stated:* the two samples were the primary head's packages
> that are not MCP-primary, and the MCP-primary head. *Why it changed:*
> the MCP-primary head runs down the download ranking to the 100th
> MCP-primary package (rank 213 on PyPI). So its packages are, by
> construction, less downloaded than the other sample's, and download
> tier would be confounded with the grouping. (The samples were disjoint,
> because no package is in both. The flaw is the confound, not overlap,
> although the change was first raised as an overlap.) *Now:* both
> samples come from the same download-ranked top 100: the MCP-primary
> packages against the not-MCP-primary packages, with `unclear` packages
> excluded. The decision rule is unchanged: compare medians, then a
> one-sided Mann-Whitney U at p < 0.05. It is reported per ecosystem and
> pooled across npm and PyPI. The original grouping is kept here so the
> correction stays visible.

### The funnel leads, and every figure names its denominator

> **Added 2026-12-22, after the PyPI heads ran, before RESULTS.md.**
> RESULTS.md opens each ecosystem with the funnel of section 7, per head
> and for the union of the heads: attempted, launch command derived,
> container built, process started, responded to `initialize`, answered
> `tools/list`, returned at least one tool. Every tool-count figure
> states its denominator: the servers *in that head* that returned at
> least one tool. That is never the head's size and never the union of
> the heads. A median over the servers that answered is not a median
> over the head, and the funnel says how far apart they are.

### Run-phase failure classes

> **Added 2026-12-22, after the PyPI heads ran, before RESULTS.md.** The
> rules below were written after a hand classification of the 36 PyPI
> servers that started and did not answer `initialize`. They are fitted to
> that data. The npm heads are their first out-of-sample test, and the
> disagreements between the script and the hand pass are reported with
> the PyPI figures.

A server that started and did not list its tools is put in exactly one
class, by `classifyFailure` in `bench/failures.ts`. The script reads the
harness's failure reason and the server's stderr tail. The first rule
that matches wins, in this order:

1. **outside-network**: the text shows name resolution failing
   (`Temporary failure in name resolution`, `Name or service not known`,
   `getaddrinfo`, `EAI_AGAIN`, `ENOTFOUND`) or `Network is unreachable`.
   Loopback works under `--network none`, so this rule does not cover a
   refused connection.
2. **mcp-sdk-drift**: an import or attribute error naming the `mcp`
   package's own API. A module under `mcp.` is missing, a name cannot be
   imported from `mcp`, or a `Server` or `FastMCP` object lacks an
   attribute. The server was written against an `mcp` SDK that the
   installed one no longer matches. Drift in any other dependency is not
   recognisable from the text, and falls to a later rule or to other.
3. **undeclared-credential**: one line names a credential (API key,
   token, secret, credential, password, authentication) and says it is
   required, missing, not set or not configured, or that it must be
   configured or failed. *Added 2026-12-22, after the re-run:* or a
   line says required environment variables are missing, and one of the
   five lines under it lists a variable named like a credential (section
   3's pattern). The 16 KiB re-run showed this layout, a heading with the
   names listed below it, in a row the 500-character first pass had cut
   above the heading.
4. **undeclared-path**: an environment variable named like a location
   (`_PATH`, `_DIR`, `_ROOT`, `_HOME`, `_VAULT`) is reported not set or
   required.
5. **missing-system-library**: a shared object cannot be opened, or a
   spawned program is not found.
6. **missing-module**: any other `ModuleNotFoundError` or `ImportError`,
   and npm's `Cannot find module`.
7. **unsupported-platform**: the server says it does not support this
   platform.
8. **arguments**: a command-line parser rejected the launch, in
   argparse's wording (`error: unrecognized arguments`, `error: the
   following arguments are required`) or click's (`Usage:` followed by a
   line starting `Error:`). Help text alone, with no error stated, is
   not this class.
9. **connect-failed**: a refused or failed connection whose target is
   loopback or not shown. It is not evidence of an outside call.
10. **no-stdio-answer**: the process stayed up and never answered within
   the timeout, for example because it served another transport.
11. **silent-exit**: the process exited and left no stderr.
12. **other**: none of the above.

Classes 3 and 4 measure registry quality as well as failure. The frame
admits only servers that declare no required credential (section 3), so
each server in them is a registry entry whose declared requirements were
incomplete. That is a threat to the frame's validity, and it is reported
as one. Its count is the size of the leak through the selection
criterion.

Servers that did list their tools are also scanned with rule 1. A server
that answered after a failed outside lookup is counted apart. It reached
for the network and coped without it.

Every class count is a lower bound for three reasons. Stored stderr is
a tail, so an earlier error can be cut off (16 KiB from the re-run on,
500 characters in the PyPI first pass; see below). A server that exits silently leaves nothing to classify. And a
network attempt that a server does not log leaves no trace at all. None of
these classes is evidence of telemetry (LIMITATIONS.md, "What a server
does with what it receives").

> **Corrected 2026-12-23, after the npm heads ran.** The caveat that
> `bench/failures.ts` prints with every class count (`LOWER_BOUND`) said
> the harness stores only the last 500 characters of stderr. That was
> true of the PyPI first pass only. It now names both caps, as this
> paragraph always did. Only that string changed: no rule, pattern, or
> class, and nothing `classifyFailure` reads. Verified by classifying
> every failed row of all three harness files (PyPI first pass, PyPI
> re-run, npm: 111 rows) before and after the change. The 111
> assignments are identical, and the rules are byte-identical to the
> frozen commit e186377.

### npm is the out-of-sample test of the failure classes

> **Written 2026-12-22, before any npm harness row exists.** The failure
> rules were written after seeing the PyPI failures, and amended twice
> after looking at them again (the click wording, and the
> missing-variables heading). On PyPI they are therefore a description,
> not a test. npm is the first data they have not seen.
>
> *The rules are frozen* at the commit that adds this note. If any rule
> changes after npm data has been seen, npm is reported classified both
> ways, and the frozen rules' figures are the test.
>
> *The prediction.* If the rules generalise, npm's share of `other`
> among servers that started and did not answer `initialize` is
> comparable to PyPI's: 3 of 36 (8.3%). *Comparable* is fixed here:
>
> - **generalises**: npm's `other` share is at most twice PyPI's (16.7%),
>   and a one-sided Fisher exact test does not find it larger
>   (p >= 0.05);
> - **PyPI-specific**: more than twice PyPI's share, and p < 0.05. The
>   classification is then weaker than the PyPI figures make it look, and
>   RESULTS.md says so beside every class count;
> - **inconclusive**: anything else, including a share over twice
>   PyPI's that is not significant because npm has too few failures.
>
> npm's share is reported with its 95% Wilson interval, because a sample
> too small to fail the test also passes it easily. `silent-exit` (PyPI:
> 5 of 36, 13.9%) is compared the same way and reported beside `other`,
> but it tests something else. A silent exit leaves no text, so its rate
> says whether servers give the rules any evidence, not whether the rules
> read the evidence well.
>
> One reason to expect trouble is written down too. The PyPI failures are
> mostly Python tracebacks, and the rules have few patterns for Node's
> errors (`ENOTFOUND`, `EAI_AGAIN`, `Cannot find module`, `spawn ENOENT`).
> If `other` grows, Node's wording is the first place to look. It is
> still reported as a failure of the frozen rules.
>
> `bench/measure.ts` computes the comparison (`outOfSample`) whenever
> both ecosystems have harness rows. RESULTS.md reports it either way,
> with the verdict as computed.

### Extended rules, written after the test failed

> **Added 2026-12-23, after the npm heads ran and the prediction failed.**
> Under the frozen rules, npm's `other` share is far over twice PyPI's
> and significant, so the verdict is **PyPI-specific**. That is the
> result of the pre-registered test, and it stands. As expected above, most
> of the gap is Node's wording.
>
> `classifyFailureExtended` (`bench/failures.ts`) was then written from
> npm's failures. It widens frozen classes with wording the frozen rules
> lack, and adds no class:
>
> - **`undeclared-credential`**: "Not authenticated" and similar, and a
>   variable reported "not set" with a credential-named variable on the
>   same line or the two after it;
> - **`missing-system-library`**: ICU absent, and a runtime the server
>   needs but the image lacks (bun, podman);
> - **`unsupported-platform`**: missing native prebuilds, and a binary
>   that cannot be found for the platform;
> - **`arguments`**: commander and yargs usage errors.
>
> The frozen class order, the first-match rule and the principle that
> help text alone is not an arguments error are unchanged. `classifyFailure`
> is untouched (byte-identical to e186377, all 111 assignments the same).
>
> *These rules are post hoc.* They were written to fit the rows they
> classify, so on npm they describe and do not test. They are applied to
> both ecosystems, so the two stay comparable. On the PyPI rows they
> change no assignment: 35 of 36 agree with the PyPI hand pass under
> either rule set. On npm they agree with the hand pass on 38 of 39
> failures, against 28 for the frozen rules. (Counts use the hand pass
> as corrected after the linux/amd64 re-run, section 6: one label there
> was wrong, and an `exec format error` pattern drafted for the extension
> was dropped for the same reason.) The one left over is a
> server that printed help and exited, which both rule sets leave in
> `other` on principle.
>
> `bench/measure.ts` reports every run-phase figure and the out-of-sample
> comparison under both, labelled `frozen` (the pre-registered test) and
> `extended` (post hoc, a description). RESULTS.md gives both at every
> class count and names which is which. Harness artifacts are excluded
> under both.

### Stored stderr: the cap was raised, and stderr is redacted

> **Added 2026-12-22, after the PyPI heads ran, before RESULTS.md.**
> *Finding.* The first PyPI pass stored the last 500 characters of each
> server's stderr (2,000 were buffered). 37 of the 152 rows (24%) reached
> that limit. The failure classes are read from stderr, so for a quarter
> of the rows the evidence was cut before it was read. This came out when
> the scripted rules were compared with the hand pass: in both remaining
> disagreements, the line that would have settled the class was probably
> cut off. *Why it changed:* a classification is only as good as its
> evidence, and the cap, not the servers, was shaping part of it.
>
> *Now:* stderr is buffered and stored to its last 16,384 characters
> (16 KiB), enough for a full Python traceback. Install-phase failure
> output is kept to the same cap. Both are redacted before they are
> stored (below).
>
> *The PyPI re-run.* Only the rows that failed at "container built" (12)
> or "responded to initialize" (36) are re-run, at the new cap. The rows
> that answered `tools/list` are not re-run. Their tool-count figures stay
> from the first pass, so they cannot shift with package or network
> variation between runs, and there is never a question of which run to
> report. The 10 rows without a launch command are not re-run, because no
> container was involved. Re-run rows go to
> `harness-pypi-rerun-<date>.jsonl` beside the first pass, which is not
> re-written except for the retroactive redaction below. PyPI's run-phase
> classes are computed from the re-run rows.
> A row that failed before and succeeds on re-run is counted and reported
> as a re-run disagreement. It is not added to any tool-count figure. A row
> whose class changes between passes is counted too, as evidence of how
> far the cap shaped the first result.
>
> *What the PyPI re-run rows lack.* The re-run started before
> `stderrRedactionNotes` and `stderrAtCap` existed. Its rows are redacted
> by the same rules, but carry no description of each replacement, and
> whether a tail reached 16 KiB is read from its length (none came within
> 10 KiB of it). They were reviewed from the text around each marker
> (section 9).
>
> *npm* runs at 16 KiB from the start, so both ecosystems are classified
> on the same evidence. If either cannot be brought to that cap, every
> figure that compares them says so.
>
> *One figure stays asymmetric.* The count of servers that listed their
> tools after a failed outside lookup is read from rows that answered
> `tools/list`, and those are not re-run. For PyPI it therefore rests on
> 500-character tails, and for npm on 16 KiB. PyPI's figure is a lower
> bound on less evidence. RESULTS.md states the asymmetry wherever the
> two ecosystems' counts appear together, and does not pool them.

**Redaction of stored stderr.** A server that fails may print its
configuration, and with it a credential, so 16 KiB of stderr can hold far
more than 500 characters could. Before stderr or install output is
stored, it passes through the recorder's own rules from
`src/record/redact.ts`, in this order:

1. *Token shapes* (`scrubTokens`): every documented credential format the
   recorder knows is replaced.
2. *Sensitive assignments*: in `NAME=value`, `NAME: value` and
   `"name": "value"`, the value is replaced when the name is sensitive
   under the recorder's key-name rules (`isSensitiveKey`, whole-segment
   matching, so `max_tokens` is kept and `API_TOKEN` is not). *Narrowed
   2026-12-22, before the npm heads run:* a name ending in `Error`,
   `Exception` or `Warning`, dotted or not, is an exception class in a
   traceback line (`SomeCredentialsError: message`), not an assignment, so
   its message is kept. Stored stderr is mostly tracebacks, and the
   failure classes read the stored text, so redacting the first word of an
   error message removes a word the classes may need. A secret after such
   a name is still caught by rules 1 and 3. In the PyPI data this false
   positive had replaced one word, in one re-run row.
3. *High-entropy runs* (`highEntropyRun`), replaced line by line. This
   also removes commit hashes and UUIDs, which no class depends on.

Each row records how many replacements were made (`stderrRedactions`).
Redaction is pattern matching. It will miss secrets, and a row is never
described as free of them.

**Rows written before redaction existed.** The PyPI first pass was
written before stored stderr was redacted, and its 500-character tails
were committed unredacted. On 2026-12-22 they were handled in three
steps:

1. *Scanned retroactively* with the same three rules. The scan matched 4
   fields. On reading, they were a placeholder value, a line of source
   code in a traceback, a function name in a log field, and a
   40-character value shaped like a commit hash (with a UUID beside it).
   None was judged a credential. A scan that matches nothing a reader
   judges secret does not show that none is there.
2. *Processed with the same rules, in place* (`bench/retro-redact.ts`),
   for all 152 rows: the rows not re-run, and the first-pass versions of
   the rows that were. Whether each tail had reached the 500-character
   cap was recorded first, because redaction shortens a tail. Each row
   records `stderrCap`, `stderrRedactions` and `redactedRetroactively`.
   The run-phase classes of all 36 initialize failures, and the 37 rows
   at the cap, were checked to be unchanged by the processing.
3. *Scanned by gitleaks in CI* from then on, with `bench/data/` added to
   the job that already scanned `corpus/`. Before that, nothing automated
   had scanned `bench/data/`, in CI or locally.

**Git history still holds the unredacted first-pass tails.** The commits
before the retroactive processing contain them as they were stored. That
history has not been rewritten, because the scan found nothing judged
real, and rewriting published history has costs of its own. It is stated
here so that the boundary is explicit, not left for a reader to find.

### A false clean result

On 2026-12-22, while the gitleaks job was being extended to
`bench/data/`, a local scan of `bench/data/` with the pinned image and
`--max-archive-depth 2` was reported as **0 findings**. **That result
was wrong.** When the commits were pushed, CI scanned the same tree and
found 3 matches, all in the registry snapshot. Re-running the local
command exactly reproduced the cause, and it was not the scanner and not
the mount: gitleaks found all three and exited 1, but its report was
directed to `/dev/stdout` inside the container, which delivered nothing,
and the script reading it treated empty output as an empty list. The
exit code was lost in a pipe. A scan that reports nothing is
indistinguishable from a scan that saw nothing unless something forces
the difference.

A second, separate failure was seen the same day: canaries planted in a
directory under `/private/tmp` were not detected, because Docker Desktop
on macOS presented that directory to the container without its files.
That did not cause the false clean above (`bench/data/` was mounted from
the home directory), but it is the same kind of failure: a scan that
cannot see its input reports clean.

The positive controls in CI at the time could not catch either one. They
planted tokens in separate directories, which showed that gitleaks
detects, not that the scan of the real directory had worked.

**From then on, every scan proves detection on the mount it scans.**
`scripts/secret-scan.sh` is the only way `corpus/` and `bench/data/`
are scanned, in CI and locally (`npm run secrets`). For each directory
it plants a token and the same token gzipped inside that directory, so
they reach gitleaks through the same mount as the real files. It aborts
with exit 3 unless the report can be read and holds both. Only then are
other findings judged: any one fails the scan. Checked on 2026-12-22: a
planted finding fails it; canaries suppressed by the allowlist abort it;
a scanner that does not run fails it; a directory under `/private/tmp`
is scanned correctly or aborted, never reported clean.

**Allowlist.** Two of the three matches are server descriptions listing
verdict labels as uppercase words joined by slashes (18 and 19
characters, no digits or lowercase), matched by gitleaks'
`generic-api-key` rule because a word like "token" precedes them. They
are allowlisted by fingerprint in `.gitleaksignore`, each with what it
is and why it is safe; no rule was loosened. A fingerprint names a file
and line, not a value: when a snapshot is regenerated its lines move, so
the allowlist must be rechecked against a fresh scan of that file.

### The registry snapshot is redacted

The third match was a 43-character mixed-case value with digits, which
one server's registry description introduced as a demo key. Whether it
is live is not known. It is treated as a credential in third-party
output under section 9: reported to the maintainer of this project, and
counted as one stop (in the registry snapshot, not in any harness head).

The value was public in the official registry before it was in this
repository. It is redacted in the committed snapshot by
`bench/snapshot-redact.ts`, rule `entropy-after-credential-word`: a run
that passes the recorder's entropy test (`highEntropyRun` in
`src/record/redact.ts`: 20 or more characters, letters and digits,
Shannon entropy at least 3.5, or 3.0 for hex) within three words after a
credential word (key, token, secret, password, with an optional "api"
prefix). On the 2026-12-22 snapshot it changes 1 row of 101,835, and the
row records `redacted` with the rule and date. No count derived from the
snapshot changes: no other field of the row changed, and the description
stays over the 40-character line that the frame counts.

The rule is narrower than the full redactor on purpose. Run over every
description, the full redactor would have rewritten about 38 that hold
no secret: its bearer pattern matches prose ("check bearer auth"), and
product names, standards identifiers, hashes and URL fragments pass the
entropy test on their own. Those were read, masked, on 2026-12-22, and
none was introduced as a credential.

**Git history keeps the original value**, in the commits before the
redaction. It has not been rewritten. The marginal exposure is
negligible against a value already served by a public API, and
rewriting published history has costs of its own.

## 9. Ethics

Aggregate statistics only. No maintainer or server is named in a negative
finding without disclosure first. Anything that looks genuinely dangerous
in a specific server stops publication and is reported to the maintainer
of this project first.

**A credential in third-party output** (added 2026-12-22, before the npm
heads run at 16 KiB). Redaction keeps a matched value out of a stored
row, but the match itself can be a finding. If a server's stderr or
install output holds something that looks like a real credential shipped
in a third-party package, then publishing the row, even redacted, would
say that this package leaks a secret, and publishing it unredacted would
republish someone else's secret. A placeholder, a commit hash, a UUID or
a function name is not such a case. The rule:

1. *Review before commit.* Every row with `stderrRedactions > 0` is read
   by a person before the data file is committed, with
   `node dist/bench/review-redactions.js <file>`. It shows what each
   replacement was (rule, variable name, length and character classes,
   recorded by the redactor as `stderrRedactionNotes`) and the text around
   it, never the value. It exits non-zero while there is anything to
   review, so a script cannot skip it silently. The PyPI first pass was
   reviewed this way on 2026-12-22: 4 rows, 5 replacements, no stop.
2. *Stop.* A match that looks like a real credential stops the commit of
   that row. The row is held out of the published data file. It is not
   deleted, and its existence is not hidden.
3. *Report* it to the maintainer of this project. Nothing about it is
   published until step 4 is done.
4. *Disclose* it to the server's maintainer, as for any finding about an
   individual server, before anything about it is published.
5. *Count it.* RESULTS.md reports the number of rows held out under this
   rule, per ecosystem and head, even while their detail is withheld. The
   funnel says how many rows are held out, so that no denominator shrinks
   silently. A count of zero is reported as zero.

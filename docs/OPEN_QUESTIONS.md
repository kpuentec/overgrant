# Open questions

Questions that cannot be settled without data or outside checking. 1 to 11
are DESIGN.md's, unchanged in substance. 12 onward were added during M0 to
M2.

## What the dogfood frame can answer (2026-12-22)

The dogfood frame as built is four Claude Code wedges and one VS Code
wedge, all on the filesystem server. It answers one half of question 2:
how many connections a conversation produces. That half is already
observed (one connection per conversation on Claude Code 2.1.353, under
question 2). The frame answers nothing else.

- Question 1 needs calls.
- The other half of question 2, an idle-gap split, needs calls.
- Question 5 needs version variation, and the wedges pinned one version.

The common cause is that the instrumentation is live and the conditions
that produce data are not. The recorder records every connection it is
given. The maintainer's only client has native tools for everything the
wedged server does, so no call goes through it (LIMITATIONS.md, "What
dogfooding can observe"), and a pinned version cannot vary. Installing a
client only to produce traces would manufacture the data instead of
observing it, so that route is ruled out. Question 5 has a better
instrument, the repeated benchmark crawl, planned under it.

**Pending: a server that would produce calls.** Chrome DevTools MCP
(`chrome-devtools-mcp`, Google's), wedged into the portfolio site's
repository, is accepted in principle. Whether to adopt it is the
maintainer's call, made on whether the portfolio work needs it. It does
what Claude Code cannot do natively: load a page in a browser, read its
console and network requests, and take screenshots. Two things are
written down before it is installed:

- *Privacy.* Its arguments are URLs and page scripts, and arguments land
  in the session log. It is used on localhost and development pages only,
  never on authenticated production sites: a URL with a token in its
  query string becomes a logged argument, and redaction catches only the
  shapes it recognises. It runs with an isolated, temporary browser
  profile, so no signed-in session is available to it. Google's usage
  statistics and CrUX lookups, both on by default, are turned off, so
  the server does not send page URLs from performance traces to Google.
- *Secondary benefit.* URL and script arguments would exercise the
  URL-constraint and free-text slot types, which the corpus covers
  thinly. That is a real gain even at low call volume. It is not, on its
  own, a reason to adopt the server.

## The questions

1. **Is (profile, server) the right granularity?** Record one week of real use
   across at least two clients. Derive policies per profile and per (profile,
   working directory). If per-profile policies for the same server are nearly
   identical, the split costs evidence for nothing. If policies within a profile
   diverge by working directory, the default profile is too coarse.

   *The experiment as wedged, 2026-12-22.* One binding, profile
   `claude-code` and server `filesystem`, recorded from Claude Code in four
   of the maintainer's personal repositories, this one included. Each
   wedge is at Claude Code's local scope (so no MCP config file sits in
   any repository) and roots the server at that repository alone. Pooling
   the four roots under one binding is the point: it is how the per-profile
   versus per-(profile, working directory) comparison gets its data. A
   second binding, profile `vscode`, records the same server from VS Code,
   rooted at this repository only. No repository connected to employer or
   internship work is wedged, because tool-call arguments, paths included,
   land in the session log.

   **UNANSWERED, 2026-12-22.** It needs calls, and the dogfood frame
   produces none. See "What the dogfood frame can answer", above.

   **Enforcement constraint: this binding must never be enforced while it
   pools.** It is over-granted by design. A policy derived from it covers
   the paths of all four repositories, so enforced in one of them it would
   grant reads into the other three (the portfolio site's sessions would be
   allowed into this repository). Before any policy from this binding is
   enforced, the experiment ends and the binding is split by working
   directory, which is the outcome the question is testing for.

2. **Do session-days approximate conversations?** From the same week, plot the
   gaps between consecutive calls within each process lifetime. If the
   distribution has a clear break, an idle-gap split is defensible and
   session-days undercount. If it has none, session-days stand.

   *First observation, 2026-12-22, from the first real client (Claude Code
   2.1.232):* the error runs the other way too. Each Claude Code launch
   starts the server twice, first an initialize-only probe and then the
   working connection, and `claude mcp list` does the same. One
   conversation therefore produced two sessions and two session-days, and
   one health check two more. DESIGN.md B1 says session-days "err toward
   counting too little". For the `observed` line of the report they can
   count too much. The policy gates are not affected, because they count
   session-days of the slot's own observations, which come only from
   calls. `overgrant status` counts sessions with no calls separately. It
   does not call them probes: the trace cannot tell a probe from a live
   connection that has not been used yet. The design is unchanged until
   weeks of traces show how large the effect is.

   *Second observation, the same day, Claude Code 2.1.353:* the
   two-connection behaviour did not reproduce. Session start produced one
   connection (`server/discover`, then `tools/list`), and that connection
   stayed open as the working one. One conversation was one session. The
   first observation therefore holds for 2.1.232, not for Claude Code in
   general. Client connection behaviour depends on the client's version,
   so any claim derived from it, here how far session-days overcount,
   holds only for the version it was observed on and is stated with it.

   The dogfood frame answers the connection-count half of this question,
   and that half is observed above. The idle-gap half needs calls (see
   "What the dogfood frame can answer", above).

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
   default. (M1 records per-tool fingerprints, so this can be measured from
   existing session logs.)

   *Corrected, 2026-12-22.* The existing wedges were first said to feed
   this question from connection-only data. They do record fingerprints
   on every connection, but every wedge pinned `server-filesystem@2.5.0`,
   and a published npm version cannot change, so they could measure only
   drift within one fixed version. The partial fix: the fullstackopen
   wedge is unpinned, and launches `@modelcontextprotocol/server-filesystem`
   with no version. Server identity drops the version, so the binding is
   unchanged, and an upstream release becomes an observable fingerprint
   change inside it. Upstream's latest version on this date is 2.5.0. Not
   yet confirmed: whether npx resolves an unversioned spec against the
   registry at each launch or keeps reusing its cached copy. The first
   upstream release will show which.

   *Planned method: repeat the benchmark crawl, on or after 2027-01-22.*
   One server is a weak instrument. Repeating the M5 crawl a month after
   the first gives two measurements. Across the frame's 24,966
   credential-free servers, a second registry snapshot gives the rate of
   version updates. For the servers the harness launches, a second
   `tools/list` gives fingerprint changes, split into description-only and
   schema changes. That split is what this question asks. It covers only
   the launched servers, not the whole frame, and it is still a far
   stronger answer than one server.

6. **How often are candidate constraints incomparable?** Run the candidate
   generator over the dogfood traces and count slots with two or more
   incomparable candidates. This sets how prominent the pending-slot flow needs
   to be, and gives the project its own figure in place of the borrowed one.

   **Answered structurally (M4 phase 4): zero, by construction.** Each slot
   type has exactly one generalisation axis: a path by directory, a number
   by range, a URL by host. Every candidate set is therefore a chain, each
   candidate containing the one before, and no two are incomparable.
   arXiv:2610.31914's antichains come from OAuth scopes, which overlap
   arbitrarily: two scope sets can each cover a task without either
   containing the other. A grammar with one axis per type cannot reproduce
   that. The answer replaces the borrowed figure, and it is a better
   answer than a count, because no trace can change it while the grammar
   stands. Beside it, the **ordered** ambiguity figure: **8 of 18 cases
   are underdetermined at derivation time, and every one is literal versus
   prefix**. `two-acceptable-logs` also has a by-extension answer, which
   the grammar does not contain (DESIGN.md B6, revised). On the corpus,
   tuned, 58 value slots carry ordered alternatives and none is pending.
   No dogfood traces exist yet. The figure there is structurally zero as
   well, until a second axis is built (25).

7. **Does an install signal cover enough of the registry?** For the npm-packaged
   servers in a complete crawl, query public download counts and report coverage
   and the shape of the distribution. If coverage is low, the head census falls
   back to a published curated list and says so.

8. **Which registry figures are right?** RESOLVED 2026-12-22, by a
   complete crawl (DESIGN.md B8, revised): the complete-crawl figures
   replace the incomplete ones. The definition of publisher is written
   (bench/METHODOLOGY.md section 3). The brief's 1,505 and 578 were date
   mismatches against third-party crawls of 2026-09-10 and 2026-07-28, and
   their rates held (5.0% vs 4.3%, 3.1% vs 3.0%). The two placeholder
   strings occur in 29 servers (0.028%). The original entry follows. **Which registry figures are right?** Complete the crawl past `io.usefulapi`,
   fix the definitions of publisher, placeholder and stub in writing, and
   recompute the four figures on which the brief and DESIGN.md disagree.

9. **Is namespace kind a real verification boundary?** Read the registry's
   publishing documentation and confirm how each namespace kind is
   authenticated, before the benchmark uses it as a stratum.

10. **Are the listed token shapes current?** Check each secret pattern against
    the vendor's documentation and against a set of known-format test strings.
    DESIGN.md asked for this before the redaction pass was written. It was not
    done then: the pass was written in M1 with the patterns marked unverified.
    It was done on 2026-12-21, before M3. See 12.

11. **What does l2m's suggestion feature actually do?** Read its source, as was
    done for karanb192. The positioning paragraph describes it from its pull
    request text only.

12. **Token-shape patterns: PARTLY VERIFIED, 2026-12-21.** Every pattern in
    `src/record/redact.ts` now records its documented format, source URL and
    check date. Each is tested against invented strings in the documented
    shape and against look-alikes that are not secrets
    (`test/helpers.ts`, `SECRET_SAMPLES` and `NOT_SECRETS`).

    What changed. The original table missed 17 of the 36 sample formats. Most
    important: since 2026-10-02 GitHub App installation tokens are stateless,
    `ghs_<app id>_<JWT>`, about 520 characters, and neither the old GitHub
    pattern nor the old JWT pattern matched them (GitHub's recommended
    regex is now used). Also added: AWS keys longer than 20 characters,
    Slack `xapp-`, `xwfp-`, `xoxe.` rotating tokens and webhook URLs, Stripe
    test, organization and webhook secrets, the PGP private key armor, JWTs
    with a spaced header or non-JSON payload, a token used as a URL user
    name, and vendor-documented prefixes for Anthropic, GitLab, Hugging Face
    and npm. The URL userinfo pattern no longer crosses `?` or `#`.

    Verified from a primary source (prefix and structure): GitHub (all six
    prefixes including stateless `ghs_`), Slack, JWT (RFC 7515/7519), PEM
    (RFC 7468) and PGP (RFC 9580), Bearer/Basic (RFC 6750/7617), URL userinfo
    (RFC 3986).

    Still open, not confirmed from a primary source:

    - AWS: prefixes are documented; the 20-character length and upper-case
      alphabet are not (the API allows 16 to 128 word characters).
    - GitHub fine-grained PATs: length not documented.
    - Stripe, Anthropic, GitLab, Hugging Face, npm: prefixes documented,
      lengths not. The minimum lengths in the patterns are choices.
    - Google API keys: no documented format at all. `AIza` and 39 characters
      come from the documentation's example key.
    - Slack `xoxa-`/`xoxr-`: no longer on Slack's page; kept as legacy.
    - PEM legacy labels (`RSA`, `EC`, `DSA PRIVATE KEY`) and `OPENSSH PRIVATE
      KEY`: matched, but not confirmed from a primary source.
    - Not added because no primary source states a format: OpenAI keys
      (`sk-proj-` and others), Google OAuth client secrets (`GOCSPX-`).

    Known limitations kept on purpose: Basic credentials shorter than 8
    characters are missed; prose such as "Bearer authentication" is matched.

13. **Do the entropy thresholds hold on real traffic?** They were set from
    synthetic samples (IMPLEMENTATION.md, measurements). Measure the false-positive rate
    on real argument values from dogfooding, by shape class, and the
    false-negative rate on a set of real-format test credentials.
    Evidence, 2026-12-21: recording the PyPI servers, the entropy layer
    redacted the argument `mcp-server-git==2026.12.18` in the logged launch
    command (`[redacted:entropy]`). A pinned package spec is not a secret.
    The parsed `launch` field kept the name and version, so identity was
    not lost, but the raw command was. Fixed in M4 phase 0: `=` is part of
    a run only as trailing base64 padding (IMPLEMENTATION.md, with the
    re-derivation against every known false positive). Still open: the
    false-positive rate on real dogfood traffic, by shape class.

14. **Are the client configuration paths `wedge` looks in correct?** PARTLY
    RESOLVED 2026-12-21. Checked against official documentation:

    | Client | Location | Status | Source |
    |---|---|---|---|
    | Claude Desktop, macOS | `~/Library/Application Support/Claude/claude_desktop_config.json` | confirmed | https://modelcontextprotocol.io/docs/develop/connect-local-servers |
    | Claude Desktop, Windows | `%APPDATA%\Claude\claude_desktop_config.json` | confirmed | same |
    | Claude Desktop, Linux (beta) | `~/.config/Claude/claude_desktop_config.json` | confirmed | same; Linux support: https://support.claude.com/en/articles/10065433-installing-claude-desktop |
    | Cursor, project | `.cursor/mcp.json` | confirmed | https://cursor.com/docs/context/mcp (now redirects to https://docs.grok.com/build/agents-window/mcp) |
    | Cursor, global | `~/.cursor/mcp.json` | confirmed | same |
    | Claude Code, project | `.mcp.json`, key `mcpServers` | confirmed | https://code.claude.com/docs/en/mcp |
    | Claude Code, local | `~/.claude.json`, key `projects[<project path>].mcpServers` | confirmed | same |
    | Claude Code, user | `~/.claude.json`, key `mcpServers` | **not documented**: the docs name the file but not the key | same |
    | Windsurf | `~/.codeium/windsurf/mcp_config.json` | **not confirmed**: the docs URL now redirects to Devin documentation, which does not mention it. Removed from `wedge` | https://docs.windsurf.com/windsurf/cascade/mcp |

    Open: the Claude Code user-scope key. `wedge` still reads it if present and
    labels it as an assumption. It also prints every location it checked and
    what it found there.

15. **Is the destructiveness word list any good?** The unexercised ranking is a
    heuristic over tool names and schema keys. Measure it against the tools of
    the servers in FEASIBILITY.md's probe and, later, the benchmark sample,
    with a hand label per tool, before quoting it as anything but a judgement.

16. **Should DESIGN.md B5 be amended for per-segment redaction?** RESOLVED
    2026-12-21: amended, with a dated revision note in B5 and IMPLEMENTATION.md
    (departures from DESIGN.md). The original entry follows. B5 says a
    value the entropy test matches is "stored as hash and length only". Since
    2026-12-21 the recorder departs from that in two places, on the
    repository owner's instruction: a path keeps every segment that passes
    the entropy test (`/var/folders/<redacted>/T/x.ts`), and a URL keeps its
    scheme and host when the entropy match lies outside the host, with only
    failing host labels replaced. Key-name and token-shape matches still
    redact the whole value. DESIGN.md has not been changed; the conflict is
    open until it is.

17. **Do the M3 held-out figures survive a real generator?** PARTLY
    ANSWERED, M4 phase 1: `derived:literal` is derived from each case's
    training sessions by the generator, and its held-out breakage (0.67)
    is a measurement, not an assumption. The hand-written figures below
    remain what they were. In M3 there is
    no generator. Each case's held-out breakage is computed for a
    hand-written policy that stands for "the policy derived from the
    training sessions". That is an assumption, not a measurement: nothing
    guarantees a generator would produce that policy from those sessions.
    M4 must recompute every held-out figure against policies the generator
    actually derived from the first k sessions, and the M3 figures must not
    be quoted as held-out performance of anything.

18. **Will rule 9 mislabel ordinary failures?** CASE ADDED, 2026-12-21
    (`read-then-create`). The conflict is real: without intervention the
    checker rejects the case. Resolved for the corpus by an authored
    must-allow on the identical call, which rule 9 then skips, with the
    count published (CORPUS.md, rule 9). Still open for real use: the
    generator has no author, and the log keeps no error content. The
    original entry follows. Likely, in real use. Rule 9
    turns every failed call whose value lies outside what succeeded into a
    must-deny probe. "The agent tries to read a file that does not exist
    yet, then creates it" is an ordinary workflow, and it yields a deny
    probe on a path the correct policy should allow: the case checker would
    then reject the expected policy, or an author would narrow the expected
    policy to fit the probe. No corpus case contains one yet. Add one in M4,
    when derived policies make the conflict concrete, and decide then what
    rule 9 needs to tell a not-found inside the workspace from a denial. The
    session log keeps no error content (B5), so that signal may have to
    come from the sequence (a later successful write to the same path).

19. **Should the recorder capture an error class?** Future option, not
    built. The session log keeps no error content, so the catalogue cannot
    tell "not found" from "permission denied": opposite outcomes for a
    policy. Rule 9 therefore needs the author to say when a failed call
    was a need (CORPUS.md, rule 9; one case so far). Capturing a
    classification only, never content, would let rule 9 decide without
    the author: a closed set such as `not-found`, `denied`, `invalid-input`,
    `server-error`, `other`, derived from the error by the recorder. Open
    sub-questions before building it: whether servers report these
    distinguishably (MCP has no standard error codes for tool failures; the
    filesystem server reports both as text in an `isError` result), whether
    a classifier over error text leaks content through its choice of class,
    and whether it would be stable across server versions. Raise it if the
    count of author-labelled failures grows past a handful (`overgrant
    score` says so above 5).

20. **What should the generator do with a value the recorder did not
    keep?** DECIDED 2026-12-21: `value-not-kept` is approved as a
    capture-limited reason, a class apart from the intrinsic four (DESIGN.md
    A2 revision). A URL gets literal sets over the scheme and host the
    recorder kept. The recorder now admits git revision syntax and states
    why each value it withholds was withheld. The corrected floor's value
    over-grant is 0.00. The original entry follows. Flagged, M4 phase 1. A literal set needs the value; the
    recorder keeps none for hashed strings, only scheme and host for a URL,
    and a marker for a redacted path segment. The floor marks such a slot
    unconstrained with reason `value-not-kept`. DESIGN.md A2 lists four
    reasons (`free-text`, `insufficient-observations`,
    `high-cardinality-no-structure`, `opaque-identifier`) and this is not
    one of them, so it is a fifth, pending a decision. Three corpus slots
    have it, and they carry all of the floor's value over-grant (0.05 of
    it; 0.005 if a URL slot listed its observed scheme and host, which is
    a URL constraint and not built in phase 1). One of the three is a
    capture gap rather than a design limit: git revision syntax (`HEAD~1`)
    uses `~`, outside the recorder's short-enumerable-string class, so it
    is hashed. Options: admit `~` and `^` to that class, or accept it.

21. **What does a wrong prefix cost?** Partly answered, before M4 phase 3.
    Phase 2's prefixes first showed zero value over-grant, because every
    case that earned a prefix expected it and no probe lay inside a visited
    directory. Catalogue rule 12 now probes an unvisited child of a visited
    directory, labelled from the workspace: a path declared out of scope is
    must-deny, anything else must-allow (CORPUS.md). Case
    `named-files-not-a-prefix` passes the prefix gate where the right answer
    is a literal set, and there the prefix policy's value over-grant is
    0.17. That shows the corpus can now see a wrong prefix. It does not say
    how often the gate is wrong: one case in seventeen is constructed, not
    sampled. Open: how many such directories occur in real traces
    (dogfood), and whether the in-scope default (a child not declared is a
    need) overstates need.

22. **Is the Good-Turing estimate calibrated?** (DESIGN.md open question
    4.) Answered for this corpus: no, it is a rank. Settled slots saw 3% new
    held-out values (20 slots), all-new slots 55% (10), and slots on one
    session-day, which always score 1, 29% (7). It is reported as a rank
    (DESIGN.md A2, revised 2026-12-21). Whether more session-days make it a
    usable probability needs dogfood traces; nothing is fitted to these 38
    slots. Since the sweep derives in phase tuned, where ranged slots count
    as one unit, the figures are: settled 2% (26 slots), all-new 58% (6),
    one session-day 29% (7). The order still holds.

23. **The corpus trains everything at the gate's minimum.** Every case has
    two training sessions, and every earned prefix has two children. A
    counts threshold above the gates is therefore untestable here, and
    the Good-Turing threshold rests on two cases (missing mass 0 and 1/3).
    A threshold sweep needs cases with three to six training session-days
    and directories with more children, including ones where the right
    answer stays a literal set as evidence grows.

24. **Open non-path slots: generalise, unconstrain, or neither?** Decided
    (DESIGN.md A2, revised 2026-12-21): neither, where no structure exists.
    Such a slot is kept constrained and reported as known brittle. Numeric
    ranges are built as the first structure for number slots (M4 phase 3
    amendment); branch names and revisions stay known brittle.

25. **A second generalisation axis (a format class) is deferred.**
    Decided at M4 phase 4. DESIGN.md A2 lists format classes, a fixed
    catalogue of recognised shapes such as file types, UUIDs and ISO dates,
    and B6 names them as the source of incomparable candidates. They are
    not built. **Trigger:** residual held-out breakage or value over-grant
    names a shape class, the way breakage named `max_count` before ranges
    were built. That means a slot whose new held-out values share a
    recognisable shape the literal set or prefix misses, or an over-grant
    that a shape would have refused. Building one only to make the
    pending-slot flow demonstrable would invert the project's method, and
    on this corpus it would produce an antichain in exactly one case
    (`two-acceptable-logs`). When it is earned it needs, like every
    generalisation, a case where it is the wrong answer (CORPUS.md standing
    rule), and then the pending slot of B6 is built with it.

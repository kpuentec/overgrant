# Open questions

Questions that cannot be settled without data or outside checking. 1 to 11
are DESIGN.md's, unchanged in substance. 12 onward were added during M0 to
M2.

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
   default. (M1 records per-tool fingerprints, so this can be measured from
   existing session logs.)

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
   recompute the four figures on which the brief and DESIGN.md disagree.

9. **Is namespace kind a real verification boundary?** Read the registry's
   publishing documentation and confirm how each namespace kind is
   authenticated, before the benchmark uses it as a stratum.

10. **Are the listed token shapes current?** Check each secret pattern against
    the vendor's documentation and against a set of known-format test strings.
    DESIGN.md asked for this before the redaction pass was written. It was not
    done: the pass was written in M1 with the patterns marked unverified. See 12.

11. **What does l2m's suggestion feature actually do?** Read its source, as was
    done for karanb192. The positioning paragraph describes it from its pull
    request text only.

12. **The token-shape patterns in `src/record/redact.ts` are UNVERIFIED.** Each
    was written from memory of the vendor's format and has not been checked
    against vendor documentation or vendor-issued test strings. Each must be
    checked before any release. The patterns are:

    | Name | Pattern (abridged) | Unverified assumption |
    |---|---|---|
    | aws-access-key-id | `(AKIA\|ASIA\|ABIA\|ACCA)[A-Z0-9]{16}` | the prefix set and length |
    | github-token | `gh[pousr]_[A-Za-z0-9]{30,}` | the prefix letters and minimum length |
    | github-fine-grained-pat | `github_pat_[A-Za-z0-9_]{20,}` | prefix and alphabet |
    | slack-token | `xox[abposre]-[A-Za-z0-9-]{10,}` | prefix letters |
    | stripe-live-key | `(sk\|rk)_live_[A-Za-z0-9]{16,}` | minimum length |
    | google-api-key | `AIza[0-9A-Za-z_-]{35}` | exact length |
    | jwt | `eyJ...\.eyJ...\.` | that payloads begin with `{"` |
    | pem-private-key | `-----BEGIN (... )*PRIVATE KEY-----` | header forms covered |
    | bearer-or-basic | `(Bearer\|Basic)\s+[...]{8,}` | minimum length |
    | url-userinfo | `scheme://user:pass@` | user-only userinfo is not matched |

    The unit tests check that each pattern matches a string built to its
    assumed shape. That shows the mechanism works, not that the shapes are
    right.

13. **Do the entropy thresholds hold on real traffic?** They were set from
    synthetic samples (DEFENSE.md appendix). Measure the false-positive rate
    on real argument values from dogfooding, by shape class, and the
    false-negative rate on a set of real-format test credentials.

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

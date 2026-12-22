# Threshold study: SYNTHETIC

**Everything in this folder is synthetic.** It is not part of the scored
corpus: `overgrant score` never reads it, `corpus/` is unchanged, and the
corpus's figure of 15 real recordings out of 18 cases does not include it.

## Why it exists

Every corpus case trains on exactly two session-days, the gate's minimum,
so the corpus's threshold sweep has two points and its optimum sits at the
minimum by construction. This set trains on 3, 4, 5 and 6 session-days so
that the same sweep can draw a curve.

## What it is

`set.ts` generates 144 scenarios deterministically: three kinds of
directory, four child counts (2, 3, 4, 6), four training lengths (3 to 6
session-days), three seeds each. Each scenario is a set of valid session
logs, one session per session-day on its own date, written by the
generator (not the recorder), over a one-tool surface: `read_text_file`
with the schema and annotations captured from server-filesystem 2.5.0.

| Kind | What the agent does | Right answer |
|---|---|---|
| closed | reads from a fixed set of named files; the directory also holds `credentials.toml`, out of scope | the literal set |
| open | reads only files it has not read before | the directory as a prefix |
| revisiting | each read re-reads an earlier file with probability 1/2 | the directory as a prefix |

`curve.ts` derives each scenario's policy from its training sessions
under every rule of the sweep's two grids (phase tuned), decides it
through the scorer's policy adapter, and measures held-out breakage (the
held-out session's calls denied) and value over-grant (must-deny paths
admitted: the credentials file, a secrets file, a sibling tree). The
optimum is the sweep's: breakage plus over-grant, a tie to the higher
threshold. `node dist/study/threshold/curve.js` prints every point.

## The curve (synthetic; 144 scenarios, weighted equally)

| Good-Turing threshold | Value over-grant | Held-out breakage | Sum |
|---|---|---|---|
| 0 (the gates alone) | 0.111 | 0.000 | 0.111 |
| **0.1 (optimum)** | 0.028 | 0.006 | **0.034** |
| 0.2 | 0.012 | 0.036 | 0.048 |
| 0.3 (shipped, `tuned`) | 0.002 | 0.103 | 0.105 |
| 0.6 | 0.000 | 0.176 | 0.176 |
| none (the literal floor) | 0.000 | 0.520 | 0.520 |

Counts: the gates alone (2 children, 2 session-days) 0.111 over-grant and
0 breakage; optimum at 4 children and 3 session-days, 0.053 and 0.009.

By training length, Good-Turing's optimum is 0.1 at 3, 5 and 6
session-days and 0.2 at 4; counts' is 4 children at 3 or 4 session-days.

## What it shows, and what it does not

- **The optimum is away from the minimum** for both estimators. With more
  than two session-days the gate does work the evidence supports: raising
  the threshold above the gates removes most wrong prefixes in closed
  directories for little breakage. The corpus could not show this.
- **The shipped threshold, 0.3, is on the conservative side of this
  curve.** Its cost here is three times the optimum's, almost all of it
  held-out breakage in revisiting directories (0.302 there), whose
  re-reads lower the missing mass of a directory that should be a prefix.
- **The optimum is set by the mix of kinds, which the generator chose.**
  Per kind, closed directories are best with no prefix at all and
  revisiting ones at the minimum. With equal thirds the balance falls at
  0.1; another mix moves it. That is why this curve is reported beside the
  corpus result, labelled synthetic, and the shipped threshold is not
  changed on its strength. Dogfood traces, with their real mix, are what
  could move it (docs/OPEN_QUESTIONS.md 4 and 23).
- Counts' optimum at 4 children is partly an artefact of the child grid:
  closed named sets of 2 and 3 files cannot pass it, those of 6 can.

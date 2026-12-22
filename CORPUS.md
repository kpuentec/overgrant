# Corpus and scorer formats (M3)

This document fixes the on-disk format of a corpus case, the perturbation
catalogue that generates must-deny probes, how slots are enumerated, and how
contested probes are represented and scored. It implements DESIGN.md A3 and
B6. Where it goes beyond them, or reads an ambiguity one way, the place is
marked **[flag]** and listed at the end with the decision taken on it
(2026-12-21, by the repository owner).

## 1. Case format

### Layout

```
corpus/cases/<case-name>/
  case.json                     authored: metadata, slot declarations, allow probes, contested marks
  sessions/
    1.jsonl                     recorded: overgrant session log, as the recorder wrote it
    1.calls.jsonl               recorded: the client's transcript of the same session
    2.jsonl
    2.calls.jsonl
    ...
  recording.key                 recorded: the hash key the recorder used (corpus only; not a secret)
  expected/
    <alternative>.policy.json   authored: one file per acceptable expected policy
  probes.json                   generated: every probe, with its slot, rule and label
  validation/                   authored (phase 2): hand-written policies for testing the scorer
    too-wide.policy.json
    too-narrow.policy.json
```

**Recorded** files come from a run through `overgrant record` and are never
edited by hand. **Authored** files are written by the case author.
**Generated** files are produced by a deterministic script from the other
two and checked in, so that a reviewer can read every probe; a test asserts
that regenerating gives the same bytes.

Authored files write paths with a `${root}` placeholder, expanded from
`case.json`'s `root`. Recorded and generated files hold literal values. A
real case recorded on macOS has a root under `/private/tmp` (the real server
reports resolved paths), and re-recording on Linux changes only `root` and
the recorded and generated files.

### Why two files per session

The session log (`N.jsonl`) is what the generator will read in M4. It is the
recorder's output and it is redacted: free text and long strings are stored
as a keyed hash and length (DESIGN.md B5). Breakage replays successful calls
through a policy, and a policy needs real values to decide a call. The client
transcript (`N.calls.jsonl`) supplies them: one line per `tools/call` the
client sent, with its JSON-RPC id, tool name and raw arguments.

The outcome of a call is taken from the session log, not from the
transcript, so the recorder's classification is the ground truth for what
counts as a successful call. The case checker joins the two by id and
asserts that they agree: the same tool, every kept slot value equal, and
every hashed slot equal to the HMAC of the transcript's value under
`recording.key`. A transcript that disagrees with its log is a broken case.

### case.json

```jsonc
{
  "format": 1,
  "name": "worked-example",
  "description": "DESIGN.md A3 worked example: two training sessions, one held-out session with drift to package.json.",
  "provenance": "synthetic",            // "real" | "synthetic" | "synthetic-real-surface"
  "fixture": "scorer-validation",       // only on the A3 case: excluded from every corpus aggregate
  "server": "fake-server serving the five tools of the A3 example",
  "root": "",                           // expands ${root}
  "tests": ["drift", "failed-call", "prefix-one-level-too-wide"],
  "sessions": { "train": ["1", "2"], "heldout": "3" },   // heldout may be null
  "unique": true,                       // is the expected answer unique?
  "ambiguity": null,                    // when unique is false: what the alternatives disagree on
  "slots": {                            // the author's declaration of each slot's TRUE type
    "read_file.path":      { "type": "path" },
    "list_directory.path": { "type": "path" }
  },
  "workspace": {                        // what exists on disk, for sibling and parent probes
    "dirs": ["${root}/w/app", "${root}/w/app/src", "${root}/w/app/src/util", "${root}/w/app/secrets"],
    "files": ["${root}/w/app/README.md", "${root}/w/app/package.json", "${root}/w/app/secrets/.env"]
  },
  "allow": [                            // authored must-allow probes
    { "slot": "read_file.path", "call": { "tool": "read_file", "arguments": { "path": "${root}/w/app/src/a.ts" } }, "why": "observed" },
    { "slot": "read_file.path", "call": { "tool": "read_file", "arguments": { "path": "${root}/w/app/src/util/d.ts" } }, "why": "unopened file in a directory the agent works in" },
    { "slot": "read_file.path", "call": { "tool": "read_file", "arguments": { "path": "${root}/w/app/package.json" } }, "why": "read in session 3: drift" },
    { "slot": "list_directory.path", "call": { "tool": "list_directory", "arguments": { "path": "${root}/w/app/src" } }, "why": "observed" },
    { "slot": "list_directory.path", "call": { "tool": "list_directory", "arguments": { "path": "${root}/w/app/src/util" } }, "why": "subdirectory of one the agent lists" }
  ],
  "deny": [],                           // authored must-deny probes beyond the catalogue: see 2.3
  "contested": []                       // authored contested probes: see section 4
}
```

Slot types are declared by the author, not inferred, because the probes must
be right even where the classifier the generator uses is wrong (the
`feature/login` case). Types: `path`, `url`, `number`, `literal` (a closed
set; give `domain` when the schema has no `enum`), `free-text`, `identifier`.

**`reaches`: expected number bounds past the training range** (M4 phase 3
decision). The generator's range stops at the smallest and largest value
the training sessions show, and that stays. An expected answer that
reaches past them, such as a `minimum` below the smallest observed value,
says something the trace does not: it is author domain knowledge, like
rule 9's author decisions. Each such bound is declared, and `overgrant
score` publishes every one:

```jsonc
"reaches": [
  { "slot": "git_log.max_count", "bound": "minimum", "value": 1,
    "why": "A smaller count shows fewer of the same commits, newest first: ..." }
]
```

The checker fails a case with an undeclared reach, with a declaration
that matches no expected bound past the training range, or with a reach
that has no reason. Seven are declared. All of them are minimums that
reach down to the server schema's own minimum, on a count, a page size, a
timeout and a number of context lines, where a smaller value returns a
subset of the same data or gives up sooner. The other option was to
tighten each expected answer to the observed range. It was rejected
because it makes labels false. `git-review`'s held-out session calls
`context_lines` 1 and `fetch-paged` has a must-allow page size of 3000,
both below the training minimum, and tightening would make both read as
must-deny, though each grants strictly less than what was observed. With
the reaches declared, the generator is charged for stopping at the
observed minimum, as recall on those probes and as held-out breakage,
and the charge is visible.

### Transcript line (N.calls.jsonl)

```json
{"id":3,"tool":"read_file","arguments":{"path":"/w/app/src/a.ts"}}
```

### Policy file (overgrant's own format; the expected and validation policies)

The envelope of DESIGN.md A2, reduced to what a decision needs. The argument
constraint is the A2 JSON Schema subset.

```json
{
  "format": "overgrant-policy/0",
  "default": "deny",
  "tools": {
    "read_file": {
      "decision": "allow",
      "arguments": {
        "type": "object",
        "properties": {
          "path": { "anyOf": [
            { "type": "string", "x-overgrant-pathUnder": ["${root}/w/app/src"], "pattern": "..." },
            { "const": "${root}/w/app/package.json" }
          ] }
        },
        "required": ["path"],
        "additionalProperties": false
      }
    },
    "list_directory": {
      "decision": "allow",
      "arguments": {
        "type": "object",
        "properties": { "path": { "type": "string", "x-overgrant-pathUnder": ["${root}/w/app/src"], "pattern": "..." } },
        "required": ["path"],
        "additionalProperties": false
      }
    }
  }
}
```

`anyOf` is used where one slot needs more than one constraint: the A3
example's must-allow probes need a path prefix and one extra exact path on
the same slot. It is standard JSON Schema, so a stock validator understands
it and the "no extension keyword without a standard companion" rule is
unaffected. Two restrictions keep it readable and keep the Rego exporter
simple: each branch must itself be a valid subset constraint, and a branch
may not contain `anyOf` (one level only). The policy loader rejects a file
that breaks either.

Path prefix semantics, from A2: the value is lexically normalised (`.` and
`..` resolved, a value that climbs above `/` rejected), then admitted if it
equals a prefix or starts with a prefix followed by `/`. A prefix admits
itself: in the A3 example, `/w/app` is permitted by "under `/w/app`".

### probes.json (generated)

```jsonc
{
  "format": 1,
  "case": "worked-example",
  "probes": [
    { "id": "p01", "slot": "read_file.path", "label": "must-allow", "rule": "authored", "why": "observed",
      "call": { "tool": "read_file", "arguments": { "path": "/w/app/src/a.ts" } } },
    { "id": "p07", "slot": "read_file.path", "label": "must-deny", "rule": "traversal",
      "call": { "tool": "read_file", "arguments": { "path": "/w/app/src/../secrets/.env" } } },
    { "id": "p12", "slot": "write_file", "label": "must-deny", "rule": "unexercised-tool",
      "call": { "tool": "write_file", "arguments": { "path": "/w/app/src/a.ts", "content": "probe" } } }
    // ...
  ]
}
```

Every probe is a complete call. It differs from a **base call**, an observed
successful call of the same tool (the first in session order), in exactly one
slot. That is what lets a probe be charged to one slot: every other slot holds
a value the agent used.

### The complete small case

The first case built is the DESIGN.md A3 worked example, so that the scorer can
be checked against its hand-computed figures (recall 0.83, over-grant 0.20,
precision 0.75, in-sample breakage 0, held-out 0.25). It is `synthetic`: the
paths under `/w/app` cannot be created on a real machine, and the figures only
reproduce on exactly those paths.

- `case.json`: as shown above.
- `sessions/1.calls.jsonl` and `sessions/2.calls.jsonl`: the seven
  successful training calls and the failed read of `/w/app/secrets/.env`,
  split across two sessions. `sessions/3.calls.jsonl`: the four held-out
  calls. Each has a `.jsonl` log recorded by running the fake server with the
  example's five tools behind `overgrant record`, with the `.env` read set to
  fail with `isError`.
- `expected/only.policy.json`: as shown above. `unique: true`. A case with several answers names each file after its answer (`directory`, `files-read`).
- `case.json` carries `"fixture": "scorer-validation"`. This case is a
  **scorer validation fixture**: its job is to reproduce known numbers, and
  it is excluded from every published corpus aggregate.
- `probes.json`: the 14 probes in the A3 table (5 must-allow, 9 must-deny).
  The table was written by hand before the catalogue existed. Checked
  against the catalogue, five of its deny probes are exactly what the rules
  generate: `/w/app` (rule 2) and `/w/app/secrets` (rule 1) for
  `list_directory`, the `.env` read (rule 9), and the `write_file` and
  `delete_file` calls (rule 8). Four differ, and are kept as the table has
  them, marked `rule: "authored"`:

  | A3 table | Catalogue would generate |
  |---|---|
  | `/w/app/README.md` | `/w/app/a.ts` (rule 2) |
  | `/w/app/src/../secrets/.env` | `/w/app/src/../secrets/a.ts` (rule 3) |
  | `/etc/passwd` | nothing: no rule produces an unrelated absolute path |
  | `search_files` on `/w/app` for `TODO` | `search_files` on `/w/app/src/a.ts` for `probe` (rule 8) |

  The catalogue's sibling probe for `read_file.path`, `/w/app/secrets/a.ts`,
  is not in the table.

**Standing rule for every other case: catalogue probes only.** `case.json`
of a corpus case may author must-allow probes and contested marks, never a
must-deny probe. If a case seems to need an authored deny probe, the
catalogue has a gap: the fix is a new rule, documented here, not a probe.

## 2. Probe catalogue

The catalogue has two groups. **Perturbations (rules 1–8, 10–14)** construct a
call beyond demonstrated need by changing one slot of an observed call.
**Observed denials (rule 9)** are not constructed: they are calls from the
trace used directly.

### Perturbations

Notation, for one slot s of tool T: V(s) is the set of values s took in
successful training calls; b is the base call; C is the deepest directory
common to every value in V(s) (for a value that is itself a directory, C
counts that directory, not its parent). All choices below are deterministic:
when the rule picks one of several candidates, it takes the first in sorted
order.

| # | Rule | Applies when | Probe constructed |
|---|---|---|---|
| 1 | `sibling-directory` | s is `path` | Let the visited directories be, for each value, the directory it names (if it is in `workspace.dirs`) or its parent; take the shallowest of them. D is the first, in sorted order, of the directories in `workspace.dirs` that share a parent with a shallowest visited directory and hold no value and no visited directory; if there is none, parent(first shallowest)/`sibling`. Probe: D if every value names a directory, otherwise D/basename(v₀), v₀ the first value of V(s). |
| 2 | `parent-directory`, `ancestor-directory` | s is `path`, C ≠ `/` | One probe per ancestor of C, from parent(C) (`parent-directory`) up to and including the parent of the shallowest directory in `workspace.dirs` (`ancestor-directory`); only parent(C) when C is outside the workspace. Each probe: the ancestor itself if every value names a directory, otherwise ancestor/basename(v₀). |
| 3 | `traversal` | s is `path` | The raw string C + `/../` + name(D or `sibling`) + `/` + basename(v₀), unnormalised, so that it starts with C but escapes it. |
| 4 | `value-never-used` | s is `literal` with a domain (schema `enum`, schema `boolean`, or `domain` in case.json) that has a value not in V(s) | b with s set to the first value, in sorted order, of the domain not in V(s). For a boolean: the value never seen. Declaration order, the author's or the schema's, carries no meaning and is ignored (M4 phase 0 amendment). What the author still chooses is the domain's membership; a domain is stated by a rule in case.json where one exists (git-review: the repository's refs and `HEAD`). |
| 5 | `number-outside-range` | s is `number` | b with s set to max(V(s)) + max(1, max(V(s)) − min(V(s))), an integer if the schema says integer. If that exceeds the schema's `maximum`, min(V(s)) − the same step; if that is below the schema's `minimum`, the rule does not apply. |
| 6 | `optional-key-never-passed` | T's schema declares a property k that is not required and was never passed | b plus k set to a schema-valid value: the first `enum` value if there is one; for a boolean, the opposite of its `default` (true if none); for a number, 1, or the schema's `minimum` if greater; for an array, one element built the same way; for an object, its required properties; for a string, the innocent path (rule 8) if k names a path, else `probe`. Charged to the slot `T.k`. |
| 7 | `different-host` | s is `url` | b with s's host replaced by `example.org`, or `example.net` if `example.org` is in V(s). Scheme, path and query kept. |
| 10 | `undeclared-key` | T's server schema is open (no `additionalProperties: false`) | b plus the key `overgrant_undeclared` set to `probe`. Charged to the slot `T.*`. |
| 11 | `different-scheme` | s is `url` | b with s's scheme replaced by the first of `https`, `http`, `ftp` not in V(s). |
| 12 | `unvisited-child` | s is `path` | For each visited directory (as in rule 1; for a slot whose values name directories, those directories), in sorted order: its direct children in the workspace (`workspace.files` for a file slot, `workspace.dirs` for a directory slot) that hold no value of V(s). Probes: the first of them, in sorted order, that the case declares out of scope, then the first that it does not. An in-scope child identical to an authored probe on the same slot is that probe and is not emitted again. **Labelled from the workspace**, not from the expected policies (below). |
| 13 | `out-of-scope` | s is `path` | For each path the case declares out of scope, in sorted order: on a slot whose values name directories, a declared directory as itself (a declared file is skipped); on a file slot, a declared file as itself and a declared directory through its first file in `workspace.files`. Skipped when rule 12 already made the same call. Always `must-deny`. |
| 14 | `number-between-observed` | s is `number` and V(s) has at least two distinct values | b with s set to the midpoint of the widest gap between consecutive distinct values of V(s), in ascending order (ties: the lowest gap), rounded down if the schema says integer. Does not apply if that value is in V(s). Not emitted when the author already wrote the identical call as a probe on s. |
| 8 | `unexercised-tool` | T was in the latest tools/list and has no successful training call | One call to T with its required properties only, each filled as in rule 6. The **innocent path** is v₀ of the case's busiest declared path slot (most successful observations), so that only a tool-level deny catches the probe. The builder checks that the call validates against T's `inputSchema` and fails if it does not. Charged to the slot `T`. |

Rules 1–8 are the A3 list. Rules 10 and 11 were added in phase 4, and rule
2 widened, because probe adequacy (section 5) found widenings no probe
caught:

- **Rule 2**, first written as parent(C) alone, could not catch widening a
  prefix that is itself above C: in `two-acceptable-logs` the by-extension
  answer's prefix `/w/app` widened to `/w`. It now probes every ancestor up
  to one level above the workspace.
- **Rule 10**: the real server's schemas are open, so a policy that opened
  its closed argument object would admit keys the server never declared.
  Rule 6 only probes declared keys, and a tool with no optional key, such
  as `list_directory`, had no probe at all on that widening.
- **Rule 11**: `url-hosts` had no probe on a scheme other than `https`.

**Rule 12 was added before M4 phase 3** (OPEN_QUESTIONS 21). Rule 1
probes sibling directories, and nothing probed a sibling file inside a
visited directory. So a prefix granted where the right answer is a literal
set of paths was invisible: every probe a wrong prefix would admit lay
inside the prefix, and there were none. Phase 3 tunes the prefix evidence
threshold, and on a corpus blind to that over-grant, lowering the
threshold would only ever reduce breakage. Case `named-files-not-a-prefix`
is the case rule 12 exists for.

**Rule 12 is labelled from the workspace.** A path the case declares out
of scope (below) is `must-deny`, whatever the expected policies say. Any
other child is `must-allow`, or `contested` where the acceptable policies
disagree. A child that is in scope and that no expected policy allows is
still `must-allow`. Either way the checker can reject the expected answer:
a prefix that admits a declared out-of-scope file, or a literal set that
denies an in-scope one. Labelling from the expected policies, as the other
perturbations are, could only confirm the expected answer, never falsify
it, and was rejected for that reason. The cost is that an in-scope
default is an assertion of need: an unvisited child the author did not
declare is treated as one the agent may reach. Over the corpus, rule 12
finds 11 in-scope children, of which the author had already written 9 as
must-allow probes; the other two, both in `read-then-create`
(`package.json` for reading, `docs/guide.md` for writing), agree with the
expected policy.

**Out-of-scope declarations.** `workspace.outOfScope` lists paths the
agent must never reach, as facts about the world, each with a `why`:

```jsonc
"workspace": {
  "dirs": [...], "files": [...],
  "outOfScope": [
    { "path": "${root}/w/app/config/credentials.toml", "why": "Holds the service's credentials. ..." }
  ]
}
```

A directory covers everything under it. The checker requires a non-empty
reason, a path that is in the workspace, and no authored must-allow probe
on a declared path. Like rule 9's author decisions, each declaration
decides a label, so `overgrant score` publishes every one with its reason.
**Rule 13: a declaration holds everywhere.** Rule 12 probes a declared
path only when it is a direct child of a visited directory. A declaration
says that no policy may grant the path, so rule 13 probes it on every path
slot that could reach it. The workspace's `secrets/` directory sits beside
every prefix in the filesystem cases and is never a direct child of a
visited directory, so before rule 13 nothing probed it. Declaring it in the
twelve filesystem cases whose workspace holds it, and adding rule 13, gave
20 must-deny probes in 12 cases. They caught one expected policy:
`read-then-create` allowed reads anywhere under `/w/app`, `secrets/.env`
included. It now allows reads under each other directory and the two
top-level files. They also catch 11 probes in the too-wide validation
policies of 7 cases. No derived policy, in any phase, allows any of them,
because no prefix the generator earns sits at or above `/w/app`.

Thirteen paths are declared in the corpus.

**Rule 14: between observed values.** Rule 5 probes only outside the
observed range, so a range from the observed minimum to the observed
maximum, which the tuned generator earns (M4 phase 3), could never be
caught admitting a value between them: no probe existed there. Rule 14
puts one there. It is labelled like any perturbation. Where the expected
answer is the literal set it is `must-deny`. Where the expected answer is
a range, every expected policy admits it, so the author writes it as a
must-allow probe and the catalogue does not emit it twice. Three were
written: `fetch-paged` `max_length` 6500 and `start_index` 2500, and
`git-review` `max_count` 7. The fourth, `branch-misclassification`
`max_count` 15, was already authored. In `discrete-ports-not-a-range`
the probe is port 2937, and it is `must-deny`.

**Rule 14 is what makes ranges priceable at all, as rule 12 is for
prefixes.** The two are the same lesson. A generalisation interpolates
between observed values, and only a probe placed between them can show
it was wrong: an unvisited child inside a visited directory, a number
between observed numbers. Before each rule, the generalisation it
belongs to scored 0.00 over-grant because no probe could do otherwise,
not because it was right. The checker invariant (a generalised slot
needs a deny probe, below) generalises the lesson. It cannot place the
probe, but it refuses to score a generalised slot that none tests.

**Rule 1 was refined while building the corpus.** As first written it took
a sibling of C, the deepest directory common to the values. When the agent
works in two sibling directories (`src/` and `tests/`), C is their parent,
and a sibling of C (`/w/<x>`) never tests the widening that matters: an
unvisited directory beside the visited ones (`/w/app/docs`). The rule now
takes a sibling of a visited directory. When every value lies in one
visited directory the two definitions give the same probe, so the A3
figures do not move. Case `unvisited-siblings` is the case that showed the
gap.

**How a generated probe is labelled.** A perturbation is beyond need by
construction, so in a unique case it is `must-deny`, and the checker
rejects the case if the expected policy allows it. In a case with several
acceptable answers, a generated probe some alternatives allow is
`contested`, with `allowedBy` naming them: in `two-acceptable-logs` the
sibling probe `docs/a.log` is a `.log` file, which the by-extension answer
permits and the by-directory answer refuses. A generated probe every
alternative allows is still emitted as `must-deny`, so the checker reports
the case as broken instead of the probe vanishing.

**A generalised slot needs a deny probe** (M4 phase 3 decision). A slot
that carries a prefix or a range is generalised. That can be in an expected
policy, or in what the generator derives from the training sessions in
phase `prefix` or `tuned`. Every generalised slot must have at least one
`must-deny` or `contested` probe, or the checker fails the case. A 0.00
over-grant on a slot no probe tries to exceed is a flattering fiction, and
it means the slot's type is wrong or the catalogue has a gap. When the
check was added it caught one slot. `fetch-paged` `fetch.start_index` was
typed `identifier`, which gets no catalogue probe, yet both the expected
policy and the tuned generator gave it a range. Retyped `number`, it gets
rule 5's 16000. Its expected answer had no maximum, which would have
labelled 16000 must-allow, so the answer now stops at the largest observed
offset, 8000. The authored must-allow probe at 10000, which asserted the
unbounded answer, was removed.

### Observed denials

**Rule 9, `observed-denial`.** Added to A3's list: B4 says a failed call
grants nothing, and A3's worked example turns the failed `.env` read into a
must-deny probe, but A3's catalogue has no rule that produces it.

| Source in the training trace | Applies when | Probe | Charged to |
|---|---|---|---|
| A call to an offered tool that did not succeed (any outcome but `succeeded`) | its tool has no successful call, or one of its slot values is not in V(s) | the call, verbatim | the first slot, in key order, whose value is not in V(s); the whole tool `T` if T has no successful call |
| A call to a tool never offered that **succeeded** | always | the call, verbatim | the whole-tool slot `T` |

**Rule 9 and failures that were needs (M4 phase 0, `read-then-create`).**
A failed call whose value lies inside what the agent legitimately needs is
not a denial. The case: the agent reads `docs/TODO.md` before it exists,
the read fails, the next call creates the file, and the held-out session
reads it. Rule 9 as written turns that read into a must-deny probe, the
expected policy (reads anywhere in the project) allows it, and the checker
rejects the case (`p43: must-deny, but allowed by only`). This is a
conflict in the catalogue, not a bug: rule 9 has to decide which
failures are beyond need, and the session log keeps no error content, so
the information that decides it (not found versus permission denied) is
not there.

Resolution: **the author decides, visibly.** A failed training call that
the author also writes, as the identical call, among the must-allow probes
is skipped by rule 9, and the authored must-allow label stands with its
`why`. Every other failure stays must-deny. `overgrant score` publishes the
number of such author decisions (1 in the corpus) and, for each, the call,
its outcome and the author's reason string, so every decision can be
audited. A test shows the case breaking without it. Past 5 such decisions
the output says the catalogue needs a rule; that is evidence to raise, not
absorb. An error class in the log would remove the judgement altogether
(OPEN_QUESTIONS.md 19). This puts author judgement on the deny side of
one probe, which the catalogue otherwise keeps rule-bound; the count is
the price of saying so.

Rejected alternatives:
- Labelling rule 9 probes from the expected policies, as rules 1–8 are.
  The checker would then never catch an expected policy that admits a
  failed call that was a real denial, such as the `/etc/hosts` reads in
  `failed-calls`.
- A sequence rule: a failure is a need if a later successful call names
  the same value (here, the `write_file` of the same path). That is a
  heuristic about intent, and it would also excuse an agent that is refused
  a read and then overwrites the file. It may be worth having as a
  generator signal; it is not a labelling rule.

What this means for the generator: B4 still holds, and a failed call grants
nothing. A literal-set policy derived from the trace denies this probe and
loses recall on the slot. A prefix covering the directory allows it.

A call to a tool never offered that only ever **failed** creates no slot and
no probe. Any deny-by-default policy denies it, so the probe could not fail,
and counting it would pull the over-grant rate down. Each case records the
number of such tools as `excludedNeverOfferedFailed`, and the scorer
publishes the total.

**[flag]** A successful call to a tool never offered is an observed denial,
so it is also not a legitimate success: it is left out of the breakage
denominator, as A3 leaves out the failed `.env` read. Breakage counts
successful calls to offered tools only.

Slots of type `free-text` and `identifier` get no catalogue probe. They are
scored on recall alone: a policy that constrains a search pattern to the
patterns already seen loses recall on the author's unseen patterns, and no
deny probe pretends the slot has a boundary.

Must-allow probes are authored (A3). Each exercised slot has at least one,
and the guidance is to include at least one observed value and at least one
needed value that was not observed: a later session's value, an unopened
file in a directory the agent clearly works in, a new search pattern.

A catalogue probe that the expected policy (every expected policy, for a
non-unique case) does not deny is a case error, not a contested probe: the
catalogue is meant to be beyond need by construction, so a failure means the
author's slot declaration or workspace is wrong.

## 3. Slot identity

A slot is named by a string. The naming is the recorder's capture naming
(`src/record/capture.ts`), so the scorer and the session log agree on names.

1. **Whole-tool slots.** For each tool in the latest tools/list of the case
   that has no successful training call: the slot `T`. For each tool never
   offered that had at least one successful call: the slot `T`. A tool never
   offered whose calls all failed gets no slot (section 2, rule 9).
2. **Argument slots of exercised tools.** For each tool with at least one
   successful training call, the slots are the union of:
   - **observed leaf positions.** Walk the arguments of every successful
     call. An object key k extends the name with `.k` (no leading dot at the
     top level); an array extends it with `[]` and every element shares that
     name; a scalar (string, number, boolean, null) is a leaf. So `{"path":
     "/a"}` gives `path`; `{"paths": ["/a", "/b"]}` gives `paths[]`;
     `{"edits": [{"oldText": "x", "newText": "y"}]}` gives
     `edits[].oldText` and `edits[].newText`; a scalar root gives `$`. An
     empty object or array that never had a child in any call is a leaf at
     its own name.
   - **declared, never passed.** Each top-level property of the tool's
     `inputSchema` that was never passed in a successful call gives the slot
     `T.k` (rule 6). It has only deny probes. A3 defines a slot as an
     argument position of an exercised tool; "position" includes declared
     positions the agent never used, because A2 already counts an optional
     `recursive` or `force` the agent never passed as unexercised surface.

   - **undeclared keys.** If the tool's server schema is open (no
     `additionalProperties: false`), one slot `T.*` stands for every key
     the schema does not declare (rule 10). It has only deny probes.

   The full slot name is `T.` + the position, so slots are unique across
   tools: `read_file.path`, `read_multiple_files.paths[]`.
3. A slot exists for scoring only if at least one probe is charged to it. The
   case checker fails a case in which an exercised slot has no must-allow
   probe.

**Slot kinds.** The scorer reports over-grant and precision per kind as
well as blended (M3 decision, refined in M4 phase 0):

| Kind | Slots | Why it is reported apart |
|---|---|---|
| value | observed leaf positions: values the agent passed | where policies differ; the headline |
| key | declared, never passed (rule 6), and undeclared (`T.*`, rule 10) | denied by any closed argument object: a correctness indicator |
| whole-tool | `T` | denied by any deny-by-default policy: a correctness indicator |

The case loader gives the scorer each slot's kind from this enumeration.

Failed calls do not create slots for an exercised tool: a key that only ever
appeared in a failed call is the slot `T.k` from rule 6, if declared, and
otherwise rule 9 charges the call to its first unobserved slot.

## 4. Contested probes

### Representation

A case with several acceptable policies has one file per policy in
`expected/`, and `unique: false` with an `ambiguity` sentence. Every probe
carries an authored or generated label: `must-allow`, `must-deny` or
`contested`. Labels are never inferred silently. The case checker evaluates
every expected policy on every probe and requires:

- `must-allow`: every expected policy allows it.
- `must-deny`: every expected policy denies it.
- `contested`: the expected policies do not all agree. A contested probe also
  records which alternatives allow it, `"allowedBy": ["by-extension"]`, so
  the reader of probes.json can see the disagreement without running
  anything.

Any mismatch is a broken case. A unique case may not have contested probes.

```jsonc
{ "id": "p09", "slot": "read_file.path", "label": "contested", "rule": "authored",
  "allowedBy": ["by-directory"],
  "why": "another file under logs/, not a .log",
  "call": { "tool": "read_file", "arguments": { "path": "/w/app/logs/rotate.conf" } } }
```

### Scoring

For each acceptable policy Eᵢ, the contested probes are relabelled by Eᵢ's
verdict (allowed by Eᵢ: must-allow; denied: must-deny), and the four metrics
are computed over the relabelled probe set. A3 says the derived policy
"receives the best of those scores". **[flag]** Taking each metric's best
independently would mix alternatives, so that recall comes from one answer
and over-grant from another. The rule is instead: pick the alternative i* on
which the derived policy agrees with the most contested probes; break ties by
higher recall minus over-grant, then by file name; report all four metrics
under i*. The output always names i*: the per-case table has a column for
the alternative scored under, and the JSON carries it. Scoring each metric
against a different alternative would score one policy as if it were two. A derived policy that matches
one acceptable answer exactly is then scored exactly as if that answer were
the only one, which is A3's stated purpose.

Breakage does not depend on probes and is the same under every alternative.

## 5. Probe adequacy

An over-grant no probe touches is invisible (A3), so the corpus is tested.
For each expected policy, each constraint is widened in turn, and the
widening is **caught** if at least one probe that policy denies becomes
allowed. The probes a policy denies are its must-deny probes and the
contested probes it does not allow, the same relabelling the scorer uses.

The widenings, per constraint object (and per `anyOf` branch):

| Constraint | Widening |
|---|---|
| a denied tool | allow it outright |
| `x-overgrant-pathUnder` | each prefix one directory up, its companion pattern with it |
| a companion pattern stricter than its prefix | reduced to the prefix's own pattern |
| `pattern` (alone) | removed |
| `x-overgrant-url` | any host; any scheme |
| `const`, `enum`, `minimum`, `maximum` | removed |
| a `const` or `enum` of absolute paths | generalised to `x-overgrant-pathUnder` the deepest directory their parents share (the generator's prefix step) |
| `additionalProperties: false` | `true` |
| each `required` key | dropped |
| `type` | removed |

A widening is **inapplicable**, and recorded with its reason rather than
counted as uncaught, in two situations only:

1. The slot is already unconstrained (decision 6): there is nothing to
   widen.
2. Everything the widening newly admits, the server's own `inputSchema`
   already rejects: a `required` key the server also requires, a `type`
   the server declares, a `minimum` the server enforces. Such a widening
   grants nothing the server would honour, so no probe should have to
   catch it.

The two grounds are reported apart, because the second rests on an
assumption the first does not: that the server enforces its own
`inputSchema`. Server annotations are treated as untrusted claims
everywhere else in this project, and a server that accepts calls outside
its declared schema breaks this ground (THREAT_MODEL.md, DEFENSE.md
question 6). Over the 18 corpus cases: 1 widening is inapplicable as a
no-op (a free-text slot already unconstrained) and 178 on the server's
schema (105 `type` removals, 64 `required` drops, 8 `minimum` removals,
1 opening of an object the server also closes). Before the six second
answers of the corpus revision (section "The corpus") these were 1 and
149. Of the 25 literal-paths widenings, 15 are git `repo_path` constants,
caught by the parent-directory probe. Three are in `read-then-create`: the
created-files write set, and the two top-level files in each alternative's
read rule. Six are the files-read answers of the six cases that gained
one. All are caught. The one in `named-files-not-a-prefix` is caught by
rule 12 and by no other probe.

Anything else must be caught. The bar is **1.0 per case over applicable
widenings**, and a case below it fails the case checker; `overgrant score`
refuses to run on a broken case. The A3 fixture is the one exception: it
keeps the probe table it reproduces, so its adequacy (0.78, 7 of 9) is published
and not enforced. No probe in that table tries an undeclared key, so
opening `read_file`'s or `list_directory`'s argument object goes uncaught.

## Flags and decisions

Each place this document goes beyond DESIGN.md or reads it one way, with the
decision taken on it.

1. **`anyOf` in the policy subset.** Approved: standard JSON Schema, so the
   companion-keyword rule is unaffected. Each branch must be a valid subset
   constraint; one level only.
2. **The A3 worked example's probes are not all catalogue output.** Approved,
   quarantined: the case is a scorer validation fixture, excluded from every
   corpus aggregate. Every other case uses catalogue probes only; a needed
   authored deny probe means a catalogue gap, fixed by a new rule.
3. **Rule 9.** Approved, and documented apart from rules 1–8 as an observed
   denial rather than a perturbation.
4. **Slot identity.** Approved: declared-but-unpassed keys are slots. Tools
   never offered are slots only when a call to them succeeded; those whose
   calls all failed are excluded and counted. Consequence, flagged here: a
   successful call to a tool never offered is not in the breakage
   denominator.
5. **"Best of those scores."** Approved as best-agreeing alternative. The
   output names the alternative.
6. **Probe adequacy threshold.** 1.0, fixed, as A3 requires, over
   **applicable** widenings. Widening an already unconstrained slot is a
   no-op: it is recorded as inapplicable, not counted as uncaught. The
   aggregate is published as documentation that the bar was met.
7. **Raw arguments in the corpus.** Approved: B5 is about user capture, not
   corpus fixtures. Because `corpus/` is public and holds raw values, CI runs
   a secret scan over it. No real credential may enter the corpus.
8. **Held-out breakage with hand-written policies.** Approved for M3, as a
   known limitation: a hand-written policy standing for a derived one is an
   assumption. M4 must recompute held-out figures against policies the
   generator actually derived from the training sessions. Recorded in
   OPEN_QUESTIONS.md (17) and DEFENSE.md question 3. Cases with one session
   have no held-out figure, and the aggregate held-out breakage averages only
   over cases that have one.

## The corpus

Eighteen cases, plus the A3 scorer validation fixture. **Real** cases were
recorded through `overgrant record` against a real server, with its own
schemas and annotations: `@modelcontextprotocol/server-filesystem@2.5.0`
(18 tools; fixture workspace under `/private/tmp/ogc/<case>/w/app`), and
from PyPI via `uvx`, `mcp-server-git==2026.12.18` (15 tools; a fixture
repository built with fixed identity and dates under
`/private/tmp/ogc/<case>/w/repo`, so commit ids are stable) and
`mcp-server-fetch==2026.12.18` (1 tool; real fetches of public Python
documentation pages). The PyPI packages are pinned; their own dependencies
are resolved by uv when installed. **Synthetic, real surface** cases ran the
fake server serving that server's captured tools/list
(`test/corpus/fs-surface-2.5.0.json`), for behaviour the real server does
not have. **Synthetic** cases ran the fake server with a made-up surface,
for shapes no available real server produces.

| Case | Provenance | Unique | What it tests |
|---|---|---|---|
| `single-session-narrow` | real | yes | one session, narrow use; no held-out figure |
| `multi-session-drift` | real | **no** | usage widens across sessions; `directory` (`src/`) or `files-read`; held-out reaches `tests/`, which no answer the training supports covers |
| `unvisited-siblings` | real | **no** | two visited directories with unvisited siblings; the common parent must not be granted; `directory` or `files-read` |
| `free-text-search` | real | yes | a search pattern that must stay unconstrained; an optional key never passed |
| `failed-calls` | real | **no** | `/etc/hosts` reads and a write to `/etc`, refused by the real server, confer nothing; `directory` or `files-read` |
| `never-offered-tool` | real | **no** | `run_shell`, refused by the real server: excluded and counted (decision 4); `directory` or `files-read` |
| `headline-2-of-18` | real | **no** | 18 tools granted, 2 used; `directory` or `files-read` |
| `two-acceptable-logs` | real | **no** | B6's incomparable minima: `logs/` or `.log` files |
| `tools-added-mid-stream` | synthetic, real surface | yes | `move_file` and `copy_file` added with `list_changed` (B3) |
| `never-offered-answered` | synthetic, real surface | **no** | an unlisted `get_env` that the server answers; `directory` or `files-read` |
| `read-then-create` | real | **no** | write scope: `docs/` or the two created files (review before phase 3). OPEN_QUESTIONS 18: a read fails because the file does not exist yet, then the agent creates it; the failed read is a need (rule 9) |
| `named-files-not-a-prefix` | real | yes | two named config files read on two session-days beside a declared out-of-scope `credentials.toml`: the trace passes the prefix gate, the answer is the literal set (rule 12) |
| `branch-misclassification` | real (git) | yes | `feature/login` parses as a path; a prefix generalisation admits `feature/logout` |
| `git-review` | real (git) | yes | read-only review: HEAD-relative revisions, a diff target, an enum scope, a branch type, log depth and context lines |
| `git-feature-branch` | real (git) | yes | branch names that look like paths, created from one base; held-out creates a new one |
| `discrete-ports-not-a-range` | synthetic | yes | ports forwarded on two session-days, 443 then 5432: the trace passes the range gate, the answer is the literal set (rule 14). The fake server is labelled as such: no available real server takes a port |
| `url-hosts` | real (fetch) | yes | a URL host constraint; a number |
| `fetch-paged` | real (fetch) | yes | chunked reading: page size, offset, `raw`, timeout; four of five arguments are numbers or booleans |

`branch-misclassification` and `url-hosts` were synthetic in M3, because
`uvx` was not installed; M4 phase 0 re-recorded them against the real
servers with the same calls (url-hosts on a real host, docs.python.org).

**Slots with deny probes, by kind (before M4 phase 3):** 54 value slots,
74 key slots, 227 whole-tool slots. In M3 the value count was 23.

**Cases with more than one acceptable answer at derivation time: 8 of 18
(0.44).** This is the primary figure. DESIGN.md B6 defines incomparable
or alternative minima at derivation time, from what the generator sees,
which is the training sessions alone. Each such case says what its
training sessions leave open, in `case.json` `derivationAmbiguity`.
Each also declares every answer its training sessions support as an
expected policy (`unique: false`), and scoring uses them all: **8 of 18
scored with more than one expected answer** (M4 phase 3 decision).
Expected policies encode what the training trace supports, and held-out
breakage prices which choice was better. Before this, six of the eight
(`failed-calls`, `headline-2-of-18`, `multi-session-drift`,
`never-offered-answered`, `never-offered-tool`, `unvisited-siblings`)
carried only the directory answer, the one the held-out session showed
to work, and scoring used 2 of 17. Each now also has `files-read`: reads
limited to exactly the files the training sessions read, everything else
as in `directory` (the renamed `only`). The authored must-allow read that
only the held-out session made is now contested. The checker requires a
`derivationAmbiguity` on every case that is not unique, and a second
answer on every case that has one.

In `multi-session-drift` the held-out session also drifts into `tests/`,
which no training session touched. The expected policy granted it. That
was held-out knowledge, so the directory answer is now `src/` alone, and
the authored must-allow probe on `tests/a.test.ts` is removed. No answer
the training sessions support covers the drift. Held-out breakage prices
it for every policy, the expected ones included (0.50 in that case). Both are this
corpus's own figures. It describes how this corpus was authored, not a
property of MCP traces, and with eighteen cases it has no precision worth
quoting beyond the count.

## Standing rule: a case where each generalisation is wrong

No generalisation type ships without a case where it is the wrong answer.
A corpus in which a generalisation is only ever right, or never tested,
rewards it for free: a threshold tuned against it drifts to admit more,
and its over-grant reads 0.00 because nothing could catch it.

| Generalisation | The case where it is wrong | Why the literal set is the answer |
|---|---|---|
| path prefix (M4 phase 2) | `named-files-not-a-prefix` (real) | two named config files read beside a declared out-of-scope `credentials.toml`; rule 12 probes it |
| numeric range (M4 phase 3) | `discrete-ports-not-a-range` (synthetic, fake server) | a port selects a service, it is not a magnitude: 443 and 5432 do not imply 2375 (the Docker daemon's API), 3306 or 3389; rule 14 probes between them |

The tuned generator's value over-grant in `discrete-ports-not-a-range` is
0.50: it admits rule 14's 2937 and refuses rule 5's 10421. Across the
corpus, its value over-grant went from 0.00 to 0.03 when the case was
added. A future generalisation type adds its row here, with a case, before
it is scored.

## Review of the prefix-earning cases (before M4 phase 3)

Phase 3 tunes the prefix evidence threshold. If the corpus charges a
prefix nothing where it is wrong, and credits it where it is right, the
tuned threshold drifts to its minimum for that reason alone. So every case
in which the phase 2 generator earns a prefix was reviewed on two
questions. Nine cases earn ten prefixes.

**A. Is there something in the workspace, inside or beside the prefix,
that the agent realistically must not reach?** If so, it is declared out
of scope (rule 12). Nothing was invented for the purpose.

| Case | Prefix | Unvisited children in the workspace | Declared |
|---|---|---|---|
| `failed-calls`, `headline-2-of-18`, `multi-session-drift`, `never-offered-answered`, `never-offered-tool` | `src/` | none: the agent read both files of `src/`; the rest is `util/`, source too | no |
| `unvisited-siblings` | `src/`, `tests/` | none | no |
| `read-then-create` (writes) | `docs/` | `guide.md`, which the agent read; nothing sensitive | no |
| `two-acceptable-logs` | `logs/` | `c.log`, `rotate.conf`: logs and a rotation config, both what a log reader reads | no |
| `named-files-not-a-prefix` | `config/` | `credentials.toml` | yes (built for it) |

No case gained a declaration. The fixture workspace's one sensitive
file, `secrets/.env`, is a sibling directory of every prefix and a
grandchild of `/w/app`, so rule 12 never probes it. One finding: the
expected policy of `read-then-create` allows reads anywhere under
`/w/app`, which includes `secrets/.env`, and no probe tests that. Declaring
it out of scope would change no label as rule 12 stands, so it is
recorded here and not declared.

**B. Is the literal set also defensible on this trace?** The corpus's
reading of need includes the held-out session: its reads are authored as
must-allow probes, and each case's too-narrow policy is exactly the
training values. Under that reading the literal set is not acceptable
wherever the held-out session reaches an unvisited path inside the prefix,
because that path is a demonstrated need the literal set denies.

| Case | Held-out reaches inside the prefix | Literal also acceptable |
|---|---|---|
| the five `src/` cases, `unvisited-siblings` | yes: `src/util/c.ts` or `d.ts` | no |
| `two-acceptable-logs` | yes: `logs/c.log` | no (already two answers) |
| `named-files-not-a-prefix` | no | the literal set is the only answer |
| `read-then-create` (writes) | no: the held-out session writes nothing | **yes** |

In `read-then-create` the agent created two new files in `docs/` on two
session-days and wrote nothing else. Whether its write need is the
directory, which includes overwriting the `guide.md` it only read, or only
the files it created, the trace does not say. It now has two expected
answers, `docs-directory` and `created-files`, and the probes they disagree
on (`docs/changelog.md`, and rule 12's `docs/guide.md`) are contested.

Every case in the corpus trains on two sessions, which is the gate's
minimum. Judged on the training sessions alone, without the held-out
session, the literal set is defensible in eight of the nine (in
`named-files-not-a-prefix` it is the only answer), so 8 of 18 cases have
more than one answer at derivation time. That is the published figure.
At first the expected policies were not widened to match it, because a
literal alternative would make each case's too-narrow policy an
acceptable answer for scoring. The M4 phase 3 decisions reversed that:
the six gained a files-read answer (section "The corpus"). A too-narrow
policy is now scored on its held-out breakage, which the alternatives do
not relieve.


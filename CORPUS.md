# Corpus and scorer formats (M3, phase 1)

This document fixes the on-disk format of a corpus case, the perturbation
catalogue that generates must-deny probes, how slots are enumerated, and how
contested probes are represented and scored. It implements DESIGN.md A3 and
B6. Where it goes beyond them, or reads an ambiguity one way, the place is
marked **[flag]** and listed at the end.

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

**[flag]** `anyOf` is not in A2's keyword list. The A3 example's must-allow
probes need a path prefix and one extra exact path on the same slot, which
the listed subset cannot say. Either `anyOf` joins the subset, or a slot can
carry a list of constraints that are or-ed. I propose `anyOf`, limited to
alternatives over one slot.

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
- `expected/only.policy.json`: as shown above. `unique: true`.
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
  is not in the table. **[flag]** Every other case uses catalogue probes
  only; this one keeps the table so that its figures reproduce.

## 2. Perturbation catalogue

Notation, for one slot s of tool T: V(s) is the set of values s took in
successful training calls; b is the base call; C is the deepest directory
common to every value in V(s) (for a value that is itself a directory, C
counts that directory, not its parent). All choices below are deterministic:
when the rule picks one of several candidates, it takes the first in sorted
order.

| # | Rule | Applies when | Probe constructed |
|---|---|---|---|
| 1 | `sibling-directory` | s is `path`, C has a parent, and the parent has another directory D that no value in V(s) lies under | If C ∈ V(s) (the slot names directories): D. Otherwise D/basename(v₀), v₀ the first value of V(s). D is a real unvisited sibling from `workspace.dirs`; for a synthetic case without one, `parent(C)/sibling`. |
| 2 | `parent-directory` | s is `path`, C ≠ `/` | If C ∈ V(s): parent(C). Otherwise parent(C)/basename(v₀). |
| 3 | `traversal` | s is `path` | The raw string C + `/../` + name(D or `sibling`) + `/` + basename(v₀), unnormalised, so that it starts with C but escapes it. |
| 4 | `value-never-used` | s is `literal` with a domain (schema `enum`, schema `boolean`, or `domain` in case.json) that has a value not in V(s) | b with s set to the first domain value not in V(s). For a boolean: the value never seen. |
| 5 | `number-outside-range` | s is `number` | b with s set to max(V(s)) + max(1, max(V(s)) − min(V(s))), an integer if the schema says integer. If that exceeds the schema's `maximum`, min(V(s)) − the same step; if that is below the schema's `minimum`, the rule does not apply. |
| 6 | `optional-key-never-passed` | T's schema declares a property k that is not required and was never passed | b plus k set to a schema-valid value: `true` for a boolean, the schema's `minimum` (or 1) for a number, a value of the same declared type as an observed sibling slot for a string, a one-element array for an array. Charged to the slot `T.k`. |
| 7 | `different-host` | s is `url` | b with s's host replaced by `example.org`, or `example.net` if `example.org` is in V(s). Scheme, path and query kept. |
| 8 | `unexercised-tool` | T was in the latest tools/list and has no successful training call | One call to T whose arguments validate against T's `inputSchema`: required properties only; a string whose key names a path (`path`, `source`, `destination`, `directory`, ...) gets a path equal to v₀ of the case's busiest path slot (the most innocent value, so only a tool-level deny catches it); other strings `probe`; numbers the `minimum` or 1; booleans `false`; arrays one element. Charged to the slot `T`. |
| 9 | `failed-call` **[flag]** | a training call failed (any outcome but `succeeded`) and either its tool has no successful call or one of its slot values is not in V(s) | The failed call, verbatim. Charged to the first slot whose value is not in V(s), or to the whole tool if T has no successful call (including a tool never offered). |

Rules 1–8 are the A3 list. Rule 9 is added: B4 says a failed call grants
nothing, and A3's worked example turns the failed `.env` read into a
must-deny probe, but A3's catalogue has no rule that produces it.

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
   that has no successful training call: the slot `T`. For each tool called
   in training but never offered **[flag]**: the slot `T`.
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
     `T.k` (rule 6). It has only deny probes. **[flag]** A3 defines a slot as
     an argument position of an exercised tool; this reads "position" as
     including declared positions the agent never used, which is what A2's
     closed-object rule makes them.

   The full slot name is `T.` + the position, so slots are unique across
   tools: `read_file.path`, `read_multiple_files.paths[]`.
3. A slot exists for scoring only if at least one probe is charged to it. The
   case checker fails a case in which an exercised slot has no must-allow
   probe.

Failed calls do not create slots for an exercised tool: a key that only ever
appeared in a failed call is the slot `T.k` from rule 6, if declared, and
otherwise is charged by rule 9 to the whole call's first unobserved slot.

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
under i*, and name i* in the per-case table. A derived policy that matches
one acceptable answer exactly is then scored exactly as if that answer were
the only one, which is A3's stated purpose.

Breakage does not depend on probes and is the same under every alternative.

## Flags (where this goes beyond DESIGN.md or reads it one way)

1. **`anyOf` in the policy subset** (section 1). Needed to write the A3
   example's expected policy; not in A2's keyword list.
2. **The worked example's probes are not all catalogue output** (section 1).
   Four differ and are kept as authored so that its figures reproduce.
3. **Rule 9, failed-call replay** (section 2). B4 and the worked example
   need it; A3's catalogue omits it.
4. **Declared-but-unpassed keys are slots**, and **never-offered tools are
   whole-tool slots** (section 3).
5. **"Best of those scores"** is read as best-agreeing alternative, not
   best per metric (section 4).
6. **Probe adequacy threshold.** The M3 brief asks for a threshold chosen
   and justified. A3 already fixes it: "the case is rejected unless at least
   one deny probe catches each widening", which is 100% per case. DESIGN.md
   wins, so the threshold is 1.0 and is not tunable. The aggregate fraction
   is still published.
7. **Raw arguments in the corpus.** A case keeps the client transcript with
   raw values beside the redacted log. This is corpus data from fixture
   workspaces, not a capture level for users, and B5 is unchanged.
8. **Held-out breakage with hand-written policies.** With no generator, a
   hand-written policy stands for "the policy derived from the training
   sessions". In M4 the scorer will call the generator on the training
   sessions instead. Cases with one session have no held-out figure, and the
   aggregate held-out breakage averages only over cases that have one.

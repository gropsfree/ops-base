# Reputation

Status: live. Freshness: 2026-12-23.

## Behavior

Node, supernode, and generative agent share one reputation: one event schema, one store, one scoring function. Only the rules for applying it differ: the per-type policy table in `src/reputation.ts`.

Every artifact keeps its reputation inside its own folder: one ledger per version, `meta/reputation/<behavior_version>/ledger.json`. Facts are stored, not scores: the score is computed on read.

An event (schema 2) carries the outcome `ok`, `failed`, or `dryrun`, the time `at`, `behavior_version`, the context, the duration `duration_ms`, and on a failure the class `failure` and `reason`, the error text of at most 200 characters; for `askHuman`, `reason` holds its cause. The context is what ran, as the call path from the genagent through supernodes to the target (`tech-lead > card-to-plan > card-check`), and the input shape: the top-level keys and a short SHA-256. Input values do not go into the ledger: they may contain personal data, and the ledger lies as an open file in the artifact folder. The request text, the response text, and the payload do not go in either. The store rejects a failure without a class and an event without a context or a duration.

Cleanup is a count limit: the ledger keeps the last 100 events of the version raw. On write, an older event is folded into `folded`, which holds only additive counters: counted successes and failures, dryrun, failures by class. The folded and raw parts together give the same summary as the whole history. The last counted failure is stored separately and in full in `last_failure` and is not pushed out by the limit; next to it is `ok_before`, the number of counted successes before it, so the streak is all counted successes minus `ok_before`. A node's input refusal is not its failure and does not replace the last failure. A filter by caller, supernode, reason, or time sees only raw events; the folded counters are not filtered.

A write rewrites the whole ledger: under the lock `ledger.lock` in the version folder, through `ledger.json.tmp`, a flush to disk, and a rename over the old file. A reader sees the old file or the new one, never half of one. A `.tmp` leftover after an interruption is invisible to reads; the next write overwrites it. A lock older than 10 seconds belongs to a crashed writer and is taken over; a writer waits up to 15 seconds, so an abandoned lock does not fail the write, but another live writer's lock held longer than that does. `behavior_version` is a folder name, so a version that is not a single path segment is rejected.

Ledgers are not versioned: `.gitignore` excludes `**/meta/reputation/` entirely, together with the lock and `.tmp`, while the rest of `meta/` with its `.gitkeep` stays in git. The ledger is created locally on the artifact's first run in this working copy; a fresh clone, another team member, a cloud agent, and CI start from zero and accumulate their own reputation. This is a deliberate version 1 decision: every run rewrites the ledger, so parallel branches would conflict on every merge, and `merge=union` would glue together two files folded differently, with double counting.

A failed event write stops the run: a lost failure would inflate the streak. If the run had already failed, its own error remains in the text after the write error.

The runtime writes the event, not the artifact itself and not the model: one run of a node or supernode is one event for that part, and one call from chat is one genagent event. All events of one call share one `run`, so the run can be reassembled from its parts. A node inside a supernode records which supernode and which genagent called it. A direct run of a node or supernode through `execute`, without a genagent, writes an event without `caller`, and the path starts with the target itself. A timely `askHuman` is recorded for the genagent as a success, and silence in a caught loop as a failure.

A change of `behavior_version` is a new folder, so a new version starts from zero. Old folders remain for history and do not count toward the score. `content_hash` in an event shows that the body was edited without a version bump.

The scoring rules are the same for all: reputation accumulates slowly and is lost quickly.

- Accumulates slowly: the `trust` score is the Wilson lower bound, and below the minimum sample it is `null`, not zero.
- Lost quickly: in the score, each failure weighs as much as several successes, and the clean streak `streak` resets to zero at the first failure.
- dryrun is visible in the summary and counts as neither a success nor a failure.

Differences by type:

- A node is small and runs often: it needs more evidence before its first score.
- A supernode is larger and more complex: it answers for its route and for every inner step. A failure of an inner step is its failure with class `step`, and also a failure of the step itself.
- A genagent acts freely: one failure costs it more than any other type. It also answers for the input it assembled itself: an input refusal counts against it as a failure.
- For a node and a supernode, a refusal of their own input does not count: it is the caller's error. The event is still written.

The folder hash and body loading do not see `meta/reputation/`. The grant to the client does not copy this folder: reputation belongs to the working copy where the runs took place, and the same node in another project starts from zero.

The in-process store and the folder store return the same events. Version 1 decision: the ledger in the folder survives a process restart and accumulates the clean streak and the Wilson sample. The CLI `ops_execute` writes to the folder. Tests and the library write to memory by default. The dryrun menu (`ops_dryrun`) does not write to the folder: it is a preview, not work.

`bun src/cli.ts ops_reputation <name> [behavior_version]` returns the summary and the last failure. Without a version, it uses the current version from `domain-catalog.yaml`. A corrupt ledger stops both reading and writing and names the file: a run will not overwrite what it could not read.

## Boundaries

In scope: the event schema, storage inside the artifact, the limit and folding, the per-type policy, the score, the summary, and the `ops_reputation` command.

Out of scope: autonomy by streak (`write` without a question after N clean runs), which a person applies; storage of `askHuman` and precedents, which is in `specs/genagent.md`. Deferred: a shared project reputation across working copies, an archive of folded events, age thresholds and hybrid thresholds, deletion of old versions, reading schema 1 ledgers (`<YYYY-MM>.jsonl`): the repository has none.

## Invariants

- One event schema for the three types. A new field is added as optional; an incompatible change bumps `schema`.
- Summaries store only additive counters; the score and the streak are computed on read.
- The last counted failure is not pushed out by the limit.
- The ledger changes only as a whole, through a temporary file and a rename, under the lock.
- The ledger does not go into git; `meta/.gitkeep` does.
- A change of `behavior_version` starts reputation from zero.
- One failure lowers the score more than one success raises it.
- Reputation files do not change `content_hash` and do not go to the client.
- dryrun does not change the score.

## Check scenarios

- Twenty clean runs and one failure: the streak is zero, the score is lower, and the next success does not bring it back.
- The same history: a genagent loses more than a node.
- A node's input refusal does not count against the node, but counts against the genagent that assembled the input.
- An inner step failure is written to the step and to the supernode as `step`.
- A write to the folder does not change the hash; `domain-catalog.lock` stays valid.
- The grant does not read `meta/reputation/`.
- 130 events: the last 100 stay raw, and the summary equals the summary of the whole history.
- A failure, then 200 successes: the failure is not among the raw events, `last_failure` is in place, the streak is 200.
- Another writer's fresh lock: the write refuses and the ledger stays intact; a lock older than 10 seconds is taken over. An abandoned `.tmp` hinders neither reading nor writing.
- The event write fails on a failed run: the error names both causes.
- Version `../1.0.0` is rejected before the folder is read.
- `git check-ignore` ignores the ledger, the lock, and `.tmp` in `meta/reputation/` and does not ignore `meta/.gitkeep`.
- A node event stores the call path and the input keys without values; a failure stores the class and the error text.

## Update when

- A change to the event schema, the storage path, the limit, the folding rule, the ledger versioning rule, or who writes the event.
- A change to the policy table or the input refusal rule.
- The arrival in the code of autonomy by streak, an archive, age thresholds, or reputation in `ops_nodes_list`.

## Freshness

The spec was checked against `src/reputation.ts` and `src/genagent-run.ts` on 2026-12-20, including schema 2, the limit of 100, the atomic write, and ledgers outside git. The direct run event without `caller` and the folder write through `ops_execute` were checked against `src/execute.ts` on 2026-12-21. The version 1 decision "the ledger in the folder survives a restart and accumulates the streak and the Wilson sample" was recorded on 2026-12-21; the dryrun menu does not write to the folder. The run command is named `ops_execute`, and the catalog list tool is `ops_nodes_list`, checked on 2026-12-22. The current version is read from `domain-catalog.yaml`, checked on 2026-12-23. If the reputation rule changed and the date did not, the spec is stale.

# Node runtime

Status: live. Freshness: 2026-12-23.

## Behavior

A run reads `domain-catalog.lock` and loads the body from the path in the lock. For a client-created artifact, the hash is not recomputed at this step. For a catalog artifact, the folder must match the `content_hash` of the lock line.

The list for a generative agent run is the whole `domain-catalog.yaml` of the project: nodes, supernodes, and genagents. The lock does not narrow this list. The body is still loaded only by a name from the lock. Before a write, a send, or a call, the run checks dryrun in `src/genagent-mode.ts`; the rule is in `specs/genagent.md`. If the calling genagent is in dryrun, the target is not opened: one would-have line and null. If the genagent is live but the node or supernode itself is in dryrun, it is not executed: the chat gets what would have been run, with the input and the output shape, and null is returned. The dryrun menu for a node and a supernode goes through the same observe path; the rule for one entry for a node, a supernode, and a genagent is in `specs/genagent.md`.

The body is read from a folder of this repository. If the lock line has `content_hash`, it is a catalog artifact: the folder must match this hash. A line without `content_hash` is a client-created artifact. Old `provenance` keys on lock lines and catalog records are stripped on read (`specs/catalog.md`).

If the folder has one file, the body is its text. If there are several files, the output is the list of paths, not the contents of all files. This is loading for the author: the command `ops_node_load`. A run does not read the body; it runs it.

The entry point is the contract field `entry` (`specs/catalog.md`). A run opens the path from `entry`, not the contents of the whole folder. There is no default path: a record without `entry` does not pass the catalog read.

Running is done by `runNodeBody`. The runtime runs the file from `entry.path`: it must lie in the folder and be `.mjs`, `.js`, or `.ts`; otherwise the script does not start. Helpers next to the script are allowed: the entry point may import them; the runtime does not look for them itself. The body works in a separate process of the same runtime, with the node folder as the working directory: the input is JSON on stdin, the output is one JSON object on stdout. An input without a field from the record's `input.required` is an error before the start. The same check stands before the would-have line of a called node or supernode in dryrun, including from the menu. If the calling genagent is in dryrun, the target is not opened and the input is not checked. The walk of a dryrun supernode checks the input of each inner step against that step's schema. The first step gets the supernode input. The next step gets a stand-in built from the output schema of the previous step: the bodies did not run. Success writes only would-have lines: the step input and the output shape. There is no separate line about the check. A contract break is one error, without would-have lines: the supernode name, the step, the input field, what the schema expected, and what was found. Only the fields from `output.properties` of the catalog record go out; extra fields are dropped. A missing field from `output.required`, a nonzero exit code, output that is not JSON, or a missing output schema is an error. Version 1 decision: a catalog artifact starts in dryrun; execution comes after the client's physical click, and the click is acceptance. Before a live run, the folder must match the hash in the lock. A client-created artifact runs without this click. The rule is in `specs/grant.md`. The timeout is 30 seconds. A supernode and a genagent do not run through `runNodeBody`. In version 1, a script in `scripts/` of a supernode or a genagent is not executed: the directory is reserved.

Version 1 does not create a script for one run, does not delete it after the start, does not read a manifest inside the folder, and does not manage the script lifecycle. That is version 2.

## One adapter

The one run path for a node, a supernode, and a genagent is `execute(root, name, input, { choose, shared })` in `src/execute.ts`; from chat, it is `ops_execute <name> <json> [--choose a,b]`. The answer is a JSON line with `output`, `calls`, and `chat`. The artifact kind is taken from the project catalog. There are no other run fields: Cursor Cloud Agents provides the execution environment.

- A node goes through the same `runNodeBody`: the process, the input, the output filter, and the timeout do not change. `runNodeBody` stays the inner executor of the body.
- A supernode walks its route (section below); forks are answered in order from `choose`.
- A genagent opens the run with one part by the rule in `specs/genagent.md` and calls it in its own name: the agent's dryrun, the agent's event, and the event of each part.

A node or a supernode without a calling genagent: there is no agent gate, but its own dryrun and the dryrun of each inner step still hold. The reputation event is written without `caller`, and the `ran` path starts with the target itself. `ops_execute` writes events to the folder (`specs/reputation.md`); the library writes to memory by default.

Version 1 decision: the reputation of a node, a supernode, and a genagent is stored in the folder of that artifact, survives a process restart, and accumulates a streak of clean runs and a Wilson sample. The dryrun menu does not write to the folder.

## Supernode route

The only source of the route is the supernode body: one file `route.ts`, `route.js`, or `route.mjs` in the folder root that exports `route` as data (`start`, `nodes`, `edges`, `required`). Next to it lies `route.mmd`. `ops_build` writes it from the body; nobody writes it by hand. The reserved directories `scripts/`, `config/`, and `meta/` are allowed and are not read in version 1, except for the reputation log in `meta/reputation/`. A `specs/` with the supernode's own specs is also allowed (`specs/catalog.md`); the runtime does not read them. Any other file in the folder root is an error. The body is loaded in a separate process and returns the route as JSON, so functions in the route do not reach the runtime. An extra field of the route or of an edge is an error. A transition condition is not written in the route: at a fork, the router chooses, that is, the model.

Version 1 decision: a supernode works only with what it was given: the input, a fixed graph of nodes, and the choices at forks. The choice is deterministic when the step has one outgoing edge, or the LLM makes it at a fork. Then the run follows the chosen branch. This is the basic fork of version 1. A supernode does not add or connect a node or a supernode that is not in its graph. Creating or linking parts on the fly is the job of a genagent: a genagent may improvise; a supernode keeps to the given graph.

Mismatch: `execute` and `ops_execute` pass choices only in advance, through `--choose`, and do not call the LLM at a fork. Without `--choose`, a fork fails with "needs a router". The live LLM choice at a fork is described here; the code did not change with this decision.

One check, `checkSupernode`, works everywhere: before a lock line during assembly and during genagent creation, before every run, and in the CI test over all supernodes of the repository. It rejects the route as a whole and lists all violations at once:

- a name in `nodes` that is neither a node nor a supernode of the project catalog, a repeated name, the name `stop`, or the supernode itself;
- a supernode call cycle: the check reads the routes of nested supernodes and fails, naming the path, as soon as a supernode appears again on that path;
- an inner name is missing from the lock. This rule applies only where the check guards the lock or the run: during assembly, among the chosen names; during genagent creation, in the lock together with the new lines; during a run, in the lock. `ops_build` does not check the lock;
- `start` is not in `nodes`; an edge from a vertex outside `nodes`, or to a vertex outside `nodes` that is not `stop`; a repeated edge;
- a vertex is unreachable from `start` or does not reach `stop`. A back edge between nodes inside one route is allowed while every vertex reaches `stop`. The ceiling for such a repeat is cutting the run off after 32 steps without `stop`. There is no separate retry, sensor, or loop construct. A node has no graph of its own: a chain of nodes is the edges of the route, and it is checked by the same rule;
- a step from `required` can be bypassed on the way to `stop`;
- the schema joint: the `input.required` fields of the next step are not named in the `output.properties` of the previous one; the supernode input must name the input of the first step, and the output of the last step must name the supernode's `output.required`; the supernode and every step must have an output schema;
- `route.mmd` is missing or is not equal to the generated form (CRLF does not count as a difference).

`ops_build <name>` is one command for a node and a supernode; the rule is in `specs/catalog.md`. For a supernode, it checks the route, writes `route.mmd`, and sets the record's `content_hash` in `domain-catalog.yaml`. If the record is missing or the route is bad, nothing is written, and the old hash keeps the supernode out of the lock.

A supernode run: if the calling genagent is in dryrun, the supernode does not start. If the supernode itself is in dryrun, it is not executed: the route is still walked, the input of each inner step is checked against the schema, and on success the would-have lines of the supernode and of each step are written, without running the bodies and without a separate check line. On a contract break, there are no would-have lines. If an inner step of a live supernode is in dryrun, that step is not executed, the following steps do not run, and the supernode returns null. In live, the route is taken from the path in the lock and passes `checkSupernode` with the lock before the first step, so a supernode cycle or an unlocked step starts no step at all. The output of a step is the input of the next one. Version 1 decision: this is by design. Steps are isolated: a step sees only the output that the previous step passed to it. The original supernode input is not sent to all steps. A step passes a field on only if the next step needs it. If a field of an early step is needed later, including by the `stop` branch, every step between them carries it in its output. This is how the field `checklist` became shared in `card-to-plan`: the `stop` branch needs it, so every step passes it on. A field is lifted this way only when needed, not by default. One outgoing edge is a transition without a question. A fork without a router, a choice outside the edges, a step without output, or 32 steps without `stop` is an error. A fork error names its options, even if `--choose` was not passed. The fields that go out follow the supernode's output contract. Every inner step goes through the same call as a genagent step: dryrun, the run, the reputation record, and the run's call list. Required steps are not checked during a run: the route check already proved that `stop` is unreachable without them.

A name that is not in the lock is not loaded. The path in the lock must match the artifact folder of that name. A repeated name in the lock is an error.

The command `ops_skeleton` prints JSON with the path of the created folder. `ops_node_load` prints JSON of the loaded body. `ops_build` prints JSON with the name and the new hash, the same for a node and a supernode. `ops_reputation` prints the reputation summary of one record; every run of a node and a supernode writes a reputation event (`specs/reputation.md`). `ops_execute` prints the adapter line. `ops_catalog_assemble` rewrites the lock; the rule is in `specs/assemble.md`. The commands `ops_genagent_create`, `ops_genagent_activate`, and `ops_genagent_action` print the result JSON; their rule is in `specs/genagent.md`. With no command, the CLI runs the skill eval. An unknown command is an error: neither the eval nor a load.

During assembly, the model sees the contract, not the scripts. The assembler needs the internals to check the hash, the route, and the schema joint. From outside, only the contract is visible by default. The load command gives the body to the caller on an explicit request. These are different steps: the catalog list does not return the body.

Writing the lock is in `specs/assemble.md`. The catalog list is in `specs/catalog.md`.

## Boundaries

In scope: reading the lock, loading the body from a repository folder, the load command, the folder skeleton and the `ops_skeleton` command, the one adapter `execute`, running the node script in a separate process, the supernode route: the check, generating `route.mmd`, the run. Also: the full project catalog list for a run, the dryrun check before a write, a send, or a call, and checking the hash of a catalog artifact.

Out of scope: writing the lock, the catalog list, the grant to the client, recording and replaying past runs (deferred).

## Invariants

- A run does not choose a version and does not update the lock.
- A path outside the artifact folder is rejected.
- A missing body is an error, not an empty string.
- A catalog artifact whose hash does not match its folder does not run.

## Check scenarios

- The name is in the lock and the local folder is in place: the path and the body are returned.
- The name is not in the lock: error.
- The project catalog has a name that is not in the lock: the list returns it; loading the body is an error.
- The local folder is missing: the error missing body.
- The lock has the same name twice: error.
- Several files in the folder: the output is the list of paths, not the joined contents.
- A genagent in dryrun: the write is not performed; a would-have line goes to the chat.
- `execute` for `work-plan` returns a line where `output` is only the contract fields, the same as from `runNodeBody`.
- `execute` of a node in dryrun writes a would-have line and does not run the body; a direct run writes an event without `caller`.
- `execute` of a supernode walks the route by `choose`; without an answer for a fork, it is an error with the list of options.
- `execute` of a genagent: a goal goes to one part, a card to another; an input that fits two parts or none is an error.
- A dryrun of `work-plan` without the field `goal` fails before the would-have line.
- The dryrun menu of a supernode without a required field of its input fails before the would-have line.
- The dryrun menu of a supernode with matching schemas writes only would-have lines with the step input and the output shape.
- The dryrun menu of a supernode with a type break in a step input fails with the name of the step, the field, the expected, and the found, and writes no would-have lines.
- An extra output field is dropped; a missing required field is an error.
- A node whose `entry.path` is not in the folder or is not a `.mjs`, `.js`, `.ts` script does not run.
- A helper next to the script does not stop the run.
- `ops_build` for a supernode: `route.mmd` equals the snapshot, and the record hash matches the folder; a bad route writes nothing.
- `ops_build` for a node and for a supernode prints the same JSON form; an edit of the node folder and a repeat of the command give a new hash.
- `route.mmd` was edited by hand: the check, assembly, and the run fail.
- A route with a bypassable required step, a dead end, an unreachable vertex, or a schema break is rejected with the full list of violations.
- Run tests check the invariants from `src/invariant-helpers.ts` on every choice of the scripted router: `never`, `always`, `before`/`then`. They do not compare the exact call sequence.
- Two supernodes call each other: assembly of both fails with the cycle path. A nested call cycle also fails when the outer supernode is checked.
- A back edge between nodes passes if every vertex reaches `stop`. A node cycle without `stop` is rejected. A repeat without `stop` is cut off at 32 steps.
- An inner step is missing from the assembly names or from the lock: assembly fails and the lock is not written; a run fails before the first step.
- A fork without a router, a choice outside the edges, a cycle without `stop`: error.

## Update when

- A change to the body source.
- A change to the rule "dryrun after the grant, execution after the click, a catalog artifact is identified by the hash in the lock".
- A change to the rule "one file gives the text, several give the paths".
- A change to the check of the path and of a duplicate name in the lock.
- A change to the load command or to what the CLI does without arguments.
- A change to which lock line counts as a catalog artifact.
- A change to what a run sees in the project catalog.
- A change to the dryrun check before a write, a send, or a call, or to the dryrun menu of a node and a supernode going through the same path.
- A change to the supernode dryrun checking the input of inner steps, and to what success and an error show.
- A change to the `execute` adapter: the answer form, the dispatch by kind, the `ops_execute` command, or how the event of a direct run is written.
- A change to where run reputation is stored and whether it survives a process restart.
- A change to the body run rule: the process, the input and output, the contract filter, which bodies run, the node script path, the `entry` entry point.
- A change to the folder skeleton or the reserved directories.
- A change to the supernode route form, its check rules, the form of `route.mmd`, or the route run rules.
- A change to the `ops_build` command or its output.
- A change to what a supernode step sees: only the output of the previous step.
- A change to the boundary between a supernode and a genagent, or to who chooses at a fork.

## Freshness

The spec was checked against the code on 2026-12-21: the node script only from the required `entry.path`, with no default path; the one adapter against `src/execute.ts`, `src/genagent-run.ts`, and `src/cli.ts`; the options in the error of a fork without a router against `src/supernode.ts` and `src/supernode.test.ts` on the same day. The single command `ops_build` instead of `ops_supernode_build` was checked against `src/cli.ts` and `src/supernode.test.ts` on 2026-12-21. The version 1 decision "a step sees only the output of the previous step; the original input is not sent to all steps" was recorded on 2026-12-21. The version 1 decision "a supernode is a fixed graph and a choice at a fork, deterministic or from the LLM; dynamics are the job of a genagent" was recorded on 2026-12-21; it disagrees with the code: `src/execute.ts` accepts a choice only through `--choose`. The reserved directories of the folder, the `ops_skeleton` command, and the `input.required` check before the dryrun line: 2026-12-20. The input check of inner steps on a supernode dryrun, success without a separate check line, and the error with the step, the field, the expected, and the found were checked against `src/genagent-run.ts`, `src/node-runtime.ts`, and `src/supernode.test.ts` on 2026-12-21. The version 1 decision "two kinds of artifacts, a catalog artifact is identified by the hash in the lock, execution after the click, a client-created artifact runs freely" was checked against `src/node-runtime.ts`, `src/supernode.ts`, and `src/genagent-mode.ts` on 2026-12-21. The catalog artifact hash check on load and on run was checked against `src/node-runtime.ts` on the same day. Stripping old `provenance` keys when reading the lock and the catalog was checked against `src/node-runtime.ts` and `src/nodes-list.ts` on 2026-12-21. The version 1 decision "reputation is stored in the artifact folder, survives a restart, and accumulates the streak and the Wilson sample" was recorded on 2026-12-21; `ops_execute` writes to the folder, the library writes to memory by default, and the dryrun menu does not write to the folder. The CLI commands are named with the prefix `ops_`, checked on 2026-12-22. A run reads `domain-catalog.lock` and `domain-catalog.yaml`, checked against `src/node-runtime.ts` on 2026-12-23. If the load rule, the catalog list rule during a run, the script path, or the dryrun check changed and the date did not, the spec is stale.

---
name: build-supernode
description: >-
  Build or change a supernode: a package that already holds a fixed route of
  nodes inside. Use when steps must run in a fixed order, a step must never be
  skipped, or one step's output feeds the next, or when the user asks to add or
  change a supernode, its route, or its route.mmd. For a single step, use
  build-node.
---

# Build a supernode

A supernode is the large package: inside it is already a graph of nodes. Inserted into a parent workflow, a supernode is one node of that workflow. SaaS Constitution, itself a generative agent, sits inside a parent workflow the same way. In Petri nets that insertion is a substitution transition, in graph theory the collapsed vertex is a supernode, and in BPMN the same box is a call activity.

A supernode is a package like a node. The manifest, lock, contracts, reputation, log, and catalog record follow `.claude/skills/build-node/SKILL.md` sections 2–7, with "node" read as "supernode". This skill covers only what differs.

Read `.claude/skills/common-rules.md` and follow it. Leave out personal data; if the job needs it, stop and say so. How a genagent chooses between a supernode and a free step order is in `.claude/skills/build-genagent/SKILL.md` section 4.2. The genagent workflow file is `genagent.yaml`.

## 1. When to build one

Build a supernode when any of these holds:

- the steps must run in a fixed order every time;
- a step must never be skipped;
- one step's output is the next step's input.

One step is one node, not a supernode. Build every inner step first, by build-node, or reuse one from the catalog.

## 2. Folder

Start with `bun src/cli.ts ops_skeleton supernode <name>`. It copies `skeletons/supernode/` into `supernodes/<name>/`.

The folder holds the route body at its root (`route.ts`, `route.js`, or `route.mjs`), the generated `route.mmd`, and the reserved directories `scripts/`, `config/`, and `meta/`, and, once it has a spec, `specs/` with `INDEX.md` (build-node section 7). Version 1 does not run a script in `scripts/`. A supernode published in `ops-catalog` keeps its own test in `scripts/`; the folder root refuses it. The route's choices and the joins between steps live in the supernode's own spec; each inner node keeps its own spec in its own folder. Any other file at the folder root stops the build and the run.

The catalog record declares `entry` the same way a node does (build-node section 7), and `entry.path` names the route file: `entry: { input: json, path: route.ts }`. The contract still does not say that the inside is a route, a script, or a model call. Publication into `ops-catalog` uses the same `POST /publish` path as a node (build-node section 7).

The body runs in its own process with the folder as its working directory, and delivery copies only the folder. Keep every path inside it: import nothing, not even a type from `../../src`. `ops_build` checks the route's shape, so the body needs no type import.

## 3. Route

The route is one plain value. It is the only source. Mermaid is generated from it and is never written by hand.

```ts
// supernodes/order-desk/route.ts
export const route = {
  start: "intake",
  nodes: ["intake", "quote", "review"],
  edges: [
    { from: "intake", to: "quote" },
    { from: "quote", to: "review" },
    { from: "quote", to: "stop" },
    { from: "review", to: "stop" },
  ],
  required: ["quote"],
};
```

- The route is data. Put no functions and no branch conditions in it. Where a step has two edges, the model chooses at run time.
- A supernode works only with what it was given: its input, its fixed graph of nodes, and the fork choices. A fork choice is either deterministic, when the step has one outgoing edge, or chosen by the LLM at the fork. The run then follows the chosen branch. Version 1 covers these basics of a fork. A supernode never adds or connects a node or supernode that its graph does not name. Creating or connecting parts on the fly is the genagent's job: the genagent may improvise, and the supernode stays within its predefined graph.
- Every name in `nodes` is a node or supernode record in `domain-catalog.yaml`. A catalog step starts in dryrun, and the client's physical click makes it executable while its folder matches the hash in `domain-catalog.lock`. A client-created step does not need that click.
- Each step's `input.required` must be named by the previous step's `output.properties`. The last step's output must name the supernode's `output.required`.
- Steps are isolated. A step sees only the output the previous step passed to it. The original supernode input is not broadcast to later steps. A step passes a field forward only when the next step needs it. When a later step, or the `stop` branch, needs a field from earlier, every step in between carries that field in its own output. `card-to-plan` does this with `checklist`: the stop branch needs it, so it became a field each step passes on. A field is promoted this way only when a later step requires it, never by default.
- Required input is checked first: `.claude/skills/common-rules.md`.
- Supernodes must not call each other in a cycle. Validation reads each nested local route and rejects the route when a supernode appears again on that path, naming the path.
- A back edge between steps inside one route may stay when every step can still reach `stop`. The walk stops after 32 steps without `stop`. That cap is the iteration limit for a repeat. There is no separate retry, sensor, or loop engine.
- A node has no route of its own. Links between nodes are this route's edges and follow the same `stop` and 32-step rule.
- A branch with no router, a choice outside the edges, or 32 steps without `stop` is an error, not a fallback. So is an inner step that returns no output.

## 4. Build

1. Write the record of every inner step, then the supernode record in `domain-catalog.yaml` with `input` and `output`. The catalog reader rejects a record without a valid `content_hash`, so a new record starts with a placeholder: `sha256:` followed by 64 zeros.
2. Lock every inner name together with the supernode: list them in the same assembly, or in the genagent's internal file. A missing inner name stops assembly, genagent creation, and the run before the first step.
3. Run `bun src/cli.ts ops_build <name>`, the same command that writes a node's hash (build-node section 7). For a supernode it first checks the route and writes `route.mmd`, then replaces the placeholder with the real hash, and prints the same JSON: `name` and `content_hash`. A rejected route lists every problem and writes nothing, so the placeholder keeps the supernode out of `domain-catalog.lock`. Fix the route, never `route.mmd`.
4. Run `ops_build` again after any edit to the body. The hash covers the body and `route.mmd`; it does not cover the inner nodes, which carry their own hashes and get their own `ops_build`.
5. Commit `route.mmd`. The CI test fails when it differs from the body. Assembly and every run apply the same check.

## 5. Dryrun and live

`mode` on the supernode record works as on a node record (build-node section 8): `dryrun` or `live`. A client-created record without `mode` is live. A supernode the client pulled from the catalog starts in dryrun. Execution starts only after the client's physical click. A typed or spoken yes is not a click. That click is the acceptance.

- **The calling genagent is in dryrun.** The supernode is not opened: its route is not read and no inner step is visited. The chat gets the genagent's line, `I would have called this agent or used this integration: …`.
- **The supernode is in dryrun.** It walks its route but runs no body. Each inner step is checked against its input schema. The first step is checked against the supernode input. A later step is checked against a stand-in built from the previous step's output schema, because no body ran. On success the chat gets only the supernode's would-have line, then one line per inner step: `I would have run <step> with <input>; output shape: <output keys>`. No extra validation line is written. On a contract gap the run stops with one error and writes no would-have line. The error names the supernode, and for each gap the step, the input field, what the schema expected, and what was found. The inner steps' own modes do not matter. The walk still meets every fork, so it needs a choice for each one, the same as a live run.
- **The supernode is live and an inner step is in dryrun.** The steps before it run for real. That step writes its would-have line, the walk stops there, and the supernode returns null with no output check. A dryrun inner supernode first writes its own inner lines.

A would-have line is a report, not an output: nothing ran at that step, and the next step does not receive it. Run a supernode from chat with `ops_execute <name> '<json>' --choose <step,...>`, the one launch path for every artifact (build-genagent section 4.4). Named directly, it runs with no calling genagent: its own dryrun and its steps' dryrun still hold. To dryrun a supernode from the menu, use the MCP tool `ops_dryrun` and pass the fork answers in `choose` (same section).

## 6. Messages

A supernode does not send or receive messages between agents, and neither do its inner steps. The messaging rule is a genagent's (build-genagent section 4.8): a live genagent messages only a genagent already active in the project's own `domain-catalog.yaml`, and the recipient's mode is not checked.

## 7. Tests

- Test the route with `scriptedRouter` from `src/supernode.ts` as the fake model. For every choice at every fork, pass the run's `calls` to `assertInvariants` from `src/invariant-helpers.ts`: `{ never: x }`, `{ always: x }`, `{ before: x, then: y }`. Do not assert the exact call sequence.
- Test the dryrun case: a dryrun supernode writes one would-have line per inner step and `calls` stays empty.
- After the route tests, run `bun src/cli.ts ops_build <name>` again, so `route.mmd` and the hash match the folder.
- Replaying recorded runs is deferred.

## 8. Black box and reputation

A supernode is a black box like a node (build-node section 11). Its route, its `route.mmd`, and the bodies of its inner nodes stay hidden from the model and from any genagent that calls it. Only the record is public, including `entry`. The assembler reads the route to check it. A caller does not. Internals open only on an explicit request.

Reputation and the manual `behavior_version` raise: `.claude/skills/common-rules.md`.

A supernode keeps its own events under its own `behavior_version`, and each inner step keeps its own. The supernode owns its route and every inner step: an inner failure is written on that step and on the supernode as class `step`, and a broken fork is class `route`. A rejected own input is the caller's error, not the supernode's. The locked versions of the inner steps are part of the workflow lock.

Approval, red zone, and hooks: `.claude/skills/common-rules.md`. Red zone stays ask-first. The yes may be voice, words, or text. Only two actions need a physical click: switching to the premium LLM, and the move from dryrun to live.

Eval: `.claude/skills/common-rules.md`.

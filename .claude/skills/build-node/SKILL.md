---
name: build-node
description: >-
  Build or change a node for a generative agent: a package with no graph
  inside. Use when the user asks to add or change a node, a catalog manifest,
  a workflow lock, or the package that an agentic workflow installs. For a
  supernode, use build-supernode.
---

# Build a node

A node is a package. The workflow is the root package. Assembly is an install from the lock.

Read `.claude/skills/common-rules.md` and follow it. Leave out personal data; if the job needs it, stop and say so.

This skill writes a node. It also holds the package rules that a supernode shares: manifest, lock, contracts, reputation, log, and catalog record (sections 2–7). A supernode's route, folder, build, and tests are in `.claude/skills/build-supernode/SKILL.md`. The agent around the node is in `.claude/skills/build-genagent/SKILL.md`. The genagent workflow file is `genagent.yaml`.

## 1. Names

- A **node** is the small unit. A calculator is a node. It has no graph inside it.
- A **supernode** is the large unit: it already holds a graph of nodes. Build it with build-supernode.
- Both are packages: `name`, `version`.
- The **agentic workflow** is the root importer. Its dependencies are the nodes and supernodes it installs.

## 2. Manifest

Write a YAML manifest. Publish it in `domain-catalog.yaml`. A catalog manifest is a node, a supernode, or a generative agent. It is not an npm package. Do not publish it through Verdaccio. npm is only the core (`ops-core`, `ops-mcp`, `ops-schema`). Verdaccio carries that core only when it is installed.

The manifest has:

- `name`. Lowercase, hyphens, no spaces. This is the package name. A model may pick the artifact by its name alone, so the name says the task in two or more words: `card-check`, not `checker`. No vague word such as `helper`, `util`, `agent`, `node`, or `tool`; `ops_skeleton` and `ops_genagent_create` refuse it.
- `version`. The published version of this package, exact.
- `use_when` and `not_when`. What it does, when to select it, and when not to. Name the sibling node in `not_when` when two nodes are close.
- `actions`. Each marked `read`, `write`, or `external_send`.
- `input` and `output`. JSON Schema with only `type`, `required`, `properties`, `items`, and `enum`. The model receives it as structured output; a description, title, or example inside is noise, and the catalog reader rejects it.
- There is no `provenance` field. A catalog artifact came from `ops-catalog` and is identified by the `content_hash` in `domain-catalog.lock`. A client-created artifact was made in this repository, is freely editable, and has no catalog hash in the lock. Leftover `provenance` keys on old local records are stripped when `domain-catalog.yaml` or `domain-catalog.lock` is read. Do not write the key back.
- `price`. `amount` (a number), `currency`, and `tier`. Free is amount 0.
- `min_core_version`. Semver. The minimum version of the npm core (`ops-core`, `ops-mcp`, `ops-schema`) this node requires.

Permissions stay in `actions`. Section 7 lists the fields version 1 requires.

`use_when` is the selection text. The model reads it before it reads the body. Keep it specific. A vague line does not get selected.

A node kind is a risk label, not a connection rule:

- A prompt is read.
- A tool calls something.
- Code runs a program. The default is off.
- A calculation is a pure function, with no model.
- Advice is a model answer. A person decides.
- A workflow chooses the next step.

Any kind may connect to any kind when the contract is valid.

Sources for this shape: Agent Skills requires `name` plus a description of what it does and when to use it (`agentskills.io/specification`). Claude's skill guide says the description is what the model sees at selection time, in the third person, with the trigger words (`platform.claude.com` skill authoring). Anthropic's tool guide says each tool needs a distinct purpose, when to use it, and when not to, and should name the sibling (`anthropic.com/research/writing-tools-for-agents`, 2025-09-11). An OASF record carries `name`, `description`, and `version` (`docs.agntcy.org` OASF). An A2A `AgentSkill` carries `id`, `name`, and `description` (`a2a-protocol.org` specification). An MCP tool carries `name`, `description`, and `inputSchema`. A LangGraph node reads state and returns an update; the edge chooses the next node (`docs.langchain.com` LangGraph graph API).

## 3. Lock

Assembly locks the exact catalog record of each chosen name.

`domain-catalog.lock` at the root of the ops repo stores, for each node and supernode, the exact version and path. A catalog artifact also stores the published `content_hash`. A client-created artifact does not. Assembly writes the lock. A live run of a catalog artifact recalculates the folder hash and refuses a mismatch. A later publish in the catalog does not move a lock already written. A git semver tag publishes a package version; it does not install that version on a run. CI fails if the lock would change.

Do not create a reverse index of node versions. Each generative agent's lock is the only source of truth for the versions it holds. Who depends on a node, and whose streak resets when that version changes, is a search for that node's name in the lock files.

The npm core uses a real `pnpm-lock.yaml`, committed and installed with `--frozen-lockfile`. Catalog nodes are not a pnpm workspace, are not npm packages, and are not in `pnpm-lock.yaml`. Neither lock exists beforehand, and neither is created empty: `domain-catalog.lock` appears with the first catalog node, `pnpm-lock.yaml` with the first core dependency. Until then the absence is normal.

## 4. Contracts

Connect nodes by schema, not by kind. The output of node A must satisfy the input of node B. Check that with the schema before the next step. A response that fails the schema does not continue.

Do not write an adapter by hand. When data must change shape, the workflow inserts nodes to do it.

The model may add a link nobody wrote ahead of time. That link is a generation inside this workflow. Test the contract on the output before the link and on the input after it. The link does not get its own streak.

These checks are invariants. They do not depend on which model is current. A failed schema stops the run. An LLM verdict does not.

Required input is checked first: `.claude/skills/common-rules.md`.

Source: MCP checks a tool call against `inputSchema`, and against `outputSchema` when that schema is set. Tessl checks skill inputs before the run and the result after it; a mismatch stops the launch. LangGraph validates a Pydantic state on the first input only, so that limit is not the join rule here (`docs.langchain.com` graph API). Anthropic's agent guide keeps a workflow on a check that can fail (`anthropic.com/research/building-effective-agents`).

## 5. Reputation

The ops project is the domain. Installing it for a team installs that domain. The team is not a second domain and does not keep a second score.

Reputation and the manual `behavior_version` raise: `.claude/skills/common-rules.md`.

A node is small and runs often, so it needs the most runs before it gets a score. A rejected input is the caller's error, not the node's: the event is written and does not count against the node.

The streak is for one behavior version of one node inside one working copy of that ops project. A fresh clone, another member, or a cloud agent starts with no streak, because the ledger is not committed. The same node in another ops project starts with no streak, because delivery does not copy `meta/reputation/`. A drop in one ops project does not lower the streak in another.

The runtime counts the streak; the person applies it per action class. `read` is allowed and is not counted. `write` that git can undo asks until the person sets a streak N. The agent does not mark its own run clean. A change of model or instructions clears the streak once `behavior_version` is raised.

Approval, red zone, and hooks: `.claude/skills/common-rules.md`. Red zone stays ask-first. The yes may be voice, words, or text. Only two actions need a physical click: switching to the premium LLM, and the move from dryrun to live.

## 6. Log

The step log is the reputation event: each step writes one, with the run id, the calling genagent and its behavior version, the supernode when the step runs inside one, the call path, the input's top-level keys and hash (never its values), the outcome `ok`, `failed`, or `dryrun`, on a failure its class and error text, the duration, and the body hash. The ledger keeps the last 100 events raw, folds older ones into counters, and keeps the last failure apart. The streak effect is computed when the events are read. Tool names called inside a body are not logged yet.

Do not store request text, response text, or tool payloads. The log records the route the model took. It does not turn the hint into a required path, and it does not block the build.

## 7. Catalog

Start a new node with `bun src/cli.ts ops_skeleton node <name>`. It copies `skeletons/node/` into `nodes/<name>/` and does not write `domain-catalog.yaml`. Then add one record to `domain-catalog.yaml`. Do not list the folder's files there. The list may be empty until the first record.

The folder always has the same reserved directories: `scripts/`, `config/`, and `meta/`. Version 1 reads only the node script and `meta/reputation/`, which the runtime writes (`.claude/skills/common-rules.md`). The rest of `config/` and `meta/` stays unread so a later version can add settings and metadata without moving the script. An empty reserved directory keeps `.gitkeep`. Version 1 keeps a line of text in that file, because publish refuses an empty file. A script that allows an empty `.gitkeep` is version 2.

An artifact published in `ops-catalog` holds its own tests and its own specs in its folder, and both ship with it. Publication refuses a folder that lacks `specs/` or a test in `scripts/`. Put the test in the folder's `scripts/`; a supernode folder refuses it at its root. Only the test may import the engine from the project's `src/`. Run it on a temporary copy with the modes set by the test, so it also passes at a client who already activated the artifact.

Version 1: `ops-catalog` is one flat catalog. It has no live/non-live split and no alpha or beta mark. A client with an active subscription API key may publish a node, a supernode, or a genagent into `ops-catalog`. After that it is available to every client through the grant by subscription API key. Version 1 has no subscription-level filter, no approve gate, and no client catalog. Writing a record into this project's `domain-catalog.yaml` is not that publish action. A client catalog, a subscription filter, an approve or live gate, a live/non-live split, and token revocation are version 2. The rule is in `specs/catalog.md`. Do not treat `ops_catalog_assemble` as publication to `ops-catalog`. Do not clone `ops-catalog`.

To publish, send `POST /publish` to the same delivery address that came with the subscription key: header `Authorization: Bearer <subscription key>`, body `{"artifacts":[{"kind":"node","name":"<name>"}]}` with `kind` `node`, `supernode`, or `agent`. The answer holds `repo` (`owner/name` on GitHub), `privateKey` (a write deploy key), and `expiresAt`. Within that window, clone `git@github.com:<repo>.git` with that key, copy only the artifact folder and its `domain-catalog.yaml` record into the clone, commit, and push. The record's `content_hash` must match the folder: `ops_build` writes that hash for a node or a supernode, and `ops_genagent_create` writes it for a genagent. Then send `POST /publish/complete` to the same address with the same Bearer key and body `{"repo":"<owner/name>"}`. The Grops side reads the temporary repository through the GitHub API and commits the folder to `ops-catalog` on Origin. Do not put the write key, the subscription key, or any token into git or the chat. A client-created artifact stays local until this publication succeeds.

The folder's `specs/` holds the specs of areas that live inside this artifact, and nothing else. The hash covers them, and delivery ships them with the folder: a node gets its own specs, a supernode its own, a genagent its own. Project specs in the root `specs/` of the source repository do not go into the artifact folder, so delivery does not carry them. The full rule is in `specs/catalog.md`; assembly and delivery refuse a folder that breaks it.

`ops_skeleton` does not create `specs/`. Create it with the first spec, and always with `specs/INDEX.md`. Before you read an artifact's specs, open its `specs/INDEX.md` and open only the spec whose row matches your task.

```markdown
# Specs <name>

| Spec | Covers | Code | Project specs |
|---|---|---|---|
| `card-gaps.md` | Which card gaps the node reports and in what order. Read before changing the gap rules. | `scripts/run.mjs` | `reputation.md` |
```

- One row per spec, one spec per area. Name it by the area in kebab-case, never by a project spec's name.
- "Covers" says what the spec holds and when to read it, like a skill description.
- "Code" names every file or folder of this artifact whose behavior the spec sets. Change that code, then update the spec in the same change.
- "Project specs" names the root specs that own a shared rule, or `—`. Link to that rule; do not restate it. The project spec ships in `ops-base`, and this spec still holds everything needed to use this artifact.

Each spec uses the same sections as a root spec: status and freshness date, behavior, boundaries, invariants, check scenarios, when to update, freshness.

A new artifact kind gets its own root folder of the same shape; do not reshape `nodes/`, `supernodes/`, or `genagents/`.

A record requires `name`, `version`, `use_when`, `not_when`, `description`, `behavior_version`, `content_hash`, `min_core_version`, `price`, and `entry`. A node that runs also needs `output`: a run without an output schema is an error. `price` is `amount`, `currency`, and `tier`. `tier: base` is the shorter version and `tier: pro` the full version of that same node; a record created in this repository uses `tier: free`. In version 1 `tier` is a label only: listing, assembly, and delivery do not refuse it. A pro-subscription gate is version 2. The model reads the record and does not read the body.

When the client pulls a node, a supernode, or a genagent from the catalog, send one `POST /grant` to the delivery address that came with the subscription key: header `Authorization: Bearer <subscription key>`, body `{"artifacts":[{"kind":"node","name":"<name>"}]}` with `kind` `node`, `supernode`, or `agent`. The answer holds `repo` (`owner/name` on GitHub), `privateKey` (a read-only deploy key), and `expiresAt`, five minutes ahead. Within that window, clone `git@github.com:<repo>.git` with that key and run `bun src/cli.ts ops_grant_apply <dir>`. That copies the folders and writes the `domain-catalog.yaml` record in dryrun and the `domain-catalog.lock` row with the publication hash. Do not add those records by hand. Execution starts only after a physical click by the client. A typed or spoken yes is not a click. That click is the acceptance: the client takes ownership of the artifact. The run after the click is what makes the artifact executable, and only while the folder still matches the hash in `domain-catalog.lock`. A client-created artifact does not need that click.

`entry` is the one public entry point and holds exactly `input: json` and `path`, a path inside the artifact folder. For a node it is the script, `scripts/run.mjs` from the skeleton: `entry: { input: json, path: scripts/run.mjs }`. Any other key is an error, and there is no default path. Do not put the mechanism in the contract: not "script", not "LLM", not a library.

`content_hash` is `sha256:` and 64 hex digits, the hash of every file in the folder. A text file hashes the same with either line ending. The catalog reader rejects a record without a valid hash, so a new record starts with a placeholder such as `sha256:` followed by 64 zeros.

One command writes the hash of a node and of a supernode: `bun src/cli.ts ops_build <name>`. It finds the record by name, computes the folder hash, and replaces the placeholder, or the old hash, in `domain-catalog.yaml`. It prints JSON with `name` and `content_hash`. A missing record or folder writes nothing, so the stale hash keeps the artifact out of `domain-catalog.lock`. Run it again after any edit to any file in the folder. Never copy a hash by hand. A supernode has one extra step before the hash: build-supernode section 4. A genagent's hash is written by `ops_genagent_create`.

The catalog is read through the MCP tool `ops_nodes_list`. It reads the Origin repository `ops-catalog` with `OPS_CATALOG_READ_TOKEN` and returns every node. `tier` is not a filter in version 1. The token is not written into the repo: the host saves it once as the personal Runtime Secret `OPS_CATALOG_READ_TOKEN` in Cursor Cloud settings, not as a team secret and not as an HTTP Secret. The MCP process must see the real token, not an HTTP placeholder. The host also keeps the subscription key and the delivery address out of the repository and the chat; this repository does not name those two secrets. An invalid token returns the local list and a message, and does not crash. Version 1 uses one read token for the whole ops project, not one token per client. Revocation is version 2.

Read `domain-catalog.yaml` one page, by section or by letter. Then read one manifest by name. Do not open a node's internals unless that node was selected and the step you are writing needs them.

The client receives a catalog artifact as its whole folder. The client's AI must not modify the files of a catalog artifact. The original in `ops-catalog` stays untouched. If the folder no longer matches the hash in `domain-catalog.lock`, the catalog artifact does not run. A client-created artifact the client may edit. Ownership of a catalog artifact is the client's physical click.

Source: Claude's skill guide loads name and description first, and the body only after the skill is selected (`platform.claude.com` skill authoring).

## 8. Dryrun and live

Optional `mode` on the record is `dryrun` or `live`; the catalog reader accepts it on any record and rejects any other value. A client-created record without `mode` is live. A catalog artifact stays in dryrun until `mode` is `live`. Execution starts only after the client's physical click: `ops_genagent_activate <name> --click Activate`. A typed or spoken yes is not a click. The CLI cannot tell who typed the flag; never type it without the button answer (build-genagent section 3, step 9). Put a node in dryrun while you develop a body that calls a model or touches the outside.

- A dryrun node is not executed. When a live genagent or supernode calls it, the body does not start, the result is null, and the chat gets one would-have line: `I would have run <name> with <input>; output shape: <output keys>`.
- When the calling genagent is itself in dryrun, the node is not opened at all. The chat gets the genagent's own line, `I would have called this agent or used this integration: …`, and the node's mode does not matter.
- A live supernode that reaches a dryrun node stops there and returns null (build-supernode section 5).

A would-have line is a report, not an output: nothing ran, nothing changed, and the next step does not receive it. Run a node from chat, in either mode, with `ops_execute <name> '<json>'`, the one launch path for every artifact (build-genagent section 4.4). To dryrun a node from the menu, use the MCP tool `ops_dryrun` (same section).

## 9. Messages

A node does not send or receive messages between agents. Only a genagent does: a live genagent messages only a genagent already active in the project's own `domain-catalog.yaml`, and the recipient's mode is not checked (build-genagent section 4.8). A node that must reach a person or an outside system declares that in `actions`.

## 10. Profile

A member profile is `.claude/profiles/<plain-name>/profile.json`. Three levels:

```json
{
  "_comment": "Grops core — read-only, owned by Grops",
  "name": "Irina",
  "id": "member-id",
  "outboxBranch": "outbox",
  "shared": {
    "_comment": "shared pool — readable and updatable by all nodes, supernodes, and generative agents",
    "timezone": "UTC"
  },
  "private": {
    "_comment": "private — only this node/supernode/generative agent may read or write",
    "tech-lead": { "resume": "resume.md" }
  }
}
```

Grops alone writes `name`, `id`, and `outboxBranch`. A node reads the core and the whole shared pool. If a shared field is already there, the node updates it. If it is not, the node adds it. The node reads and writes only `private` under its own name. Another node's private block stays hidden.

## 11. Black box and body

A node is a closed black box. The model sees only the contract: `name`, `version`, `use_when`, `not_when`, `actions`, `input`, `output`, and `entry`. It does not see the body: scripts, binaries, PDFs, libraries, internal logic, or integration links. The assembler opens the folder to check the hash and the contracts. Everyone else sees the contract. Internals open only on an explicit request, such as `ops_node_load` for the author.

The runtime runs the body in a separate process and returns only the structured output the contract names. The body never enters the model's context. Every launch goes through `execute(name, input)` in `src/execute.ts`, which returns one JSON string; for a node it calls `runNodeBody` in `src/node-runtime.ts`:

- The runtime runs the file `entry.path` names; it must be a `.mjs`, `.js`, or `.ts` file in the folder. Helper files may sit in `scripts/` or elsewhere in the folder; the entry script may import them, and the runtime does not load them by name.
- The body runs with the node folder as its working directory, gets JSON input on stdin, and prints one JSON object on stdout.
- Required input is checked first: `.claude/skills/common-rules.md`.
- Every path stays inside the folder: read data, prompts, and other files by a path relative to the folder, and import nothing from `../` or from `src/`. Delivery copies only the folder, so a path outside it breaks at the client.
- Version 1 does not create a script for one run and delete it, does not read a manifest inside the folder, and does not manage a script lifecycle. Those stay for version 2.
- Only the fields in the record's `output.properties` come back. A missing `output.required` field, a non-zero exit, or output that is not JSON is an error.
- A catalog artifact starts in dryrun. It becomes executable after the client's physical click, and only while its folder matches the hash in `domain-catalog.lock`. A client-created artifact runs without that click.

`ops_node_load` is for the author: it returns the body text, and a run does not use it.

## 12. Eval

Eval: `.claude/skills/common-rules.md`.

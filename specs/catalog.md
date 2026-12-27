# Catalog

Status: live. Freshness: 2026-12-26.

## Behavior

The catalog is a thin index of contracts. The model reads the catalog record and does not read the body. The body lives in the artifact folder: `nodes/<name>/`, `supernodes/<name>/`, `genagents/<name>/`. The list of files is not written in `domain-catalog.yaml`. `domain-catalog.yaml` and `domain-catalog.lock` belong to one ops project: their content is individual to that domain, at the developers and at the client. The lock holds the working set of nodes, supernodes, and genagents, including client-created ones, and it is published to `ops-catalog`. It does not enter the `ops-base` slice. A new artifact type gets its own root folder of the same kind; the current three folders are not restructured.

Every artifact folder has the same reserved directories: `scripts/`, `config/`, `meta/`. In version 1 the runtime does not read them, except for the node script. In `meta/reputation/` the runtime writes a local reputation log; it does not go into git (`specs/reputation.md`). An empty directory holds `.gitkeep`; otherwise git does not keep it. Version 1 decision: skeleton `.gitkeep` files carry a line of text, because `publish-base` rejects an empty file. A script that allows an empty `.gitkeep` is version 2.

The `specs/` directory in an artifact folder holds specs only for the areas that live inside that artifact. It is part of the body: its files count toward `content_hash` and ship to the client with the folder (`specs/grant.md`). Project specs stay in the root `specs/` and are not copied into the artifact folder, so they do not ship with it. They ship in `ops-base` itself, because the client changes that project and the AI reads the specs. What the client skeleton holds is decided by `_base-manifest.yaml` (`specs/harness.md`).

Version 1 decision of 2026-12-22: every node, supernode, and genagent in `ops-catalog` ships with its own tests and its own specs, both inside its folder. They are part of the body: they count toward `content_hash`, and the grant copies them with the folder. The artifact is tested where it lives. `ops-base` is the opposite: it holds no nodes, supernodes, or genagents, so it holds no artifact tests and no artifact specs. It holds the project specs and the full test set of the base, including the engine tests of supernodes and genagents (`specs/harness.md`). A client-created artifact is not bound by this rule.

`src/catalog-consistency.test.ts` checks this rule for every record of `domain-catalog.yaml`. In `ops-dev` a missing test or missing specs fails. In the client's project the same check is skipped and names what is missing, because the client may keep an artifact without them; a missing entry file, an empty spec, or a lock row that disagrees with its record fails there too. Mismatch with the code on 2026-12-23: assembly, publishing, and the grant still accept an artifact without tests and without `specs/`.

Mismatch on 2026-12-23: no command writes the hash of an existing genagent. `ops_build` refuses a genagent, and `ops_genagent_create` refuses a name that is already in the catalog. After an edit of `genagents/tech-lead/`, its `content_hash` is computed with `readLocalFolder` and set by hand; the repository test catches a wrong one.

An artifact's test sits in the `scripts/` of its folder, for all three kinds: a supernode refuses a test file or a `tests/` folder at its root, and version 1 runs no file in `scripts/` except the node script named by `entry.path`. The test imports the engine from the project's `src/`, which `ops-base` ships; the artifact's own scripts still import nothing outside their folder. It must also pass at the client: it runs on a temporary copy, sets the modes itself, and does not assume that the project holds no other artifacts. A node test that only calls `runNodeBody` needs no copy: that call reads no mode and records no reputation. A test of a genagent needs its parts in the project, as the genagent itself does.

`src/supernode.test.ts`, `src/genagent-v1.test.ts`, and `src/genagent-mode.test.ts` are not tests of one catalog artifact. They check the supernode and genagent engine in `src/`, and they build their own sample folders. Version 1 decision of 2026-12-22: they ship in `ops-base` with the engine, so the client can run them. They do not belong inside `supernodes/card-to-plan/` or `genagents/tech-lead/`: a client who pulls one artifact would then receive tests of the shared engine. Each published artifact still keeps its own test in its own folder. A file named `genagent-node.test.ts` is not in this repository.

For the code, `specs/` is optional: the skeleton does not create it, and an empty `specs/` or a `.gitkeep` in it is an error. It appears with the first spec and then holds `INDEX.md` and at least one spec. A spec is a kebab-case Markdown file directly in `specs/`, with no subfolders, and not named after a root project spec (`catalog.md` for `specs/catalog.md`): otherwise a copy of a project spec would ship disguised as the artifact's own. `INDEX.md` is the only entry point: the agent reads it and opens only the spec it needs. Its table starts with the header `| Spec | Covers | Code | Project specs |`; a row is one spec, exactly once. "Covers" is what the spec holds and when to read it. "Code" is the files or folders of this artifact whose behavior the spec defines, in backticks; at least one, not from `specs/` and not from `meta/`. "Project specs" is the names of root project specs that hold the shared rule, or `—`. The shared rule is not retold in the artifact spec: the artifact spec links to the project spec and writes only its own part. The artifact spec holds everything needed to work with this artifact. The project spec of the same rule ships in `ops-base`, and the artifact spec links to it. A violation of any rule stops assembly and grant. Where the root has no `specs/`, project spec names are not checked.

The command `ops_skeleton <node|supernode|genagent> <name>` copies the skeleton from `skeletons/<kind>/` and does not write `domain-catalog.yaml`. If the folder already exists, the command refuses and does not overwrite it.

A node folder: the script that `entry.path` names (the skeleton puts `scripts/run.mjs`), plus any other files, including helpers next to the script. A generative agent folder: a required `genagent.yaml` (the only workflow file name in version 1) and any other author files. The fields are in `specs/genagent.md`. A supernode folder: one route body `route.ts`, `route.js`, or `route.mjs`, the generated `route.mmd`, the reserved directories, and `specs/`. Any other file in the root of a supernode folder is an error. A supernode record must have `output`, and its `input` must name everything the first step requires. Its `content_hash`, like a node's hash, is set by `ops_build`, and only after the route check. The rule for the route and for running the script is in `specs/node-runtime.md`.

In version 1 there are two kinds of artifacts. A catalog artifact came from `ops-catalog`: in `domain-catalog.lock` it has the `content_hash` of that publication, and the client does not change its files. A client-created artifact was created in the client's repository: the client edits it freely, and it has no hash from `ops-catalog` in the lock. A catalog record has no `provenance` field. Old `provenance` keys (`base`, `pro`, `local`) on local records in `domain-catalog.yaml` and `domain-catalog.lock` are stripped on read: only this pair of kinds remains. `tier` is a price label, not an artifact kind. `tier` is read as any non-empty text; records in this repository write `free`. The list returns them, and assembly and grant do not refuse on them. Checking the subscription level and refusing `tier: pro` without a pro subscription is version 2 (`specs/grant.md`).

For a name that is already in the project catalog, the list takes it from the project and does not add it a second time from `ops-catalog`. So a granted artifact that is already copied into the project does not count as two sources.

Version 1 decision: after the grant, a catalog artifact starts in dryrun. Execution starts only after the client's physical click. The click is acceptance of the artifact. The rule for the click and for starting is in `specs/grant.md`.

The fields `needs` and `schema_version` are not read in version 1. If they are already in a record, the reader skips them and does not reject the record. Their behavior is version 2.

Every record must declare one entry point, `entry`, of exactly two fields: `input: json` and `path`, a path inside the artifact folder. Another field, another `input`, or a record without `entry` is a record error; there is no default path. For a genagent, `path` is `genagent.yaml`; for a supernode, it is its route file. The entry point does not say what the artifact uses inside: a script, a model call, or something else. `ops_genagent_create` writes the genagent `entry` itself.

The model receives the `input` and `output` schemas as structured output, so they hold only `type`, `required`, `properties`, `items`, and `enum`, at any depth. Descriptions, titles, examples, and other keywords are a record error: the meaning of a field is carried by its name and `use_when`.

A model can choose an artifact only by its name, so a new name states the task: two words or more, with no vague word such as `helper`, `util`, `agent`, `node`, `tool`. `ops_skeleton` and `ops_genagent_create` check this; the repository test runs the same rule over all names in `domain-catalog.yaml`.

From outside, only the contract is visible by default, including `entry`. The internals open only on an explicit request: `ops_node_load` for the author, the route check during assembly. The catalog list does not return the body.

The MCP tool `ops_nodes_list` returns the contract, not the body. With no task, it returns the whole list. With a task, it keeps the records whose `use_when`, description, or name contains the whole task phrase or at least one task word of four or more letters or digits.

The same MCP server holds the menu item `ops_dryrun`: one name from the project catalog, a node, a supernode, or a genagent. The dryrun rule is in `specs/genagent.md`. The tool does not return the body and does not write `mode`.

Within one ops project, the catalog has no secrets. A generative agent run sees the whole `domain-catalog.yaml` of this project: nodes, supernodes, and other genagents. The lock limits body loading, not the list. How a run reads the list is in `specs/node-runtime.md`. A new genagent enters the project catalog at once and starts in dryrun; the dryrun rule is in `specs/genagent.md`. The mode is stored in the optional `mode` field of any record, node, supernode, or genagent: `dryrun` or `live`. A record without `mode` counts as `live`. Any other value is a record error.

If `OPS_CATALOG_READ_TOKEN` is missing or the token is bad, the local list is still returned, together with an error message about the remote catalog. The process does not crash because of it. The token is not written to the repository.

Version 1 decision: `OPS_CATALOG_READ_TOKEN` is one read token for the whole ops project, not one per client. An ops project serves one domain; there is no separate per-client secret isolation. Version 1 has no per-client tokens. Token revocation is version 2. In the client's project, the host saves the token once as a Runtime Secret in the Cursor Cloud settings; the cloud assistant sees it as an environment variable of the MCP process.

Version 1 decision: the agent needs no read access of its own to Origin. The agent reads the catalog only through the MCP tool `ops_nodes_list` with `OPS_CATALOG_READ_TOKEN`. `ops-catalog` lives only in Cursor Origin as `grops/ops-catalog`. The reader finds that repository by the name `ops-catalog` among the namespaces the token can see. Access to Origin is configured at deploy time on the infrastructure side, not in a skill. So when Origin tools in the agent chat do not see the catalog namespace, that is not an error.

The hash is computed over the whole folder except `meta/reputation/`: run events change on every run and must not shift the lock. Body loading and reading a folder from `ops-catalog` skip them too. A text file is hashed with line endings normalized to LF: CRLF is read as LF, so a clone on Windows, on Linux, or in the cloud gives one hash. A file with a zero byte counts as binary and is hashed as is. `.gitattributes` keeps text files in LF so that the bytes themselves match too. The repository test rejects a text file with CR. Version 1 decision: this test looks at the working tree, so on Windows it can fail before a commit if a tool wrote CRLF; this nuance is left as is and is fixed when it comes up. The repository test checks the `content_hash` of every `domain-catalog.yaml` record against its folder. A `domain-catalog.lock` line is checked against its folder only if the line has `content_hash`.

Version 1 decision: one command, `ops_build <name>`, writes both the node hash and the supernode hash. It takes the artifact kind from the catalog record. For a supernode, it first checks the route and writes `route.mmd`. Then, for both, it sets `content_hash` from the folder and prints the same JSON: `name` and `content_hash`. If the record or the folder is missing, nothing is written. The command does not take a genagent: its hash is written by `ops_genagent_create`. This command replaces the former command `ops_supernode_build`. The hash is not copied by hand.

A symlink in an artifact folder is forbidden. An empty folder is an error.

Writing the lock and loading the body are in `specs/assemble.md` and `specs/node-runtime.md`.

## Boundaries

In scope: `domain-catalog.yaml`, artifact folders, the skeleton `skeletons/`, the `ops_skeleton` command, reading the local and remote list, the catalog MCP server, the folder hash.

Out of scope: writing `domain-catalog.lock`, loading the body during a run, the grant to the client through a temporary repository.

Version 1 decision of 2026-12-23: the Origin location and the lookup by repository name are in the behavior section above. The MCP server reads `ops-catalog` with `OPS_CATALOG_READ_TOKEN`. The client does not clone `ops-catalog`. Cursor reads MCP from `.cursor/mcp.json`. Claude Code and the Cursor terminal CLI read the same server from the root `.mcp.json`.

## Invariants

- Artifact name: lowercase letters, digits, hyphens.
- A record without the required contract fields is not accepted.
- One name does not repeat in one catalog. A name already in the project catalog is not taken again from `ops-catalog`.
- A node body does not enter the model context through the catalog list.
- Every record has `entry`: `input: json` and a path; the record does not name the inner mechanism.
- The contract schema holds only `type`, `required`, `properties`, `items`, `enum`.
- npm does not publish catalog nodes.
- An artifact in `ops-catalog` holds its own tests and specs; `ops-base` holds no artifacts, no artifact tests, and no artifact specs. It holds the project specs and the tests of the base.
- An artifact folder holds only its own specs, each listed in `specs/INDEX.md` and bound to the folder's code; a project spec does not go there.

## Check scenarios

- A list without a task returns local and remote contracts, without bodies.
- A task filters records by `use_when`, description, and name.
- A bad or empty token: the local list is there, an error text is there, no crash.
- A folder with a symlink or an empty folder does not count as a valid body.
- The same text with CRLF and with LF gives one hash; a binary file with a zero byte does not.
- The hash of every catalog record matches its folder. The hash of a lock line, if present, also matches its folder.
- Repository test: every artifact folder passes the `specs/` rule.
- An empty `specs/`, a `specs/` without `INDEX.md`, a spec outside the index or listed twice in it, a row without folder code or with a nonexistent project spec: refusal.
- A record without `entry`, with `ref`, or with `description` inside the schema: refusal.
- A one-word name or a name with `helper`: `ops_skeleton` refuses.

## Update when

- A change to the record fields, the name rules, or the contract schema keywords.
- A change to the rule "two kinds of artifacts: a catalog artifact with a hash in the lock, and a client-created artifact".
- A change to the stripping of old `provenance` keys from local records.
- A change to the rule "dryrun after the grant, execution after the click".
- A change to the `entry` entry point or to the catalog list returning the contract without the body.
- A change to what MCP gives the model, to the task filter rule, or to the dryrun menu item.
- A change in whether a generative agent run sees the whole project catalog.
- A change to a new genagent entering the catalog at once and starting in dryrun.
- A change to the remote catalog source, to the behavior without a token, to whether there is one read token per project, or to the token revocation rule.
- The arrival of the agent's own access to Origin instead of reading through `ops_nodes_list`.
- A new filter by `tier` or by subscription.
- A change to the folder hash rule, to the command that writes the record hash, or to the strictness of the line-ending test.
- A change to the artifact folder skeleton, the reserved directories, the `ops_skeleton` command, or the non-empty `.gitkeep` rule.
- A change to the rule for specs inside an artifact or to the boundary between them and project specs.
- A change to the rule that catalog artifacts ship with tests and specs, a decision on where the tests sit in the folder, or code that starts enforcing it.
- A change in where Cursor or Claude Code start the catalog MCP from.

## Freshness

The spec was checked against the code on 2026-12-21. The check that every catalog record has a test and specs was checked against `src/catalog-consistency.test.ts` on 2026-12-23. The required `entry`, the contract schema, and the name rule were checked against `src/nodes-list.ts` and `src/skeleton.ts` on 2026-12-21. The fields `needs` and `schema_version` as a version 2 plan: 2026-12-21. `tier` and `pro` as labels with no refusal on grant in version 1: 2026-12-21. The folder skeleton, the reserved directories `scripts/`, `config/`, `meta/`, and the `ops_skeleton` command: 2026-12-20. Excluding `meta/reputation/` from the hash was checked against `src/catalog-folder.ts` on 2026-12-20. The `specs/` rule inside an artifact was checked against `src/skeleton.ts` and `src/catalog-folder.test.ts` on 2026-12-20; the check of project spec names without `_`: 2026-12-21. The version 1 decision "shipped project specs have no leading `_`" was recorded on 2026-12-22 and checked against `src/skeleton.ts`. The version 1 decision "the domain lock is published to `ops-catalog` and absent from `ops-base`" was recorded on 2026-12-22 and checked against `src/assemble.ts`, `src/node-runtime.ts`, and `_base-manifest.yaml`. The names `domain-catalog.yaml` and `domain-catalog.lock`, individual to one ops project, were recorded on 2026-12-23 and checked against those files and `src/nodes-list.ts`. The single `ops_build` command for the node and supernode hash was checked against `src/catalog-folder.ts`, `src/supernode.ts`, and `src/cli.ts` on 2026-12-21. The version 1 decision "two kinds of artifacts, without `base` / `pro` / `local`" was checked against `src/nodes-list.ts` on 2026-12-21. Stripping old `provenance` keys from local `domain-catalog.yaml` and `domain-catalog.lock` was checked against `src/nodes-list.ts` and `src/nodes-list.test.ts` on the same day. The version 1 decision "the agent needs no access of its own to Origin: the catalog is read through `ops_nodes_list` with `OPS_CATALOG_READ_TOKEN`, and Origin access is configured at deploy time" was recorded on 2026-12-21 and checked against `src/nodes-list.ts`. The Origin path `grops/ops-catalog` and the lookup by repository name were recorded on 2026-12-26 and checked against `src/nodes-list.ts`. The version 1 decision "`ops-catalog` lives only in Cursor Origin and is read through MCP with `OPS_CATALOG_READ_TOKEN`" was recorded on 2026-12-23 and checked against `src/nodes-list.ts`. The version 1 decision "catalog artifacts ship with their tests and specs; `ops-base` holds no artifacts, and it does hold the project specs and the tests of the base" was recorded on 2026-12-22; the missing enforcement of the artifact rule was checked against `src/skeleton.ts`, `src/_grant.ts`, and the example artifact folders on the same day; the tests and specs of all five example artifacts were added on 2026-12-23. The place of an artifact's test, `scripts/`, was recorded on 2026-12-22 and checked against `genagents/tech-lead/scripts/tech-lead.test.ts`. The version 1 decision "the engine tests `src/supernode.test.ts`, `src/genagent-v1.test.ts`, and `src/genagent-mode.test.ts` ship in `ops-base`" was recorded on 2026-12-22 and checked against `_base-manifest.yaml`. Checking the hash of a lock line only when the hash is present was checked against `src/catalog-folder.test.ts` on the same day. The version 1 decision "`OPS_CATALOG_READ_TOKEN` is one read token for the whole ops project, not one per client; revocation is version 2" was recorded on 2026-12-21; the code reads one process token and does no revocation. The version 1 decision "skeleton `.gitkeep` files are non-empty; an empty `.gitkeep` is version 2" was recorded on 2026-12-21 and checked against the skeletons and `src/_client-slice.test.ts`. The version 1 decision "the line-ending test looks at the working tree; the Windows nuance with CRLF before a commit is left as is and is fixed when it comes up" was recorded on 2026-12-21; the test in `src/catalog-folder.test.ts` did not change. The setup role that saves `OPS_CATALOG_READ_TOKEN` is named host, checked on 2026-12-22. The project name is ops: commands, the catalog repository, and the read token use that name, checked on 2026-12-22. If the catalog contract, the rule for catalog visibility during a run, the folder skeleton, or the dryrun rule changed and the date did not, the spec is stale.

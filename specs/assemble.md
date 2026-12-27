# Assembly

Status: live. Freshness: 2026-12-23.

## Behavior

Assembly picks names from the catalog and writes `domain-catalog.lock`. The model picks only names. The code checks the contract and writes the lock. Creating a new genagent appends to the lock the agent's line and lines for its new client-created parts; the rule is in `specs/genagent.md`. Applying a grant appends lock lines with the publication hash; the rule is in `specs/grant.md`.

The command `ops_catalog_assemble <name> [<name>...]` calls assembly from the CLI: a person or a model runs it explicitly when the current working set needs to be frozen. There is no append mode: the lock is rewritten whole, so the list must contain every name the lock must keep. The core version for the check is `0.1.0`. The command prints JSON with the lock path and the list of names.

Before writing, each selected record is checked: the name is in the catalog, the client's core version is not older than `min_core_version`, and the body hash matches the record. For a name that is already in the project catalog, the list takes it from the project (`specs/catalog.md`). If the name is in `ops-catalog`, assembly checks the body against the publication hash and writes that hash into the lock. If a supernode folder is already in this repository, the route and `route.mmd` are also checked, with the same check as during a run (`specs/node-runtime.md`); the same applies when a genagent is created. The rule for specs inside the artifact folder is checked too (`specs/catalog.md`). An error in the catalog list also stops assembly. Any refusal leaves the lock unwritten.

`domain-catalog.lock` stores the exact version and path. For a catalog artifact, the lock also stores the publication `content_hash`: this is how the artifact is identified. A client-created artifact has no hash from `ops-catalog` in the lock. How a run reads the lock is in `specs/node-runtime.md`. A later publication in the catalog does not move a lock that is already written. Old `provenance` keys are stripped from lock lines on read (`specs/catalog.md`).

There is no lock until the first catalog node exists. An empty lock is not created in advance.

A person merges the result of assembly. The agent does not enable itself. A model verdict does not block assembly: a failed catalog, core, or hash check blocks it.

The agent's order of work is set by the skills `build-genagent`, `build-node`, and `build-supernode`: the contract before the files, an existing node or supernode first, a name without the words helper and assistant. The shared rules of these skills are in `.claude/skills/common-rules.md` (`specs/harness.md`). If the work requires personal data, assembly stops. `ops_skeleton` creates a new artifact folder; the skeleton rule is in `specs/catalog.md`.

The generative agent folder is `genagents/<id>/` with a required `genagent.yaml`; other files are allowed, and the hash covers all of them. The fields and the rule "this is a hint, not a program" are in `specs/genagent.md`. Assembly does not write this file and does not read its fields.

## Boundaries

In scope: picking names, checking the core and the hash, writing `domain-catalog.lock`, the skills for building an agent and a node.

Out of scope: the catalog list as MCP, loading the body during a run, the grant to the client.

Permissions live in `actions`.

## Invariants

- One name does not repeat in one assembly request.
- A hash mismatch does not write the lock.
- A run does not choose the version itself.
- The client's AI does not change the files of catalog artifacts. The original in `ops-catalog` is not touched. If the folder no longer matches the hash in the lock, the catalog artifact does not run. The client edits a client-created artifact freely. Acceptance of a catalog artifact is the client's physical click (`specs/grant.md`).

## Check scenarios

- All selected names are valid: `domain-catalog.lock` appears with exact versions; a catalog artifact also gets the publication hash.
- The core is older than `min_core_version`: assembly stops, and the lock is not written.
- The body hash does not match: assembly stops.
- For a supernode whose folder is already in the repository, `route.mmd` diverges from the body although the hash matches: assembly stops, and the lock does not change.
- A node folder has a spec named like a project spec, although the hash matches: assembly stops, and the lock is not written.

## Update when

- A change to what is written into the lock or to when the lock appears.
- A change to applying a grant appending a lock line with the publication hash.
- A change to the `ops_catalog_assemble` command or to the core version with which the CLI calls assembly.
- A change to the check of the core, the hash, a duplicate name, the supernode route, or the artifact specs before the lock.
- A change to the order of the assembly skills, to their shared rules, or to the rule "a person merges".
- A change in whether assembly creates `genagent.yaml`.
- A change to the ban on the client changing catalog artifacts.
- A change to the rule "acceptance of a catalog artifact is a click; identification is the hash in the lock".

## Freshness

The spec was checked against the code on 2026-12-21; the artifact spec check before the lock was checked against `src/assemble.ts`. The `ops_catalog_assemble` command was checked against `src/cli.ts` and `src/assemble.test.ts` on 2026-12-21. The shared rules of the assembly skills were checked against `.claude/skills/common-rules.md` on 2026-12-21. The version 1 decision "the lock of a catalog artifact stores the publication hash; the lock of a client-created artifact does not" was checked against `src/assemble.ts` on 2026-12-21. Applying a grant writes the same hash into the lock: checked against `src/apply-grant.ts` on 2026-12-21. The "name in two sources" check was removed: the list already takes each name once. The assemble command is named `ops_catalog_assemble`, checked on 2026-12-22. The lock file is `domain-catalog.lock`, checked against `src/assemble.ts` on 2026-12-23. If the assembly rule changed and the date did not, the spec is stale.

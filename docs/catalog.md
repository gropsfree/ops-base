# ops-catalog structure

Recommendation of 2026-12-18, checked against the code on 2026-12-21. The code reads the folders `nodes/<name>/`, `supernodes/<name>/`, and `genagents/<name>/`. The grant copies all files of the artifact folder and puts `domain-catalog.yaml` and `domain-catalog.lock` of the granted names into the temporary repository. The client applies them with the command `ops_grant_apply`.

One permanent repository on Cursor Origin: `grops/ops-catalog`. The location and lookup rule are in `specs/catalog.md`. The client does not clone it. The MCP server reads it with `OPS_CATALOG_READ_TOKEN`. The host saves that token as a personal Runtime Secret in Cursor Cloud. The token is not written to the repository or the chat. No `manifest.json` is made inside the artifact folder. The list of files is not written in `domain-catalog.yaml`. The catalog and the lock of one ops project are individual to that domain.

Version 1: `ops-catalog` is one flat catalog. It has no live/non-live split and no alpha or beta mark. A client with an active subscription API key may publish a node, a supernode, or a genagent: the client agent pushes the artifact folder into a temporary GitHub repository, and the Grops side reads those files through the GitHub API and commits them to `ops-catalog` on Origin. A Grops developer may publish the same way. After that the artifact is available to every client through the grant by subscription API key. Version 1 has no subscription-level filter, no approve gate, and no client catalog. The client does not clone `ops-catalog`. The version 2 plan is in `specs/catalog.md`.

## Folders

```text
ops-catalog/
  domain-catalog.yaml
  domain-catalog.lock
  nodes/
    work-plan/
      scripts/
        run.mjs
      config/
      meta/
  supernodes/
  genagents/
    tech-lead/
      genagent.yaml
      scripts/
        tech-lead.test.ts
```

- `nodes/<name>/` — node. No graph inside.
- `supernodes/<name>/` — supernode. A graph is already inside.
- `genagents/<name>/` — generative agent. The folder must have `genagent.yaml`; other files are allowed. The fields are in `specs/genagent.md`.
- The folder name matches the record's `name`: lowercase letters, digits, hyphens.
- Every artifact folder has the reserved directories `scripts/`, `config/`, and `meta/`. Version 1 reads only the node script that `entry.path` names. `ops_skeleton` puts the skeleton.
- Every artifact in `ops-catalog` holds its own tests and its own specs, and they ship to the client with the folder. The Grops team checks this with a test before publishing; the grant itself does not check it. The test sits in `scripts/` inside that folder, as in `genagents/tech-lead/scripts/tech-lead.test.ts`. `src/supernode.test.ts`, `src/genagent-v1.test.ts`, and `src/genagent-mode.test.ts` check the engine, not one artifact. They stay in `src/` and ship in `ops-base` with the engine.
- `specs/` in an artifact folder holds only specs of its inner areas and the map `specs/INDEX.md`. Project-level specs do not live in `ops-catalog`. They ship in `ops-base`. The rule is in `specs/catalog.md`.
- `content_hash` is computed over the whole folder except `meta/reputation/`: relative paths in a stable order, the SHA-256 of each file's bytes, then the SHA-256 of this list.

Alignment with Agent Skills: a folder per artifact, a name and a description for selection, and the other files are not loaded into the model until a step needs them. A required `SKILL.md` for a node is not introduced: a node already has a record in `domain-catalog.yaml`.

## domain-catalog.yaml

A thin index. The model reads the record and does not read the body.

```yaml
nodes:
  - kind: node
    name: work-plan
    version: "1.0.0"
    use_when: Tech lead has a goal or a ticket and must break it into steps.
    not_when: The task already has a plan of steps, dependencies, an estimate, and risks.
    description: Turn a goal or a ticket into a work plan.
    behavior_version: "1.0.0"
    path: nodes/work-plan
    content_hash: sha256:...
    min_core_version: "0.1.0"
    price: { amount: 0, currency: USD, tier: base }
    entry: { input: json, path: scripts/run.mjs }
```

`kind` is `node`, `supernode`, or `agent`. `path` points to the folder. `version` is the published package version. `content_hash` is the hash of the whole folder. `behavior_version` is part of the catalog record.

Not put into `domain-catalog.yaml`: the list of files, reputation, logs.

Every node, supernode, and generative agent has its own `behavior_version`; it is raised by hand. The npm core (`ops-core`, `ops-mcp`, `ops-schema`) lives in `pnpm-lock.yaml`. Catalog nodes are not in the pnpm lock.

## Reputation

One model for node, supernode, and generative agent: `specs/reputation.md`.

## Logs

The step log is the reputation events in `meta/reputation/` of the artifact folder in the working copy where the run happened; it does not go into git. They are not published to `ops-catalog`, the grant does not copy them, and this is not the delivery branch `journal`.

## Workflow generation

This is generative agent behavior, not catalog files. A saved junction changes the workflow. A run does not publish a new supernode to `ops-catalog`. `ops_build` writes the supernode `route.mmd` and the record hash of a node or supernode; no Mermaid is drawn for a genagent.

## Why this way

The model sees a short index: the name, when to take it, when not to take it. The body, PDFs, and binaries stay in the folder and do not enter the context. One folder hash checks the grant without a list of files. Reputation stays in the ops project where the agent worked and does not spoil the shared catalog.

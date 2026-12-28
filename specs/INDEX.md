# Spec map

A live spec describes the current behavior of an area. A frozen spec keeps the history of a change and is not the current truth.

Before you change an area, open its spec. A spec holds the rule, the boundary, and the fixed limit. Implementation details stay in the code. A spec holds only what an AI cannot learn from the code: function names, types, and structure from the code are not duplicated here. This rule applies to every spec below; the specs themselves do not repeat it.

"Short" does not mean minimal length for its own sake: a spec holds all the necessary information, but only what is most necessary, and only what the LLM needs. Nothing extra that the model can infer from the code or from other specs.

One fact lives in one spec. A neighboring spec links to it and does not retell it.

If a spec and the code disagree, do not silently pick a side. Name the mismatch and, in the same change, fix the side that is wrong.

After a behavior change, update the area's spec and its freshness date. If an area, a path, or a status changed, update this map too.

Nested `AGENTS.md` files per folder are not kept here: an area crosses several roots, and a nested file is read only when the agent has already opened a file in that folder.

| Area | Spec | Status | Root folders and files |
|---|---|---|---|
| Outbox and delivery | `specs/outbox.md` | live | `src/`, `.claude/scripts/`, `.claude/automations/`, `.claude/profiles/`, `.claude/skills/` |
| Journal and pruning | `specs/journal.md` | live | `src/`, `.claude/scripts/`, `.claude/automations/` |
| Catalog | `specs/catalog.md` | live | `src/`, `nodes/`, `supernodes/`, `genagents/`, `skeletons/`, `docs/`, `.cursor/`, `.claude/automations/`, `domain-catalog.yaml` |
| Assembly | `specs/assemble.md` | live | `src/`, `.claude/skills/`, `nodes/`, `supernodes/`, `genagents/`, `domain-catalog.lock` |
| Generative agent folder | `specs/genagent.md` | live | `genagents/`, `.claude/skills/` |
| Node runtime | `specs/node-runtime.md` | live | `src/`, `nodes/`, `supernodes/`, `genagents/`, `skeletons/` |
| Reputation | `specs/reputation.md` | live | `src/`, `nodes/`, `supernodes/`, `genagents/`, `.claude/skills/`, `.gitignore` |
| Grants | `specs/grant.md` | live | `src/` |
| Onboarding | `specs/onboarding.md` | live | `.claude/skills/`, `.claude/scripts/`, `.cursor/` |
| Skill evaluation and shared harness | `specs/harness.md` | live | `src/`, `eval/`, `scripts/`, `.claude/skills/`, `.cursor/`, `_base-manifest.yaml` |

Specs in this map are project-level: Grops needs them as a whole. A `_` at the start of a file or folder name means the file never ships to the client. A name without `_` may ship to `ops-base` or `ops-catalog`. `domain-catalog.yaml` and `domain-catalog.lock` hold the catalog and the lock of this ops project; their content is individual to the domain. `domain-catalog.lock` is published to `ops-catalog` and does not enter `ops-base`. These project specs have no `_`, and they ship in `ops-base`. The rule for the whole repository is in `specs/harness.md`. Specs for areas inside a single node, supernode, or genagent live in the `specs/` of the artifact folder, are not part of this map, and ship to the client with the artifact. Their map is `specs/INDEX.md` in the same folder, with the same role as this one. The rule is in `specs/catalog.md`.

Member messages live on branch `outbox` in `outbox/<name>/`. The journal lives on branch `journal` in `.claude/journal/`. These folders are not in an ordinary checkout of the default branch, so they are not in the table above.

The generative agent workflow file is `genagents/<id>/genagent.yaml`. Its fields and name rule are in `specs/genagent.md`.

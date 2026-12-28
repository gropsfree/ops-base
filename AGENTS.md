# Grops

Grops is the composer. It assembles nodes and supernodes into a generative agent for a client's request.

A node is the small package: it has no graph inside. A supernode is the large package: it already contains a graph of nodes. The workflow is the root package. The assembled result is a generative agent, named by analogy with Generative UI (GenUI).

Grops is part of SaaS Constitution and lives inside it. SaaS Constitution is itself a generative agent: an AI developer that creates SaaS solutions. https://github.com/saasc-core/saas-constitution

`CLAUDE.md` imports this file. Do not edit `CLAUDE.md` by hand.

## Where to read

Behavior of each area lives in `specs/INDEX.md`. Open the spec for the area you are changing. Do not copy a spec into this file.

A `_` at the start of a file or folder name marks a file of the source repository that is not delivered here. `domain-catalog.yaml` is the catalog of this project, and `domain-catalog.lock` is its lock: the lock is absent until assembly, genagent creation, or `ops_grant_apply` writes it. Keep the lock in git and do not edit it by hand.

`domain-catalog.yaml` and `domain-catalog.lock` have the same names in every ops repository, but each repository has its own content. The two files in the root of the repository you work in are the only catalog and lock of this project. Do not treat them as shared, do not copy them from another repository, and do not cite another repository's catalog as this one. What `ops_nodes_list` adds from `ops-catalog` is on offer, not installed here.

The catalog lists the artifacts of this project with their contracts and versions; the lock pins the versions a run may load. They change when the host or a developer adds or updates an artifact: the record of a new node or supernode is written in the catalog, and the `ops_` commands below write the hashes and the lock. Do not edit the lock by hand. `src/catalog-consistency.test.ts` and `src/example-runs.test.ts` read only these local files, so their result is about this repository alone; an empty catalog gives no tests.

A node, supernode, or genagent in `ops-catalog` ships with its own tests and specs inside its folder. `ops-base` holds no artifacts, so it holds no artifact tests or specs. It holds the project specs, the tests of the base itself, and the engine tests of supernodes and genagents. The client may change this repository locally, and `bun test` checks those changes.

Version 1 decision: `ops-catalog` is one flat catalog, with no live/non-live split and no alpha or beta mark. A client with an active subscription API key may publish a node, a supernode, or a genagent: the client agent pushes the artifact into a temporary GitHub repository, and the Grops side reads those files through the GitHub API and commits them to `ops-catalog` on Origin. After that, every client with an active subscription API key can receive it through the grant. Version 1 has no subscription-level filter, no approve gate, and no client catalog. Those, the version 2 live/non-live split, and token revocation are version 2. The rule is in `specs/catalog.md`.

Before you propose, create, or change a generative agent, read `.claude/skills/build-genagent/SKILL.md` and follow it. Before you name or build a node, read `.claude/skills/build-node/SKILL.md` and follow it. For a supernode, read `.claude/skills/build-supernode/SKILL.md`. Do not assemble from memory. The genagent workflow file is `genagents/<id>/genagent.yaml`.

When the client asks for onboarding, follow `.claude/skills/domain-onboarding/SKILL.md`. When the host wants to add a member, says they added one, writes `NEW_MEMBER_ADDED`, or sends a message for a member, follow that same skill.

The Cursor agent window reads MCP from `.cursor/mcp.json`. A cloud agent reads install from `.cursor/environment.json`. The Cursor terminal CLI and Claude Code read the same catalog server from the root `.mcp.json`. `ops-catalog` lives only in Cursor Origin as `grops/ops-catalog`. Read the catalog only through the MCP tool `ops_nodes_list`, which uses `OPS_CATALOG_READ_TOKEN`. The agent needs no read access of its own to Origin: that access is configured at deploy time on the infrastructure side, not in a skill. Scripts, automations, prompts, the member profile stub, and skills live under `.claude`. Do not copy those files back into `.cursor`.

## Commands

- Tests: `bun test`
- Eval: `bun src/cli.ts`
- Write an artifact skeleton: `bun src/cli.ts ops_skeleton <node|supernode|genagent> <name>`
- Load a locked node body: `bun src/cli.ts ops_node_load <name>`
- Write the `content_hash` of a node or supernode, and for a supernode check its route and generate `route.mmd`: `bun src/cli.ts ops_build <name>`
- Genagent in dryrun: `bun src/cli.ts ops_genagent_create <id> [--approved]`, `ops_genagent_action <id> <action> <detail>`, `ops_genagent_activate <id> --click Activate`
- Run a node, supernode, or genagent from chat through the one adapter: `bun src/cli.ts ops_execute <name> '<json-input>' [--choose <step,step,...>]`
- Reputation summary of one catalog name: `bun src/cli.ts ops_reputation <name> [behavior_version]`
- Freeze the current working set into `domain-catalog.lock`: `bun src/cli.ts ops_catalog_assemble <name> [<name>...]`
- Apply a cloned delivery repository into this project: `bun src/cli.ts ops_grant_apply <dir>`
- Catalog MCP: `bun src/mcp-catalog.ts` (`ops_nodes_list`, menu dryrun `ops_dryrun`)
- Init delivery: `bun .claude/scripts/init-outbox.ts`
- Deliver outbox: `bun .claude/scripts/deliver-outbox.ts`
- Prune journal: `bun .claude/scripts/prune-journal.ts`
- Add new team members to the project; the outbox trigger runs this on `NEW_MEMBER_ADDED`: `bun .claude/scripts/watch-members.ts [--name <cursor-user-id> "<name>"]`

A fresh clone does not contain branch `journal`. The delivery script fetches that branch itself. A failed fetch is not an empty journal.

## Always

- The Cloud Agents key lives in a Cursor Cloud secret, never in the repository. The host saves `GROK_API_KEY` as a personal HTTP Secret for `api.cursor.com` with Bearer when that type is open, otherwise as a personal Runtime Secret. `GROK_TEAM_API_KEY` and `OPS_CATALOG_READ_TOKEN` are personal Runtime Secrets of the host.
- Do not send a link.
- Do not put `ANTHROPIC_API_KEY` in the repo or in a prompt.
- Do not watch branch `journal` with the outbox trigger.
- On any code change, treat the specs as equal to the code. If the change touches a covered area, read that area's spec first. After the change, check whether the spec is stale; after a behavior change, update the spec and its freshness date in the same change. Do not change one without checking the other.
- Write in a spec only what an AI cannot learn from the code. Do not duplicate names, types, or structure that the code already shows.
- "Short" means complete and necessary, not short for its own sake: every fact the LLM needs, and nothing it can infer from the code or from another spec.
- If a spec and the code disagree, name the mismatch. Do not silently pick a side.
- Write the whole project in English: documentation, specs, skills, README, and commit messages. Exceptions are allowed for technical identifiers, code, quotations, and any other case where English is inappropriate or impossible; the list is not exhaustive. The same rule applies in a client project.
- Write the brand as Grops everywhere: in prose, titles, and brand usage. Grops is one whole word. Do not split, space, bold, color, or camelCase any part of it, and do not write GrOps or GROPS. Write grops only for the package name in `package.json` and `bun.lock`, and for other lowercase path or identifier segments.

## Premium LLM

Decision for version 1, recorded in `specs/onboarding.md`: the system works on Grok by default, and Grok is included in the Cursor subscription. The Anthropic key is optional. Without it, all work stays on Grok. With the key, the member sees a question in Cursor format in their Cursor chat asking whether to use the premium LLM. Premium starts only after the member physically clicks yes; a typed or spoken answer is not a click. The switch itself is the existing `scripts/claude-oneshot.ts`, which pins Opus. The loop below is that path.

Ask only when this request visibly benefits from a premium model. Ask once, as a question in Cursor format: "Run this same request on the premium model?" Keep writing the answer on the current model. Silence is not consent: that answer stands, and the user may reply later or skip. Only after the user physically clicks yes, replay that same prompt once through `bun scripts/claude-oneshot.ts` and discard the draft from the current model. A typed or spoken yes is not a click.

You are the dispatcher. When a person says to run Premium LLM on a task, Premium LLM means Claude Code. Invoke it once:

`bun scripts/claude-oneshot.ts --prompt "<task>"`

Pass the task text as that single argument. Do not add a model flag. The script pins Opus 5.5 and high effort. Return its stdout as the result. Leave diagnostics on stderr. A non-zero exit is a failed run. Do not start a session or a background process, and do not answer the task in this chat instead of the script.

The dispatcher is Cursor Web or chat, always a process outside any Claude Code session. Do not invoke Premium LLM or `scripts/claude-oneshot.ts` from inside a Claude Code session. Claude Code blocks a nested launch through the `CLAUDECODE` guard (introduced in 2.1.40). Unsetting that variable still left `claude --print` with empty stdout (observed on 2.1.63).

`.claude/scripts/install-claude-code.sh` installs Claude Code at every cloud agent start. `.claude/scripts/put-anthropic-secret.ts` stores the caller's own `ANTHROPIC_API_KEY` as that person's Cursor Runtime Secret. They are not part of this loop.

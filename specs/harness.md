# Skill evaluation and shared harness

Status: live. Freshness: 2026-12-27.

## Behavior

Skill evaluation looks for `SKILL.md` across the repository tree and skips `.git` and `node_modules`. For a skill, the case `eval/cases/<skill name>.json` is read. With no case, the skill is not part of the run.

For now the evaluation is structural: the case id must match the skill name, and `pii` must be strictly `false`. The schema is derived from the skill name and does not sit in a separate file. The model is not called in this run. The number of trials and the model name are set by the runner, not by the case file. Every trial must pass.

The run log holds only safe fields: skill, case id, time, passed, error, outcome, tokens, latency. The request text and personal data are not written there.

An empty set of records is not a success.

The skill evaluation log is not reputation. The reputation of nodes, supernodes, and genagents is the events of their runs inside the artifact folders; where it is stored and what survives a restart is in `specs/reputation.md`.

The shared harness: the root `AGENTS.md` and `CLAUDE.md`, the `package.json` commands, Premium LLM through `scripts/claude-oneshot.ts`. `CLAUDE.md` only imports `AGENTS.md`. The path map for Cursor and Claude Code is in `AGENTS.md`. Files from `.claude` are not copied back into `.cursor`.

Leftover temporary GitHub publication repositories are cleaned on the Grops workshop side. That cleanup is not part of this client skeleton.

Leftover temporary GitHub grant repositories are cleaned on the Grops workshop side. That cleanup is not part of this client skeleton.

The six shared rules of the build skills live in one file, `.claude/skills/common-rules.md`: personal data, required input, raising `behavior_version` by hand, reputation, approval and hooks, the eval format. `build-node`, `build-supernode`, and `build-genagent` link to this file directly. Each skill keeps a one-line reminder about personal data. These rules are not put in `AGENTS.md`. The file is not a skill: it has no `SKILL.md` and no eval case. It enters the client slice once, next to the skills; copies are not put inside the skill folders.

Version 1 decision on approval: voice, words, or text. Any answer that is not only a comment counts as approval, including for batch approval of new parts. A written instruction from the person can replace a formal answer. A physical click by the person is required in only two cases: switching to the premium LLM and moving a node, supernode, or genagent from dryrun or test mode to live. Everything else is approved by voice, in words, or in text. The text of the rule is in `.claude/skills/common-rules.md`. Exit from dryrun by a click is in `specs/genagent.md`.

Version 1 decision on Cursor gates: the formal gate remains a person's merge into the default branch. Activation and a live run can happen in a working branch before this merge. In version 1, the runtime does not block live execution on an unmerged branch. This is an accepted limitation of version 1; a branch check is deferred until it is needed. The text "the merge is the gate" is in `.claude/skills/common-rules.md`.

Version 1 decision: by default, work runs on Grok, the Anthropic key is optional, and premium turns on only after the member physically presses. The full procedure is in `specs/onboarding.md`. The premium question is asked in Cursor format, and the switch happens only after a physical press of "yes". The switch is the existing `scripts/claude-oneshot.ts`, described below.

Premium LLM is launched by the dispatcher outside a Claude Code session. A nested launch from Claude Code is forbidden: oneshot stops by itself if it sees a Claude Code session. The call runs in print mode `--bare`, so that the CLI closes after the answer and does not wait for background work. The Anthropic key is not put in the repository or in the prompt.

The cloud agent, by `.cursor/environment.json`, installs Claude Code and bun, then the dependencies strictly by `bun.lock` (`bun install --frozen-lockfile`). Without this step, the catalog MCP server and the tests do not start in the cloud. The file names `platform: ubuntu`, because the install script needs `apt-get` and HTTP secrets work only on Linux. The catalog MCP process needs the real `OPS_CATALOG_READ_TOKEN` in that Ubuntu environment; the storage rule is in `specs/catalog.md`.

Version 1 decision: `install-claude-code.sh` runs `apt-get update` at every cloud agent start; this is accepted as is. A cache in the image is a future version, for when start time becomes a problem. The script did not change.

`_base-manifest.yaml` lists what the client receives in `ops-base`. A `_` at the start of a file or folder name means the file stays in `ops-dev` and never ships to the client. A name without `_` may ship to `ops-base` or `ops-catalog`. `domain-catalog.yaml` and `domain-catalog.lock` hold the catalog and the lock of this ops project; their content is individual to the domain. `domain-catalog.lock` is published to `ops-catalog` and does not enter the ops-base slice. The slice build refuses a listed path whose file or folder name starts with `_`. Marked as internal for the team in `ops-dev`: the grant code `src/_grant*.ts`, the catalog publication code `src/_catalog-publish.ts`, `src/_github-folder.ts`, `src/_catalog-ingest.ts`, `src/_catalog-ingest-webhook.ts`, `src/_catalog-ingest-cron.ts`, and `src/_catalog-publish-check.ts`, the shared temporary-repository and delivery HTTP helpers `src/_temp-repo.ts` and `src/_delivery-http.ts`, the catalog publication cleanup automation `.claude/automations/_catalog-ingest-cleanup.md` and `.claude/automations/_catalog-ingest-cleanup.json`, the grant leftover cleanup automation `.claude/automations/_grant-cleanup.md` and `.claude/automations/_grant-cleanup.json`, the slice build `src/_client-slice.ts`, `_base-manifest.yaml`, and `_REPOSITORIES.md`. The project specs in `specs/` and `docs/catalog.md` have no leading `_`, and they ship in `ops-base` because the manifest lists them. A new internal file gets `_` in its name. A skill folder is normally kebab-case and equal to `name` in `SKILL.md`, because the skill loader drops any other name. The internal publish memo is the exception the team chose: `.claude/skills/_ops-infrastructure/`. The loader does not list it, and the team opens the file by the path in `AGENTS.md`. It stays out of the client slice because its folder name starts with `_`.

Publishing the client skeleton reads `_base-manifest.yaml`. This list is not an area spec but the contents of the client slice: what is needed for execution in the client's project. A test checks that the built client slice holds exactly the listed paths. Another test keeps the marker honest: files of the root `specs/` have no leading `_`, the grant code carries `_`, and the grant code files themselves stay out of the client slice. The shipped grant spec may name those files. Artifact specs go to the client inside the artifact folder through the grant (`specs/grant.md`), not through the client slice; skeletons do not carry `specs/`: it appears with the first spec. Every local import of a script from the client slice is also part of the client slice: otherwise the MCP server and the CLI in `ops-base` crash at start. Every path of the client slice is a non-empty file: skeleton publish refuses an empty one, so skeleton `.gitkeep` files carry a line of text. A test checks this.

Version 1 decision: skeleton publish checks only that the client slice files exist and are not empty. `bun test` is not part of publishing: it runs in `ops-dev` during the build. Skeleton `.gitkeep` files stay non-empty. A script that allows an empty `.gitkeep` is version 2.

Version 1 decision: the line-ending test looks at the working tree, although `.gitattributes` keeps LF on commit; on Windows it can fail before a commit if a tool wrote CRLF. This is a known Windows nuance: the strictness is left as is and is fixed when it comes up. The test did not change.

Version 1 decision: there is no client yet; the client slice is a template for the first client, not a live publishing system for many clients. The template holds exactly the manifest paths. Version 1 decision of 2026-12-22: the client may change `ops-base` locally, so the manifest lists every project spec and `docs/catalog.md`. They ship under their own names, without a leading `_`. The client copy of `AGENTS.md` keeps the spec map and the spec-writing rules. Shipped files still name some project specs and the `_ops-infrastructure` skill, because the Grops team reads the same files. The build removes or replaces such a link in the text while its target is not in the manifest, and leaves it when the target is listed. A link to a project spec or a `.claude/skills/<name>/SKILL.md` that the template lacks fails the build. A `specs/<name>.md` that is not a file of the root `specs/` means an artifact's own spec and is not checked as a project spec. There is no separate definition of a live client repository. The build code is `src/_client-slice.ts`.

Version 1 decision: the client starts with an empty `domain-catalog.yaml` and no example artifacts. The manifest lists `domain-catalog.yaml`, but the build writes an empty catalog in its place, because the records of this repository point at artifact folders the client slice does not carry. `domain-catalog.lock` is not listed: creating a genagent, assembling, or applying a grant writes it.

Version 1 decision: the client slice carries the tests of the base itself and the engine tests `src/supernode.test.ts`, `src/genagent-v1.test.ts`, and `src/genagent-mode.test.ts`, and all of them must pass there with an empty catalog. A test of one example artifact lives in the `scripts/` of that artifact's folder and ships with it to `ops-catalog` (`specs/catalog.md`); `bun test` finds it there. A test of the engine, the CLI, or the lock that needs the example artifacts of this repository goes to `src/_example-runs.test.ts`; a test of the slice itself goes to `src/_client-slice.test.ts`. A shipped test may build a small sample record in a temporary folder, but it never names an example artifact of this repository. A shipped test may check whatever the project's own catalog holds, as `src/catalog-consistency.test.ts` and `src/example-runs.test.ts` do: they take the names from the catalog and give no tests on an empty one.

`src/example-runs.test.ts` runs every locked artifact of the project's catalog through the engine, `ops_execute`, and the catalog MCP server, one after another, on a temporary copy. An artifact that is not in the lock is skipped, and the test name says so. A body runs for real only if the project already runs it live and its `actions` hold only `read`; every other node and supernode is held in dryrun, so `bun test` never writes, never sends, and never stands in for the `Activate` click. This trusts the declared `actions`: a node that declares only `read` and writes anyway does write. The input is made from the contract types. An artifact whose body refuses such an input puts a working one, without personal data, in `scripts/sample-input.json` of its folder. A live read-only node that needs a secret or the network fails where they are absent.

## Boundaries

In scope: harness, grade, the CLI without arguments, eval cases, root instructions, the Premium LLM oneshot, the path map.

Out of scope: the behavior of delivery, catalog, assembly, grants. Their own specs describe them.

Implementation tests in `src/*.test.ts` check the code.

## Invariants

- A case with `pii` other than `false` does not pass.
- The evaluation does not call the model until the runner does.
- The evaluation log is not extended with fields that hold case content.
- `AGENTS.md` stays a map: the details of areas live in specs.
- `CLAUDE.md` is not edited by hand instead of `AGENTS.md`.
- The shared rules of the build skills are read from `.claude/skills/common-rules.md`, not from three copies and not from `AGENTS.md`.

## Check scenarios

- A skill and a valid case exist: all trials pass, and the log has no extra fields.
- `pii` is not false: the run is red.
- No case: the skill gives no records.
- The CLI without arguments exits with an error if at least one trial failed or there are no records.
- Premium LLM does not start from inside Claude Code.
- A script from `_base-manifest.yaml` imports a file outside the client slice, or a client slice path is empty: the test is red.
- The built client slice holds a file the manifest does not list, or lacks a listed one: the test is red.
- A listed file with `_` is refused by the slice build; an unlisted file without `_` does not ship.
- A file in the root `specs/` with `_` in its name, or grant code in `src/` without `_` in its name: the test is red.
- A skill from the client slice links to a `.claude/skills/…` file that is not in the client slice: the test is red.
- A grant code file is listed in the client slice: the test is red.
- A catalog publication file is listed in the client slice: the test is red.
- A skill folder other than `_ops-infrastructure` with `_` or not in kebab-case, or `name` in its `SKILL.md` not equal to the folder name: the test is red.
- A built client slice without `AGENTS.md` or `scripts/claude-oneshot.ts`, or a client slice file that names a project spec that the client slice lacks: the test is red.
- The built client `domain-catalog.yaml` holds any record: the test is red.
- The client `README.md` or `AGENTS.md` still names `ops-dev` or `_base-manifest.yaml`: the slice check fails.

## Update when

- A change to the case pass rule, trials, or log fields.
- The arrival of a model run instead of the structural evaluation.
- A change to the role of `AGENTS.md`, `CLAUDE.md`, or the path map.
- A change to where the shared rules of the build skills live.
- A change to the approval rule: what the person confirms an action with, and the click being needed only for the premium LLM and exit from dryrun.
- A change to whether the runtime blocks a live run before the merge into the default branch.
- A change to how Premium LLM is launched.
- A change to the decision on the default model or on how a member confirms premium.
- A change to the contents of `_base-manifest.yaml`, if a project spec or another file marked with `_` enters it.
- A change to which catalog publication files stay internal.
- A change to the `_` rule: what the marker means, or code that starts deciding by it.
- A change to how the client slice template is built, which links it rewrites, or which source-only lines the client `AGENTS.md` or `specs/harness.md` drops.
- A change to what skeleton publish checks, whether it runs `bun test`, or the rule of a non-empty `.gitkeep` in skeletons.
- A change to the strictness of the line-ending test: the working tree or only the commit.
- A change to when the cloud agent installs Claude Code and whether it runs `apt-get update` at every start.
- A change to where reputation is stored and whether it survives a process restart.

## Freshness

The version 1 decision "catalog publication code stays in the source repository and does not enter the client slice" was recorded on 2026-12-27 and checked against `src/_client-slice.test.ts` on the same day. The shared temporary-repository and delivery HTTP helpers `src/_temp-repo.ts` and `src/_delivery-http.ts` stay internal, checked against `src/_client-slice.test.ts` and `_base-manifest.yaml` on 2026-12-27. Leftover temporary GitHub publication repositories are cleaned on the Grops workshop side. Leftover temporary GitHub grant repositories are cleaned on the Grops workshop side. The spec was checked against the code on 2026-12-21: the cloud agent install, client slice completeness by imports, the `_` marker in names (project specs, grant code), and the ban on `_` for skill folders were checked against `src/_client-slice.test.ts`. The shared rules of the build skills and the check that every link from a client slice skill to `.claude/skills/` is in the client slice were checked against `.claude/skills/common-rules.md` and `src/_client-slice.test.ts` on the same day. The version 1 decision on approval by voice, words, or text was recorded on 2026-12-21; corrected on the same day: a click is required in two cases — premium LLM and exit from dryrun. The version 1 decision "the merge into the default branch remains the formal Cursor gate; the runtime does not block a live run on an unmerged branch" was recorded on 2026-12-21; the runtime code does not check the branch. The version 1 decision on Grok as the default model and the optional key was recorded on 2026-12-21 with a link to `specs/onboarding.md`; the switch was checked against `scripts/claude-oneshot.ts`, and the code does not check the Cursor-format question or the physical press. The version 1 decision "reputation in the artifact folder survives a restart and accumulates a streak and a Wilson sample" was recorded on 2026-12-21. The version 1 decision "the client slice is a template for the first client" was recorded on 2026-12-21. The rule "`_base-manifest.yaml` lists the client slice, and project specs are not copied automatically" was recorded on 2026-12-22 and checked against `src/_client-slice.ts` and `src/_client-slice.test.ts`. The version 1 decision "`_` means the file stays in `ops-dev` and never ships to the client; a name without `_` may ship to `ops-base` or `ops-catalog`; `domain-catalog.lock` is published to `ops-catalog`" was recorded on 2026-12-22 and checked against `src/_client-slice.ts` and `src/_client-slice.test.ts`. The version 1 decision "`publish-base` checks only that files exist and are not empty, `bun test` stays in `ops-dev`, skeleton `.gitkeep` files are non-empty, an empty `.gitkeep` is version 2" was recorded on 2026-12-21 and checked against `publish-base.ts` in the local `ops-base` clone, `src/_client-slice.test.ts`, and the skeletons. The version 1 decision "the line-ending test looks at the working tree; the Windows nuance with CRLF before a commit is left as is and is fixed when it comes up" was recorded on 2026-12-21; the test in `src/catalog-folder.test.ts` did not change. The version 1 decision "`apt-get update` at every cloud agent start is accepted as is; a cache in the image is a future version" was recorded on 2026-12-21 and checked against `.cursor/environment.json` and `.claude/scripts/install-claude-code.sh`; the script did not change. The internal project name is ops, and the internal skill is `_ops-infrastructure`, checked on 2026-12-22. The name the client sees is Grops, checked on 2026-12-26. The capitalization rule is in `AGENTS.md`. `README.md` is written for the client. The client copy of `AGENTS.md` replaces the `_` and manifest rule, which belongs to the source repository, with a line that names `domain-catalog.yaml` and `domain-catalog.lock` as the catalog and the lock of the client's project, and drops the workshop leftover-cleanup command and secret lines; the client copy of `specs/harness.md` replaces the workshop leftover-cleanup canons with a line that that cleanup stays on the Grops workshop side and drops the workshop leftover-cleanup update-when lines; the spec map and the spec-writing rules stay, checked against `src/_client-slice.ts` on 2026-12-27. The client keeps `bun test`. The empty client `domain-catalog.yaml` and the rule that the engine tests of supernodes and genagents ship with the base were checked against `src/_client-slice.ts` and `src/_client-slice.test.ts` on 2026-12-23. The version 1 decision "the client may change `ops-base` locally, so every project spec and `docs/catalog.md` ship under their own names, without a leading `_`" was recorded on 2026-12-22 and checked against `_base-manifest.yaml` and `src/_client-slice.test.ts`. The manifest also lists `LICENSE.md`, `.gitattributes`, and `tsconfig.json`, checked on 2026-12-22. The empty-file check of skeleton publish was rechecked against `publish-base.ts` in the local `ops-base` clone on 2026-12-27. The note that the catalog MCP process needs the real `OPS_CATALOG_READ_TOKEN` in the Ubuntu environment was recorded on 2026-12-27; the storage rule is in `specs/catalog.md`. The split into the internal `src/_example-runs.test.ts` and the shipped `src/catalog-consistency.test.ts` and `src/example-runs.test.ts` was checked on 2026-12-23 against `_base-manifest.yaml` and a built client slice. If the evaluation or harness rule changed and the date did not, the spec is stale.

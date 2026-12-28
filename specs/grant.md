# Grants

Status: live. Freshness: 2026-12-27.

## Behavior

The client receives the chosen artifacts through one temporary GitHub repository per request, not per node. A repeat is a new cycle.

First the subscription key is checked. `checkSubscription` stays silent if the key is active. Otherwise it returns `api key is invalid` or `subscription is inactive`. `grant` itself does not create a key. Subscription records live in `OPS_SUBSCRIPTIONS`, not in git and not in chat.

The artifact list is not empty. A name is as in the catalog. One name may not appear twice in one request.

Now the grant reads the record and the artifact folder from `ops-catalog` and copies all files of the folder, including nested ones, into the temporary repository at the same paths: `nodes/<name>/…`, `supernodes/<name>/…`, `genagents/<name>/…`. So a supernode ships with its body and `route.mmd`, and a node with all its files. The artifact's specs lie in its `specs/` and ship with it: a node gets its own, a supernode its own, a genagent its own. The artifact's tests lie in its folder and ship the same way. The rule that a catalog artifact has both, and the rule for its `specs/`, are in `specs/catalog.md`; the grant does not refuse an artifact that lacks them. The grant does not read the root `specs/`: project specs are not part of the artifact package. The client already has them from `ops-base`. The grant first reads the catalog, checks the hash of each folder against the publication, and checks the specs, and only then creates the repository. A folder whose hash does not match the record or whose `specs/` breaks the rule in `specs/catalog.md` is a refusal before the repository is created. Reputation events in `meta/reputation/` are not read and not copied: they belong to the project where the runs took place. An empty or unavailable folder, a name not from `ops-catalog`, or an unavailable catalog is a grant refusal.

Into the same temporary repository, the grant puts `domain-catalog.yaml` and `domain-catalog.lock` of the granted names only: a record with `mode: dryrun` and a lock line with the `content_hash` of the publication. There is no `provenance` field there. The grant does not write to the client's disk: the client clones the temporary repository and runs `ops_grant_apply <dir>`. The command copies the folders, appends the records and lock lines, and refuses if a folder hash does not match the grant lock. All checks of all names run before the first write to disk: a name that the project already holds with a different hash refuses, and the client's folder stays untouched. Applying the same package again does not recopy a folder that already matches the hash, so its local `meta/reputation/` survives, and adds no second record or lock line. The client does not edit the record and the lock by hand. The apply code is part of the client slice.

In version 1, everything is available to everyone whose subscription key is active. `tier: pro` is only a price label: the grant does not compare it with the subscription and gives the folder from `ops-catalog` to any active key. `OPS_SUBSCRIPTIONS` stores `key`, `status`, and `expiresAt`; there is no subscription level there. Checking the level and refusing `pro` without a pro subscription is version 2. A client-created artifact stays in the client's ops repository until it is published into `ops-catalog` (`specs/catalog.md`). Until that publication, the grant does not give it out.

Version 1 decision: a client who took a node, a supernode, or a genagent from the catalog first views it in dryrun. Dryrun is the default state after the grant and after `ops_grant_apply`. The move from dryrun to execution is always the client's physical click. A spoken or typed answer is not a click. This click is the acceptance: the client takes the artifact as their own. The run command after the click makes the artifact executable. A catalog artifact is identified by the hash in `domain-catalog.lock`. A client-created artifact does not need this click. A later assembly may rewrite the whole lock; the rule is in `specs/assemble.md`.

A read-only deploy key is attached to the repository. The window is five minutes. Successful delivery does not delete the repository. The repository is deleted only when that window ends. On an error after creation, the repository and the key are removed. Leftover grant cleanup is the workshop automation in `specs/harness.md`.

The model does not execute this path. The grant runs only in ops-dev: its code is not part of the client slice. This spec ships in `ops-base` (`specs/harness.md`). The client sends the artifact list and the subscription key and receives the temporary repository; the client does not run the grant itself. The subscription key is given to the client once, not in a shared chat. Manual issue of a subscription key is the `_ops-infrastructure` skill.

## Boundaries

In scope: the subscription check, the grant webhook, the temporary repository with the folders, `domain-catalog.yaml` and `domain-catalog.lock` of the granted names, the deploy key, the window, the cron cleanup, manual issue of a subscription key, applying the grant in the client's project.

Out of scope: a full rebuild of `domain-catalog.lock` for the working set, the MCP list, delivery of messages to members.

The grant deploy key is not the subscription key and not the `ops-base` publish key.

## Invariants

- One repository per request.
- An inactive or unknown subscription does not create a repository.
- The original in `ops-catalog` does not change.
- No grant path starts with the root `specs/`.
- The grant code is not published to `ops-base`.
- The private key of the deploy key is returned to the client in the grant response and is not written to git.
- Cron does not delete a repository younger than the window.

## Check scenarios

- A wrong key: refusal before the repository is created.
- An expired subscription: refusal `subscription is inactive`.
- A valid request: a repository, a read-only key, the window term; the repository holds the folders, `domain-catalog.yaml` with `mode: dryrun`, and `domain-catalog.lock` with the publication hash.
- A folder of several files with a nested folder: all files are copied at their own paths, except `meta/reputation/`.
- The folder hash does not match the publication: refusal; no repository is created.
- `ops_grant_apply` copies the folder and writes the record and the lock; a foreign hash is a refusal, and the client's catalog does not change.
- The project already holds this name with a different hash: refusal; neither the folder nor the client's `domain-catalog.yaml` changes.
- A node, a supernode, and a genagent with their own `specs/`: each package holds only `INDEX.md` and the specs of its own folder, without project specs and without a neighbor's specs.
- An artifact with the spec `specs/catalog.md` or `specs/<subdir>/…`: refusal; no repository is created.
- A copy failure: the grant fails, and leftovers are removed.
- A name whose folder is not in `ops-catalog` (a client-created artifact): grant refusal.
- Cron deletes only expired grant repositories.

## Update when

- A change to the subscription check or to where keys are stored.
- The arrival of a refusal by `tier`.
- A change to the window, the repository prefix, or which folder files are copied, including the artifact's specs.
- A change to the source of the copied artifacts.
- A change to what the webhook returns to the client.
- A change to the grant code being outside the client slice while `ops_grant_apply` is inside it.
- A change to the grant putting `domain-catalog.yaml` and `domain-catalog.lock` into the temporary repository.
- A change to the rule "dryrun after the grant, execution after the physical click, a catalog artifact is identified by the hash in the lock".

## Freshness

The spec was checked against the code on 2026-12-21: copying the whole folder, writing `domain-catalog.yaml` and `domain-catalog.lock` into the temporary repository, and the refusal on a hash mismatch against `src/_grant.ts` and `src/_grant.test.ts`; applying the grant against `src/apply-grant.ts` and `src/apply-grant.test.ts`; the checks of all names before the first write to disk against the same files on 2026-12-21; the version 1 decision "everything is available to everyone; the refusal by pro is version 2" was recorded on 2026-12-21; the artifact's specs in the package and the refusal before the repository is created against the same files; the absence of the grant code in the client slice and the presence of the apply code against `_base-manifest.yaml` and `src/_client-slice.test.ts`. The version 1 decision "project specs ship in `ops-base`, and the grant still does not copy them with the artifact" was recorded on 2026-12-22. The version 1 decision "dryrun after the grant, execution after the physical click, a catalog artifact is identified by the hash in the lock" was checked against `src/_grant.ts`, `src/apply-grant.ts`, `src/assemble.ts`, `src/node-runtime.ts`, and `src/genagent-project.ts` on 2026-12-21. A repeated apply of the same package keeping the folder and its reputation ledger was checked against `src/apply-grant.ts` and `src/apply-grant.test.ts` on 2026-12-21. The project name in this spec is ops, including `ops-catalog`, `ops-dev`, and `_ops-infrastructure`, checked on 2026-12-22. The version 1 rule "a client-created artifact stays local until it is published into `ops-catalog`" was recorded on 2026-12-27. When `GITHUB_OWNER` is unset or blank, the temporary repository is created under the GitHub account `gropsfree`, checked against `src/_temp-repo.ts`, `src/_grant.ts`, and `src/_grant.test.ts` on 2026-12-27. Grants follow `GITHUB_OWNER` when it is set. The grant package names `domain-catalog.yaml` and `domain-catalog.lock`, checked against `src/_grant.ts` and `src/apply-grant.ts` on 2026-12-23. The version 1 rule "successful grant delivery does not delete the temporary repository; it is deleted only when the window ends" was recorded on 2026-12-27 and checked against `src/_grant.ts` and `src/_temp-repo.ts`. Leftover grant cleanup is the workshop automation in `specs/harness.md`, checked against `src/_grant-cron.ts` and `.claude/automations/_grant-cleanup.json` on 2026-12-27. If the grant rule changed and the date did not, the spec is stale.

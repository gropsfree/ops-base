# Grops

Grops is the composer: an AI that assembles nodes and supernodes into a generative agent tailored to a client's request.

A node is the small package: it has no graph inside. A supernode is the large package: it already contains a graph of nodes. The workflow is the root package. The assembled result is a generative agent, named by analogy with Generative UI (GenUI).

Grops is part of SaaS Constitution and lives inside it. SaaS Constitution is itself a generative agent: an AI developer that creates SaaS solutions.

## This repository

This repository is the Grops skeleton for your project. It holds the code, the skills, and the MCP server. It has no nodes, supernodes, or generative agents of its own: you create them here, or you receive them from the catalog.

## Catalog

`ops-catalog` is the catalog of every node, supernode, and generative agent. The MCP server lists contracts. A record's `price.tier` is `base` (reduced) or `pro` (full); a record created in this repository uses `free`. In version 1 `tier` is a label, not a filter, and delivery does not refuse `pro`. You do not clone `ops-catalog`.

`domain-catalog.yaml` and `domain-catalog.lock` in this repository describe this project only; other ops repositories have files with the same names and different content. The rule is in `AGENTS.md`.

## Node delivery

You receive nodes, supernodes, and generative agents through one temporary GitHub repository per request. Your agent sends the artifact list with the subscription key. Only the requested artifacts are copied from `ops-catalog` into that repository, with a read-only deploy key. The window is five minutes; then the repository and the key are deleted. One repository is created per request, not per node. A repeat is a new cycle. The delivery itself runs on the Grops side. Its code is not part of this skeleton.

You may publish a node, a supernode, or a generative agent that you created here. Your agent asks for a temporary GitHub repository with the same subscription key, receives a write deploy key, pushes the artifact folder, and asks the Grops side to finish. The Grops side reads that repository and commits the artifact to `ops-catalog`. You do not clone `ops-catalog`. The publication rule is in `specs/catalog.md`.

## Subscriptions

A subscription key is issued by hand, once, and not in a shared chat. An inactive or unknown key is refused: `api key is invalid` or `subscription is inactive`. The key is not written into git, the chat, or this repository.

## Members

A member profile is `.claude/profiles/<plain-name>/profile.json`. A member is added through Cursor. Grops alone writes the core fields `name`, `id`, and `outboxBranch`. A node may add fields in `shared` and its own block in `private`. Every member uses the one watched branch `outbox`. `.claude/profiles/first/profile.json` is the placeholder until a real person registers and that profile is renamed to their name. Its branch is `outbox`.

A message is a file on that branch, `outbox/<encoded plain name>/message.txt`. The path segment is `encodeURIComponent` of the plain name, so the name is one segment. One push trigger watches `outbox` for every member. The branch `journal` is not watched. It holds one append-only file per member, `.claude/journal/<encoded plain name>.jsonl`. Lines are only added. A lock line and an accepted line are not deleted.

A fresh clone checks out the default branch and does not contain `journal`. The delivery and prune scripts fetch it themselves. A failed fetch is not an empty journal.

Nodes may read these files. Grops writes the core through `writeMemberProfile`. A node writes the shared pool and its own private block through the same function, with its name. The cloud agent id is not the profile `id`. Delivery keeps it in `.claude/agent-cache.json`, which is gitignored. When that cache has no id, delivery uses the newest accepted line in that member's journal file. A row already marked completed still counts. After prune appends a pruned line for an expired key, that same message can be delivered again. It creates an agent only when no id remains in the cache or on a later accepted line. The created agent's name is the plain name, an em dash, and a short topic title of a few words from the message that started the chat.

`deliver-outbox.ts` resolves the recipient by plain name when `OUTBOX_TO` is set, and otherwise by the message path on branch `outbox`.

A delivery line stores `expiresAt`, thirty days from its creation. Delivery skips an expired line. It does not rewrite the file. `bun .claude/scripts/prune-journal.ts` appends a pruned line on branch `journal` and pushes that branch. It does not delete a lock line or an accepted line. A key held by a fresh lock is left in place. It does not push `outbox`. The same message text stays blocked until that line expires and prune appends its pruned line. A repeating message needs the date in the text. The host saves two automations once, on the Cursor Automations page: `outbox-trigger`, a push trigger on branch `outbox`, and `journal-retention`, the nightly prune. A cloud agent cannot save them. After a new member accepts the Cursor team invitation, the host sends the exact phrase `NEW_MEMBER_ADDED` to branch `outbox`, and `outbox-trigger` adds that member to the project.

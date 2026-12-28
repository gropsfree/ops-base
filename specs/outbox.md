# Outbox and delivery

Status: live. Freshness: 2026-12-28.

## Behavior

One standing cloud agent per member. The profile stores the plain name and the shared branch `outbox`. The profile may have an `id` field, but the cloud agent id is not written there: it lives in the machine cache and, when there is no cache, is taken from the latest settled line of the journal (`accepted` or `completed`).

A message is a file on branch `outbox`, at the path `outbox/<encoded plain name>/message.txt`. A commit is a write. A push wakes a separate trigger agent. This push does not replace the member's standing agent. Delivery runs only from branch `outbox`.

The agent name at create: the plain name, a dash, and a short title from the message text. The title is a few words of the topic, not the whole text. The profile stores only the plain name.

Version 1 decision: the profile example in the `build-node` skill, section 10, keeps the name `Irina`. It is a fictional example, not a real person's data, so the personal data rule does not require replacing the name with a neutral placeholder.

The first message creates the agent. The next one goes as a follow-up into the same conversation. A create and a follow-up of the same text are not sent together.

If the agent is closed, stopped, archived, or not found, it is not unarchived. A new one is created with the same plain name and a new title from this message. A stopped run is not a replacement. The member is not asked for anything.

The id of a new agent is computed, not random, so a repeated create cannot open a second chat. It depends on the plain name and the repository: the same name in two projects is two chats. A replacement also depends on the id of the agent it replaces, because an archived agent still holds its own id.

When a create finds its id already taken, delivery reads that agent. If the agent is older than the first claim of this message, the text has not reached it: a live agent gets the text as a follow-up, and a gone one is replaced. If the agent is newer, an earlier try of the same message created it with this text, and the message is recorded as accepted. The usual cause of a taken id is prune: it removed the journal lines of a member who was silent for 30 days.

A follow-up is not retried until the list of runs of this agent has been read. If the agent is busy, the service asks to wait, or there are too many agents, delivery waits and retries the same message. A second agent is not opened for this. A key refusal does not replace the agent.

The same text on the same branch gives the same delivery key. While the journal line is live, a repeat stops as already-delivered. After `expiresAt`, delivery stops as expired and does not resend on its own. The same text can be sent again only after prune removes the key. A repeat with a new date in the text is a different message.

The Cloud Agents key lives in a Cursor Cloud secret, not in the repository. No link is sent to the member. The host saves the user key as the personal secret `GROK_API_KEY`: an HTTP Secret for the host `api.cursor.com` with Bearer when that type is open, otherwise a Runtime Secret. The host does not save `CLOUD_AGENTS_KEY` by hand. Init may write that HTTP secret from `GROK_API_KEY` when the current value is not already a placeholder. The VM sees only a placeholder of an HTTP secret, and Cursor's proxy replaces it in the Bearer header, so every Cloud Agents call sends the key as Bearer. Cursor opens HTTP secrets team by team. Where init cannot save one, it prints `SECRET_NOT_SAVED` and continues: delivery then uses the host's personal Runtime Secret `GROK_API_KEY`. The team list is read with the host's personal Runtime Secret `GROK_TEAM_API_KEY` and Basic authentication, so that key is not an HTTP Secret: Basic would encode the placeholder, and the proxy could not replace it. Both keys are personal secrets of the host, not team secrets: a team secret reaches every member's agent.

A new standing agent opens the repository of the clone that created it, so the member's chat has the project files. `REPO_URL`, a full https or ssh address, overrides this. Without a usable address, init and delivery print `REPO_NOT_SET`, exit with an error, and claim nothing. A missing key also claims nothing: a missing setting must not use up the ten attempts of a message.

Version 1 decision of 2026-12-23: nothing polls the team on a schedule. The host's signal is the only start: the exact phrase `NEW_MEMBER_ADDED` on branch `outbox`, in any letter case and trimmed. It is the whole subject of a commit, normally an empty one, or the whole text of a message file changed in that commit. The delivery script itself recognizes it, so the trigger runs one command for every push. The phrase never reaches a member as text. A commit whose subject is the phrase delivers no other message.

The order is required: the host adds the person to the Cursor team, waits until the person accepts the invitation, then sends the phrase. An invited person who has not joined is not in the team list, so an earlier signal finds nobody. A repeat after the person joins is safe.

On the signal, the script reads the Cursor team with the host's `GROK_TEAM_API_KEY` and skips the team owner, who is the host. It records each member's name and Cursor id in their profile and runs init for each member whose journal names no agent. The email is not stored. The plain name is the identity, and the profile ties it to the Cursor id, so a person who is renamed in Cursor after that keeps their name here and their chat. The only data the project needs and Cursor may lack is a name of one's own: when it is unusable or two people share it, the script prints `ASK_NAME`, the trigger agent asks the host in the chat of its run, and the answer goes back through `watch-members.ts --name`.

The profile is pushed to `outbox`, the branch delivery reads, as a commit `member profiles`, whose own push delivers nothing. It is built on the remote tip, because init leaves local welcome commits that must not be pushed. It reaches the default branch only when a person merges it, so an agent on the default branch does not see it before that. After prune drops a welcome key, the next signal runs init again: the fixed agent id returns a conflict, the existing agent is recorded, and no second welcome goes out.

Known limit, not tested live: init creates the agent with the host's key, so the agent most likely belongs to the host. Two things follow. Whether a member can open and continue that chat depends on the team's sharing settings. And the agent most likely gets the host's personal secrets, not the member's: a Runtime Secret of the host would then be readable in the member's chat, and the member's `ANTHROPIC_API_KEY` would not arrive. The Cursor documentation describes one-hour tokens for a team member (`POST /v1/sub-tokens`, with a team service account key) and teammate invites to a Project; either may give the member their own chat, and neither was tried.

A commit whose subject starts with `prune` does not start delivery.

The journal rules are in `specs/journal.md`.

Version 1 decision: a message from one genagent to another is not a delivery to a member and does not use branch `outbox`. It is the project outbox, on the modular monolith pattern: the sender puts down a short message, and the recipient picks it up on its next run. A recipient in dryrun does not answer at once: the message waits in this outbox until the recipient's next run. Process memory is not used for such messages. The sender and recipient rule is in `specs/genagent.md`. Mismatch: the code `src/peer-message.ts` keeps incoming messages in process memory and does not write them to disk; the recipient's next run does not read them. Branch `outbox` is still only for messages to members.

## Boundaries

In scope: the member profile, the message path, the choice of create / follow-up / wait / stop, the agent name and title, the init and deliver scripts, the trigger on branch `outbox`.

Out of scope: journal prune, the catalog, grants, catalog publication through a temporary GitHub repository, assembling an agent from nodes, executing the code of a message between genagents. Delivery only reads the journal and appends to it; another area cleans it. Catalog publication is in `specs/catalog.md`. A temporary GitHub repository used for grant delivery or for catalog publication is deleted only when its TTL ends. Successful ingest or deliver does not delete it. If the files were not taken before the TTL, cron deletes the repository and the client repeats the request.

The delivery scripts do not read `journalDir` in the automation JSON as the journal source. The journal is branch `journal`, file path `.claude/journal/<encoded plain name>.jsonl`.

## Invariants

- One branch `outbox` for all members. No branch is created per member.
- This trigger does not watch branch `journal`.
- The cloud agent id is not taken from the profile `id` field.
- A key refusal does not open a new agent.
- Empty text is not delivered.
- The host saves the trigger on branch `outbox` once per domain, on the Cursor Automations page or with `/automate` in a local session. A cloud agent cannot save it, and init does not either: the automations API changes only the model. If there is no trigger, init prints `TRIGGER_UNSET` and does not exit with an error because of it.

## Check scenarios

- A new member without an agent: create with the name `plain name — title`.
- The member already has a live agent: follow-up; no second agent is created.
- The agent is archived or stopped: a new create under a new id; the old one is not unarchived.
- The journal has no agent for the member, but the agent exists: the message goes to it as a follow-up.
- The same name in two repositories: two different agent ids.
- A repeat of the same text before journal expiry: stop already-delivered.
- The line has already expired, and prune has not yet removed the key: stop expired, no resend.
- Commit subject `prune…`: deliver sends nothing.
- A branch other than `outbox`: deliver sends nothing.
- No key: delivery does not pretend to succeed.
- Commit subject ` new_member_added `: the member check runs, and no message file is delivered. `NEW_MEMBER_ADDED: Ann` is not the phrase.
- A message file with only the phrase: the member check runs, the phrase is delivered to nobody, and other messages of the push go out. A later push does not start the check again.
- Two members share a name, or a name is missing: nobody is guessed; `ASK_NAME` is printed, and the host's answer adds that person.
- Commit subject `member profiles`: deliver sends nothing.
- The team list is refused or the team key is missing: the member check prints the status, starts nobody, and exits with an error.

## Update when

- A change to the one-agent-per-member rule, the name, the title, or the message path.
- A change to the branches `outbox` / `journal` or to who listens to which trigger.
- A change to create / follow-up / replace / wait.
- A change to what the agent id is computed from, or to what a taken id means.
- A change to where the agent id or the key is stored, to how the key is sent, or to which Cursor Cloud secret type holds `GROK_API_KEY` or `GROK_TEAM_API_KEY`.
- A change to the signal phrase, whom the member check skips, what it records, or what it asks the host.
- A change to the rule for repeating the same text, to expiry, or to prune.
- A change to the onboarding text that becomes the first message.
- A change to the name in the profile example of the `build-node` skill.
- A change to the rule that a message between genagents does not go through branch `outbox` and waits for the recipient's next run.
- A change that would put catalog publication, a temporary GitHub repository, or an `ops-catalog` commit onto branch `outbox`.

## Freshness

The version 1 boundary "catalog publication through a temporary GitHub repository is not outbox delivery" was recorded on 2026-12-27. The version 1 rule "a temporary GitHub repository for grant delivery or catalog publication is deleted only when its TTL ends" was recorded on 2026-12-27; the deletion rule itself lives in `specs/catalog.md` and `specs/grant.md`. The spec was checked against the code on 2026-12-19. The version 1 decision "the profile example in `build-node` keeps the name `Irina`" was recorded on 2026-12-21 and checked against `.claude/skills/build-node/SKILL.md`. The version 1 decision "a message between genagents goes through the project outbox, not through process memory and not through the members' branch `outbox`; a message to a recipient in dryrun waits until the recipient's next run" was recorded on 2026-12-21; it disagrees with the code: `src/peer-message.ts` keeps incoming messages in process memory. The setup role that saves the trigger is named host, checked against `.claude/skills/domain-onboarding/SKILL.md` on 2026-12-22. The Bearer header, the repository of a new agent, `SECRET_NOT_SAVED`, and the member check started by `NEW_MEMBER_ADDED` were checked on 2026-12-23 against `src/outbox.ts`, the scripts, and the Cursor documentation, not against a live team. The host secret types of `GROK_API_KEY` and `GROK_TEAM_API_KEY` were recorded on 2026-12-27 against `src/outbox.ts`, `.claude/scripts/init-outbox.ts`, `.claude/scripts/watch-members.ts`, and `.claude/skills/domain-onboarding/SKILL.md`, not against a live Cursor Cloud secret store. Those names replaced `CURSOR_API_KEY` and `CURSOR_TEAM_API_KEY` on 2026-12-28; delivery reads the GROK names. Not tried live either: whether an empty commit wakes a Cursor push trigger, whether an automation run may push `outbox`, and whether the host can answer in the chat of that run. The computed agent id, the handling of a taken id, and `REPO_NOT_SET` were checked on 2026-12-23 against `src/outbox.ts`, the scripts, and `src/outbox.test.ts` with a simulated API. If delivery behavior changed and the date did not, the spec is stale.

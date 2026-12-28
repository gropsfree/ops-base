# Onboarding

Status: live. Freshness: 2026-12-28.

## Behavior

Onboarding a person into a domain. Everything happens in Cursor Cloud. Claude Code is one optional step inside the cloud environment, not the whole onboarding.

Version 1 decision on model choice. By default the whole system works on Grok LLM, which is included in the Cursor subscription. The Anthropic key is optional. If a member did not add the key, all work continues on Grok. If a member added the key, a question appears in their chat asking whether they want the premium LLM. The question is asked in Cursor format: the member sees it in their Cursor chat. Premium starts only after the member physically clicks "yes" themselves. A typed or spoken answer is not a click. After the click, `scripts/claude-oneshot.ts` runs, which pins the Opus model, and work switches to premium. Order: Grok by default → optional Anthropic key → premium question in Cursor format → physical click → `scripts/claude-oneshot.ts` switches to premium. Without the click, work stays on Grok.

The project uses Cursor privacy mode: data passes through the Cursor ecosystem with privacy mode on.

When the client asks for onboarding, or the host says they added a member, or a message for a member arrives, the skill `domain-onboarding` is opened. The skill is written as a guide for a person: who signs in to Cursor Cloud, where they find the cloud repository, where they set the key and the secret, how they check Claude Code, and what counts as done.

The repository is already in the cloud. The agent works in the cloud environment. Keys, the catalog read token, and other secrets are set in the Cursor Cloud settings. Values of secrets are not written to the repository, the skill files, the chat, or a prompt. The assistant may say only whether a name is set.

The required order is the same for the host and for a member: open the cloud repository in Cursor Cloud and work on Grok. The Anthropic key is optional. Whoever wants premium goes further: get their own Anthropic Console key; save it as their own Cursor Cloud secret `ANTHROPIC_API_KEY`; make sure that `claude --bare -p "say ok"` answers `ok` and the CLI closes. Only a person who saved the key needs this check. The host opens a new cloud agent for it; for a member, their standing agent runs it on its own. Links to Cursor Cloud, Console, the Claude Code sign-in documentation, and the Cursor dashboard are allowed in this guide and are labeled with their purpose.

The key is personal. The host enters their own. A member enters their own. If several people want one Claude subscription, each enters the same value into their own secret by hand.

Version 1 decision: it is not the host who leads a member to the key. A new member first gets a Cursor account. In that account they talk with Grok LLM, which is included in the Cursor subscription. Grok, in the member's own chat, explains that the Anthropic key is optional and, if the member wants it, how to get an Anthropic Console key and save it as the Runtime Secret `ANTHROPIC_API_KEY` in their Cursor Cloud settings. This chat is not the member's standing agent: there is no standing agent yet. The host adds the person to the Cursor team, waits until the person accepts the invitation, and then must send the exact phrase `NEW_MEMBER_ADDED` to branch `outbox`; `outbox-trigger` then runs `init-outbox` for each new member and does not wait for the key. The assistant shows the host these steps by itself and pushes only for the exact phrase. There is no scheduled check: without the phrase, no welcome goes out. The rule of the signal is in `specs/outbox.md`. Without `outbox-trigger` or a team plan, the host's assistant runs `init-outbox`. Order: Cursor account → Grok in the member's chat → key saved, or the member stays on Grok → `init-outbox` creates the agent and sends the welcome. The earlier record of this decision required the key before `init-outbox`; the model choice decision above replaces it.

Only the standing cloud agent gives the welcome to the member, in its own chat. The welcome holds no link, no install, no key, and no agent id. The member installs nothing.

The host saves the catalog read token, the Cloud Agents keys, and two automations once per domain: `outbox-trigger` and `journal-retention`. The member does not do this. The same host secrets are saved in the Grops workshop cloud and in a client's cloud project. In the Grops workshop cloud the host also saves the workshop leftover-cleanup secret and automations named in `specs/harness.md`. A client project does not save that token or those rules. A cloud agent cannot save an automation, so the host does it on the Cursor Automations page. Until `outbox-trigger` is saved, a push does not deliver by itself. The host's secrets are personal secrets, not team secrets: a team secret reaches every member's agent. `OPS_CATALOG_READ_TOKEN` is a personal Runtime Secret of the host: the catalog MCP process must see the real value, not an HTTP secret placeholder. The storage rule of that token is in `specs/catalog.md`. `GROK_API_KEY` is a personal HTTP Secret of the host for `api.cursor.com` with Bearer when that type is open, otherwise a personal Runtime Secret. `GROK_TEAM_API_KEY` is a personal Runtime Secret of the host, because the team list is read with Basic authentication. The sending rule of those keys is in `specs/outbox.md`. After the catalog token is saved, a new cloud agent calls `ops_nodes_list` with no task: success is no remote-catalog error, and on an empty client catalog the published names also appear. This does not fully protect the host secrets: whose secrets a standing agent gets is an open question in `specs/outbox.md`, and it also decides whether a member's `ANTHROPIC_API_KEY` reaches their standing agent at all. Before the first member, the host opens one member chat and asks whether the three host secret names are set, without showing the values. In the Grops workshop cloud the host also asks whether the leftover-cleanup secret named in `specs/harness.md` is set, without showing the value.

Version 1 decision of 2026-12-27: onboarding reads the one published `ops-catalog`. That catalog is flat: no live/non-live split, no alpha or beta mark, and no client catalog. A client with an active subscription API key may publish a node, a supernode, or a genagent into `ops-catalog` through a temporary GitHub repository; after that, every client with an active subscription API key can receive it through the grant. Version 1 has no subscription-level filter and no approve gate. A client catalog, a subscription filter, an approve or live gate, and token revocation are version 2. The publication rule is in `specs/catalog.md`. The grant rule is in `specs/grant.md`.

When the host added a member, one welcome goes to that member. The welcome text is passed to `init-outbox` explicitly; without it, the member's name becomes the first message. Version 1 decision: the text lives only in the skill, and `init-outbox` does not hold it as a default. `watch-members.ts` reads the text from the skill's fenced block; in a run by hand, sending the welcome depends on the assistant having read the skill carefully. A default text inside `init-outbox` is an improvement for a future version. A secret reaches a cloud agent only at start: a member who saves `ANTHROPIC_API_KEY` after the welcome keeps a standing chat on Grok, and only a new agent sees the key. A second create for the same message is not made. The rules of one agent and of delivery are in `specs/outbox.md`.

The Anthropic key is stored as the personal Runtime Secret `ANTHROPIC_API_KEY` in the Cursor Cloud of the person who saved it. The key does not go into the repository, the skill files, or the chat.

Version 1 decision: for a member, the Claude Code check is run by their standing cloud agent itself, without the member. The member does not run it by hand and installs nothing. Without a key, this check does not run. If the check fails, the agent repeats it once. A second failure is a question to a person, with no key in the question.

Mismatch: `init-outbox` creates the standing agent with one welcome, and the code does not tell the agent to run the check. The decision is recorded; the code did not change.

The premium switch is the existing `scripts/claude-oneshot.ts`. The rule for running it is in `AGENTS.md`, section Premium LLM. The code did not change in this decision: the question in Cursor format and the physical click are described here, and the script itself knows nothing about the click.

## Boundaries

In scope: the onboarding skill, finding the cloud repository, work on Grok by default, the optional Console key, writing the Cursor Cloud secrets of the person and of the host, the catalog token check through a new cloud agent, the CLI check in the cloud agent, the premium question and the physical confirmation, the new member's Cursor account and their chat with Grok before the first agent, the member's first agent, the welcome text.

Out of scope: regular delivery of later messages as a separate area, the catalog list itself, grants, and the catalog publish action. Onboarding uses delivery and the catalog read token, records the version 1 flat-catalog limit, and does not set the catalog or grant rules again.

The internal memo for publishing the skeleton is the skill `_ops-infrastructure`. It is not part of the client slice.

## Invariants

- One standing cloud agent per member.
- The welcome has no link and no install steps.
- Keys and tokens are not written to git, to the chat, or to a prompt.
- The key and the secret are set in the Cursor Cloud settings.
- The host's `OPS_CATALOG_READ_TOKEN`, `GROK_API_KEY`, and `GROK_TEAM_API_KEY` are personal secrets, not team secrets.
- `OPS_CATALOG_READ_TOKEN` is a Runtime Secret. The MCP process sees the real value.
- In the Grops workshop cloud, the host saves the leftover-cleanup secret named in `specs/harness.md`. A client project does not save it.
- Links to resources are allowed in setup steps and are labeled with their purpose.
- A member does not install the CLI and does not run the Claude Code check by hand. Their standing agent runs it on its own. The member saves their own key themselves, if they want it.
- By default work runs on Grok. Without an Anthropic key, work on Grok does not stop.
- The premium LLM does not start without the member's physical click. A question in the chat and a typed answer are not a click.
- Grok in the member's own Cursor chat leads them up to their standing agent. The Anthropic key is not required to create the agent.

## Check scenarios

- An onboarding request opens the skill, not improvisation.
- The welcome to the member matches the skill text and holds no link.
- A member without an Anthropic key: `init-outbox` creates the agent, the welcome goes out, work runs on Grok, there is no premium question.
- A member saved the key: the premium question in Cursor format appears in their Cursor chat. Until the member clicks "yes" themselves, work stays on Grok.
- A member clicked "yes": `scripts/claude-oneshot.ts` runs, and work switches to premium.
- A new member with a Cursor account: Grok in their chat explains that the key is optional; there is no standing agent yet.
- No trigger: do not pretend that a push delivered the message.
- No cloud repository: setup does not start.
- After the host saves `OPS_CATALOG_READ_TOKEN`, a new cloud agent calls `ops_nodes_list` with no task and the answer has no remote-catalog error. On an empty client catalog, published names also appear.
- Version 1: that list is the one flat published catalog. There is no client catalog and no approve step before a published name can appear.
- A secret value is not printed in that check.
- A member saved the key: their standing agent runs `claude --bare -p "say ok"` on its own; the member is not asked to.
- The key is saved, but `claude --bare -p` fails: one retry, then a question to a person without the key.

## Update when

- A change to the welcome text or to the link rule.
- The arrival of a default welcome text inside `init-outbox`.
- A change to the steps for the key, the secret, the catalog read token, the leftover-cleanup secret named in `specs/harness.md`, the CLI check, or finding the cloud repository.
- A change to the workshop leftover-cleanup automation named in `specs/harness.md`.
- A change to who saves the trigger and who gets the first agent.
- A change to the onboarding order or to the "done" sign.
- A change to who leads a new member to the key before their standing agent is created.
- A change to who runs the Claude Code check for a member.
- A change to the default model, to the optional key rule, or to the way to confirm premium.
- A change to the note about Cursor privacy mode.
- A change to the version 1 flat `ops-catalog` rule, to who publishes into it, or to the version 2 items: a client catalog, a subscription filter, an approve or live gate, and token revocation.

## Freshness

The spec was checked against the skill on 2026-12-20: the welcome goes out through `init-outbox` with the text from the skill. The version 1 decision "the welcome text only in the skill, with no default in `init-outbox`" was recorded on 2026-12-21 and checked against `.claude/scripts/init-outbox.ts`. The version 1 decision "Grok in their Cursor chat leads a new member" was recorded on 2026-12-21. The version 1 decision on model choice "Grok by default, the Anthropic key is optional, premium only after a physical click on a question in Cursor format, the switch through `scripts/claude-oneshot.ts`" was recorded on 2026-12-21 and replaces the requirement of a key before `init-outbox`. The script was checked against `scripts/claude-oneshot.ts`; the question in Cursor format and the click are not checked by code. The version 1 decision "for a member, their standing agent runs the Claude Code check itself" was recorded on 2026-12-21; it was not checked against the code, and `init-outbox` does not assign this check to the agent. The setup role is named host, checked against `.claude/skills/domain-onboarding/SKILL.md` on 2026-12-22. The internal publish skill is named `_ops-infrastructure`, checked on 2026-12-22. The two automations and the welcome started by `NEW_MEMBER_ADDED` were checked against `.claude/automations/outbox-trigger.md`, `.claude/scripts/watch-members.ts`, and the skill on 2026-12-23, not against a live team. The workshop leftover-cleanup automations and their secret are recorded in `specs/harness.md`. The skill points the host at that spec. The host secrets `OPS_CATALOG_READ_TOKEN`, `GROK_API_KEY`, and `GROK_TEAM_API_KEY`, the Runtime Secret rule for the catalog token, and the `ops_nodes_list` check were recorded on 2026-12-27 against the skill, `specs/catalog.md`, `specs/outbox.md`, `src/nodes-list.ts`, `src/mcp-catalog.ts`, `src/outbox.ts`, and `.claude/scripts/watch-members.ts`. They were not checked against a live Cursor Cloud secret store. The host Cloud Agents key names changed from `CURSOR_API_KEY` and `CURSOR_TEAM_API_KEY` to `GROK_API_KEY` and `GROK_TEAM_API_KEY` on 2026-12-28; the types and the personal-secret rule did not change. The version 1 decision "onboarding reads one flat published `ops-catalog`; a client or a Grops developer publishes through a temporary GitHub repository; publication is not a command of `src/cli.ts`; version 1 has no client catalog, no subscription-level filter, and no approve gate" was recorded on 2026-12-27 against `specs/catalog.md` and `src/cli.ts`. If the onboarding rule changed and the date did not, the spec is stale.

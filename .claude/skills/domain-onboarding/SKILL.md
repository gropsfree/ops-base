---
name: domain-onboarding
description: >-
  Onboards a person into a domain. Use when the client says "onboarding",
  "do the onboarding", or asks to set up a domain, ops, or Claude Code, or when
  claude -p fails or the API key is rejected. Also use it when the same
  request comes in another language. Also use when the host wants
  to add a member, says they added one, writes NEW_MEMBER_ADDED, or sends a
  message for a member. Work runs on Grok by
  default. Claude Code is optional: a person who wants it stores their own
  Anthropic Console API key as the Runtime Secret ANTHROPIC_API_KEY; the
  member's standing cloud agent then checks with claude --bare -p "say ok"
  on its own.
---

# Onboarding

This is a guide for a person. Everything is done in Cursor Cloud. Go through the steps from top to bottom. Do not skip the check at the end of a step.

The project uses Cursor privacy mode: data passes through the Cursor ecosystem with privacy mode on.

Onboarding here means: open the team's cloud project and connect people so that they can write in their own chat with the assistant.

## Which model works

By default the whole system works on Grok LLM. It is included in the Cursor subscription, and it does not need an Anthropic key.

The Anthropic key is optional. If a person did not add the key, all their work continues on Grok.

If a person added the key, a question in Cursor format appears in their Cursor chat: do they want to work on the premium LLM. Premium starts only after the person clicks "yes" on this question themselves. A typed or spoken answer is not a click. After the click, `scripts/claude-oneshot.ts` runs, which pins the Opus model, and work switches to premium. Until there is a click, work stays on Grok.

Order: Grok by default → optional Anthropic key → premium question in Cursor format → physical click → `scripts/claude-oneshot.ts` switches to premium.

The repository is already in the cloud. The assistant works in the Cursor cloud environment. Keys, the catalog read token, and other secrets are set in the Cursor Cloud settings.

## Who does what

- **Domain owner or host.** Signs in to Cursor Cloud and sets up the environment, the catalog read token, and message delivery once. A domain is the workspace of one team. When the host sets themselves up, they go through step 1 and work on Grok. If the host wants premium, they go through steps 2–4 and add their own personal key `ANTHROPIC_API_KEY` to their Cursor Cloud settings. The key is personal: the host enters their own. Only the host does step 5, once for the whole team: personal secrets `OPS_CATALOG_READ_TOKEN`, `GROK_API_KEY`, and `GROK_TEAM_API_KEY`, then the two automations. In the Grops workshop cloud the host also saves the leftover-cleanup secret and automations named in `specs/harness.md`.
- **Member.** Installs nothing. First gets a Cursor account. In that account, Grok LLM in the member's own chat explains that the Anthropic key is optional and, if the member wants it, steps 2–4: get their own Anthropic Console key and save it as the Runtime Secret `ANTHROPIC_API_KEY` in their Cursor Cloud settings. The key stays personal. Then the member gets a welcome in their personal cloud chat, with or without the key.
- **Cloud assistant.** Works in Cursor Cloud on this repository. Can walk you through the steps. It does not ask for the key in the chat and does not show it itself.

Only the host does step 5, once for the whole team. Everyone goes through step 1. Only a person who wants premium goes through steps 2–4: both the host and a member. A member does not save `OPS_CATALOG_READ_TOKEN`, `GROK_API_KEY`, or `GROK_TEAM_API_KEY`.

## Words you will see

- **Cursor Cloud** — Cursor in the cloud: the project, the chat, and the assistant work in the cloud.
- **Repository** — the cloud folder of the project with all of the team's files.
- **Anthropic Console key** — a long password for Claude. In this project it is called `ANTHROPIC_API_KEY`. It starts with `sk-ant-`. It is shown once.
- **Cursor Cloud secret** — a place in the Cursor Cloud settings where you put a key or a token, so that nobody writes it into files or the chat. A **Runtime Secret** is a secret whose real value the cloud assistant sees once it is already running. An **HTTP Secret** is bound to one host: the Ubuntu VM sees only a placeholder `cursor-http-secret-…`, and Cursor's proxy puts the real value into the Bearer header of a request to that host. A team secret is visible to every member's assistant, so the host's keys stay personal secrets.
- **Claude Code** — the Claude program inside the cloud environment. A short command calls it. A command is a line of text that you pass to the cloud assistant.
- **The command `claude --bare -p`** — a check: Claude got a question, answered, and closed, without opening a long conversation.

## Links and what they are for

- [Cursor Cloud](https://cursor.com/agents) — here you open the cloud project and the cloud assistant.
- [Cursor dashboard](https://cursor.com/dashboard) — here, in Cloud Agents → Secrets, you save the keys and the catalog read token for the cloud assistant.
- [Anthropic Console keys](https://platform.claude.com/keys/api-keys) — here you create the key `ANTHROPIC_API_KEY`. Without it, Claude Code in the cloud will not confirm sign-in.
- [Claude Code documentation: sign-in](https://code.claude.com/docs/en/authentication) — how a Console key differs from a regular sign-in to a Claude account. This project needs a Console key specifically.

Do not paste the key into the chat, into an email, or into project files.

## Step 1. Sign in to Cursor Cloud and find the repository

1. Open [Cursor Cloud](https://cursor.com/agents) and sign in to your account. Why this link: this is where the cloud work on the project is.
2. Find this team's cloud repository.
3. Make sure you can see the project files in it, for example `README.md` and the `.claude` folder.

**Done if** the cloud repository is open and the files are in place.

**If there is no repository:** ask the host for access to the team's cloud repository. Until there is a repository, do not start the next steps.

## Step 2. Get your own Anthropic Console key

This step is optional. Only a person who wants premium goes through it: the host for themselves and a member for themselves. Without a key, work runs on Grok. The key is personal. If several people want one Claude subscription, each enters the same value into their own secret by hand.

1. Open the [Anthropic Console keys page](https://platform.claude.com/keys/api-keys). Why: only there is the key for Claude Code in this project created.
2. Sign in or create an account.
3. Click **Create key**.
4. If another way to connect is offered first, click **Somewhere else** or **Continue with an API key**.
5. Key name: `Cursor`. Expiration: **Never**, if there is such an option, otherwise the longest one.
6. Copy the key. It starts with `sk-ant-` and will not be shown in full again. Go straight to step 3. Do not paste the key into the chat.

**Done if** the key is copied and only you have it, not the chat.

**If there is no Create key button or it cannot be clicked:** stop and write down what you see on the page. Do not go further without a key. If needed, open the [Claude Code sign-in documentation](https://code.claude.com/docs/en/authentication): it explains which sign-in belongs to which account.

## Step 3. Save your own secret in the Cursor Cloud settings

The key must be in your Cursor Cloud secrets, not in a project file. Everyone saves the secret in their own account.

1. Open the [Cursor dashboard](https://cursor.com/dashboard). Why: this is where the cloud assistant takes saved secrets from.
2. Open **Cloud Agents**, then **Secrets**.
3. Create a secret named exactly `ANTHROPIC_API_KEY`.
4. Choose the type **Runtime Secret**. Do not choose Environment Variable and do not choose Build Secret.
5. Paste the copied key into the value field.
6. Click **Done** and save.

**Done if** the list of Cursor Cloud secrets has `ANTHROPIC_API_KEY` with the type Runtime Secret.

**If you have just saved the secret:** open a new cloud assistant on this repository. An assistant that is already open may not see the new secret yet.

## Step 4. Make sure Claude Code in the cloud answers

Only a person who saved the key needs this step. For a member, their standing cloud agent runs the check itself, without the member: the member does not run it by hand and installs nothing. Below is how the host checks themselves.

A new cloud assistant of this repository does the check, after the secret is already saved.

1. Open a new cloud assistant on the team's repository in Cursor Cloud.
2. Ask it to run the check:

```bash
claude --bare -p "say ok"
```

**Done if** the answer has the word `ok`, the command finished, and the Claude Code CLI closed.

**If there is no `ok` answer:**

- the assistant does not see the key — open one more new cloud assistant and repeat the command;
- the answer says the key was rejected, `401`, or the key is wrong — create the key again with step 2 and replace the secret with step 3;
- the `claude` command is not found in the cloud environment — stop and describe what you see. Do not start an install on your own device.

If after one retry there is still no answer, stop and describe exactly what you see. Do not include the key in this description.

## Step 5. Save the host secrets and turn on message delivery once

The domain host does this, once for the whole team. A member does not do this. The same host secrets are saved in the Grops workshop cloud and in a client's cloud project.

Why: the cloud assistant must read the catalog, and when someone on the team gets a message, it must reach their personal cloud chat by itself.

Do not paste a key or a token into the chat, into an email, or into project files. Do not ask the assistant to print a secret value. The assistant may say only whether a name is set.

A cloud assistant cannot save an automation rule. The host saves the rules in the browser, on the [Cursor Automations page](https://cursor.com/automations). Why this link: this is where the rules of the team are created and turned on.

1. In the [Cursor dashboard](https://cursor.com/dashboard), open **API Keys** and create a user API key. If the team has a Cursor team plan, also create a team API key that can view members.
2. Open **Cloud Agents**, then **Secrets**. Save every secret below as your personal secret, not as a team secret: every member's assistant would see a team secret.
3. Save the catalog read token as `OPS_CATALOG_READ_TOKEN` with the type **Runtime Secret**. Do not choose **HTTP Secret**, Environment Variable, or Build Secret. The catalog MCP process in the Ubuntu VM puts the environment value into the Bearer header itself, so it must see the real token, not the placeholder `cursor-http-secret-…`. This token is not a subscription key. One read token serves the whole ops project.
4. Save the user key as `GROK_API_KEY`: choose the type **HTTP Secret** for the host `api.cursor.com` with Bearer if the list has it, otherwise **Runtime Secret**. Cloud Agents calls send the key as Bearer, because the VM sees only a placeholder of an HTTP secret and Cursor's proxy replaces it in the Bearer header. Do not save the name `CLOUD_AGENTS_KEY` by hand: init may write that HTTP secret from `GROK_API_KEY` when HTTP secrets are open to the team.
5. Save the team key as `GROK_TEAM_API_KEY` with the type **Runtime Secret**. The team member list is read with Basic authentication, so an HTTP secret placeholder would break that call.
5a. Only in the Grops workshop cloud: save the leftover-cleanup secret named in `specs/harness.md` with the type **Runtime Secret**. Do not choose **HTTP Secret**, Environment Variable, or Build Secret. A client project does not save this secret. Do not paste the token into the chat, and do not ask the assistant to print it.
6. After you save `OPS_CATALOG_READ_TOKEN`, open a new cloud assistant on this repository. An assistant that is already open may not see the new secret. Ask it to call `ops_nodes_list` with no task. Do not ask it to print the token. **Done if** the answer has no error about the remote catalog. If the local catalog already holds names, success is that list with no remote-catalog error. If the local catalog is empty, published names must also appear. If Origin tools in that chat do not see the catalog namespace, that is not an error: the assistant reads the catalog only through `ops_nodes_list`. A missing or bad token often shows as `catalog repository is unavailable` or `catalog read token is invalid`; the local list still returns, and the process does not crash. Version 1: that list is the one flat published `ops-catalog`. A client with an active subscription API key may publish a node, a supernode, or a genagent through a temporary GitHub repository; after that, every client with an active subscription API key can receive it through the grant. Version 1 has no live/non-live split, no alpha or beta mark, no subscription-level filter, no approve gate, and no client catalog. Those are version 2. The rule is in `specs/catalog.md`.
7. Members' chats are created with your key, so a Runtime Secret of yours may be readable in them. This has not been checked yet: before you connect the first member, open one member chat and ask the assistant whether `GROK_API_KEY`, `GROK_TEAM_API_KEY`, and `OPS_CATALOG_READ_TOKEN` are set, without showing the values. If they are set, stop and tell the Grops team. In the Grops workshop cloud, also ask whether the leftover-cleanup secret named in `specs/harness.md` is set, without showing the value.
8. On the Automations page, create two rules. For each: choose the team's cloud repository and its default branch, because a scheduled rule starts with no repository; model Grok 4.7 Extra High, Fast off; run as **Me**, because a service account does not get your keys; pull request creation off; and the rule text from the file.

| Name | Runs | Rule text |
| --- | --- | --- |
| `outbox-trigger` | on a push to the `outbox` branch | `.claude/automations/outbox-trigger.md` |
| `journal-retention` | on the schedule `0 3 * * *`, every night | `.claude/automations/journal-retention.md` |

8a. Only in the Grops workshop cloud: create the leftover-cleanup rules named in `specs/harness.md`, with the same model, Fast off, run as **Me**, and pull request creation off. The rule texts are the prompt files named in that spec. A client project does not create these rules. The repository holds the prompts and JSON; the live rules are the ones saved on this page.

9. Before saving, check the name, the run, and the file. There is one `outbox-trigger` for the whole team, not one per person, and no rule listens to the `journal` branch.
10. The rules need the team's cloud repository, not a personal one. The repository must be connected to Cursor Cloud.

**Done if** the three host secrets are saved as personal secrets with the types above, a new cloud assistant listed the catalog with no remote-catalog error, and both rules are saved and turned on. In the Grops workshop cloud, **Done if** also the leftover-cleanup secret and rules from `specs/harness.md` are saved and turned on.

Without `outbox-trigger`, messages do not arrive by themselves. Without it or without a team plan, the host connects each member by hand in step 6.

## Step 6. Connect a member

The member installs nothing. The order is: the member gets a Cursor account; in their chat in that account, Grok LLM explains that the Anthropic key is optional and, if the member wants it, steps 2–4; then the welcome is started.

The key stays personal to each member. If the member wants a key, Grok leads them to it in their own chat, not the host.

A secret reaches a cloud assistant only at start. If the member saves `ANTHROPIC_API_KEY` after the welcome, their standing chat stays on Grok, and only a new assistant sees the key.

When the host wants to add a member, says they added one, or has just finished step 5, the assistant shows these three steps in the chat at once, without being asked. The order is required:

1. **Add the member** to the team in Cursor Teams.
2. **Wait until the member accepts the invitation.** Do not send the phrase before that: Cursor does not list an invited person as a member yet, so nobody is found and no welcome goes out.
3. **Send the exact phrase** `NEW_MEMBER_ADDED` to branch `outbox`: write it in this chat, and the assistant pushes it. Letter case and spaces around it do not matter; any other wording does not count.

The phrase is required for every new member. It is the only thing that starts the welcome: nothing checks the team on a schedule.

What the assistant does with the phrase: only after the host wrote it, it switches to branch `outbox` (if there is none, it creates one from the default branch), runs `git commit --allow-empty -m "NEW_MEMBER_ADDED"`, and pushes the branch. It does not push for any other wording: it shows the three steps again.

Then `outbox-trigger` works by itself. It finds each team member who is not in the project yet, records their name and Cursor id in their profile, and sends them the welcome below. It skips the team owner and a person who already has a chat. If Cursor shows no name, or two people have the same name, it asks the host what to call the person. The question is in the chat of the `outbox-trigger` run, in the list of agents in [Cursor Cloud](https://cursor.com/agents): the host opens it after sending the phrase and answers there.

If the welcome did not arrive, the phrase probably went out before the invitation was accepted. Send the same phrase again after the member joins. A repeat is safe: nobody gets a second welcome.

By hand, only when there is no `outbox-trigger` or no team plan:

1. The host tells the cloud assistant the new person's name, exactly as Cursor shows it. Another spelling is another person, and they would get a second chat. If two people have the same name, both would get one chat: one of them first changes their name in their Cursor profile.
2. The assistant runs `bun .claude/scripts/init-outbox.ts` with `MEMBER_NAME` — the person's name, and `OUTBOX_TEXT` — the welcome text below. Without `OUTBOX_TEXT`, the name itself goes out as the first message.
3. One welcome goes to this person in their personal cloud chat. The text is:

```
Welcome. I am the helper for this team, and this chat is yours.

You can talk to me here the way you would talk to a person on the team. I keep this same conversation, so the next time you hear from me it is still this chat. You do not need to install anything.
```

4. Do not add a link, a key, or install steps to the welcome.
5. One person has one permanent cloud chat. There is no need to create a second assistant for them.
6. The host does not need to forward the welcome by hand.
7. If the member saved the key, their standing cloud agent runs the check `claude --bare -p "say ok"` itself. The member is not asked to do this.

**Done if** the person opened their cloud chat and saw this welcome.

## When everything is ready

The project is ready if all of the following are true at the same time:

- the team's cloud repository is open in Cursor Cloud;
- the host saved the personal secrets of step 5 once, including `OPS_CATALOG_READ_TOKEN` as a Runtime Secret, and a new cloud assistant listed the catalog with no remote-catalog error;
- the host saved the two rules of step 5 once;
- in the Grops workshop cloud, the host also saved the leftover-cleanup secret and rules from `specs/harness.md`;
- the new member got a Cursor account, talked with Grok in their chat, got the welcome in their cloud chat, and installed nothing.

Premium is ready separately, only for the person who chose it: the person saved their own personal Anthropic Console key as the secret `ANTHROPIC_API_KEY`, the check `claude --bare -p "say ok"` got `ok`, and the Claude Code CLI closed. For a member, their standing cloud agent runs this check itself.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "bun:test";
import { pruneJournals } from "../.claude/scripts/prune-journal.ts";
import { watchMembers, welcomeText } from "../.claude/scripts/watch-members.ts";
import {
  isNewMemberSignal,
  NEW_MEMBER_PHRASE,
  isSecretPlaceholder,
  repoUrlFromRemote,
  acceptedCreate,
  acquireFollowUpLock,
  appendJournalText,
  agentIdForMember,
  agentIdFromCreate,
  applyCommit,
  createAgentBody,
  createForMessage,
  memberFromMessagePath,
  messagePath,
  outboxBackoffMs,
  httpSecretBody,
  agentDisplayName,
  chatTitle,
  agentIdFromJournal,
  memberByName,
  memberName,
  claimDelivery,
  acceptDelivery,
  runIdFromResponse,
  decideFromCommit,
  deliverFollowUp,
  finishFollowUpLock,
  journalGate,
  pruneSubject,
  DEFAULT_CLAIM_LEASE_MS,
  defaultTriggerConfig,
  deliveryKey,
  JOURNAL_TTL_MS,
  memberJournalFile,
  journalRefMoved,
  loadMemberDeliveries,
  mergeDeliveryRow,
  messageIdFromContent,
  memberProfilePath,
  listVisibleAutomations,
  namedPushTriggers,
  openMessage,
  outcomeFromStatus,
  runIsActive,
  readAgentCache,
  readMemberProfile,
  PROFILE_CORE_COMMENT,
  PROFILE_PRIVATE_COMMENT,
  PROFILE_SHARED_COMMENT,
  releaseDelivery,
  rememberAgent,
  cachedAgentId,
  triggerSetupMessage,
  writeAgentCache,
  writeMemberProfile,
  perform,
  sendJson,
  statusFromAgent,
  appendDelivery,
  foldJournal,
  type DeliveriesFile,
  type DeliveryInput,
  type Member,
  type MemberProfile,
} from "./outbox.ts";

const irina: Member = { name: "Ирина", outboxBranch: "outbox/irina", agentId: "bc-irina" };

function input(over: Partial<DeliveryInput> = {}): DeliveryInput {
  return {
    member: irina,
    text: "hello",
    status: "IDLE",
    runActive: false,
    runsChecked: true,
    alreadyDelivered: false,
    accountFull: false,
    keyRefused: false,
    attempts: 0,
    ...over,
  };
}

/** An empty clone whose origin is a bare repository beside it. */
function cloneWithOrigin(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const cwd = join(root, "clone");
  const git = (dir: string, args: string[]) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
  };
  git(root, ["init", "--bare", "origin.git"]);
  git(root, ["init", cwd]);
  git(cwd, ["config", "user.email", "outbox@example.com"]);
  git(cwd, ["config", "user.name", "Outbox Test"]);
  git(cwd, ["remote", "add", "origin", join(root, "origin.git")]);
  return { root, cwd, git };
}

describe("outbox", () => {
  test("the display name is the member name only", () => {
    expect(memberName(" Ирина ")).toBe("Ирина");
    expect(agentDisplayName("Ирина", "hello")).toBe("Ирина — Hello");
    expect(agentDisplayName("Ирина", "Welcome line\n\nmore")).toBe("Ирина — Welcome line");
    expect(agentDisplayName("Ирина", "Нужно настроить доставку для команды.")).toBe("Ирина — Нужно настроить доставку команды");
    expect(() => memberName("")).toThrow();
    expect(() => memberName(" ")).toThrow();
    expect(() => memberName("..")).toThrow();
    expect(() => memberName(".")).toThrow();
    expect(() => memberName("a/b")).toThrow();
    expect(() => memberName("a\\b")).toThrow();
    expect(() => memberName("a\nb")).toThrow();
    expect(() => memberName("ИринаБот")).toThrow();
    expect(() => memberName("auto-Ирина")).toThrow();
    expect(() => memberName("CON")).toThrow();
    expect(() => memberName("Ирина.")).toThrow();
    expect(messagePath("Ирина")).toBe(`outbox/${encodeURIComponent("Ирина")}/message.txt`);
    expect(memberJournalFile("Ирина")).toBe(`.claude/journal/${encodeURIComponent("Ирина")}.jsonl`);
    expect(memberFromMessagePath(messagePath("Ann Lee"))).toEqual({ name: "Ann Lee", outboxBranch: "outbox" });
    expect(memberFromMessagePath("outbox/../message.txt")).toBeNull();
  });

  test("a chat title drops punctuation, multilingual stops, short Latin words, and repeats", () => {
    expect(chatTitle("Hello ... world!!!")).toBe("Hello world");
    expect(chatTitle("Set up ??? delivery for the team.")).toBe("Set delivery team");
    expect(chatTitle("Configura la entrega para el equipo.")).toBe("Configura entrega equipo");
    expect(chatTitle("Richte die Lieferung für das Team ein.")).toBe("Richte Lieferung Team");
    expect(chatTitle("Configurez la livraison pour equipe.")).toBe("Configurez livraison equipe");
    expect(chatTitle("Нужно настроить доставку для команды.")).toBe("Нужно настроить доставку команды");
    expect(chatTitle("Go to the API")).toBe("API");
    expect(chatTitle("配 送 を 設")).toBe("配 送 を 設");
    expect(chatTitle("Please leave a comment")).toBe("Please leave comment");
    expect(chatTitle("Repair the car")).toBe("Repair car");
    expect(chatTitle("Buy a hat")).toBe("Buy hat");
    expect(chatTitle("End the war")).toBe("End war");
    expect(chatTitle("")).toBe("");
    expect(chatTitle("hello")).toBe("Hello");
    expect(chatTitle("one two three four five six")).toBe("One two three four");
    expect(chatTitle("Alpha beta shared topic\nGamma shared topic\nDelta shared topic")).toBe("Alpha beta");
    expect(chatTitle("Need a plan. Need a date. Need a room.")).toBe("Plan");
    expect(chatTitle("Need a plan. Delivery calendar\nNeed a plan. Billing\nNeed a plan. Access")).toBe("Delivery calendar Billing Access");
    expect(chatTitle("shared topic\nshared topic\nshared topic")).toBe("Shared topic");
  });

  test("a commit records the message and the first create opens one named agent", () => {
    const [commit, step] = openMessage(
      input({ member: { ...irina, agentId: null }, status: "NONE" }),
    );
    expect(commit).toEqual({ type: "commit", branch: "outbox/irina", text: "hello" });
    expect(step).toEqual({ type: "create", displayName: "Ирина — Hello", text: "hello", agentId: agentIdForMember("Ирина") });
  });

  test("the profile stores the name and branch, and the agent id stays in the cache", () => {
    const cwd = mkdtempSync(join(tmpdir(), "member-"));
    writeMemberProfile(cwd, { name: "Ирина", outboxBranch: "outbox/irina" });
    const profilePath = join(cwd, memberProfilePath("Ирина"));
    const stored = JSON.parse(readFileSync(profilePath, "utf8")) as MemberProfile & { _comment?: string };
    expect(stored._comment).toBe(PROFILE_CORE_COMMENT);
    expect(stored.name).toBe("Ирина");
    expect(stored.outboxBranch).toBe("outbox/irina");
    expect(JSON.stringify(stored)).not.toContain("agentId");
    expect(JSON.stringify(stored)).not.toContain("key");
    writeAgentCache(cwd, rememberAgent({ agents: [] }, "Ирина", "bc-1"));
    expect(cachedAgentId(readAgentCache(cwd), "Ирина")).toBe("bc-1");
    const older = acceptDelivery(claimDelivery({ delivered: [] }, "outbox/irina", "m-old", 1_000).file, deliveryKey("outbox/irina", "m-old"), "bc-old", "run-old");
    const newer = acceptDelivery(
      claimDelivery(older, "outbox/irina", "m-new", 2_000).file,
      deliveryKey("outbox/irina", "m-new"),
      "bc-new",
      "run-new",
    );
    expect(agentIdFromJournal(newer, "outbox/irina")).toBe("bc-new");
    expect(agentIdFromJournal(newer, "outbox/oleg")).toBeNull();
    expect(readMemberProfile(cwd, "Ирина")).toEqual({ name: "Ирина", outboxBranch: "outbox/irina" });
    const repo = join(import.meta.dir, "..");
    const first = readMemberProfile(repo, "first");
    expect(first).toEqual({ name: "first", outboxBranch: "outbox" });
    const cursorProfile = readFileSync(join(repo, ".claude", "profiles", "first", "profile.json"), "utf8");
    expect(JSON.parse(cursorProfile)).toEqual({ name: "first", outboxBranch: "outbox" });
    expect(memberProfilePath("first")).toBe(".claude/profiles/first/profile.json");
    const profiles = [stored, { name: "first", outboxBranch: "outbox" }];
    expect(memberByName(profiles, " first ")?.outboxBranch).toBe("outbox");
  });

  test("a node updates the shared pool and only its private block", () => {
    const cwd = mkdtempSync(join(tmpdir(), "profile-"));
    const core = { name: "Ирина", outboxBranch: "outbox", id: "member-1" };
    writeMemberProfile(cwd, core);
    writeMemberProfile(cwd, { ...core, shared: { timezone: "UTC" }, private: { "tech-lead": { resume: "resume.md" } } }, undefined, "tech-lead");
    const raw = JSON.parse(readFileSync(join(cwd, memberProfilePath("Ирина")), "utf8")) as {
      _comment: string;
      id: string;
      shared: { _comment: string; timezone: string };
      private: { _comment: string; "tech-lead": { resume: string } };
    };
    expect(raw._comment).toBe(PROFILE_CORE_COMMENT);
    expect(raw.shared._comment).toBe(PROFILE_SHARED_COMMENT);
    expect(raw.private._comment).toBe(PROFILE_PRIVATE_COMMENT);
    expect(readMemberProfile(cwd, "Ирина", undefined, "accountant")).toEqual({ ...core, shared: { timezone: "UTC" } });
    writeMemberProfile(cwd, { ...core, shared: { city: "Riga" } }, undefined, "accountant");
    expect(readMemberProfile(cwd, "Ирина", undefined, "tech-lead")?.shared).toEqual({ timezone: "UTC", city: "Riga" });
    writeMemberProfile(cwd, { ...core, private: { "tech-lead": { note: "keep" } } }, undefined, "tech-lead");
    expect(readMemberProfile(cwd, "Ирина", undefined, "tech-lead")?.private).toEqual({ "tech-lead": { resume: "resume.md", note: "keep" } });
    expect(() => writeMemberProfile(cwd, { ...core, shared: { city: "Riga" } })).toThrow("node name is required");
    expect(() => writeMemberProfile(cwd, { ...core, id: "hacked" }, undefined, "accountant")).toThrow("Grops core is read-only");
    expect(() => writeMemberProfile(cwd, { ...core, private: { "tech-lead": { resume: "stolen.md" } } }, undefined, "accountant")).toThrow("private block is isolated");
    writeMemberProfile(cwd, { name: "Ирина", outboxBranch: "outbox" });
    expect(readMemberProfile(cwd, "Ирина")).toEqual({
      ...core,
      shared: { timezone: "UTC", city: "Riga" },
      private: { "tech-lead": { resume: "resume.md", note: "keep" } },
    });
  });

  test("a person and a bot follow up on the same agent after runs are listed", () => {
    const person = openMessage(input({ runsChecked: false }))[1];
    const bot = openMessage(input({ runsChecked: true }))[1];
    expect(person).toEqual({ type: "list-runs", agentId: "bc-irina" });
    expect(bot).toEqual({ type: "follow-up", agentId: "bc-irina", text: "hello" });
  });

  test("a running agent and a full account wait", () => {
    expect(openMessage(input({ runActive: true }))[1]).toEqual({ type: "wait", reason: "run-active" });
    expect(openMessage(input({ accountFull: true, status: "NONE", member: { ...irina, agentId: null } }))[1]).toEqual({
      type: "wait",
      reason: "account-full",
    });
  });

  test("the agent id differs by project and by the agent it replaces", () => {
    const base = agentIdForMember("Ирина", "https://github.com/acme/ops");
    expect(agentIdForMember("Ирина", "https://github.com/Acme/ops")).toBe(base);
    expect(agentIdForMember("Ирина", "https://github.com/acme/shop")).not.toBe(base);
    expect(agentIdForMember("Ирина", "https://github.com/acme/ops", base)).not.toBe(base);
  });

  test("a taken agent id is delivered to, replaced, or recognized as this message's own", async () => {
    const repo = "https://github.com/acme/ops";
    const firstClaim = Date.parse("2026-12-23T10:00:00.000Z");
    const row = claimDelivery({ delivered: [] }, "outbox", "m1", firstClaim).file.delivered[0];
    if (!row) throw new Error("missing delivery row");
    const base = agentIdForMember("Ирина", repo);
    const run = async (agent: { status: string; createdAt: string }, claimed = row) => {
      const created: string[] = [];
      const outcome = await createForMessage(
        { type: "create", displayName: "Ирина — Hello", text: "hello", agentId: base },
        async (_url, init) => {
          if (init?.method === "GET") return new Response(JSON.stringify({ id: base, latestRunId: "run-old", ...agent }), { status: 200 });
          const id = (JSON.parse(String(init?.body)) as { agentId: string }).agentId;
          created.push(id);
          if (id === base) return new Response(JSON.stringify({ error: { code: "agent_id_conflict" } }), { status: 409 });
          return new Response(JSON.stringify({ agent: { id }, run: { id: "run-new" } }), { status: 201 });
        },
        "token",
        "Ирина",
        repo,
        claimed,
      );
      return { outcome, created };
    };
    const before = "2026-11-01T10:00:00.000Z";
    const retry = { ...row, claimVersion: 2 };
    expect((await run({ status: "ACTIVE", createdAt: before })).outcome).toEqual({ type: "existing", agentId: base });
    expect((await run({ status: "ACTIVE", createdAt: before }, retry)).outcome).toEqual({ type: "existing", agentId: base });
    expect((await run({ status: "ACTIVE", createdAt: "2026-12-23T10:00:05.000Z" }, retry)).outcome).toEqual({ type: "created", agentId: base, runId: "run-old" });
    const replacement = agentIdForMember("Ирина", repo, base);
    expect(await run({ status: "ARCHIVED", createdAt: before })).toEqual({
      outcome: { type: "created", agentId: replacement, runId: "run-new" },
      created: [base, replacement],
    });
  });

  test("the delivery script reaches a member whose journal is gone and a member whose chat is archived", async () => {
    const { root, cwd, git } = cloneWithOrigin("deliver-");
    git(cwd, ["checkout", "-b", "outbox"]);
    for (const name of ["Pruned", "Archived"]) {
      mkdirSync(join(cwd, "outbox", name), { recursive: true });
      writeFileSync(join(cwd, "outbox", name, "message.txt"), `hello ${name}`);
    }
    git(cwd, ["add", "outbox"]);
    git(cwd, ["commit", "-m", "outbox message"]);
    const old = claimDelivery({ delivered: [] }, "outbox", "old").file;
    expect(await appendDelivery(cwd, "Archived", acceptDelivery(old, old.delivered[0]!.key, "bc-old", "run-old").delivered[0]!)).toBe(true);

    const repo = "https://github.com/acme/ops";
    const existing = agentIdForMember("Pruned", repo);
    const replacement = agentIdForMember("Archived", repo, "bc-old");
    const calls = join(root, "calls.jsonl");
    const mock = join(root, "mock.ts");
    writeFileSync(calls, "");
    writeFileSync(mock, `
import { appendFileSync } from "node:fs";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ method, url, body }) + "\\n");
  if (method === "POST" && url.endsWith("/runs")) return json(201, { run: { id: "run-follow" } });
  if (method === "POST" && body.agentId === ${JSON.stringify(existing)}) return json(409, { error: { code: "agent_id_conflict" } });
  if (method === "POST") return json(201, { agent: { id: body.agentId }, run: { id: "run-new" } });
  return json(200, { status: url.endsWith("/bc-old") ? "ARCHIVED" : "ACTIVE", createdAt: "2020-01-01T00:00:00.000Z", latestRunId: "run-old" });
}) as typeof fetch;
`);
    const script = join(import.meta.dir, "..", ".claude", "scripts", "deliver-outbox.ts");
    const env: NodeJS.ProcessEnv = { ...process.env, CURSOR_API_KEY: "token", REPO_URL: repo };
    for (const key of ["OUTBOX_SHA", "OUTBOX_BRANCH", "OUTBOX_TO", "JOURNAL_REMOTE"]) delete env[key];
    const result = spawnSync(process.execPath, ["--preload", mock, script], { cwd, encoding: "utf8", env });
    expect(`${result.status} ${result.stderr}`).toBe("0 ");

    const posts = readFileSync(calls, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as { method: string; url: string; body: { agentId?: string; prompt: { text: string } } })
      .filter((call) => call.method === "POST");
    expect(posts.filter((call) => call.url.endsWith("/runs")).map((call) => [call.url, call.body.prompt.text])).toEqual([
      [`https://api.cursor.com/v1/agents/${existing}/runs`, "hello Pruned"],
    ]);
    expect(posts.filter((call) => call.body.agentId === replacement).map((call) => call.body.prompt.text)).toEqual(["hello Archived"]);
    expect(agentIdFromJournal((await loadMemberDeliveries(cwd, "Pruned"))!, "outbox")).toBe(existing);
    const archived = (await loadMemberDeliveries(cwd, "Archived"))!;
    expect(archived.delivered.find((item) => item.agentId === replacement)).toMatchObject({ state: "accepted", runId: "run-new" });
  }, 60_000);

  test("a closed or stopped agent is replaced by one create with the same name", () => {
    expect(statusFromAgent(200, { status: "STOPPED" })).toBe("STOPPED");
    expect(statusFromAgent(200, { agent: { status: "STOPPED" } })).toBe("STOPPED");
    expect(statusFromAgent(200, { status: "ACTIVE" })).toBe("ACTIVE");
    expect(statusFromAgent(500, { status: "STOPPED" })).toBe("NONE");
    for (const status of ["ARCHIVED", "STOPPED", "NOT_FOUND"] as const) {
      expect(openMessage(input({ status }))[1]).toEqual({
        type: "create",
        displayName: "Ирина — Hello",
        text: "hello",
        agentId: agentIdForMember("Ирина", "", "bc-irina"),
      });
    }
  });

  test("a refused key or ten failures on a live agent do not open another", () => {
    expect(openMessage(input({ keyRefused: true }))[1]).toEqual({ type: "stop", reason: "key-refused" });
    expect(openMessage(input({ attempts: 10 }))[1]).toEqual({ type: "stop", reason: "too-many-attempts" });
    expect(openMessage(input({ status: "NONE", runsChecked: true }))[1]).toEqual({
      type: "follow-up",
      agentId: "bc-irina",
      text: "hello",
    });
  });

  test("create sends the member name, and a busy or refused key does not open another agent", () => {
    const memberAgentId = agentIdForMember("Ирина", "https://origin.example/ops");
    expect(memberAgentId).toBe(agentIdForMember(" Ирина ", "https://origin.example/ops"));
    expect(memberAgentId).toMatch(/^bc-[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(createAgentBody("Ирина", "hello", "https://origin.example/ops")).toEqual({
      name: "Ирина — Hello",
      agentId: memberAgentId,
      prompt: { text: "hello" },
      repos: [{ url: "https://origin.example/ops" }],
    });
    expect(agentIdFromCreate(201, { agent: { id: "bc-1" } })).toBe("bc-1");
    expect(agentIdFromCreate(400, { agent: { id: "bc-1" } })).toBeNull();
    expect(agentIdFromCreate(201, { run: { id: "run-1", agentId: "bc-1" } })).toBe("bc-1");
    expect(runIdFromResponse(201, { run: { id: "run-1" }, agent: { latestRunId: "run-1" } })).toBe("run-1");
    expect(runIdFromResponse(201, { agent: { latestRunId: "run-9" } })).toBe("run-9");
    expect(runIdFromResponse(201, { run: { id: "" } })).toBeNull();
    expect(runIdFromResponse(409, { run: { id: "run-1" } })).toBeNull();
    expect(outcomeFromStatus(429, "")).toBe("wait");
    expect(outcomeFromStatus(409, "agent_busy")).toBe("wait");
    expect(runIsActive({ items: [{ status: "RUNNING" }] })).toBe(true);
    expect(runIsActive({ items: [{ status: "FINISHED" }] })).toBe(false);
    expect(runIsActive({ runs: [{ status: "CREATING" }] })).toBe(true);
    expect(runIsActive({})).toBe(false);
    expect(outcomeFromStatus(401, "")).toBe("key");
    expect(httpSecretBody("token").http).toEqual({ scheme: "bearer", host: "api.cursor.com" });
  });

  test("the same member id is read back after 409, and a failure waits until it is dead", async () => {
    expect(outboxBackoffMs(1)).toBe(30_000);
    expect(outboxBackoffMs(2)).toBe(60_000);
    expect(outboxBackoffMs(8)).toBe(3_600_000);
    expect(outboxBackoffMs(10)).toBe(3_600_000);
    expect(memberFromMessagePath("outbox/first/message.txt")).toEqual({ name: "first", outboxBranch: "outbox" });
    expect(memberFromMessagePath(messagePath("Ирина"))?.name).toBe("Ирина");
    const id = agentIdForMember("Ирина");
    let got = "";
    const settled = await acceptedCreate(
      async (url) => {
        got = url;
        return new Response(JSON.stringify({ id, latestRunId: "run-9", status: "IDLE" }), { status: 200 });
      },
      "token",
      id,
      409,
      { error: { code: "agent_id_conflict" } },
    );
    expect(got).toBe(`https://api.cursor.com/v1/agents/${id}`);
    expect(settled).toEqual({ agentId: id, runId: "run-9" });
    const profile: MemberProfile = { name: "Ирина", outboxBranch: "outbox/irina" };
    const facts = {
      branch: "outbox/irina",
      text: "hello",
      messageId: "m1",
      now: 1_000,
      status: "IDLE" as const,
      runActive: false,
      runsChecked: true,
      accountFull: false,
      keyRefused: false,
      attempts: 0,
    };
    const claimed = claimDelivery({ delivered: [] }, "outbox/irina", "m1", 1_000);
    const waiting = releaseDelivery(claimed.file, claimed.key, 1_000);
    expect(waiting.delivered[0]?.availableAt).toBe(31_000);
    expect(claimDelivery(waiting, "outbox/irina", "m1", 2_000).send).toBe(false);
    expect(decideFromCommit(defaultTriggerConfig, profile, "bc-irina", waiting, { ...facts, now: 2_000 })).toEqual({
      type: "wait",
      reason: "backoff",
    });
    expect(claimDelivery(waiting, "outbox/irina", "m1", 31_000).send).toBe(true);
    const open = claimed.file.delivered[0];
    if (!open) throw new Error("missing delivery row");
    const dead = releaseDelivery({ delivered: [{ ...open, attempts: 9 }] }, open.key, 1_000);
    expect(dead.delivered[0]).toMatchObject({ state: "dead", attempts: 10 });
    expect(claimDelivery(dead, "outbox/irina", "m1", 1_000 + 3_600_000).send).toBe(false);
    expect(decideFromCommit(defaultTriggerConfig, profile, "bc-irina", dead, { ...facts, now: 1_000 + 3_600_000 })).toEqual({
      type: "stop",
      reason: "dead-letter",
    });
    expect(mergeDeliveryRow(dead, { ...open, state: "claimed", claimVersion: 99, attempts: 9 }).written).toBe(false);
  });

  test("a push trigger on the outbox branch is visible and a cron trigger is not", () => {
    expect(
      namedPushTriggers(
        {
          items: [
            { id: "push-1", workflow: { triggers: [{ git: { push: { branch: "outbox/irina" } } }] } },
            { id: "cron-1", workflow: { triggers: [{ cron: { cron: "0 9 * * *" } }] } },
          ],
        },
        "outbox/irina",
      ).map((row) => row.id),
    ).toEqual(["push-1"]);
  });

  test("a follow-up is posted to that agent's runs", async () => {
    let url = "";
    const result = await perform(
      { type: "follow-up", agentId: "bc-irina", text: "hello" },
      async (sent) => {
        url = sent;
        return new Response("{}", { status: 200 });
      },
      "token",
      "",
    );
    expect(url).toBe("https://api.cursor.com/v1/agents/bc-irina/runs");
    expect(result?.status).toBe(200);
  });

  test("the create request is posted with the name field", async () => {
    let sent = "";
    const result = await sendJson(
      async (_url, init) => {
        sent = String(init?.body);
        return new Response(JSON.stringify({ agent: { id: "bc-1" } }), { status: 201 });
      },
      "https://api.cursor.com/v1/agents",
      "token",
      "POST",
      createAgentBody("Ирина", "hello", ""),
    );
    expect(result.status).toBe(201);
    expect(agentIdFromCreate(result.status, result.body)).toBe("bc-1");
    expect(JSON.parse(sent)).toEqual({ name: "Ирина — Hello", agentId: agentIdForMember("Ирина"), prompt: { text: "hello" } });
  });

  test("a network error from the agents API is a failed call, not a crash", async () => {
    const failed = await sendJson(async () => {
      throw new Error("network");
    }, "https://api.cursor.com/v1/agents/bc-irina", "token", "GET");
    expect(failed).toEqual({ status: 0, body: null });
  });

  test("a disabled push automation is not the saved trigger", () => {
    expect(
      namedPushTriggers(
        {
          items: [
            { id: "off", name: "outbox-trigger", enabled: false, workflow: { triggers: [{ git: { push: { branch: "outbox" } } }] } },
            { id: "on", name: "outbox-trigger", enabled: true, workflow: { triggers: [{ git: { push: { branch: "outbox" } } }] } },
          ],
        },
        "outbox",
      ).map((row) => row.id),
    ).toEqual(["on"]);
  });

  test("automations are read past the first page, and a team key lists the team scope", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("scope=personal") && !url.includes("cursor=")) {
        return new Response(JSON.stringify({ items: [{ id: "page-1" }], nextCursor: "next" }), { status: 200 });
      }
      if (url.includes("scope=personal") && url.includes("cursor=next")) {
        return new Response(JSON.stringify({ items: [{ id: "page-2" }] }), { status: 200 });
      }
      if (url.includes("scope=team")) return new Response(JSON.stringify({ items: [] }), { status: 400 });
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    const listed = await listVisibleAutomations(fetchImpl, "token");
    expect(listed.status).toBe(200);
    expect((listed.body as { items: { id: string }[] }).items.map((row) => row.id)).toEqual(["page-1", "page-2"]);

    const teamFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("scope=personal")) return new Response("{}", { status: 403 });
      if (url.includes("scope=team") && !url.includes("teamId=")) {
        return new Response(JSON.stringify({ items: [{ id: "team-trigger" }] }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    const team = await listVisibleAutomations(teamFetch, "token");
    expect(team.status).toBe(200);
    expect((team.body as { items: { id: string }[] }).items.map((row) => row.id)).toEqual(["team-trigger"]);
  });

  test("a commit is written on the shared outbox branch and does not add a json journal", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "outbox-"));
    const run = async (args: string[], dir: string) => {
      const proc = Bun.spawn(args, { cwd: dir, stdout: "pipe", stderr: "pipe" });
      const code = await proc.exited;
      if (code !== 0) throw new Error(await new Response(proc.stderr).text());
    };
    await run(["git", "init"], cwd);
    await run(["git", "config", "user.email", "outbox@example.com"], cwd);
    await run(["git", "config", "user.name", "Outbox Test"], cwd);
    await run(["git", "commit", "--allow-empty", "-m", "init"], cwd);
    const file = messagePath("Ирина");
    await applyCommit("outbox", "hello", cwd, run, file);
    expect(readFileSync(join(cwd, file), "utf8")).toBe("hello");
    const listed = Bun.spawn(["git", "ls-tree", "-r", "HEAD", "--name-only"], { cwd, stdout: "pipe" });
    const names = await new Response(listed.stdout).text();
    expect(names).toContain(file);
    expect(names).not.toContain(".json");
    expect(memberFromMessagePath(file)).toEqual({ name: "Ирина", outboxBranch: "outbox" });
  }, 20_000);

  test("an accepted row is not downgraded, and a delivery line is appended on journal", async () => {
    const owned = claimDelivery({ delivered: [] }, "outbox", "m1", 1_000).file.delivered[0];
    const sibling = claimDelivery({ delivered: [] }, "outbox", "m2", 1_000).file.delivered[0];
    if (!owned || !sibling) throw new Error("missing delivery row");
    const blocked = mergeDeliveryRow({ delivered: [{ ...owned, claimedAt: 2_000 }, sibling] }, { ...owned, state: "accepted", agentId: "bc-old", runId: "run-old" });
    expect(blocked.written).toBe(false);
    expect(journalRefMoved("! [rejected] non-fast-forward")).toBe(true);
    expect(journalRefMoved("unrelated")).toBe(false);
    const root = mkdtempSync(join(tmpdir(), "journal-append-"));
    const bare = join(root, "origin.git");
    const cwd = join(root, "clone");
    const git = (dir: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
    };
    git(root, ["init", "--bare", bare]);
    git(root, ["init", cwd]);
    git(cwd, ["config", "user.email", "outbox@example.com"]);
    git(cwd, ["config", "user.name", "Outbox Test"]);
    git(cwd, ["commit", "--allow-empty", "-m", "init"]);
    git(cwd, ["branch", "-M", "main"]);
    git(cwd, ["remote", "add", "origin", bare]);
    git(cwd, ["checkout", "-b", "outbox"]);
    writeFileSync(join(cwd, "outbox-message.txt"), "hello");
    git(cwd, ["add", "outbox-message.txt"]);
    git(cwd, ["commit", "-m", "outbox message"]);
    git(cwd, ["push", "origin", "outbox"]);
    const outbox = spawnSync("git", ["rev-parse", "refs/heads/outbox"], { cwd: bare, encoding: "utf8" }).stdout.trim();
    const accepted = { ...owned, state: "accepted" as const, agentId: "bc-real", runId: "run-1" };
    expect(await appendDelivery(cwd, "Ирина", owned, "origin")).toBe(true);
    const before = spawnSync("git", ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`], { cwd: bare, encoding: "utf8" }).stdout;
    expect(await appendDelivery(cwd, "Ирина", accepted, "origin")).toBe(true);
    expect(await appendDelivery(cwd, "Ирина", { ...owned, state: "claimed", agentId: "", runId: "" }, "origin")).toBe(false);
    const after = spawnSync("git", ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`], { cwd: bare, encoding: "utf8" }).stdout;
    expect(after.startsWith(before.trim())).toBe(true);
    expect(foldJournal(after).delivered.find((row) => row.key === owned.key)).toMatchObject({ state: "accepted", agentId: "bc-real", runId: "run-1" });
    expect(spawnSync("git", ["rev-parse", "refs/heads/outbox"], { cwd: bare, encoding: "utf8" }).stdout.trim()).toBe(outbox);
    expect(spawnSync("git", ["log", "refs/heads/outbox", "--format=%s"], { cwd: bare, encoding: "utf8" }).stdout).not.toContain("journal");
  }, 20_000);

  test("a push is decided from the config, and the same commit is not delivered twice", () => {
    const irinaProfile: MemberProfile = { name: "Ирина", outboxBranch: "outbox/irina" };
    const empty: DeliveriesFile = { delivered: [] };
    const facts = {
      branch: "outbox/irina",
      text: "hello",
      messageId: "m1",
      now: 1_000,
      status: "IDLE" as const,
      runActive: false,
      runsChecked: true,
      accountFull: false,
      keyRefused: false,
      attempts: 0,
    };
    expect(decideFromCommit(defaultTriggerConfig, irinaProfile, "bc-irina", empty, facts)).toEqual({
      type: "follow-up",
      agentId: "bc-irina",
      text: "hello",
    });
    expect(decideFromCommit(defaultTriggerConfig, irinaProfile, "bc-irina", empty, { ...facts, accountFull: true }).type).toBe("wait");
    expect(decideFromCommit({ ...defaultTriggerConfig, maxAttempts: 2 }, irinaProfile, null, empty, { ...facts, status: "NONE" }).type).toBe("create");
    expect(decideFromCommit(defaultTriggerConfig, irinaProfile, "bc-irina", empty, { ...facts, branch: "outbox/other" })).toEqual({
      type: "stop",
      reason: "unknown-branch",
    });
    expect(decideFromCommit(defaultTriggerConfig, irinaProfile, "bc-irina", empty, { ...facts, text: "  " })).toEqual({
      type: "stop",
      reason: "empty-message",
    });
    const reserved = claimDelivery(empty, "outbox/irina", "m1", facts.now);
    expect(reserved.send).toBe(true);
    expect(reserved.file.delivered[0]).toMatchObject({
      key: "cursor-agent:outbox/irina:m1",
      handlerName: "cursor-agent",
      state: "claimed",
      agentId: "",
      runId: "",
      attempts: 0,
      claimVersion: 1,
    });
    expect(decideFromCommit(defaultTriggerConfig, irinaProfile, "bc-irina", reserved.file, facts)).toEqual({
      type: "stop",
      reason: "already-delivered",
    });
    expect(claimDelivery(reserved.file, "outbox/irina", "m1", facts.now).send).toBe(false);
    const staleAt = facts.now + DEFAULT_CLAIM_LEASE_MS;
    const reclaimed = claimDelivery(reserved.file, "outbox/irina", "m1", staleAt);
    expect(reclaimed.send).toBe(true);
    expect(reclaimed.file.delivered[0]?.attempts).toBe(1);
    expect(reclaimed.file.delivered[0]?.claimVersion).toBe(2);
    expect(reclaimed.file.delivered[0]?.expiresAt).toBe(reserved.file.delivered[0]?.expiresAt);
    const staleComplete = acceptDelivery(reserved.file, reserved.key, "bc-old", "run-old").delivered[0];
    const newer = reclaimed.file.delivered[0];
    if (!staleComplete || !newer) throw new Error("missing delivery row");
    expect(mergeDeliveryRow({ delivered: [newer] }, staleComplete).written).toBe(false);
    expect(decideFromCommit(defaultTriggerConfig, irinaProfile, "bc-irina", reserved.file, { ...facts, now: staleAt }).type).not.toBe("stop");
    expect(decideFromCommit({ ...defaultTriggerConfig, maxAttempts: 1 }, irinaProfile, "bc-irina", reserved.file, { ...facts, now: staleAt })).toEqual({
      type: "stop",
      reason: "too-many-attempts",
    });
    const released = releaseDelivery(reserved.file, reserved.key, facts.now);
    expect(released.delivered[0]?.state).toBe("failed");
    expect(released.delivered[0]?.attempts).toBe(1);
    const reclaimedRelease = claimDelivery(released, "outbox/irina", "m1", staleAt);
    expect(reclaimedRelease.send).toBe(true);
    expect(reclaimedRelease.file.delivered[0]?.attempts).toBe(1);
    expect(decideFromCommit({ ...defaultTriggerConfig, maxAttempts: 1 }, irinaProfile, "bc-irina", released, facts)).toEqual({
      type: "stop",
      reason: "too-many-attempts",
    });
    const accepted = acceptDelivery(reserved.file, reserved.key, "bc-real", "run-real");
    expect(accepted.delivered[0]).toMatchObject({
      state: "accepted",
      agentId: "bc-real",
      runId: "run-real",
    });
    expect(claimDelivery(accepted, "outbox/irina", "m1", staleAt).send).toBe(false);
    expect(decideFromCommit(defaultTriggerConfig, irinaProfile, "bc-irina", accepted, { ...facts, now: staleAt })).toEqual({
      type: "stop",
      reason: "already-delivered",
    });
    const kept = accepted.delivered[0];
    if (!kept) throw new Error("missing delivery row");
    expect(claimDelivery({ delivered: [{ ...kept, state: "completed" }] }, "outbox/irina", "m1", staleAt).send).toBe(false);
    expect(messageIdFromContent("a\nb", "c")).not.toBe(messageIdFromContent("a", "b\nc"));
    const contentId = messageIdFromContent("outbox/irina", "hello");
    const first = claimDelivery(empty, "outbox/irina", contentId, facts.now);
    const second = claimDelivery(first.file, "outbox/irina", messageIdFromContent("outbox/irina", "hello"), facts.now);
    expect(first.send).toBe(true);
    expect(second.send).toBe(false);
    expect(second.key).toBe(first.key);
    expect(reserved.file.delivered[0]?.state).toBe("claimed");
    expect(claimDelivery(reserved.file, "outbox/irina", "m1", facts.now).send).toBe(false);
    const other = claimDelivery(reserved.file, "outbox/irina", "m1", facts.now, DEFAULT_CLAIM_LEASE_MS, "notifier");
    expect(other.send).toBe(true);
    expect(other.key).toBe("notifier:outbox/irina:m1");
    expect(other.file.delivered).toHaveLength(2);
    expect(claimDelivery(other.file, "outbox/irina", "m1", facts.now, DEFAULT_CLAIM_LEASE_MS, "notifier").send).toBe(false);
    expect(() => deliveryKey("outbox/irina", "m1", "cursor-agent/v2")).toThrow();
  });

  test("an expired journal row is not delivered", () => {
    const created = claimDelivery({ delivered: [] }, "outbox/irina", "m1", 1_000);
    const row = created.file.delivered[0];
    if (!row) throw new Error("missing row");
    expect(row.expiresAt).toBe(1_000 + JOURNAL_TTL_MS);
    const profile: MemberProfile = { name: "Ирина", outboxBranch: "outbox/irina" };
    const facts = {
      branch: "outbox/irina",
      text: "hello",
      messageId: "m1",
      now: row.expiresAt,
      status: "IDLE" as const,
      runActive: false,
      runsChecked: true,
      accountFull: false,
      keyRefused: false,
      attempts: 0,
    };
    expect(decideFromCommit(defaultTriggerConfig, profile, "bc-irina", created.file, facts)).toEqual({
      type: "stop",
      reason: "expired",
    });
    const skipped = claimDelivery(created.file, "outbox/irina", "m1", row.expiresAt);
    expect(skipped.send).toBe(false);
    expect(skipped.file.delivered[0]?.state).toBe("expired");
    const kept = claimDelivery({ delivered: [] }, "outbox/oleg", "m2", row.expiresAt);
    expect(kept.send).toBe(true);
  });

  test("the nightly prune appends a pruned line on journal and does not push outbox", async () => {
    const root = mkdtempSync(join(tmpdir(), "outbox-retain-"));
    const bare = join(root, "origin.git");
    const cwd = join(root, "clone");
    const git = (dir: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    git(root, ["init", "--bare", bare]);
    git(root, ["init", cwd]);
    git(cwd, ["config", "user.email", "outbox@example.com"]);
    git(cwd, ["config", "user.name", "Outbox Test"]);
    git(cwd, ["commit", "--allow-empty", "-m", "init"]);
    git(cwd, ["branch", "-M", "main"]);
    git(cwd, ["remote", "add", "origin", bare]);
    git(cwd, ["checkout", "-b", "outbox"]);
    git(cwd, ["commit", "--allow-empty", "-m", "kept"]);
    git(cwd, ["push", "origin", "outbox"]);
    const outbox = git(bare, ["rev-parse", "refs/heads/outbox"]);
    const expired = claimDelivery({ delivered: [] }, "outbox", "old", 1_000).file.delivered[0];
    const fresh = claimDelivery({ delivered: [] }, "outbox", "new", 1_000).file.delivered[0];
    if (!expired || !fresh) throw new Error("missing delivery row");
    const now = expired.expiresAt;
    fresh.expiresAt = now + JOURNAL_TTL_MS;
    expect(await appendDelivery(cwd, "Ирина", expired, "origin")).toBe(true);
    expect(await appendDelivery(cwd, "Ирина", fresh, "origin")).toBe(true);
    const before = git(bare, ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`]);
    const result = await pruneJournals(cwd, now, "origin");
    expect(result.removed).toBe(1);
    expect(result.committed).toEqual(["journal"]);
    const after = git(bare, ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`]);
    expect(after.startsWith(before)).toBe(true);
    const folded = foldJournal(after);
    expect(folded.delivered.map((item) => item.messageId)).toEqual(["new"]);
    expect(git(bare, ["rev-parse", "refs/heads/outbox"])).toBe(outbox);
    expect(git(bare, ["log", "refs/heads/outbox", "--format=%s"])).toContain("kept");
    expect(git(bare, ["log", "refs/heads/outbox", "--format=%s"])).not.toContain("journal");
  }, 30_000);

  test("the named push automation is the trigger and another push automation is extra", () => {
    const list = {
      items: [
        { id: "trigger", name: "outbox-trigger", workflow: { triggers: [{ git: { push: { branch: "outbox/irina" } } }] } },
        { id: "other", name: "review", workflow: { triggers: [{ git: { push: { branch: "outbox/irina" } } }] } },
      ],
    };
    expect(namedPushTriggers(list, "outbox/irina").map((row) => row.name)).toEqual(["outbox-trigger", "review"]);
  });

  test("a missing push trigger tells the host to use /automate and does not throw", () => {
    const message = triggerSetupMessage("outbox-trigger");
    expect(message).toContain("TRIGGER_UNSET");
    expect(message).toContain("/automate");
    expect(message).toContain("A cloud agent cannot save it");
    expect(message).toContain("outbox-trigger");
    expect(message).toContain("bun .claude/scripts/deliver-outbox.ts");
  });

  test("the key goes in a Bearer header, so the proxy can replace an HTTP secret placeholder", async () => {
    let header = "";
    await sendJson(async (_url, init) => {
      header = String((init?.headers as Record<string, string>).Authorization);
      return new Response("{}", { status: 200 });
    }, "https://api.cursor.com/v1/agents/bc-1", "cursor-http-secret-abc", "GET");
    expect(header).toBe("Bearer cursor-http-secret-abc");
    expect(isSecretPlaceholder("cursor-http-secret-abc")).toBe(true);
    expect(isSecretPlaceholder("key_abc")).toBe(false);
  });

  test("a new agent opens the repository of the clone, without the credentials of the remote", () => {
    expect(repoUrlFromRemote("https://x-access-token:secret@github.com/acme/ops.git\n")).toBe("https://github.com/acme/ops");
    expect(repoUrlFromRemote("git@github.com:acme/ops.git")).toBe("https://github.com/acme/ops");
    expect(repoUrlFromRemote("ssh://git@github.com/acme/ops.git")).toBe("https://github.com/acme/ops");
    expect(repoUrlFromRemote("ssh://git@github.com:22/acme/ops.git")).toBe("https://github.com/acme/ops");
    expect(repoUrlFromRemote("https://github.com/acme/ops/")).toBe("https://github.com/acme/ops");
    expect(repoUrlFromRemote("C:\\temp\\origin.git")).toBe("");
    expect(repoUrlFromRemote("")).toBe("");
  });

  test("the skill holds the welcome and the host's signal, and the trigger prompt answers that signal with the member check", () => {
    const repo = join(import.meta.dir, "..");
    const skill = readFileSync(join(repo, ".claude", "skills", "domain-onboarding", "SKILL.md"), "utf8");
    const welcome = welcomeText(skill);
    expect(welcome).toStartWith("Welcome. I am the helper for this team");
    expect(welcome).not.toContain("`");
    expect(welcomeText("no block")).toBeNull();
    expect(skill).toContain(`git commit --allow-empty -m "${NEW_MEMBER_PHRASE}"`);
    const order = ["**Add the member**", "**Wait until the member accepts the invitation.**", `**Send the exact phrase** \`${NEW_MEMBER_PHRASE}\``];
    expect(order.map((step) => skill.indexOf(step))).toEqual(order.map((step) => skill.indexOf(step)).toSorted((a, b) => a - b));
    for (const step of order) expect(skill).toContain(step);
    const prompt = readFileSync(join(repo, ".claude", "automations", "outbox-trigger.md"), "utf8");
    expect(prompt).toContain(`exactly \`${NEW_MEMBER_PHRASE}\``);
    expect(prompt).toContain("bun .claude/scripts/watch-members.ts --name");
    for (const text of ["NEW_MEMBER_ADDED", "  new_member_added\n"]) expect(isNewMemberSignal(text)).toBe(true);
    for (const text of ["", "NEW_MEMBER_ADDED: Ann", "NEW MEMBER ADDED", "member added"]) expect(isNewMemberSignal(text)).toBe(false);
  });

  test("the signal records a new member, sends one welcome, and is never delivered as text", async () => {
    const { root, cwd, git } = cloneWithOrigin("signal-");
    const shown = (args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
    const skill = join(cwd, ".claude", "skills", "domain-onboarding");
    const scripts = join(cwd, ".claude", "scripts");
    mkdirSync(skill, { recursive: true });
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "```\nWelcome. Hello.\n```\n");
    const source = join(import.meta.dir, "..", ".claude", "scripts");
    writeFileSync(join(scripts, "init-outbox.ts"), `await import(${JSON.stringify(pathToFileURL(join(source, "init-outbox.ts")).href)});\n`);
    const calls = join(root, "calls.jsonl");
    const mock = join(root, "mock.ts");
    writeFileSync(calls, "");
    writeFileSync(mock, `
import { appendFileSync } from "node:fs";
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith("/teams/members")) {
    return new Response(JSON.stringify({ teamMembers: [{ id: "user_1", name: "New", email: "new@example.com", role: "member" }] }));
  }
  if (init?.method !== "POST" || !/\\/v1\\/agents(\\/|$)/.test(url)) return new Response("{}");
  const body = JSON.parse(String(init.body));
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify(body.prompt.text) + "\\n");
  return new Response(JSON.stringify({ agent: { id: body.agentId }, run: { id: "run-new" } }), { status: 201 });
}) as typeof fetch;
`);
    writeFileSync(join(cwd, "bunfig.toml"), `preload = [${JSON.stringify(mock.replaceAll("\\", "/"))}]\n`);
    const env: NodeJS.ProcessEnv = { ...process.env, CURSOR_API_KEY: "token", CURSOR_TEAM_API_KEY: "team", REPO_URL: "https://github.com/acme/ops" };
    for (const key of ["OUTBOX_SHA", "OUTBOX_BRANCH", "OUTBOX_TO", "JOURNAL_REMOTE", "CURSOR_TEAM_ID"]) delete env[key];
    const push = (message: string) => {
      git(cwd, ["commit", "--allow-empty", "-m", message]);
      git(cwd, ["push", "origin", "HEAD:outbox"]);
      const result = spawnSync(process.execPath, [join(source, "deliver-outbox.ts")], { cwd, encoding: "utf8", env });
      expect(`${result.status} ${result.stderr.includes("error")}`).toBe("0 false");
      const sent = readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as string);
      git(cwd, ["fetch", "origin", "outbox"]);
      const tip = shown(["rev-parse", "FETCH_HEAD"]);
      git(cwd, ["clean", "-fdq", ".claude/profiles"]);
      git(cwd, ["reset", "--hard", tip]);
      return { stdout: result.stdout, sent };
    };
    const message = (name: string, text: string) => {
      mkdirSync(join(cwd, "outbox", name), { recursive: true });
      writeFileSync(join(cwd, "outbox", name, "message.txt"), text);
      git(cwd, ["add", "outbox"]);
    };

    git(cwd, ["checkout", "-b", "outbox"]);
    git(cwd, ["add", "."]);
    message("Old", "not for this push");
    const first = push(" new_member_added ");
    expect(first.stdout).toContain('{"members":1,"added":["New"]}');
    expect(first.sent).toEqual(["Welcome. Hello."]);
    expect(shown(["log", "-1", "--format=%s"])).toBe("member profiles");
    expect(readMemberProfile(cwd, "New")).toEqual({ name: "New", id: "user_1", outboxBranch: "outbox" });
    expect(shown(["ls-tree", "-r", "--name-only", "HEAD", "outbox"])).toBe("outbox/Old/message.txt");
    expect(push("member profiles").stdout).toContain('"reason":"profiles"');

    message("anything", "NEW_MEMBER_ADDED\n");
    const second = push("outbox message");
    expect(second.stdout).toContain('{"members":1,"added":[]}');
    expect(second.sent).toEqual(["Welcome. Hello.", "not for this push"]);
    expect(push("later message").stdout).not.toContain('"members"');
  }, 90_000);

  test("the member check starts init only for a team member without a standing agent", async () => {
    const { cwd, git } = cloneWithOrigin("watch-members-");
    git(cwd, ["commit", "--allow-empty", "-m", "start"]);
    git(cwd, ["push", "origin", "HEAD:outbox"]);
    const skill = join(".claude", "skills", "domain-onboarding");
    mkdirSync(join(cwd, skill), { recursive: true });
    writeFileSync(join(cwd, skill, "SKILL.md"), "```\nWelcome. Hello.\n```\n");
    const claimed = claimDelivery({ delivered: [] }, "outbox", "m1").file;
    const row = acceptDelivery(claimed, claimed.delivered[0]!.key, "bc-known", "run-1").delivered[0]!;
    expect(await appendDelivery(cwd, "Known", row)).toBe(true);

    const started: string[] = [];
    const lines: string[] = [];
    const watch = (status: number, body: unknown, key = "team-key", given: Record<string, string> = {}) =>
      watchMembers(cwd, key, {
        given,
        fetchFn: async () => new Response(JSON.stringify(body), { status }),
        init: (_root, name, text) => {
          started.push(`${name}: ${text}`);
          return 0;
        },
        log: (line) => lines.push(line),
      });
    const teamMembers = [
      { id: "u0", name: "Host", role: "owner", isRemoved: false },
      { id: "u1", name: "Known", role: "member", isRemoved: false },
      { id: "u2", name: "New", role: "member", isRemoved: false },
      { id: "u3", name: "Gone", role: "member", isRemoved: true },
      { id: "u4", name: "Twin", email: "a@example.com", role: "member" },
      { id: "u5", name: "Twin", email: "b@example.com", role: "member" },
      { id: "u6", name: "", role: "member" },
    ];
    expect(await watch(200, { teamMembers })).toBe(0);
    expect(started).toEqual(["New: Welcome. Hello."]);
    expect(lines).toEqual([
      'ASK_NAME {"id":"u4","name":"Twin","email":"a@example.com","reason":"shared-name"}',
      'ASK_NAME {"id":"u5","name":"Twin","email":"b@example.com","reason":"shared-name"}',
      'ASK_NAME {"id":"u6","name":"","email":"","reason":"no-usable-name"}',
      '{"members":2,"added":["New"]}',
    ]);
    expect(readMemberProfile(cwd, "Known")?.id).toBe("u1");

    // The answer is tied to the Cursor id: a later rename changes nothing, and another person cannot take the name.
    started.length = 0;
    const renamed = [{ id: "u2", name: "Renamed", role: "member" }, { id: "u5", name: "Twin", role: "member" }, { id: "u7", name: "New", role: "member" }];
    expect(await watch(200, { teamMembers: renamed }, "team-key", { u5: "Twin B" })).toBe(0);
    expect(started).toEqual(["New: Welcome. Hello.", "Twin B: Welcome. Hello."]);
    expect(lines.at(-2)).toBe('ASK_NAME {"id":"u7","name":"New","email":"","reason":"shared-name"}');
    expect(readMemberProfile(cwd, "Twin B")?.id).toBe("u5");
    started.length = 0;
    expect(await watch(401, {})).toBe(1);
    expect(lines.at(-1)).toBe("TEAM_REFUSED 401");
    expect(await watch(200, { teamMembers }, "")).toBe(1);
    expect(lines.at(-1)).toBe("NOT_SET CURSOR_TEAM_API_KEY");
    expect(started).toHaveLength(0);
  }, 30_000);

  test("the trigger prompt reads the config and does not name a member", () => {
    const prompt = readFileSync(join(import.meta.dir, "..", ".claude", "automations", "outbox-trigger.md"), "utf8");
    expect(prompt).toContain(".claude/automations/outbox-trigger.json");
    expect(prompt).toContain("bun .claude/scripts/deliver-outbox.ts");
    expect(prompt).toContain("Do not send it again");
    expect(prompt).toContain("git fetch origin journal");
    expect(prompt).toContain("The watched branch is `outbox`");
    expect(prompt).not.toContain("outbox/first");
    expect(prompt).toContain("starts with `prune`");
    const triggerJson = JSON.parse(readFileSync(join(import.meta.dir, "..", ".claude", "automations", "outbox-trigger.json"), "utf8")) as { branch: string; journalDir: string };
    expect(triggerJson.branch).toBe("outbox");
    expect(triggerJson.journalDir).toBe(".claude/journal");
    expect(prompt).not.toContain("Ирина");
    expect(pruneSubject("prune expired outbox journal")).toBe(true);
    expect(pruneSubject("outbox message")).toBe(false);
    expect(pruneSubject("outbox delivery")).toBe(false);
  });

  test("the journal cleanup is not a second automate", () => {
    const prompt = readFileSync(join(import.meta.dir, "..", ".claude", "automations", "journal-retention.md"), "utf8");
    expect(prompt).toContain("grok-4.7-xhigh");
    expect(prompt).toContain("date in the text");
    expect(prompt).toContain("bun .claude/scripts/prune-journal.ts");
    expect(prompt).toContain("does not delete a lock line or an accepted line");
    expect(prompt).not.toContain("Ирина");
    expect(prompt).not.toContain(".claude/jobs");
  });

  test("one commit is delivered once", () => {
    expect(openMessage(input({ alreadyDelivered: true }))[1]).toEqual({
      type: "stop",
      reason: "already-delivered",
    });
  });

  test("a journal line is appended and an accepted line blocks the other holder", () => {
    const locked = appendJournalText("", { op: "lock", key: "k", holder: "worker-a", at: 1_000 });
    const accepted = appendJournalText(locked, { op: "accepted", key: "k", holder: "worker-a", at: 2_000, agentId: "bc-1", runId: "run-1" });
    const rewritten = appendJournalText(accepted, { op: "lock", key: "k", holder: "worker-b", at: 3_000 });
    expect(accepted.startsWith(locked)).toBe(true);
    expect(rewritten.startsWith(accepted)).toBe(true);
    expect(journalGate(locked, "k", "worker-b", 1_500, DEFAULT_CLAIM_LEASE_MS)).toBe("held");
    expect(journalGate(locked, "k", "worker-a", 1_500, DEFAULT_CLAIM_LEASE_MS)).toBe("self");
    expect(journalGate(locked, "k", "worker-b", 1_000 + DEFAULT_CLAIM_LEASE_MS, DEFAULT_CLAIM_LEASE_MS)).toBe("free");
    expect(journalGate(rewritten, "k", "worker-b", 4_000, DEFAULT_CLAIM_LEASE_MS)).toBe("accepted");
    expect(memberJournalFile("Ирина")).not.toBe(memberJournalFile("Олег"));
  });

  test("the follow-up lock is pushed on journal and the other worker sees accepted", async () => {
    const root = mkdtempSync(join(tmpdir(), "journal-lock-"));
    const bare = join(root, "origin.git");
    const seed = join(root, "seed");
    const workerA = join(root, "a");
    const workerB = join(root, "b");
    const git = (cwd: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd, encoding: "utf8" });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    git(root, ["init", "--bare", bare]);
    git(bare, ["config", "receive.denyNonFastForwards", "true"]);
    git(root, ["init", seed]);
    git(seed, ["config", "user.email", "outbox@example.com"]);
    git(seed, ["config", "user.name", "Outbox Test"]);
    git(seed, ["commit", "--allow-empty", "-m", "init"]);
    git(seed, ["branch", "-M", "main"]);
    git(seed, ["remote", "add", "origin", bare]);
    git(seed, ["push", "origin", "main"]);
    git(seed, ["checkout", "-b", "outbox"]);
    writeFileSync(join(seed, "outbox-message.txt"), "hello");
    git(seed, ["add", "outbox-message.txt"]);
    git(seed, ["commit", "-m", "outbox message"]);
    git(seed, ["push", "origin", "outbox"]);
    const outbox = git(bare, ["rev-parse", "refs/heads/outbox"]);
    git(root, ["clone", bare, workerA]);
    git(root, ["clone", bare, workerB]);
    for (const cwd of [workerA, workerB]) {
      git(cwd, ["config", "user.email", "outbox@example.com"]);
      git(cwd, ["config", "user.name", "Outbox Test"]);
      git(cwd, ["checkout", "outbox"]);
    }
    const key = deliveryKey("outbox", "m1");
    expect(await acquireFollowUpLock({ cwd: workerA, memberName: "Олег", key: "other", holder: "worker-a", now: 5_000, remote: "origin" })).toBe("acquired");
    expect(await acquireFollowUpLock({ cwd: workerA, memberName: "Ирина", key, holder: "worker-a", now: 5_000, remote: "origin" })).toBe("acquired");
    const locked = git(bare, ["rev-parse", "refs/heads/journal"]);
    expect(await acquireFollowUpLock({ cwd: workerB, memberName: "Ирина", key, holder: "worker-b", now: 5_000, remote: "origin" })).toBe("held");
    expect(git(bare, ["rev-parse", "refs/heads/journal"])).toBe(locked);
    const sends: string[] = [];
    const second = await deliverFollowUp({
      cwd: workerB,
      memberName: "Ирина",
      key,
      holder: "worker-b",
      now: 5_000,
      remote: "origin",
      maxAttempts: 2,
      sleep: async () => {
        expect(await finishFollowUpLock({
          cwd: workerA,
          memberName: "Ирина",
          key,
          holder: "worker-a",
          now: 5_000,
          agentId: "bc-irina",
          runId: "run-1",
          remote: "origin",
        })).toBe(true);
      },
      send: async () => {
        sends.push("worker-b");
        return { ok: true, agentId: "bc-irina", runId: "run-b" };
      },
    });
    expect(second).toEqual({ type: "accepted" });
    expect(sends).toEqual([]);
    const tip = git(bare, ["rev-parse", "refs/heads/journal"]);
    expect(spawnSync("git", ["merge-base", "--is-ancestor", locked, tip], { cwd: bare }).status).toBe(0);
    const irinaPath = memberJournalFile("Ирина");
    const before = git(bare, ["show", `${locked}:${irinaPath}`]);
    const after = git(bare, ["show", `${tip}:${irinaPath}`]);
    expect(after.startsWith(before)).toBe(true);
    expect(after.length).toBeGreaterThan(before.length);
    const lines = after.trim().split("\n").map((line) => JSON.parse(line) as { op: string; holder: string });
    expect(lines.map((line) => line.op)).toEqual(["lock", "accepted"]);
    expect(lines[0]?.holder).toBe("worker-a");
    expect(JSON.parse(git(bare, ["show", `${tip}:${memberJournalFile("Олег")}`])).op).toBe("lock");
    expect(git(bare, ["rev-parse", "refs/heads/outbox"])).toBe(outbox);
    expect(git(bare, ["log", "refs/heads/outbox", "--format=%s"])).not.toContain("journal");
    for (const cwd of [workerA, workerB]) {
      expect(git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("outbox");
      expect(git(cwd, ["rev-parse", "HEAD"])).toBe(outbox);
    }
  }, 20_000);

  test("two workers race the follow-up lock and only one sends", async () => {
    const root = mkdtempSync(join(tmpdir(), "journal-race-"));
    const bare = join(root, "origin.git");
    const seed = join(root, "seed");
    const workerA = join(root, "a");
    const workerB = join(root, "b");
    const git = (cwd: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd, encoding: "utf8" });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    git(root, ["init", "--bare", bare]);
    git(bare, ["config", "receive.denyNonFastForwards", "true"]);
    git(root, ["init", seed]);
    git(seed, ["config", "user.email", "outbox@example.com"]);
    git(seed, ["config", "user.name", "Outbox Test"]);
    git(seed, ["commit", "--allow-empty", "-m", "init"]);
    git(seed, ["branch", "-M", "main"]);
    git(seed, ["remote", "add", "origin", bare]);
    git(seed, ["push", "origin", "main"]);
    git(seed, ["checkout", "-b", "outbox"]);
    writeFileSync(join(seed, "outbox-message.txt"), "hello");
    git(seed, ["add", "outbox-message.txt"]);
    git(seed, ["commit", "-m", "outbox message"]);
    git(seed, ["push", "origin", "outbox"]);
    const outbox = git(bare, ["rev-parse", "refs/heads/outbox"]);
    git(root, ["clone", bare, workerA]);
    git(root, ["clone", bare, workerB]);
    for (const cwd of [workerA, workerB]) {
      git(cwd, ["config", "user.email", "outbox@example.com"]);
      git(cwd, ["config", "user.name", "Outbox Test"]);
      git(cwd, ["checkout", "outbox"]);
    }
    const sends = join(root, "sends.txt");
    const script = join(root, "worker.ts");
    writeFileSync(sends, "");
    writeFileSync(script, `
import { appendFileSync, writeFileSync } from "node:fs";
import { deliverFollowUp, deliveryKey } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, "outbox.ts")).href)};
const [cwd, holder, sendsPath, resultPath] = process.argv.slice(2);
const outcome = await deliverFollowUp({
  cwd,
  memberName: "Ирина",
  key: deliveryKey("outbox", "m1"),
  holder,
  now: Date.now(),
  remote: "origin",
  maxAttempts: 40,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 20))),
  send: async () => {
    appendFileSync(sendsPath, holder + "\\n");
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { ok: true, agentId: "bc-irina", runId: "run-" + holder };
  },
});
writeFileSync(resultPath, JSON.stringify(outcome));
`);
    const resultA = join(root, "a.json");
    const resultB = join(root, "b.json");
    const runWorker = (cwd: string, holder: string, resultPath: string) => Bun.spawn([process.execPath, script, cwd, holder, sends, resultPath], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const first = runWorker(workerA, "worker-a", resultA);
    const second = runWorker(workerB, "worker-b", resultB);
    const [codeA, codeB, errA, errB] = await Promise.all([
      first.exited,
      second.exited,
      new Response(first.stderr).text(),
      new Response(second.stderr).text(),
    ]);
    if (codeA !== 0 || codeB !== 0) throw new Error(`worker-a ${codeA}\n${errA}\nworker-b ${codeB}\n${errB}`);
    const sent = readFileSync(sends, "utf8").trim().split("\n").filter((line) => line.length > 0);
    expect(sent).toHaveLength(1);
    const outcomes = [resultA, resultB].map((path) => JSON.parse(readFileSync(path, "utf8")) as { type: string });
    expect(outcomes.map((item) => item.type).sort()).toEqual(["accepted", "sent"]);
    const tip = git(bare, ["rev-parse", "refs/heads/journal"]);
    const parent = git(bare, ["rev-parse", `${tip}^`]);
    const irinaPath = memberJournalFile("Ирина");
    const before = git(bare, ["show", `${parent}:${irinaPath}`]);
    const body = git(bare, ["show", `${tip}:${irinaPath}`]);
    expect(body.startsWith(before)).toBe(true);
    expect(body.length).toBeGreaterThan(before.length);
    const lines = body.trim().split("\n").map((line) => JSON.parse(line) as { op: string });
    expect(lines.map((line) => line.op)).toEqual(["lock", "accepted"]);
    expect(git(bare, ["rev-parse", "refs/heads/outbox"])).toBe(outbox);
    expect(git(bare, ["log", "refs/heads/outbox", "--format=%s"])).not.toContain("journal");
  }, 30_000);

  test("a killed holder leaves the lock, and a network error does not unlock it", async () => {
    const root = mkdtempSync(join(tmpdir(), "journal-kill-"));
    const bare = join(root, "origin.git");
    const seed = join(root, "seed");
    const workerA = join(root, "a");
    const workerB = join(root, "b");
    const git = (cwd: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd, encoding: "utf8" });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    git(root, ["init", "--bare", bare]);
    git(bare, ["config", "receive.denyNonFastForwards", "true"]);
    git(root, ["init", seed]);
    git(seed, ["config", "user.email", "outbox@example.com"]);
    git(seed, ["config", "user.name", "Outbox Test"]);
    git(seed, ["commit", "--allow-empty", "-m", "init"]);
    git(seed, ["branch", "-M", "main"]);
    git(seed, ["remote", "add", "origin", bare]);
    git(seed, ["push", "origin", "main"]);
    git(root, ["clone", bare, workerA]);
    git(root, ["clone", bare, workerB]);
    for (const cwd of [workerA, workerB]) {
      git(cwd, ["config", "user.email", "outbox@example.com"]);
      git(cwd, ["config", "user.name", "Outbox Test"]);
    }
    const key = deliveryKey("outbox", "m1");
    const now = 5_000;
    expect(await acquireFollowUpLock({ cwd: workerA, memberName: "Ирина", key, holder: "worker-a", now, remote: "origin" })).toBe("acquired");
    const once = git(bare, ["rev-parse", "refs/heads/journal"]);
    expect(await acquireFollowUpLock({ cwd: workerA, memberName: "Ирина", key, holder: "worker-a", now, remote: "origin" })).toBe("acquired");
    expect(git(bare, ["rev-parse", "refs/heads/journal"])).toBe(once);
    const sends: string[] = [];
    const waiting = await deliverFollowUp({
      cwd: workerB,
      memberName: "Ирина",
      key,
      holder: "worker-b",
      now,
      remote: "origin",
      maxAttempts: 2,
      sleep: async () => {},
      send: async () => {
        sends.push("worker-b");
        return { ok: true, agentId: "bc-irina", runId: "run-b" };
      },
    });
    expect(waiting).toEqual({ type: "held" });
    expect(sends).toEqual([]);
    const crashed = await deliverFollowUp({
      cwd: workerA,
      memberName: "Ирина",
      key,
      holder: "worker-a",
      now,
      remote: "origin",
      maxAttempts: 1,
      send: async () => {
        throw new Error("network");
      },
    });
    expect(crashed).toEqual({ type: "held" });
    const body = git(bare, ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`]);
    const lines = body.trim().split("\n").map((line) => JSON.parse(line) as { op: string });
    expect(lines.map((line) => line.op)).toEqual(["lock"]);
    expect(journalGate(body, key, "worker-b", now, DEFAULT_CLAIM_LEASE_MS)).toBe("held");
    const again = await deliverFollowUp({
      cwd: workerB,
      memberName: "Ирина",
      key,
      holder: "worker-b",
      now,
      remote: "origin",
      maxAttempts: 1,
      send: async () => {
        sends.push("worker-b");
        return { ok: true, agentId: "bc-irina", runId: "run-b" };
      },
    });
    expect(again).toEqual({ type: "held" });
    expect(sends).toEqual([]);
  }, 20_000);

  test("prune leaves a locked key in place and still appends for an unlocked expired key", async () => {
    const root = mkdtempSync(join(tmpdir(), "journal-prune-lock-"));
    const bare = join(root, "origin.git");
    const cwd = join(root, "clone");
    const git = (dir: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    git(root, ["init", "--bare", bare]);
    git(bare, ["config", "receive.denyNonFastForwards", "true"]);
    git(root, ["init", cwd]);
    git(cwd, ["config", "user.email", "outbox@example.com"]);
    git(cwd, ["config", "user.name", "Outbox Test"]);
    git(cwd, ["commit", "--allow-empty", "-m", "init"]);
    git(cwd, ["branch", "-M", "main"]);
    git(cwd, ["remote", "add", "origin", bare]);
    git(cwd, ["push", "origin", "main"]);
    const now = 2_000_000_000_000;
    const started = now - JOURNAL_TTL_MS;
    const expired = claimDelivery({ delivered: [] }, "outbox", "old", started).file.delivered[0];
    const locked = claimDelivery({ delivered: [] }, "outbox", "live", started).file.delivered[0];
    if (!expired || !locked) throw new Error("missing delivery row");
    expect(await appendDelivery(cwd, "Ирина", expired, "origin")).toBe(true);
    expect(await appendDelivery(cwd, "Ирина", locked, "origin")).toBe(true);
    expect(await acquireFollowUpLock({ cwd, memberName: "Ирина", key: locked.key, holder: "worker-a", now, remote: "origin" })).toBe("acquired");
    const before = git(bare, ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`]);
    const result = await pruneJournals(cwd, now, "origin");
    expect(result.removed).toBe(1);
    const after = git(bare, ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`]);
    expect(after.startsWith(before)).toBe(true);
    expect(after).toContain("\"op\":\"lock\"");
    expect(after).toContain("\"op\":\"pruned\"");
    const folded = foldJournal(after);
    expect(folded.delivered.map((item) => item.messageId).sort()).toEqual(["live"]);
    expect(journalGate(after, locked.key, "worker-b", now, DEFAULT_CLAIM_LEASE_MS)).toBe("held");
    const sends: string[] = [];
    const waiting = await deliverFollowUp({
      cwd,
      memberName: "Ирина",
      key: locked.key,
      holder: "worker-b",
      now,
      remote: "origin",
      maxAttempts: 2,
      sleep: async () => {},
      send: async () => {
        sends.push("worker-b");
        return { ok: true, agentId: "bc-irina", runId: "run-b" };
      },
    });
    expect(waiting).toEqual({ type: "held" });
    expect(sends).toEqual([]);
    const kept = git(bare, ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`]);
    expect(kept.startsWith(after)).toBe(true);
  }, 30_000);

  test("a lock push that loses to another journal update is retried while the key is free", async () => {
    const root = mkdtempSync(join(tmpdir(), "journal-retry-"));
    const bare = join(root, "origin.git");
    const cwd = join(root, "clone");
    const git = (dir: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    git(root, ["init", "--bare", bare]);
    git(root, ["init", cwd]);
    git(cwd, ["config", "user.email", "outbox@example.com"]);
    git(cwd, ["config", "user.name", "Outbox Test"]);
    git(cwd, ["commit", "--allow-empty", "-m", "init"]);
    git(cwd, ["branch", "-M", "main"]);
    git(cwd, ["remote", "add", "origin", bare]);
    git(cwd, ["push", "origin", "main"]);
    const marker = join(bare, "rejected-once").replaceAll("\\", "/");
    const hook = join(bare, "hooks", "pre-receive");
    writeFileSync(hook, `#!/bin/sh\ncat >/dev/null\nif [ ! -f "${marker}" ]; then\n  echo 1 > "${marker}"\n  exit 1\nfi\nexit 0\n`);
    chmodSync(hook, 0o755);
    const key = deliveryKey("outbox", "m1");
    expect(await acquireFollowUpLock({ cwd, memberName: "Ирина", key, holder: "worker-a", now: 5_000, remote: "origin" })).toBe("acquired");
    const lines = git(bare, ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`]).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}").op).toBe("lock");
  }, 20_000);

  test("an accepted line keeps a reclaimed claim version, and a later clock can take an expired lock", async () => {
    const root = mkdtempSync(join(tmpdir(), "journal-reclaim-"));
    const bare = join(root, "origin.git");
    const cwd = join(root, "clone");
    const git = (dir: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    git(root, ["init", "--bare", bare]);
    git(root, ["init", cwd]);
    git(cwd, ["config", "user.email", "outbox@example.com"]);
    git(cwd, ["config", "user.name", "Outbox Test"]);
    git(cwd, ["commit", "--allow-empty", "-m", "init"]);
    git(cwd, ["branch", "-M", "main"]);
    git(cwd, ["remote", "add", "origin", bare]);
    git(cwd, ["push", "origin", "main"]);
    const key = deliveryKey("outbox", "m1");
    const first = claimDelivery({ delivered: [] }, "outbox", "m1", 1_000).file;
    const reclaimed = claimDelivery(first, "outbox", "m1", 1_000 + DEFAULT_CLAIM_LEASE_MS).file.delivered[0];
    if (!reclaimed || reclaimed.claimVersion !== 2) throw new Error("missing reclaimed row");
    expect(await appendDelivery(cwd, "Ирина", reclaimed, "origin")).toBe(true);
    expect(await finishFollowUpLock({
      cwd,
      memberName: "Ирина",
      key,
      holder: "worker-a",
      now: 1_000,
      agentId: "bc-irina",
      runId: "run-1",
      remote: "origin",
    })).toBe(true);
    const folded = foldJournal(git(bare, ["show", `refs/heads/journal:${memberJournalFile("Ирина")}`]));
    expect(folded.delivered.find((row) => row.key === key)).toMatchObject({
      state: "accepted",
      claimVersion: 2,
      agentId: "bc-irina",
      runId: "run-1",
      expiresAt: reclaimed.expiresAt,
    });
    const other = deliveryKey("outbox", "m2");
    expect(await acquireFollowUpLock({ cwd, memberName: "Ирина", key: other, holder: "worker-a", now: 5_000, remote: "origin" })).toBe("acquired");
    const sends: string[] = [];
    let ticks = 0;
    const outcome = await deliverFollowUp({
      cwd,
      memberName: "Ирина",
      key: other,
      holder: "worker-b",
      now: 5_000,
      remote: "origin",
      maxAttempts: 2,
      sleep: async () => {},
      clock: () => (ticks++ === 0 ? 5_000 : 5_000 + DEFAULT_CLAIM_LEASE_MS),
      send: async () => {
        sends.push("worker-b");
        return { ok: true, agentId: "bc-irina", runId: "run-b" };
      },
    });
    expect(outcome.type).toBe("sent");
    expect(sends).toEqual(["worker-b"]);
  }, 20_000);

  test("a journal file larger than the default git buffer is read in full and not replaced", async () => {
    const root = mkdtempSync(join(tmpdir(), "journal-big-"));
    const bare = join(root, "origin.git");
    const cwd = join(root, "clone");
    const git = (dir: string, args: string[]) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    git(root, ["init", "--bare", bare]);
    git(root, ["init", cwd]);
    git(cwd, ["config", "user.email", "outbox@example.com"]);
    git(cwd, ["config", "user.name", "Outbox Test"]);
    git(cwd, ["commit", "--allow-empty", "-m", "init"]);
    git(cwd, ["branch", "-M", "main"]);
    git(cwd, ["remote", "add", "origin", bare]);
    git(cwd, ["push", "origin", "main"]);
    const first = claimDelivery({ delivered: [] }, "outbox", "m1", 1_000).file.delivered[0];
    if (!first) throw new Error("missing delivery row");
    expect(await appendDelivery(cwd, "Ирина", first, "origin")).toBe(true);
    git(cwd, ["fetch", "origin", "+refs/heads/journal:refs/remotes/origin/journal"]);
    const tip = git(cwd, ["rev-parse", "refs/remotes/origin/journal"]);
    const path = memberJournalFile("Ирина");
    const original = spawnSync("git", ["show", `${tip}:${path}`], { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).stdout ?? "";
    const padded = `${original}${"{\"op\":\"lock\",\"key\":\"pad\",\"holder\":\"pad\",\"at\":1}\n".repeat(30_000)}`;
    expect(padded.length).toBeGreaterThan(1024 * 1024);
    const index = join(cwd, ".git", "pad.index");
    const scratch = join(cwd, ".git", "pad.jsonl");
    writeFileSync(scratch, padded);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    const run = (args: string[]) => {
      const result = spawnSync("git", args, { cwd, encoding: "utf8", env, maxBuffer: 16 * 1024 * 1024 });
      if ((result.status ?? 1) !== 0) throw new Error((result.stderr || result.stdout || args.join(" ")).trim());
      return (result.stdout ?? "").trim();
    };
    run(["read-tree", "--empty"]);
    run(["read-tree", tip]);
    const blob = git(cwd, ["hash-object", "-w", scratch]);
    run(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`]);
    const tree = run(["write-tree"]);
    const commit = git(cwd, ["commit-tree", tree, "-p", tip, "-m", "pad"]);
    git(cwd, ["push", "origin", `${commit}:refs/heads/journal`]);
    const loaded = await loadMemberDeliveries(cwd, "Ирина", "origin");
    expect(loaded?.delivered.find((row) => row.key === first.key)?.messageId).toBe("m1");
    const second = claimDelivery({ delivered: [] }, "outbox", "m2", 2_000).file.delivered[0];
    if (!second) throw new Error("missing delivery row");
    expect(await appendDelivery(cwd, "Ирина", second, "origin")).toBe(true);
    const after = git(bare, ["show", `refs/heads/journal:${path}`]);
    expect(after.includes("\"key\":\"pad\"")).toBe(true);
    expect(after.includes("m1")).toBe(true);
    expect(after.includes("m2")).toBe(true);
  }, 30_000);
});

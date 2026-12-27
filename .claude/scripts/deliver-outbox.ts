import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  acceptDelivery,
  agentRepoUrl,
  appendDelivery,
  claimDelivery,
  createForMessage,
  deliverFollowUp,
  decideFromCommit,
  defaultTriggerConfig,
  errorCode,
  deliveryKey,
  followUpHolder,
  isNewMemberSignal,
  loadMemberDeliveries,
  memberByName,
  memberFromMessagePath,
  memberName,
  messageIdFromContent,
  messagePath,
  OUTBOX_BRANCH,
  outcomeFromStatus,
  perform,
  PROFILES_SUBJECT,
  pruneSubject,
  RUNS_PAGE_SIZE,
  readAgentCache,
  readMemberProfiles,
  releaseDelivery,
  rememberAgent,
  resolveAgentId,
  runIdFromResponse,
  runIsActive,
  sendJson,
  statusFromAgent,
  writeAgentCache,
  writeMemberProfile,
  type AgentStatus,
  type DeliveriesFile,
  type DeliveryMark,
  type MemberProfile,
  type TriggerConfig,
} from "../../src/outbox.ts";
import { watchMembers } from "./watch-members.ts";

const root = process.cwd();

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function readText(path: string): string {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return "";
  }
}

function git(args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return (result.stdout ?? "").trim();
}

function oneRow(file: DeliveriesFile, key: string): DeliveryMark {
  const row = file.delivered.find((item) => item.key === key);
  if (!row) throw new Error("missing delivery row");
  return row;
}

const config = { ...defaultTriggerConfig, ...readJson<Partial<TriggerConfig>>(join(root, ".claude", "automations", "outbox-trigger.json"), {}) };
const sha = process.env.OUTBOX_SHA ?? git(["rev-parse", "HEAD"]);
const subject = git(["log", "-1", "--format=%s", ...(sha.length > 0 ? [sha] : [])]);
if (pruneSubject(subject) || subject === PROFILES_SUBJECT) {
  console.log(JSON.stringify({ type: "stop", reason: subject === PROFILES_SUBJECT ? "profiles" : "prune" }));
  process.exit(0);
}

const branch = process.env.OUTBOX_BRANCH ?? git(["rev-parse", "--abbrev-ref", "HEAD"]);
const remote = process.env.JOURNAL_REMOTE ?? "origin";
let failed = false;

// The host's signal. Only a file of this commit counts, so an old signal file does not start the check on every push.
if (branch === OUTBOX_BRANCH) {
  const bySubject = isNewMemberSignal(subject);
  const changed = git(["show", "--format=", "--name-only", sha]).split("\n").filter((path) => path.startsWith("outbox/"));
  if (bySubject || changed.some((path) => isNewMemberSignal(readText(path)))) {
    failed = (await watchMembers(root, process.env.CURSOR_TEAM_API_KEY ?? "", { remote })) !== 0;
    if (bySubject) process.exit(failed ? 1 : 0);
  }
}

const named = (process.env.OUTBOX_TO ?? "").trim();
const profiles = readMemberProfiles(root, config.membersDir);

function asOutboxMember(existing: MemberProfile | null, derived: MemberProfile): MemberProfile {
  const name = (existing ?? derived).name;
  const profile: MemberProfile = { ...(existing ?? derived), name, outboxBranch: OUTBOX_BRANCH };
  if (!existing || existing.outboxBranch !== OUTBOX_BRANCH) {
    writeMemberProfile(root, { name, outboxBranch: OUTBOX_BRANCH }, config.membersDir);
  }
  return profile;
}

function targets(): { profile: MemberProfile; text: string }[] {
  if (named.length > 0) {
    if (branch !== OUTBOX_BRANCH) return [];
    const existing = memberByName(profiles, named);
    let derived: MemberProfile;
    try {
      derived = { name: memberName(named), outboxBranch: OUTBOX_BRANCH };
    } catch {
      return [];
    }
    const profile = asOutboxMember(existing, derived);
    return [{ profile, text: readText(messagePath(profile.name)) }];
  }
  if (branch !== OUTBOX_BRANCH) return [];
  let entries: string[] = [];
  try {
    entries = readdirSync(join(root, "outbox"));
  } catch {
    entries = [];
  }
  const found: { profile: MemberProfile; text: string }[] = [];
  for (const entry of entries) {
    const path = `outbox/${entry}/message.txt`;
    const derived = memberFromMessagePath(path);
    // The signal is for the trigger. It never reaches a member as text.
    if (!derived || isNewMemberSignal(readText(path))) continue;
    const profile = asOutboxMember(memberByName(profiles, derived.name), derived);
    found.push({ profile, text: readText(path) });
  }
  return found;
}

const pending = targets();
if (pending.length === 0) {
  console.log(JSON.stringify({ type: "stop", reason: branch === OUTBOX_BRANCH ? "empty-message" : "unknown-branch" }));
  process.exit(failed ? 1 : 0);
}

const apiKey = process.env.CURSOR_API_KEY || process.env.CLOUD_AGENTS_KEY || "";
const repoUrl = agentRepoUrl(root);

async function sendFollowUp(profile: MemberProfile, claimed: DeliveryMark, agentId: string, text: string, now: number): Promise<void> {
  const outcome = await deliverFollowUp({
    cwd: root,
    memberName: profile.name,
    key: claimed.key,
    holder: followUpHolder(),
    now,
    clock: () => Date.now(),
    remote,
    send: async () => {
      const result = await perform({ type: "follow-up", agentId, text }, fetch, apiKey, repoUrl);
      if (!result) return { ok: false, code: "fail" };
      const code = outcomeFromStatus(result.status, errorCode(result.body));
      if (code !== "ok") return { ok: false, code };
      const runId = runIdFromResponse(result.status, result.body);
      if (runId === null) return { ok: false, code: "fail" };
      return { ok: true, agentId, runId };
    },
  });
  if (outcome.type === "accepted" || outcome.type === "held") {
    console.log(JSON.stringify({ type: outcome.type === "accepted" ? "stop" : "wait", reason: outcome.type === "accepted" ? "already-delivered" : "backoff", member: profile.name }));
    return;
  }
  if (outcome.type === "failed") await release(profile, claimed, outcome.code);
  else await accept(profile, claimed, outcome.agentId, outcome.runId);
}

async function accept(profile: MemberProfile, claimed: DeliveryMark, agentId: string, runId: string): Promise<void> {
  await appendDelivery(root, profile.name, oneRow(acceptDelivery({ delivered: [claimed] }, claimed.key, agentId, runId), claimed.key), remote);
}

async function release(profile: MemberProfile, claimed: DeliveryMark, code: "wait" | "key" | "fail"): Promise<void> {
  await appendDelivery(root, profile.name, oneRow(releaseDelivery({ delivered: [claimed] }, claimed.key), claimed.key), remote);
  console.log(code === "wait" ? "WAIT" : code === "key" ? "KEY" : "FAIL");
  if (code === "fail") failed = true;
}

for (const item of pending) {
  const profile = item.profile;
  const text = item.text;
  const deliveries = await loadMemberDeliveries(root, profile.name, remote);
  if (deliveries === null) {
    console.log(JSON.stringify({ type: "wait", reason: "backoff", member: profile.name }));
    continue;
  }
  const cachedId = resolveAgentId(root, profile.name, deliveries, profile.outboxBranch);
  let status: AgentStatus = cachedId ? "IDLE" : "NONE";
  let runActive = false;
  let runsChecked = !cachedId;
  if (cachedId && apiKey.length > 0) {
    const agent = await sendJson(fetch, `https://api.cursor.com/v1/agents/${cachedId}`, apiKey, "GET");
    status = statusFromAgent(agent.status, agent.body);
    if (status === "ACTIVE" || status === "IDLE") {
      const runs = await sendJson(fetch, `https://api.cursor.com/v1/agents/${cachedId}/runs?limit=${RUNS_PAGE_SIZE}`, apiKey, "GET");
      runActive = runIsActive(runs.body);
      runsChecked = true;
    }
  }
  if (cachedId && status === "NONE") {
    console.log(JSON.stringify({ type: "wait", reason: "run-active", member: profile.name }));
    continue;
  }
  const now = Date.now();
  const messageId = messageIdFromContent(profile.outboxBranch, text);
  const mark = deliveries.delivered.find((row) => row.key === deliveryKey(profile.outboxBranch, messageId));
  const action = decideFromCommit(config, profile, cachedId, deliveries, {
    branch: profile.outboxBranch,
    text,
    messageId,
    now,
    status,
    runActive,
    runsChecked,
    accountFull: false,
    keyRefused: false,
    attempts: mark?.attempts ?? 0,
    repoUrl,
  });
  console.log(JSON.stringify(action));
  if ((action.type !== "create" && action.type !== "follow-up") || sha.length === 0) continue;
  // Before the claim: a missing setting is not a delivery attempt, and ten attempts end the message.
  if (apiKey.length === 0 || (action.type === "create" && repoUrl.length === 0)) {
    console.log(apiKey.length === 0 ? "NOT_SET" : "REPO_NOT_SET");
    failed = true;
    continue;
  }
  const attempt = claimDelivery(deliveries, profile.outboxBranch, messageId, now, config.claimLeaseMs);
  if (!attempt.send) {
    console.log(JSON.stringify({ type: "stop", reason: "already-delivered", member: profile.name }));
    continue;
  }
  const claimed = oneRow(attempt.file, attempt.key);
  if (!(await appendDelivery(root, profile.name, claimed, remote))) {
    console.log(JSON.stringify({ type: "stop", reason: "already-delivered", member: profile.name }));
    continue;
  }
  if (action.type === "follow-up") {
    await sendFollowUp(profile, claimed, action.agentId, text, now);
    continue;
  }
  const settled = await createForMessage(action, fetch, apiKey, profile.name, repoUrl, claimed);
  if (settled.type === "refused") {
    await release(profile, claimed, settled.code);
    continue;
  }
  writeAgentCache(root, rememberAgent(readAgentCache(root), profile.name, settled.agentId));
  if (settled.type === "existing") await sendFollowUp(profile, claimed, settled.agentId, text, now);
  else await accept(profile, claimed, settled.agentId, settled.runId);
}

if (failed) process.exit(1);

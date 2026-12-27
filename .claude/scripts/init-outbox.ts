import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  acceptDelivery,
  acceptedCreate,
  agentRepoUrl,
  appendDelivery,
  applyCommit,
  claimDelivery,
  createAgentBody,
  httpSecretBody,
  isSecretPlaceholder,
  loadMemberDeliveries,
  memberName,
  messageIdFromContent,
  messagePath,
  OUTBOX_BRANCH,
  defaultTriggerConfig,
  listVisibleAutomations,
  namedPushTriggers,
  readAgentCache,
  readMemberProfile,
  releaseDelivery,
  rememberAgent,
  resolveAgentId,
  triggerSetupMessage,
  writeAgentCache,
  writeMemberProfile,
  sendJson,
  type DeliveryMark,
  type TriggerConfig,
} from "../../src/outbox.ts";

const cursorKey = process.env.CURSOR_API_KEY || process.env.CLOUD_AGENTS_KEY || "";
if (cursorKey.length === 0) {
  console.log("NOT_SET");
  process.exit(1);
}

// A placeholder is not the key: saving it would replace the real value.
if (!isSecretPlaceholder(cursorKey)) {
  const secret = await sendJson(
    fetch,
    "https://api.cursor.com/v1/me/secrets/CLOUD_AGENTS_KEY",
    cursorKey,
    "PUT",
    httpSecretBody(cursorKey),
  );
  console.log(secret.status);
  if (secret.status === 0 || secret.status === 401) process.exit(1);
  // HTTP secrets are not open to every team. Delivery then uses the CURSOR_API_KEY the host already saved.
  if (secret.status !== 200 && secret.status !== 201) console.log(`SECRET_NOT_SAVED ${secret.status}`);
}

let triggerConfig: TriggerConfig = defaultTriggerConfig;
try {
  triggerConfig = {
    ...defaultTriggerConfig,
    ...JSON.parse(readFileSync(join(process.cwd(), ".claude", "automations", "outbox-trigger.json"), "utf8")) as Partial<TriggerConfig>,
  };
} catch {
  triggerConfig = defaultTriggerConfig;
}
const branch = process.env.OUTBOX_BRANCH ?? OUTBOX_BRANCH;
if (branch.length > 0) {
  const listed = await listVisibleAutomations(fetch, cursorKey, process.env.CURSOR_TEAM_ID ?? "");
  if (listed.status !== 200) {
    console.log(`TRIGGER_UNKNOWN ${listed.status}`);
  } else {
    const found = namedPushTriggers(listed.body, OUTBOX_BRANCH);
    const trigger = found.filter((row) => row.name === triggerConfig.automationName);
    const extras = found.filter((row) => row.name !== triggerConfig.automationName);
    if (trigger.length > 0) console.log("TRIGGER_PRESENT");
    else console.log(triggerSetupMessage(triggerConfig.automationName));
    if (extras.length > 0) console.log(`PUSH_EXTRA ${extras.map((row) => row.id).join(" ")}`);
  }
} else {
  console.log(triggerSetupMessage(triggerConfig.automationName));
}

const configured = (process.env.MEMBER_NAME ?? "").trim();
const fromGit = spawnSync("git", ["config", "--get", "user.name"], { encoding: "utf8" }).stdout?.trim() ?? "";
const rawName = configured.length > 0 ? configured : fromGit;
if (rawName.length === 0) {
  console.log("NAME_NOT_SET");
  process.exit(0);
}

let name = "";
try {
  name = memberName(rawName);
} catch {
  console.log("NAME_NOT_SET");
  process.exit(0);
}

const profile = readMemberProfile(process.cwd(), name, triggerConfig.membersDir);
const welcome = process.env.OUTBOX_TEXT ?? "";
const text = welcome.length > 0 ? welcome : name;
const outboxBranch = OUTBOX_BRANCH;
if (!profile || profile.outboxBranch !== outboxBranch) {
  writeMemberProfile(process.cwd(), { name, outboxBranch }, triggerConfig.membersDir);
}
const remote = process.env.JOURNAL_REMOTE ?? "origin";
const deliveries = await loadMemberDeliveries(process.cwd(), name, remote);
if (deliveries === null) {
  console.log(JSON.stringify({ type: "wait", reason: "backoff" }));
  process.exit(0);
}
const knownId = resolveAgentId(process.cwd(), name, deliveries, outboxBranch);
if (knownId) {
  console.log("AGENT_EXISTS");
  process.exit(0);
}
// Without a repository the chat would open empty, and its id would not name the project.
const repoUrl = agentRepoUrl(process.cwd());
if (repoUrl.length === 0) {
  console.log("REPO_NOT_SET");
  process.exit(1);
}
const now = Date.now();
const claimed = claimDelivery(deliveries, outboxBranch, messageIdFromContent(outboxBranch, text), now, triggerConfig.claimLeaseMs);
if (!claimed.send) {
  const row = claimed.file.delivered.find((item) => item.key === claimed.key);
  const reason = row?.state === "expired" || (row !== undefined && row.expiresAt <= now) ? "expired" : "already-delivered";
  console.log(JSON.stringify({ type: "stop", reason }));
  process.exit(0);
}
const claimedRow = claimed.file.delivered.find((item) => item.key === claimed.key);
if (!claimedRow || !(await appendDelivery(process.cwd(), name, claimedRow, remote))) {
  console.log(JSON.stringify({ type: "stop", reason: "already-delivered" }));
  process.exit(0);
}

const runGit = (args: string[], cwd: string) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(args[0] ?? "git", args.slice(1), { cwd, stdio: "inherit" });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(String(code)))));
  });
if (welcome.length > 0) {
  await applyCommit(outboxBranch, welcome, process.cwd(), runGit, messagePath(name));
}

async function saveJournal(next: DeliveryMark): Promise<void> {
  await appendDelivery(process.cwd(), name, next, remote);
}

const request = createAgentBody(name, text, repoUrl);
const created = await sendJson(fetch, "https://api.cursor.com/v1/agents", cursorKey, "POST", request);
const settled = await acceptedCreate(fetch, cursorKey, request.agentId, created.status, created.body);
console.log(created.status);
if (settled.agentId.length === 0 || settled.runId === null) {
  if (settled.agentId.length > 0) writeAgentCache(process.cwd(), rememberAgent(readAgentCache(process.cwd()), name, settled.agentId));
  const released = releaseDelivery({ delivered: [claimedRow] }, claimed.key).delivered[0];
  if (released) await saveJournal(released);
  process.exit(1);
}
const finished = acceptDelivery({ delivered: [claimedRow] }, claimed.key, settled.agentId, settled.runId).delivered[0];
if (finished) await saveJournal(finished);

writeAgentCache(process.cwd(), rememberAgent(readAgentCache(process.cwd()), name, settled.agentId));
console.log(settled.agentId);

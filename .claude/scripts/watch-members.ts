import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentIdFromJournal,
  loadMemberDeliveries,
  memberName,
  OUTBOX_BRANCH,
  publishMemberIds,
  readMemberProfiles,
  writeMemberProfile,
  type MemberProfile,
} from "../../src/outbox.ts";

const SKILL = ".claude/skills/domain-onboarding/SKILL.md";
const TEAM_MEMBERS = "https://api.cursor.com/teams/members";

export type Person = { id: string; name: string };
/** What the host has to answer. The email only tells the host who it is; it is not stored. */
export type NameQuestion = { id: string; name: string; email: string; reason: "no-usable-name" | "shared-name" };

/** The welcome lives only in the onboarding skill. This is its fenced block. */
export function welcomeText(skill: string): string | null {
  return skill.replaceAll("\r\n", "\n").match(/```\n(Welcome\.[\s\S]*?)\n```/)?.[1]?.trim() ?? null;
}

function usableName(name: string): string {
  try {
    return memberName(name);
  } catch {
    return "";
  }
}

/**
 * People who should have a standing chat. The owner is the host and sets up themselves.
 * The plain name is the member's identity here. A profile ties it to the Cursor id, so a recorded name outlives a rename.
 * given holds the host's answers by Cursor id. A name that is missing or not one person's becomes a question.
 */
export function teamPeople(
  body: unknown,
  profiles: MemberProfile[],
  given: Record<string, string> = {},
): { people: Person[]; questions: NameQuestion[] } {
  const rows = (body as { teamMembers?: unknown } | null)?.teamMembers;
  const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : "");
  const team = (Array.isArray(rows) ? rows : []).flatMap((row) => {
    const person = (row ?? {}) as { id?: unknown; name?: unknown; email?: unknown; role?: unknown; isRemoved?: unknown };
    if (person.isRemoved === true || text(person.role).endsWith("owner")) return [];
    const id = text(person.id);
    const recorded = id.length > 0 ? profiles.find((profile) => profile.id === id)?.name : undefined;
    const name = recorded ?? usableName(given[id] ?? text(person.name));
    return [{ id, name, email: text(person.email), recorded: recorded !== undefined }];
  });
  const people: Person[] = [];
  const questions: NameQuestion[] = [];
  for (const { id, name, email, recorded } of team) {
    const taken = profiles.some((profile) => profile.name === name && profile.id !== undefined && profile.id !== id);
    const shared = !recorded && (taken || team.filter((other) => other.name === name).length > 1);
    if (name.length === 0) questions.push({ id, name, email, reason: "no-usable-name" });
    else if (shared) questions.push({ id, name, email, reason: "shared-name" });
    else people.push({ id, name });
  }
  return { people, questions };
}

function runInit(root: string, name: string, text: string): number {
  const result = spawnSync(process.execPath, [join(root, ".claude", "scripts", "init-outbox.ts")], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, MEMBER_NAME: name, OUTBOX_TEXT: text },
  });
  return result.status ?? 1;
}

/** One pass. Returns the exit code. A member whose journal already names an agent gets no second welcome. */
export async function watchMembers(
  root: string,
  teamKey: string,
  options: {
    given?: Record<string, string>;
    fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
    init?: (root: string, name: string, text: string) => number;
    remote?: string;
    log?: (line: string) => void;
  } = {},
): Promise<number> {
  const { given, fetchFn = fetch, init = runInit, remote = "origin", log = console.log } = options;
  if (teamKey.length === 0) {
    log("NOT_SET CURSOR_TEAM_API_KEY");
    return 1;
  }
  const welcome = welcomeText(readFileSync(join(root, SKILL), "utf8"));
  if (welcome === null) {
    log("WELCOME_MISSING");
    return 1;
  }
  let status = 0;
  let body: unknown = null;
  try {
    // The Admin API documents Basic authentication with the team key as the user name.
    const response = await fetchFn(TEAM_MEMBERS, {
      headers: { Authorization: `Basic ${Buffer.from(`${teamKey}:`).toString("base64")}` },
    });
    status = response.status;
    if (status === 200) body = await response.json();
  } catch {
    body = null;
  }
  if (!Array.isArray((body as { teamMembers?: unknown } | null)?.teamMembers)) {
    log(`TEAM_REFUSED ${status}`);
    return 1;
  }
  const profiles = readMemberProfiles(root);
  const { people, questions } = teamPeople(body, profiles, given);
  for (const question of questions) log(`ASK_NAME ${JSON.stringify(question)}`);

  let failed = false;
  const unrecorded = people.filter((person) => person.id.length > 0 && !profiles.some((profile) => profile.id === person.id));
  for (const person of unrecorded) writeMemberProfile(root, { ...person, outboxBranch: OUTBOX_BRANCH });
  if (unrecorded.length > 0 && !publishMemberIds(root, unrecorded, remote)) {
    log("PROFILES_NOT_SAVED");
    failed = true;
  }

  const added: string[] = [];
  for (const { name } of people) {
    const deliveries = await loadMemberDeliveries(root, name, remote);
    if (deliveries === null) {
      log("JOURNAL_UNREADABLE");
      return 1;
    }
    if (agentIdFromJournal(deliveries, OUTBOX_BRANCH) !== null) continue;
    if (init(root, name, welcome) === 0) added.push(name);
    else failed = true;
  }
  log(JSON.stringify({ members: people.length, added }));
  return failed ? 1 : 0;
}

if (import.meta.main) {
  const [flag, id = "", name = ""] = process.argv.slice(2);
  if (flag !== undefined && (flag !== "--name" || id.length === 0 || name.length === 0)) {
    console.error('usage: watch-members.ts [--name <cursor-user-id> "<name>"]');
    process.exit(1);
  }
  process.exit(await watchMembers(process.cwd(), process.env.CURSOR_TEAM_API_KEY ?? "", {
    given: flag === undefined ? {} : { [id]: name },
    remote: process.env.JOURNAL_REMOTE ?? "origin",
  }));
}

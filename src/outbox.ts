/** One standing cloud agent per member. The commit records the message. */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";

export const MAX_ATTEMPTS = 10;

export type AgentStatus = "ACTIVE" | "IDLE" | "ARCHIVED" | "STOPPED" | "NOT_FOUND" | "NONE";

/** Grops core — read-only, owned by Grops */
export const PROFILE_CORE_COMMENT = "Grops core — read-only, owned by Grops";
/** shared pool — readable and updatable by all nodes, supernodes, and generative agents */
export const PROFILE_SHARED_COMMENT = "shared pool — readable and updatable by all nodes, supernodes, and generative agents";
/** private — only this node/supernode/generative agent may read or write */
export const PROFILE_PRIVATE_COMMENT = "private — only this node/supernode/generative agent may read or write";

/**
 * Stable member record in git: .claude/profiles/<plain-name>/profile.json.
 * Core is name, id, and outboxBranch. Grops alone writes those.
 * shared is the common pool. private is one block per node name.
 * The cloud agent id stays in the runtime cache, not in id.
 */
export type MemberProfile = {
  name: string;
  id?: string;
  outboxBranch: string;
  shared?: Record<string, unknown>;
  private?: Record<string, Record<string, unknown>>;
};

/** Delivery view. agentId is the cached runtime id, resolved when a message is sent. */
export type Member = {
  name: string;
  outboxBranch: string;
  agentId: string | null;
};

export const MEMBERS_DIR = ".claude/profiles";

/** Ephemeral agent ids. Not committed. A missing cache id is filled from the newest accepted journal row, then a create. */
export const AGENT_CACHE_PATH = ".claude/agent-cache.json";

export type AgentCache = {
  agents: { name: string; agentId: string }[];
};

export type DeliveryInput = {
  member: Member;
  text: string;
  status: AgentStatus;
  runActive: boolean;
  runsChecked: boolean;
  alreadyDelivered: boolean;
  accountFull: boolean;
  keyRefused: boolean;
  attempts: number;
  maxAttempts?: number;
  /** The repository a new agent opens. It is part of the new agent's id. */
  repoUrl?: string;
};

export type DeliveryAction =
  | { type: "commit"; branch: string; text: string }
  | { type: "create"; displayName: string; text: string; agentId: string }
  | { type: "list-runs"; agentId: string }
  | { type: "follow-up"; agentId: string; text: string }
  | { type: "wait"; reason: "run-active" | "account-full" | "backoff" }
  | { type: "stop"; reason: "key-refused" | "too-many-attempts" | "already-delivered" | "unknown-branch" | "empty-message" | "expired" | "dead-letter" };

export function memberName(name: string): string {
  const trimmed = name.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith("auto-") ||
    trimmed.endsWith("Бот") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed.endsWith(".") ||
    /[\u0000-\u001f<>:"|?*]/.test(trimmed) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(trimmed)
  ) {
    throw new Error("display name is the member name only");
  }
  return trimmed;
}

/** Fixed UUID namespace for the one agent id of a member in one project. */
const AGENT_ID_NAMESPACE = "6f707364-6576-4f75-b462-6f7574626f78";

function uuidBytes(uuid: string): Buffer {
  return Buffer.from(uuid.replace(/-/g, ""), "hex");
}

/**
 * Client id for POST /v1/agents. A repeat of this id returns 409 agent_id_conflict instead of a second agent.
 * The repository keeps one name in two projects apart. A replacement also takes the id of the agent it replaces,
 * because the archived agent still holds the first id.
 */
export function agentIdForMember(name: string, repoUrl = "", replacedId = ""): string {
  const seed = [memberName(name), repoUrl.toLowerCase(), replacedId].join("\n");
  const hash = createHash("sha1")
    .update(Buffer.concat([uuidBytes(AGENT_ID_NAMESPACE), Buffer.from(seed, "utf8")]))
    .digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return `bc-${uuid}`;
}

/** One watched branch for every member. The branch name does not identify the member. */
export const OUTBOX_BRANCH = "outbox";

export function messagePath(name: string): string {
  return `outbox/${encodeURIComponent(memberName(name))}/message.txt`;
}

/** A file outbox/<encoded plain name>/message.txt on the shared branch is that member. */
export function memberFromMessagePath(path: string): MemberProfile | null {
  const prefix = "outbox/";
  const suffix = "/message.txt";
  if (!path.startsWith(prefix) || !path.endsWith(suffix)) return null;
  const encodedName = path.slice(prefix.length, path.length - suffix.length);
  if (encodedName.length === 0 || encodedName.includes("/")) return null;
  try {
    return { name: memberName(decodeURIComponent(encodedName)), outboxBranch: OUTBOX_BRANCH };
  } catch {
    return null;
  }
}

const TITLE_WORDS = 4;
const AGENT_DISPLAY_NAME_MAX = 100;
const AUTOMATION_PAGE_MAX = 20;
const AUTOMATION_PAGE_SIZE = 100;
export const RUNS_PAGE_SIZE = 100;
const HOLDER_NONCE_CHARS = 8;

/** Union of common stop words. Language is unknown, so one set covers every listed language. Short letter tokens are dropped by script, not by this set. */
const TITLE_STOP = new Set([
  "about", "above", "after", "again", "against", "all", "and", "any", "are", "because", "been", "before",
  "being", "below", "between", "both", "but", "can", "could", "did", "does", "doing", "down", "during",
  "each", "few", "for", "from", "further", "had", "has", "have", "having", "her", "here", "hers",
  "herself", "him", "himself", "his", "how", "into", "its", "itself", "just", "more", "most", "myself",
  "nor", "not", "now", "off", "once", "only", "other", "our", "ours", "ourselves", "out", "over", "own",
  "same", "she", "should", "some", "such", "than", "that", "the", "their", "theirs", "them", "themselves",
  "then", "there", "these", "they", "this", "those", "through", "too", "under", "until", "very", "was",
  "were", "what", "when", "where", "which", "while", "who", "whom", "why", "will", "with", "would", "you",
  "your", "yours", "yourself", "yourselves",
  "без", "более", "больше", "будет", "будто", "был", "была", "были", "было", "быть", "вам", "вас",
  "вдруг", "ведь", "вот", "впрочем", "все", "всегда", "всего", "всех", "всю", "где", "даже", "два",
  "для", "другой", "его", "ему", "если", "есть", "еще", "ещё", "зачем", "здесь", "или", "иногда", "как",
  "какая", "какой", "когда", "конечно", "кто", "куда", "лучше", "между", "меня", "мне", "много", "может",
  "мой", "моя", "над", "надо", "наконец", "нас", "него", "нее", "неё", "ней", "нельзя", "нет", "них",
  "один", "она", "они", "опять", "перед", "под", "после", "потом", "потому", "почти", "при", "про",
  "раз", "разве", "сам", "свою", "себе", "себя", "сейчас", "совсем", "так", "такой", "там", "тебя",
  "тем", "теперь", "тогда", "того", "тоже", "только", "том", "тот", "три", "тут", "уже", "хорошо",
  "хоть", "чего", "чем", "через", "что", "чтоб", "чтобы", "чуть", "эти", "этим", "этих", "это",
  "этого", "этой", "этом", "этот", "эту",
  "algo", "algunas", "algunos", "ante", "antes", "como", "con", "contra", "cual", "cuando", "del",
  "desde", "donde", "ella", "ellas", "ellos", "entre", "era", "erais", "eran", "eras", "eres", "esa",
  "esas", "ese", "eso", "esos", "esta", "estaba", "estamos", "estan", "estar", "estas", "este", "esto",
  "estos", "estoy", "fue", "fueron", "fui", "fuimos", "habeis", "haber", "habia", "han", "has", "hasta",
  "hay", "las", "les", "los", "mas", "mia", "mias", "mio", "mios", "mis", "mucho", "muchos", "muy",
  "nada", "nos", "nosotras", "nosotros", "nuestra", "nuestras", "nuestro", "nuestros", "otra", "otras",
  "otro", "otros", "para", "pero", "poco", "por", "porque", "que", "quien", "quienes", "sea", "sean",
  "segun", "ser", "sido", "siempre", "sin", "sobre", "sois", "somos", "soy", "sus", "tambien", "tanto",
  "tenemos", "tener", "tengo", "tiene", "tienen", "toda", "todas", "todo", "todos", "tus", "tuya",
  "tuyas", "tuyo", "tuyos", "una", "uno", "unos", "vosotras", "vosotros", "vuestra", "vuestras",
  "vuestro", "vuestros",
  "aber", "alle", "allem", "allen", "aller", "alles", "als", "also", "ander", "andere", "anderem",
  "anderen", "anderer", "anderes", "anderm", "andern", "anderr", "anders", "auch", "auf", "aus", "bei",
  "bin", "bis", "bist", "damit", "dann", "das", "dass", "daß", "dein", "deine", "deinem", "deinen",
  "deiner", "dem", "den", "denn", "der", "des", "dessen", "dich", "die", "dies", "diese", "dieselbe",
  "dieselben", "diesem", "diesen", "dieser", "dieses", "dir", "doch", "dort", "durch", "ein", "eine",
  "einem", "einen", "einer", "eines", "etwas", "euch", "euer", "eure", "fuer", "für", "gegen", "gewesen",
  "hab", "habe", "haben", "hatte", "hatten", "hier", "hin", "hinter", "ich", "ihm", "ihn", "ihnen", "ihr",
  "ihre", "ihrem", "ihren", "ihrer", "indem", "ins", "ist", "jede", "jedem", "jeden", "jeder", "jedes",
  "jene", "jenem", "jenen", "jener", "jenes", "jetzt", "kann", "kannst", "kein", "keine", "keinem",
  "keinen", "keiner", "keines", "koennen", "können", "koennte", "könnte", "machen", "manche", "manchem",
  "manchen", "mancher", "manches", "mein", "meine", "meinem", "meinen", "meiner", "mich", "mir", "mit",
  "muss", "musste", "muß", "müssen", "nach", "nachdem", "nein", "nicht", "nichts", "noch", "nun", "nur",
  "oder", "ohne", "sehr", "sein", "seine", "seinem", "seinen", "seiner", "selbst", "sich", "sie", "sind",
  "solche", "solchem", "solchen", "solcher", "solches", "soll", "sollen", "sollte", "sondern", "sonst",
  "ueber", "über", "uns", "unser", "unsere", "unserem", "unseren", "unserer", "unter", "viel", "vom",
  "von", "vor", "waehrend", "während", "waren", "warst", "weg", "weil", "weiter", "welche", "welchem",
  "welchen", "welcher", "welches", "wenn", "werde", "werden", "wie", "wieder", "will", "wir", "wird",
  "wirst", "wollen", "wollte", "wuerde", "würde", "zum", "zur", "zwar", "zwischen",
  "aie", "aient", "aies", "alors", "apres", "après", "aucun", "aussi", "autre", "avant", "avec", "avoir",
  "cela", "ces", "ceux", "chaque", "comme", "dans", "des", "dedans", "dehors", "depuis", "deux",
  "devrait", "doit", "donc", "encore", "fait", "faites", "fois", "font", "hors", "ici", "ils", "juste",
  "leur", "leurs", "maintenant", "mais", "meme", "même", "mes", "moins", "mon", "notre", "nous",
  "nouveaux", "par", "parce", "pas", "peut", "peu", "plupart", "pour", "pourquoi", "quand", "quel",
  "quelle", "quelles", "quels", "qui", "sans", "ses", "seulement", "sien", "soi", "soient", "soit",
  "sont", "sous", "soyez", "sur", "tandis", "tellement", "tels", "tes", "tous", "tout", "trop", "très",
  "une", "voient", "vont", "votre", "vous", "étaient", "état", "étions", "été", "être",
]);

const CJK_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function titleTokens(segment: string): string[] {
  return segment
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((word) => word.length > 0);
}

function stripTitleNoise(text: string): string {
  return text
    .replace(/\.{2,}/g, " ")
    .replace(/(^|\s)[^\s\p{L}\p{N}]+(?=\s|$)/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitTitleSentences(paragraph: string): string[] {
  return stripTitleNoise(paragraph).split(/[.!?]+/).map((part) => part.trim()).filter((part) => part.length > 0);
}

function titleLines(text: string): string[] {
  return text.split(/\r?\n/).map((part) => part.trim()).filter((part) => part.length > 0);
}

function repeatingTitleWords(segments: string[]): Set<string> {
  const repeating = new Set<string>();
  if (segments.length < 2) return repeating;
  const counts = new Map<string, number>();
  for (const segment of segments) {
    const seen = new Set(titleTokens(segment).map((word) => word.toLowerCase()));
    for (const word of seen) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const majority = segments.length / 2;
  for (const [word, count] of counts) {
    if (count > majority) repeating.add(word);
  }
  return repeating;
}

function isTitleContent(word: string, repeating: Set<string>): boolean {
  const key = word.toLowerCase();
  if (TITLE_STOP.has(key) || repeating.has(key)) return false;
  if (CJK_SCRIPT.test(word) || [...word].length >= 3) return true;
  return !/^\p{L}+$/u.test(word);
}

function pickTitleWords(sentenceContent: string[], fullTextContent: string[], sentenceWords: string[], allTokens: string[]): string[] {
  if (sentenceContent.length > 0) return sentenceContent;
  if (fullTextContent.length > 0) return fullTextContent;
  if (sentenceWords.length > 0) return sentenceWords;
  return allTokens;
}

/** A few words that name the topic of the message that started the chat. */
export function chatTitle(text: string): string {
  const lines = titleLines(text);
  const paragraph = lines[0] ?? "";
  const sentence = splitTitleSentences(paragraph)[0] ?? "";
  const sentenceWords = titleTokens(sentence);
  const segments = lines.length >= 2 ? lines : splitTitleSentences(paragraph);
  const repeating = repeatingTitleWords(segments);
  const sentenceContent = sentenceWords.filter((word) => isTitleContent(word, repeating));
  const allTokens = titleTokens(stripTitleNoise(text.replace(/\r?\n/g, " ")));
  const fullTextContent = allTokens.filter((word) => isTitleContent(word, repeating));
  const picked = pickTitleWords(sentenceContent, fullTextContent, sentenceWords, allTokens).slice(0, TITLE_WORDS);
  if (picked.length === 0) return "";
  const phrase = picked.join(" ");
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** Card name: plain name, then the chat title. The profile stores the plain name only. */
export function agentDisplayName(name: string, text: string): string {
  const plain = memberName(name);
  const title = chatTitle(text);
  if (title.length === 0) throw new Error("chat title is required");
  const head = `${plain} — `;
  const room = AGENT_DISPLAY_NAME_MAX - head.length;
  if (room < 1) throw new Error("member name leaves no room for a chat title");
  const clipped = title.length > room ? title.slice(0, room).trimEnd() : title;
  if (clipped.length === 0) throw new Error("chat title is required");
  return `${head}${clipped}`;
}

function agentIsGone(status: AgentStatus, agentId: string | null): boolean {
  if (agentId === null || status === "NOT_FOUND") return true;
  return status === "ARCHIVED" || status === "STOPPED";
}

/** Next delivery step. A commit is recorded separately and does not start an agent. */
export function nextDelivery(input: DeliveryInput): DeliveryAction {
  const name = memberName(input.member.name);
  if (input.keyRefused) return { type: "stop", reason: "key-refused" };
  if (input.accountFull) return { type: "wait", reason: "account-full" };
  if (input.alreadyDelivered) return { type: "stop", reason: "already-delivered" };
  if (agentIsGone(input.status, input.member.agentId)) {
    const agentId = agentIdForMember(name, input.repoUrl, input.member.agentId ?? "");
    return { type: "create", displayName: agentDisplayName(name, input.text), text: input.text, agentId };
  }
  if (input.attempts >= (input.maxAttempts ?? MAX_ATTEMPTS)) return { type: "stop", reason: "too-many-attempts" };
  if (input.runActive) return { type: "wait", reason: "run-active" };
  if (!input.runsChecked) return { type: "list-runs", agentId: input.member.agentId as string };
  return { type: "follow-up", agentId: input.member.agentId as string, text: input.text };
}

export function recordCommit(member: Member, text: string): DeliveryAction {
  memberName(member.name);
  return { type: "commit", branch: member.outboxBranch, text };
}

/** Commit first, then one delivery step. Person and bot share the same agent. */
export function openMessage(input: DeliveryInput): DeliveryAction[] {
  return [recordCommit(input.member, input.text), nextDelivery(input)];
}

export function memberProfilePath(name: string, dir = MEMBERS_DIR): string {
  return `${dir}/${memberName(name)}/profile.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldsOf(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const fields: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "_comment") continue;
    fields[key] = item;
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

function parsePrivate(value: unknown): Record<string, Record<string, unknown>> | undefined {
  if (!isRecord(value)) return undefined;
  const blocks: Record<string, Record<string, unknown>> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "_comment" || !isRecord(item)) continue;
    const fields = fieldsOf(item);
    if (fields) blocks[key] = fields;
  }
  return Object.keys(blocks).length > 0 ? blocks : undefined;
}

function parseMemberProfile(raw: string): MemberProfile | null {
  try {
    const parsed = JSON.parse(raw) as { name?: unknown; id?: unknown; outboxBranch?: unknown; shared?: unknown; private?: unknown };
    if (typeof parsed.name !== "string" || typeof parsed.outboxBranch !== "string") return null;
    const name = memberName(parsed.name);
    const outboxBranch = parsed.outboxBranch.trim();
    if (outboxBranch.length === 0) return null;
    const profile: MemberProfile = { name, outboxBranch };
    if (typeof parsed.id === "string" && parsed.id.trim().length > 0) profile.id = parsed.id.trim();
    const shared = fieldsOf(parsed.shared);
    const blocks = parsePrivate(parsed.private);
    if (shared) profile.shared = shared;
    if (blocks) profile.private = blocks;
    return profile;
  } catch {
    return null;
  }
}

function visibleToNode(profile: MemberProfile, nodeName: string): MemberProfile {
  const node = nodeName.trim();
  if (node.length === 0) return profile;
  const block = profile.private?.[node];
  const visible: MemberProfile = { name: profile.name, outboxBranch: profile.outboxBranch };
  if (profile.id) visible.id = profile.id;
  if (profile.shared) visible.shared = profile.shared;
  if (block) visible.private = { [node]: block };
  return visible;
}

function profileDocument(profile: MemberProfile): Record<string, unknown> {
  const document: Record<string, unknown> = {
    _comment: PROFILE_CORE_COMMENT,
    name: profile.name,
  };
  if (profile.id) document.id = profile.id;
  document.outboxBranch = profile.outboxBranch;
  if (profile.shared && Object.keys(profile.shared).length > 0) {
    document.shared = { _comment: PROFILE_SHARED_COMMENT, ...profile.shared };
  }
  if (profile.private && Object.keys(profile.private).length > 0) {
    document.private = { _comment: PROFILE_PRIVATE_COMMENT, ...profile.private };
  }
  return document;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function readStoredProfile(root: string, name: string, dir: string): MemberProfile | null {
  const raw = readText(join(root, memberProfilePath(name, dir)));
  return raw === null ? null : parseMemberProfile(raw);
}

/** Read one profile. A node name hides every other private block. */
export function readMemberProfile(root: string, name: string, dir = MEMBERS_DIR, nodeName = ""): MemberProfile | null {
  const profile = readStoredProfile(root, name, dir);
  return profile === null ? null : visibleToNode(profile, nodeName);
}

/** Read every profile. A node name hides every other private block. */
export function readMemberProfiles(root: string, dir = MEMBERS_DIR, nodeName = ""): MemberProfile[] {
  let entries: { name: string; isDirectory: () => boolean }[] = [];
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  }
  const profiles: MemberProfile[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const raw = readText(join(root, dir, entry.name, "profile.json"));
    if (raw === null) continue;
    const profile = parseMemberProfile(raw);
    if (profile) profiles.push(visibleToNode(profile, nodeName));
  }
  return profiles;
}

export function memberByName(profiles: MemberProfile[], name: string): MemberProfile | null {
  try {
    const plain = memberName(name);
    return profiles.find((profile) => profile.name === plain) ?? null;
  } catch {
    return null;
  }
}

const CORE_FIELDS = new Set(["name", "id", "outboxBranch", "_comment", "shared", "private"]);

function writeNodeFields(root: string, existing: MemberProfile | null, profile: MemberProfile, nodeName: string, dir: string): void {
  if (!existing) throw new Error("profile is missing");
  if (memberName(profile.name) !== existing.name || profile.outboxBranch.trim() !== existing.outboxBranch) {
    throw new Error("Grops core is read-only");
  }
  if (profile.id !== undefined && profile.id !== existing.id) throw new Error("Grops core is read-only");
  const shared = { ...(existing.shared ?? {}) };
  for (const [key, value] of Object.entries(profile.shared ?? {})) {
    if (CORE_FIELDS.has(key)) throw new Error("Grops core is read-only");
    shared[key] = value;
  }
  const blocks = { ...(existing.private ?? {}) };
  if (profile.private) {
    const keys = Object.keys(profile.private);
    const block = profile.private[nodeName];
    if (nodeName === "_comment" || keys.length !== 1 || keys[0] !== nodeName || !isRecord(block) || "_comment" in block) {
      throw new Error("private block is isolated");
    }
    const fields = fieldsOf(block);
    if (!fields) throw new Error("private block is isolated");
    blocks[nodeName] = { ...blocks[nodeName], ...fields };
  }
  const stored: MemberProfile = { name: existing.name, outboxBranch: existing.outboxBranch };
  if (existing.id) stored.id = existing.id;
  if (Object.keys(shared).length > 0) stored.shared = shared;
  if (Object.keys(blocks).length > 0) stored.private = blocks;
  writeJsonAtomic(join(root, memberProfilePath(stored.name, dir)), profileDocument(stored));
}

/** Grops writes the core. A node name may update the shared pool and only its private block. */
export function writeMemberProfile(root: string, profile: MemberProfile, dir = MEMBERS_DIR, nodeName = ""): void {
  const name = memberName(profile.name);
  const outboxBranch = profile.outboxBranch.trim();
  if (outboxBranch.length === 0) throw new Error("outbox branch is required");
  const existing = readStoredProfile(root, name, dir);
  const node = nodeName.trim();
  if (node.length > 0) {
    writeNodeFields(root, existing, profile, node, dir);
    return;
  }
  if (profile.shared || profile.private) throw new Error("node name is required");
  const id = typeof profile.id === "string" && profile.id.trim().length > 0 ? profile.id.trim() : existing?.id;
  const stored: MemberProfile = { name, outboxBranch };
  if (id) stored.id = id;
  if (existing?.shared) stored.shared = existing.shared;
  if (existing?.private) stored.private = existing.private;
  writeJsonAtomic(join(root, memberProfilePath(name, dir)), profileDocument(stored));
}

export function readAgentCache(root: string): AgentCache {
  const raw = readText(join(root, AGENT_CACHE_PATH));
  if (raw === null) return { agents: [] };
  try {
    const parsed = JSON.parse(raw) as AgentCache;
    if (!Array.isArray(parsed.agents)) return { agents: [] };
    return {
      agents: parsed.agents.filter(
        (row) => typeof row?.name === "string" && typeof row.agentId === "string" && row.agentId.length > 0,
      ),
    };
  } catch {
    return { agents: [] };
  }
}

export function cachedAgentId(cache: AgentCache, name: string): string | null {
  const plain = memberName(name);
  const row = cache.agents.find((item) => item.name === plain);
  return row ? row.agentId : null;
}

/** The cache is per machine. An accepted journal row is the copy that travels with the branch. */
export function agentIdFromJournal(file: DeliveriesFile, branch: string): string | null {
  let found: DeliveryMark | null = null;
  for (const row of file.delivered) {
    if (row.branch !== branch || row.handlerName !== CURSOR_AGENT_HANDLER) continue;
    if (!deliverySettled(row) || row.agentId.length === 0) continue;
    if (!found || row.claimedAt >= found.claimedAt) found = row;
  }
  return found ? found.agentId : null;
}

export function rememberAgent(cache: AgentCache, name: string, agentId: string): AgentCache {
  const plain = memberName(name);
  const kept = cache.agents.filter((row) => row.name !== plain);
  if (agentId.length > 0) kept.push({ name: plain, agentId });
  return { agents: kept };
}

/** Cache first, then the newest accepted journal row. A journal id is written back into the cache. */
export function resolveAgentId(root: string, name: string, deliveries: DeliveriesFile, branch: string): string | null {
  const cache = readAgentCache(root);
  const fromCache = cachedAgentId(cache, name);
  if (fromCache) return fromCache;
  const fromJournal = agentIdFromJournal(deliveries, branch);
  if (fromJournal) writeAgentCache(root, rememberAgent(cache, name, fromJournal));
  return fromJournal;
}

export function writeAgentCache(root: string, cache: AgentCache): void {
  writeJsonAtomic(join(root, AGENT_CACHE_PATH), cache);
}

function createAgentPayload(
  displayName: string,
  agentId: string,
  text: string,
  repoUrl: string,
): { name: string; agentId: string; prompt: { text: string }; repos?: { url: string }[] } {
  const body: { name: string; agentId: string; prompt: { text: string }; repos?: { url: string }[] } = {
    name: displayName,
    agentId,
    prompt: { text },
  };
  if (repoUrl.length > 0) body.repos = [{ url: repoUrl }];
  return body;
}

export function createAgentBody(
  name: string,
  text: string,
  repoUrl: string,
): { name: string; agentId: string; prompt: { text: string }; repos?: { url: string }[] } {
  return createAgentPayload(agentDisplayName(name, text), agentIdForMember(name, repoUrl), text, repoUrl);
}

export function followUpBody(text: string): { prompt: { text: string } } {
  return { prompt: { text } };
}

export function httpSecretBody(value: string): { value: string; type: string; http: { scheme: string; host: string } } {
  return { value, type: "http_secret", http: { scheme: "bearer", host: "api.cursor.com" } };
}

/** An HTTP secret reaches the VM as this placeholder. The proxy outside puts the key into the Bearer header. */
export function isSecretPlaceholder(value: string): boolean {
  return value.startsWith("cursor-http-secret-");
}

/** The https address of a git remote, without credentials. Empty when the remote is not a hosted repository. */
export function repoUrlFromRemote(remote: string): string {
  const text = remote.trim().replace(/\/+$/, "").replace(/\.git$/, "");
  const ssh = text.match(/^ssh:\/\/(?:[^@/]+@)?([^:/]+)(?::\d+)?\/(.+)$/) ?? text.match(/^git@([^:/]+):(.+)$/);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    return `https://${url.host}${url.pathname}`;
  } catch {
    return "";
  }
}

/** The repository a new standing agent opens: REPO_URL, or this clone's origin. One spelling, because the agent id depends on it. */
export function agentRepoUrl(cwd: string): string {
  return repoUrlFromRemote(process.env.REPO_URL || gitResult(cwd, ["config", "--get", "remote.origin.url"]).stdout);
}

/** Bearer, not Basic: Basic would encode an HTTP secret placeholder, and the proxy could not replace it. */
export async function sendJson(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  url: string,
  apiKey: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  try {
    const response = await fetchFn(url, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    if (raw.length === 0) return { status: response.status, body: null };
    try {
      return { status: response.status, body: JSON.parse(raw) as unknown };
    } catch {
      return { status: response.status, body: null };
    }
  } catch {
    return { status: 0, body: null };
  }
}

export function agentIdFromCreate(status: number, body: unknown): string | null {
  if ((status !== 200 && status !== 201) || body === null || typeof body !== "object") return null;
  const record = body as { agent?: { id?: unknown }; run?: { agentId?: unknown }; backgroundComposerId?: unknown };
  if (typeof record.agent?.id === "string" && record.agent.id.length > 0) return record.agent.id;
  if (typeof record.run?.agentId === "string" && record.run.agentId.length > 0) return record.run.agentId;
  if (typeof record.backgroundComposerId === "string" && record.backgroundComposerId.length > 0) return record.backgroundComposerId;
  return null;
}

/** Run id from a create or follow-up response. Absent unless the API accepted the call. */
export function runIdFromResponse(status: number, body: unknown): string | null {
  if ((status !== 200 && status !== 201) || body === null || typeof body !== "object") return null;
  const record = body as { run?: { id?: unknown }; agent?: { latestRunId?: unknown } };
  if (typeof record.run?.id === "string" && record.run.id.length > 0) return record.run.id;
  if (typeof record.agent?.latestRunId === "string" && record.agent.latestRunId.length > 0) return record.agent.latestRunId;
  return null;
}

export function outcomeFromStatus(status: number, code: string): "ok" | "wait" | "key" | "fail" {
  if (status === 200 || status === 201) return "ok";
  if (status === 429 || code === "agent_busy" || code === "rate_limit_exceeded") return "wait";
  if (status === 401 || status === 403) return "key";
  return "fail";
}

function branchIn(value: unknown, branch: string): boolean {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.branch === branch) return true;
  return Object.values(record).some((child) => branchIn(child, branch));
}

function triggerWatches(value: unknown, branch: string): boolean {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const push = "push" in record || "gitPush" in record || "git_push" in record;
  if (push && branchIn(record, branch)) return true;
  return Object.values(record).some((child) => triggerWatches(child, branch));
}

/** Automation ids whose push trigger watches this branch. The API cannot turn that trigger off. */
export function namedPushTriggers(list: unknown, branch: string): { id: string; name: string }[] {
  const items = (list as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const found: { id: string; name: string }[] = [];
  for (const item of items) {
    if (item === null || typeof item !== "object") continue;
    const record = item as { id?: unknown; name?: unknown; enabled?: unknown; workflow?: { triggers?: unknown } };
    if (record.enabled === false) continue;
    if (typeof record.id !== "string" || !Array.isArray(record.workflow?.triggers)) continue;
    if (!record.workflow.triggers.some((trigger) => triggerWatches(trigger, branch))) continue;
    found.push({ id: record.id, name: typeof record.name === "string" ? record.name : "" });
  }
  return found;
}

async function automationPages(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  apiKey: string,
  query: string,
): Promise<{ status: number; items: unknown[]; truncated: boolean }> {
  const items: unknown[] = [];
  let cursor = "";
  for (let page = 0; page < AUTOMATION_PAGE_MAX; page += 1) {
    const suffix = cursor.length > 0 ? `&cursor=${encodeURIComponent(cursor)}` : "";
    const listed = await sendJson(fetchFn, `https://api.cursor.com/v1/automations?${query}&limit=${AUTOMATION_PAGE_SIZE}${suffix}`, apiKey, "GET");
    if (listed.status !== 200 || listed.body === null || typeof listed.body !== "object") {
      return { status: listed.status, items, truncated: false };
    }
    const body = listed.body as { items?: unknown; nextCursor?: unknown };
    if (Array.isArray(body.items)) items.push(...body.items);
    cursor = typeof body.nextCursor === "string" ? body.nextCursor : "";
    if (cursor.length === 0) return { status: 200, items, truncated: false };
  }
  return { status: 200, items, truncated: true };
}

/** Personal automations, then team automations. A team API key cannot list the personal scope. */
export async function listVisibleAutomations(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  apiKey: string,
  teamId = "",
): Promise<{ status: number; body: unknown }> {
  const items: unknown[] = [];
  const personal = await automationPages(fetchFn, apiKey, "scope=personal");
  if (personal.status === 200) {
    items.push(...personal.items);
    if (personal.truncated) return { status: 503, body: { items } };
  } else if (personal.status !== 403) {
    return { status: personal.status, body: { items: personal.items } };
  }
  const teamQuery = teamId.trim().length > 0 ? `scope=team&teamId=${encodeURIComponent(teamId.trim())}` : "scope=team";
  if (personal.status === 403 || teamId.trim().length > 0) {
    const team = await automationPages(fetchFn, apiKey, teamQuery);
    if (team.status !== 200) return { status: team.status === 0 ? personal.status : team.status, body: { items } };
    items.push(...team.items);
    if (team.truncated) return { status: 503, body: { items } };
  } else if (personal.status === 200) {
    const team = await automationPages(fetchFn, apiKey, "scope=team");
    if (team.status === 200) {
      items.push(...team.items);
      if (team.truncated) return { status: 503, body: { items } };
    }
  }
  if (personal.status !== 200 && items.length === 0) return { status: personal.status, body: { items } };
  return { status: 200, body: { items } };
}

export type TriggerConfig = {
  membersDir: string;
  maxAttempts: number;
  claimLeaseMs: number;
  automationName: string;
};

/**
 * A claim is the lease before the API returns a run id. It is kept for 15 minutes, so a crash
 * before the accepted commit can be taken again. An accepted row already holds that run id and is not leased.
 * Override with claimLeaseMs in .claude/automations/outbox-trigger.json.
 */
export const DEFAULT_CLAIM_LEASE_MS = 15 * 60 * 1000;

/** Failed attempt 1 waits 30 seconds. Each later attempt doubles, and the wait never exceeds one hour. */
export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_CAP_MS = 60 * 60 * 1000;

const BACKOFF_MAX_EXPONENT = 31;

export function outboxBackoffMs(retryCount: number): number {
  const exponent = Math.max(0, retryCount - 1);
  if (exponent >= BACKOFF_MAX_EXPONENT) return BACKOFF_CAP_MS;
  return Math.min(BACKOFF_BASE_MS * 2 ** exponent, BACKOFF_CAP_MS);
}

/** How long a journal row blocks a repeat delivery. The clock starts when the row is created. Delivery skips a row past this time. Prune appends a line later. It does not delete a lock or an accepted line. */
export const JOURNAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const defaultTriggerConfig: TriggerConfig = {
  membersDir: MEMBERS_DIR,
  maxAttempts: MAX_ATTEMPTS,
  claimLeaseMs: DEFAULT_CLAIM_LEASE_MS,
  automationName: "outbox-trigger",
};

export type DeliveryState = "claimed" | "accepted" | "completed" | "failed" | "expired" | "dead";
export type DeliveryMark = {
  key: string;
  branch: string;
  messageId: string;
  handlerName: string;
  state: DeliveryState;
  attempts: number;
  agentId: string;
  /** Set when the API accepts the call. Empty while the row is only claimed. */
  runId: string;
  claimedAt: number;
  /** Fencing token. A later claim has a higher number. A stale accept must not overwrite it. */
  claimVersion: number;
  expiresAt: number;
  /** Earliest time a failed row may be claimed again. Absent on a fresh claim. */
  availableAt?: number;
};
export type DeliveriesFile = { delivered: DeliveryMark[] };

export type CommitFacts = {
  branch: string;
  text: string;
  messageId: string;
  now: number;
  status: AgentStatus;
  runActive: boolean;
  runsChecked: boolean;
  accountFull: boolean;
  keyRefused: boolean;
  attempts: number;
  repoUrl?: string;
};

export function messageIdFromContent(branch: string, text: string): string {
  return createHash("sha256").update(`${branch.length}\0${branch}\0${text.length}\0${text}`).digest("hex");
}

/** Stable handler id. Renaming it is a new pair and would deliver the same event again. */
export const CURSOR_AGENT_HANDLER = "cursor-agent";

export function deliveryKey(branch: string, messageId: string, handlerName = CURSOR_AGENT_HANDLER): string {
  const handler = handlerName.trim();
  if (handler.length === 0 || handler.includes(":") || handler.includes("/") || handler.includes("\n")) {
    throw new Error("handler name is a stable id");
  }
  return `${handler}:${branch}:${messageId}`;
}

export function claimIsFresh(row: DeliveryMark, now: number, leaseMs: number): boolean {
  return row.state === "claimed" && now - row.claimedAt < leaseMs;
}

/** Accepted, or a row already marked completed. The handler key holds it. The lease does not. */
export function deliverySettled(row: DeliveryMark): boolean {
  return row.state === "accepted" || row.state === "completed";
}

export function deliveryExpired(row: DeliveryMark, now: number): boolean {
  return row.state === "expired" || row.expiresAt <= now;
}

export function claimDelivery(
  file: DeliveriesFile,
  branch: string,
  messageId: string,
  now = Date.now(),
  leaseMs = DEFAULT_CLAIM_LEASE_MS,
  handlerName = CURSOR_AGENT_HANDLER,
): { file: DeliveriesFile; send: boolean; key: string } {
  const handler = handlerName.trim();
  const key = deliveryKey(branch, messageId, handler);
  const existing = file.delivered.find((row) => row.key === key);
  if (!existing) {
    return {
      key,
      send: true,
      file: {
        delivered: [
          ...file.delivered,
          {
            key,
            branch,
            messageId,
            handlerName: handler,
            state: "claimed",
            attempts: 0,
            agentId: "",
            runId: "",
            claimedAt: now,
            claimVersion: 1,
            expiresAt: now + JOURNAL_TTL_MS,
          },
        ],
      },
    };
  }
  if (existing.state === "dead") return { file, send: false, key };
  if (existing.state === "failed" && (existing.availableAt ?? 0) > now) return { file, send: false, key };
  if (deliveryExpired(existing, now)) {
    return {
      key,
      send: false,
      file: {
        delivered: file.delivered.map((row) => (row.key === key ? { ...row, state: "expired" } : row)),
      },
    };
  }
  if (deliverySettled(existing) || claimIsFresh(existing, now, leaseMs)) return { file, send: false, key };
  const attempts = existing.state === "claimed" ? existing.attempts + 1 : existing.attempts;
  return {
    key,
    send: true,
    file: {
      delivered: file.delivered.map((row) =>
        row.key === key
          ? { ...row, state: "claimed", agentId: "", runId: "", claimedAt: now, attempts, claimVersion: (row.claimVersion ?? 0) + 1 }
          : row,
      ),
    },
  };
}

/** Record the API accept. The run id and this state are one journal row. The run is not waited on. */
export function acceptDelivery(file: DeliveriesFile, key: string, agentId: string, runId: string): DeliveriesFile {
  return { delivered: file.delivered.map((row) => (row.key === key ? { ...row, state: "accepted", agentId, runId } : row)) };
}

export function releaseDelivery(file: DeliveriesFile, key: string, now = Date.now()): DeliveriesFile {
  return {
    delivered: file.delivered.map((row) => {
      if (row.key !== key) return row;
      const attempts = row.attempts + 1;
      const dead = attempts >= MAX_ATTEMPTS;
      return {
        ...row,
        state: dead ? "dead" : "failed",
        attempts,
        agentId: "",
        runId: "",
        availableAt: now + outboxBackoffMs(attempts),
      };
    }),
  };
}

function claimGeneration(row: DeliveryMark): number {
  return row.claimVersion ?? 0;
}

export function mergeDeliveryRow(fresh: DeliveriesFile, row: DeliveryMark): { file: DeliveriesFile; written: boolean } {
  const current = fresh.delivered.find((item) => item.key === row.key);
  if (current && claimGeneration(current) > claimGeneration(row)) return { file: fresh, written: false };
  if (current && claimGeneration(current) === claimGeneration(row) && current.claimedAt > row.claimedAt) return { file: fresh, written: false };
  if (current && (deliverySettled(current) || current.state === "dead")) return { file: fresh, written: false };
  const delivered = fresh.delivered.filter((item) => item.key !== row.key);
  delivered.push(row);
  return { file: { delivered }, written: true };
}

export function writeJsonAtomic(path: string, value: unknown): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const temp = join(directory, `.${basename(path)}.${process.pid}.tmp`);
  writeFileSync(temp, JSON.stringify(value, null, 2));
  try {
    renameSync(temp, path);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "EEXIST" && code !== "EPERM" && code !== "EACCES") {
      rmSync(temp, { force: true });
      throw error;
    }
    copyFileSync(temp, path);
    rmSync(temp, { force: true });
  }
}

export function pruneSubject(subject: string): boolean {
  return subject.startsWith("prune");
}

/** The host's one signal that a person joined the Cursor team: the whole commit subject or the whole message text. */
export const NEW_MEMBER_PHRASE = "NEW_MEMBER_ADDED";

export function isNewMemberSignal(text: string): boolean {
  return text.trim().toUpperCase() === NEW_MEMBER_PHRASE;
}

/** Subject of the commit that records members on `outbox`. The push it makes delivers nothing. */
export const PROFILES_SUBJECT = "member profiles";

export function decideFromCommit(
  config: TriggerConfig,
  profile: MemberProfile | null,
  agentId: string | null,
  deliveries: DeliveriesFile,
  facts: CommitFacts,
): DeliveryAction {
  if (facts.text.trim().length === 0) return { type: "stop", reason: "empty-message" };
  if (!profile || profile.outboxBranch !== facts.branch) return { type: "stop", reason: "unknown-branch" };
  const mark = facts.messageId.length === 0
    ? undefined
    : deliveries.delivered.find((item) => item.key === deliveryKey(facts.branch, facts.messageId));
  if (mark && deliveryExpired(mark, facts.now)) return { type: "stop", reason: "expired" };
  if (mark?.state === "dead") return { type: "stop", reason: "dead-letter" };
  const freshClaim = mark?.state === "claimed" && claimIsFresh(mark, facts.now, config.claimLeaseMs);
  if ((mark && deliverySettled(mark)) || freshClaim) return { type: "stop", reason: "already-delivered" };
  const attempts = mark?.state === "claimed" ? mark.attempts + 1 : mark?.attempts ?? facts.attempts;
  if (attempts >= config.maxAttempts) return { type: "stop", reason: "too-many-attempts" };
  if (mark?.state === "failed" && (mark.availableAt ?? 0) > facts.now) return { type: "wait", reason: "backoff" };
  return nextDelivery({
    member: { name: profile.name, outboxBranch: profile.outboxBranch, agentId },
    text: facts.text,
    status: facts.status,
    runActive: facts.runActive,
    runsChecked: facts.runsChecked,
    alreadyDelivered: false,
    accountFull: facts.accountFull,
    keyRefused: facts.keyRefused,
    attempts,
    maxAttempts: config.maxAttempts,
    repoUrl: facts.repoUrl,
  });
}

export function statusFromAgent(status: number, body: unknown): AgentStatus {
  if (status === 404) return "NOT_FOUND";
  if (status !== 200 || body === null || typeof body !== "object") return "NONE";
  const record = body as { status?: unknown; agent?: { status?: unknown } };
  const value = record.agent?.status ?? record.status;
  if (value === "ACTIVE" || value === "IDLE" || value === "ARCHIVED" || value === "STOPPED") return value;
  return "NONE";
}

export function runIsActive(body: unknown): boolean {
  const record = body as { items?: { status?: string }[]; runs?: { status?: string }[] } | null;
  const runs = record?.items ?? record?.runs;
  if (!Array.isArray(runs)) return false;
  return runs.some((run) => run.status === "CREATING" || run.status === "RUNNING" || run.status === "WAITING_FOR_BACKGROUND_WORK");
}

export function triggerSetupMessage(automationName: string): string {
  return [
    "TRIGGER_UNSET",
    "Init continues. The push trigger is not saved, and this script cannot save it.",
    "Once per domain, the host saves this automation on this repository, on the Cursor Automations page or with /automate in a local agent session. A cloud agent cannot save it:",
    `Name: ${automationName}. Model: Grok 4.7 Extra High. Fast off. Trigger: Push to branch ${OUTBOX_BRANCH}, once for the domain. Do not watch branch journal. Prompt: the file .claude/automations/outbox-trigger.md. The run executes bun .claude/scripts/deliver-outbox.ts and does not replace the member agent.`,
    "Review the draft before it is saved. Check the name, the push trigger, and the prompt. Then run bun .claude/scripts/init-outbox.ts again.",
  ].join("\n");
}

export function errorCode(body: unknown): string {
  if (body === null || typeof body !== "object") return "";
  const code = (body as { error?: { code?: unknown } }).error?.code;
  return typeof code === "string" ? code : "";
}

export function isAgentIdConflict(status: number, body: unknown): boolean {
  return status === 409 && errorCode(body) === "agent_id_conflict";
}

function runIdOnAgent(body: unknown): string | null {
  if (body === null || typeof body !== "object") return null;
  const record = body as { latestRunId?: unknown; agent?: { latestRunId?: unknown } };
  if (typeof record.latestRunId === "string" && record.latestRunId.length > 0) return record.latestRunId;
  if (typeof record.agent?.latestRunId === "string" && record.agent.latestRunId.length > 0) return record.agent.latestRunId;
  return null;
}

/**
 * A 200 or 201 carries the new agent. A 409 agent_id_conflict means that bc-uuid already exists:
 * read it and take latestRunId. Init uses this for the welcome: a member who already has the chat gets no second one.
 * Delivery uses createForMessage, because there the text still has to arrive.
 */
export async function acceptedCreate(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  apiKey: string,
  id: string,
  status: number,
  body: unknown,
): Promise<{ agentId: string; runId: string | null }> {
  if (isAgentIdConflict(status, body)) {
    const got = await sendJson(fetchFn, `https://api.cursor.com/v1/agents/${id}`, apiKey, "GET");
    if (got.status !== 200) return { agentId: "", runId: null };
    const record = got.body as { id?: unknown } | null;
    const agentId = record !== null && typeof record?.id === "string" && record.id.length > 0 ? record.id : id;
    return { agentId, runId: runIdOnAgent(got.body) };
  }
  return { agentId: agentIdFromCreate(status, body) ?? "", runId: runIdFromResponse(status, body) };
}

export async function perform(
  action: DeliveryAction,
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  apiKey: string,
  repoUrl: string,
): Promise<{ status: number; body: unknown } | null> {
  if (action.type === "commit") return null;
  if (action.type === "create") {
    return sendJson(fetchFn, "https://api.cursor.com/v1/agents", apiKey, "POST", createAgentPayload(action.displayName, action.agentId, action.text, repoUrl));
  }
  if (action.type === "follow-up") {
    return sendJson(fetchFn, `https://api.cursor.com/v1/agents/${action.agentId}/runs`, apiKey, "POST", followUpBody(action.text));
  }
  if (action.type === "list-runs") {
    return sendJson(fetchFn, `https://api.cursor.com/v1/agents/${action.agentId}/runs?limit=${RUNS_PAGE_SIZE}`, apiKey, "GET");
  }
  return null;
}

/**
 * True when an earlier try of this same message created the agent, so its first prompt already holds the text.
 * The row keeps expiresAt from its first claim, and that gives the time of the first claim.
 */
function createdForMessage(body: unknown, row: DeliveryMark): boolean {
  const createdAt = Date.parse(String((body as { createdAt?: unknown } | null)?.createdAt));
  return createdAt >= row.expiresAt - JOURNAL_TTL_MS;
}

export type CreateOutcome =
  | { type: "created"; agentId: string; runId: string }
  /** The agent was there before this message. The text is not delivered yet and goes as a follow-up. */
  | { type: "existing"; agentId: string }
  | { type: "refused"; code: "wait" | "key" | "fail" };

/** Create the agent for one message. A taken id is read: this message made it, it is live, or it is gone and gets a replacement. */
export async function createForMessage(
  action: Extract<DeliveryAction, { type: "create" }>,
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  apiKey: string,
  name: string,
  repoUrl: string,
  row: DeliveryMark,
): Promise<CreateOutcome> {
  let agentId = action.agentId;
  for (let replaced = 0; replaced < MAX_ATTEMPTS; replaced += 1) {
    const result = await perform({ ...action, agentId }, fetchFn, apiKey, repoUrl);
    if (result === null) break;
    if (!isAgentIdConflict(result.status, result.body)) {
      const code = outcomeFromStatus(result.status, errorCode(result.body));
      if (code !== "ok") return { type: "refused", code };
      const createdId = agentIdFromCreate(result.status, result.body);
      const runId = runIdFromResponse(result.status, result.body);
      if (createdId === null || runId === null) break;
      return { type: "created", agentId: createdId, runId };
    }
    const got = await sendJson(fetchFn, `https://api.cursor.com/v1/agents/${agentId}`, apiKey, "GET");
    if (got.status === 200 && createdForMessage(got.body, row)) {
      const runId = runIdOnAgent(got.body);
      if (runId === null) break;
      return { type: "created", agentId, runId };
    }
    const status = statusFromAgent(got.status, got.body);
    if (status === "NONE") break;
    if (!agentIsGone(status, agentId)) return { type: "existing", agentId };
    agentId = agentIdForMember(name, repoUrl, agentId);
  }
  return { type: "refused", code: "fail" };
}

async function useBranch(branch: string, cwd: string, run: (args: string[], cwd: string) => Promise<void>): Promise<void> {
  try {
    await run(["git", "rev-parse", "--verify", `refs/heads/${branch}`], cwd);
  } catch {
    await run(["git", "checkout", "-b", branch], cwd);
    return;
  }
  await run(["git", "checkout", branch], cwd);
}

export async function applyCommit(
  branch: string,
  text: string,
  cwd: string,
  run: (args: string[], cwd: string) => Promise<void>,
  file: string,
): Promise<void> {
  const absolute = join(cwd, file);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, text);
  await useBranch(branch, cwd, run);
  await run(["git", "add", "--", file], cwd);
  await run(["git", "commit", "-m", "outbox message"], cwd);
}

/** Local ref attempts. A failure leaves the branch where it was. This does not push. */
export const JOURNAL_CAS_TRIES = 3;

/** spawnSync defaults to 1 MiB. A larger journal file must still be read in full. */
const GIT_MAX_BUFFER = 32 * 1024 * 1024;

export function journalRefMoved(text: string): boolean {
  const line = text.toLowerCase();
  return line.includes("non-fast-forward") || line.includes("but expected") || line.includes("cannot lock ref");
}

function gitResult(cwd: string, args: string[], env?: NodeJS.ProcessEnv): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: GIT_MAX_BUFFER,
  });
  if (result.error) return { status: 1, stdout: result.stdout ?? "", stderr: (result.stderr || result.error.message).trim() };
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: (result.stderr ?? "").trim() };
}

/**
 * Cross-machine follow-up gate. Cursor has no idempotency key on a run, and list-runs does not return the prompt.
 * The gate is one appended line on the unwatched branch `journal`, published by a fast-forward push.
 * The push is the lock. A rejected push means another machine holds it. Nothing here checks out or commits `outbox`.
 */
export const JOURNAL_BRANCH = "journal";

export function memberJournalFile(name: string): string {
  return `.claude/journal/${encodeURIComponent(memberName(name))}.jsonl`;
}

export function followUpHolder(): string {
  const nonce = createHash("sha256").update(`${Date.now()}:${Math.random()}`).digest("hex").slice(0, HOLDER_NONCE_CHARS);
  return `${hostname()}:${process.pid}:${nonce}`;
}

export type JournalLine = {
  op: "lock" | "unlock" | "claimed" | "accepted" | "completed" | "failed" | "expired" | "dead" | "pruned";
  key: string;
  holder: string;
  at: number;
  agentId?: string;
  runId?: string;
  branch?: string;
  messageId?: string;
  handlerName?: string;
  attempts?: number;
  claimVersion?: number;
  expiresAt?: number;
  availableAt?: number;
};

/** Append one JSON line. The previous bytes stay the prefix, so a line is never rewritten. */
export function appendJournalText(existing: string, line: JournalLine): string {
  const body = existing.length === 0 || existing.endsWith("\n") ? existing : `${existing}\n`;
  return `${body}${JSON.stringify(line)}\n`;
}

/**
 * Accepted wins over later lines until a pruned line clears that key.
 * A lock is held while it is inside the lease. A lock whose age is exactly the lease is free.
 */
function forEachJournalLine(text: string, visit: (row: Partial<JournalLine>) => void): void {
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      visit(JSON.parse(line) as Partial<JournalLine>);
    } catch {
      continue;
    }
  }
}

export function journalGate(
  text: string,
  key: string,
  holder: string,
  now: number,
  leaseMs: number,
): "free" | "self" | "held" | "accepted" {
  const state: {
    accepted: boolean;
    last: { op: "lock" | "unlock"; holder: string; at: number } | null;
  } = { accepted: false, last: null };
  forEachJournalLine(text, (row) => {
    if (row.key !== key) return;
    if (row.op === "pruned") {
      state.accepted = false;
      state.last = null;
      return;
    }
    if (row.op === "accepted" || row.op === "completed") {
      state.accepted = true;
      return;
    }
    if ((row.op === "lock" || row.op === "unlock") && typeof row.holder === "string" && typeof row.at === "number") {
      state.last = { op: row.op, holder: row.holder, at: row.at };
    }
  });
  if (state.accepted) return "accepted";
  const last = state.last;
  if (!last || last.op === "unlock") return "free";
  if (now - last.at >= leaseMs) return "free";
  return last.holder === holder ? "self" : "held";
}

function markFromJournalLine(row: Partial<JournalLine>): DeliveryMark | null {
  const op = row.op;
  if (typeof row.key !== "string") return null;
  if (op !== "claimed" && op !== "accepted" && op !== "completed" && op !== "failed" && op !== "expired" && op !== "dead") return null;
  const mark: DeliveryMark = {
    key: row.key,
    branch: typeof row.branch === "string" ? row.branch : OUTBOX_BRANCH,
    messageId: typeof row.messageId === "string" ? row.messageId : "",
    handlerName: typeof row.handlerName === "string" ? row.handlerName : CURSOR_AGENT_HANDLER,
    state: op,
    attempts: typeof row.attempts === "number" ? row.attempts : 0,
    agentId: typeof row.agentId === "string" ? row.agentId : "",
    runId: typeof row.runId === "string" ? row.runId : "",
    claimedAt: typeof row.at === "number" ? row.at : 0,
    claimVersion: typeof row.claimVersion === "number" ? row.claimVersion : 1,
    expiresAt: typeof row.expiresAt === "number" ? row.expiresAt : Number.MAX_SAFE_INTEGER,
  };
  if (typeof row.availableAt === "number") mark.availableAt = row.availableAt;
  return mark;
}

/** Replay append-only lines. A pruned line drops that key. Lock lines are not delivery rows. */
export function foldJournal(text: string): DeliveriesFile {
  const rows = new Map<string, DeliveryMark>();
  forEachJournalLine(text, (row) => {
    if (typeof row.key !== "string") return;
    if (row.op === "pruned") {
      rows.delete(row.key);
      return;
    }
    const mark = markFromJournalLine(row);
    if (!mark) return;
    const previous = rows.get(mark.key);
    if (previous) {
      if (typeof row.expiresAt !== "number") mark.expiresAt = previous.expiresAt;
      if (typeof row.messageId !== "string") mark.messageId = previous.messageId;
      if (typeof row.branch !== "string") mark.branch = previous.branch;
      if (typeof row.attempts !== "number") mark.attempts = previous.attempts;
      if (typeof row.claimVersion !== "number") mark.claimVersion = previous.claimVersion;
      if (typeof row.handlerName !== "string") mark.handlerName = previous.handlerName;
      if (mark.agentId.length === 0) mark.agentId = previous.agentId;
      if (mark.runId.length === 0) mark.runId = previous.runId;
    }
    const merged = mergeDeliveryRow({ delivered: previous ? [previous] : [] }, mark);
    if (merged.written) rows.set(mark.key, mark);
  });
  return { delivered: [...rows.values()] };
}

function lineFromMark(row: DeliveryMark): JournalLine {
  return {
    op: row.state,
    key: row.key,
    holder: "delivery",
    at: row.claimedAt,
    agentId: row.agentId,
    runId: row.runId,
    branch: row.branch,
    messageId: row.messageId,
    handlerName: row.handlerName,
    attempts: row.attempts,
    claimVersion: row.claimVersion,
    expiresAt: row.expiresAt,
    ...(row.availableAt !== undefined ? { availableAt: row.availableAt } : {}),
  };
}

export type FollowUpSend =
  | { ok: true; agentId: string; runId: string }
  | { ok: false; code: "wait" | "key" | "fail" };

export type FollowUpDelivery =
  | { type: "sent"; agentId: string; runId: string }
  | { type: "accepted" }
  | { type: "held" }
  | { type: "failed"; code: "wait" | "key" | "fail" };

function journalRemoteRef(remote: string): string {
  return `refs/remotes/${remote}/journal`;
}

function fetchJournal(cwd: string, remote: string): { ok: true; tip: string | null } | { ok: false } {
  const fetched = gitResult(cwd, ["fetch", remote, `+refs/heads/${JOURNAL_BRANCH}:${journalRemoteRef(remote)}`]);
  if (fetched.status !== 0) {
    const text = `${fetched.stderr}\n${fetched.stdout}`.toLowerCase();
    if (text.includes("couldn't find remote ref") || text.includes("could not find remote ref")) {
      return { ok: true, tip: null };
    }
    return { ok: false };
  }
  const rev = gitResult(cwd, ["rev-parse", "--verify", journalRemoteRef(remote)]);
  if (rev.status !== 0) return { ok: true, tip: null };
  return { ok: true, tip: rev.stdout.trim() };
}

function readJournalTip(
  cwd: string,
  remote: string,
  path: string,
): { ok: true; tip: string | null; text: string } | { ok: false } {
  const fetched = fetchJournal(cwd, remote);
  if (!fetched.ok) return { ok: false };
  if (fetched.tip === null) return { ok: true, tip: null, text: "" };
  const shown = gitResult(cwd, ["show", `${fetched.tip}:${path}`]);
  if (shown.status === 0) return { ok: true, tip: fetched.tip, text: shown.stdout };
  const missing = shown.stderr.toLowerCase();
  if (missing.includes("does not exist in") || missing.includes("exists on disk, but not in")) {
    return { ok: true, tip: fetched.tip, text: "" };
  }
  return { ok: false };
}

/** One file on top of a parent commit. The working tree, the index, and the current branch stay as they are. */
function commitFile(cwd: string, parent: string | null, path: string, next: string, message: string): string {
  const index = join(cwd, ".git", `journal-lock-${process.pid}-${Math.random().toString(16).slice(2)}.index`);
  const scratch = `${index}.jsonl`;
  const env = { GIT_INDEX_FILE: index };
  try {
    writeFileSync(scratch, next);
    const base = gitResult(cwd, ["read-tree", "--empty"], env);
    if (base.status !== 0) throw new Error(base.stderr || "journal read-tree failed");
    if (parent) {
      const tree = gitResult(cwd, ["read-tree", parent], env);
      if (tree.status !== 0) throw new Error(tree.stderr || "journal read-tree failed");
    }
    const blob = gitResult(cwd, ["hash-object", "-w", scratch]);
    if (blob.status !== 0) throw new Error(blob.stderr || "journal hash failed");
    const staged = gitResult(cwd, ["update-index", "--add", "--cacheinfo", `100644,${blob.stdout.trim()},${path}`], env);
    if (staged.status !== 0) throw new Error(staged.stderr || "journal update-index failed");
    const written = gitResult(cwd, ["write-tree"], env);
    if (written.status !== 0) throw new Error(written.stderr || "journal write-tree failed");
    const args = ["commit-tree", written.stdout.trim(), "-m", message];
    if (parent) args.splice(2, 0, "-p", parent);
    const commit = gitResult(cwd, args);
    if (commit.status !== 0) throw new Error(commit.stderr || "journal commit failed");
    return commit.stdout.trim();
  } finally {
    rmSync(index, { force: true });
    rmSync(scratch, { force: true });
  }
}

/** Fast-forward push of `journal` only. A rejection leaves the remote tip where it was. */
function pushJournalTip(cwd: string, remote: string, sha: string): "pushed" | "rejected" {
  const pushed = gitResult(cwd, ["push", remote, `${sha}:refs/heads/${JOURNAL_BRANCH}`]);
  if (pushed.status !== 0) return "rejected";
  gitResult(cwd, ["update-ref", journalRemoteRef(remote), sha]);
  return "pushed";
}

function publishJournalLine(
  cwd: string,
  remote: string,
  path: string,
  parent: string | null,
  existing: string,
  line: JournalLine,
  message: string,
): "pushed" | "rejected" {
  const sha = commitFile(cwd, parent, path, appendJournalText(existing, line), message);
  return pushJournalTip(cwd, remote, sha);
}

/**
 * Record the Cursor id of each member in their profile on the remote branch `outbox`, the branch delivery reads.
 * It builds on the remote tip, so the local welcome commits of init are not pushed, and other profile fields stay.
 */
export function publishMemberIds(cwd: string, people: { name: string; id: string }[], remote = "origin"): boolean {
  const ref = `refs/remotes/${remote}/${OUTBOX_BRANCH}`;
  for (let attempt = 0; attempt < JOURNAL_CAS_TRIES; attempt++) {
    if (gitResult(cwd, ["fetch", remote, `+refs/heads/${OUTBOX_BRANCH}:${ref}`]).status !== 0) return false;
    const tip = gitResult(cwd, ["rev-parse", "--verify", ref]).stdout.trim();
    let next = tip;
    try {
      for (const { name, id } of people) {
        const path = memberProfilePath(name);
        const shown = gitResult(cwd, ["show", `${tip}:${path}`]);
        const existing = shown.status === 0 ? parseMemberProfile(shown.stdout) : null;
        if (existing?.id === id) continue;
        const document = profileDocument({ ...existing, name: memberName(name), id, outboxBranch: OUTBOX_BRANCH });
        next = commitFile(cwd, next, path, `${JSON.stringify(document, null, 2)}\n`, PROFILES_SUBJECT);
      }
    } catch {
      return false;
    }
    if (next === tip || gitResult(cwd, ["push", remote, `${next}:refs/heads/${OUTBOX_BRANCH}`]).status === 0) return true;
  }
  return false;
}

export async function loadMemberDeliveries(cwd: string, member: string, remote = "origin"): Promise<DeliveriesFile | null> {
  const current = readJournalTip(cwd, remote, memberJournalFile(member));
  if (!current.ok) return null;
  return foldJournal(current.text);
}

/** Append one delivery row and push `journal`. A rejected push is retried against the new tip. A downgrade is not written. */
export async function appendDelivery(cwd: string, member: string, row: DeliveryMark, remote = "origin"): Promise<boolean> {
  const path = memberJournalFile(member);
  for (let attempt = 0; attempt < JOURNAL_CAS_TRIES; attempt++) {
    const current = readJournalTip(cwd, remote, path);
    if (!current.ok) return false;
    const merged = mergeDeliveryRow(foldJournal(current.text), row);
    if (!merged.written) return false;
    const published = publishJournalLine(cwd, remote, path, current.tip, current.text, lineFromMark(row), "journal delivery");
    if (published === "pushed") return true;
  }
  return false;
}

export async function appendPruned(cwd: string, member: string, key: string, now: number, remote = "origin"): Promise<boolean> {
  const path = memberJournalFile(member);
  for (let attempt = 0; attempt < JOURNAL_CAS_TRIES; attempt++) {
    const current = readJournalTip(cwd, remote, path);
    if (!current.ok) return false;
    if (journalGate(current.text, key, "", now, DEFAULT_CLAIM_LEASE_MS) === "held") return false;
    if (!foldJournal(current.text).delivered.some((row) => row.key === key)) return false;
    const published = publishJournalLine(cwd, remote, path, current.tip, current.text, {
      op: "pruned",
      key,
      holder: "prune",
      at: now,
    }, "journal pruned");
    if (published === "pushed") return true;
  }
  return false;
}

export function listJournalFiles(cwd: string, remote = "origin"): { ok: true; files: { member: string; path: string }[] } | { ok: false } {
  const fetched = fetchJournal(cwd, remote);
  if (!fetched.ok) return { ok: false };
  if (fetched.tip === null) return { ok: true, files: [] };
  const listed = gitResult(cwd, ["ls-tree", "-r", "--name-only", fetched.tip]);
  if (listed.status !== 0) return { ok: false };
  const files: { member: string; path: string }[] = [];
  for (const path of listed.stdout.split("\n")) {
    const name = path.trim();
    if (!name.startsWith(".claude/journal/") || !name.endsWith(".jsonl")) continue;
    try {
      files.push({ member: memberName(decodeURIComponent(name.slice(".claude/journal/".length, -".jsonl".length))), path: name });
    } catch {
      /* a file whose name is not a member stays unread */
    }
  }
  return { ok: true, files };
}

export async function acquireFollowUpLock(input: {
  cwd: string;
  memberName: string;
  key: string;
  holder: string;
  now: number;
  remote?: string;
  leaseMs?: number;
}): Promise<"acquired" | "held" | "accepted"> {
  const remote = input.remote ?? "origin";
  const leaseMs = input.leaseMs ?? DEFAULT_CLAIM_LEASE_MS;
  const path = memberJournalFile(input.memberName);
  for (let attempt = 0; attempt < JOURNAL_CAS_TRIES; attempt++) {
    const current = readJournalTip(input.cwd, remote, path);
    if (!current.ok) return "held";
    const gate = journalGate(current.text, input.key, input.holder, input.now, leaseMs);
    if (gate === "accepted" || gate === "held") return gate;
    if (gate === "self") return "acquired";
    const published = publishJournalLine(input.cwd, remote, path, current.tip, current.text, {
      op: "lock",
      key: input.key,
      holder: input.holder,
      at: input.now,
    }, "journal lock");
    if (published === "pushed") return "acquired";
  }
  return "held";
}

export async function finishFollowUpLock(input: {
  cwd: string;
  memberName: string;
  key: string;
  holder: string;
  now: number;
  agentId: string;
  runId: string;
  remote?: string;
}): Promise<boolean> {
  const remote = input.remote ?? "origin";
  const path = memberJournalFile(input.memberName);
  for (let attempt = 0; attempt < JOURNAL_CAS_TRIES; attempt++) {
    const current = readJournalTip(input.cwd, remote, path);
    if (!current.ok) return false;
    if (journalGate(current.text, input.key, input.holder, input.now, DEFAULT_CLAIM_LEASE_MS) === "accepted") return true;
    const row = foldJournal(current.text).delivered.find((item) => item.key === input.key);
    const published = publishJournalLine(input.cwd, remote, path, current.tip, current.text, {
      op: "accepted",
      key: input.key,
      holder: input.holder,
      at: row && input.now < row.claimedAt ? row.claimedAt : input.now,
      agentId: input.agentId,
      runId: input.runId,
      ...(row
        ? {
            branch: row.branch,
            messageId: row.messageId,
            handlerName: row.handlerName,
            attempts: row.attempts,
            claimVersion: row.claimVersion,
            expiresAt: row.expiresAt,
            ...(row.availableAt !== undefined ? { availableAt: row.availableAt } : {}),
          }
        : {}),
    }, "journal accepted");
    if (published === "pushed") return true;
  }
  return false;
}

async function unlockFollowUpLock(input: {
  cwd: string;
  memberName: string;
  key: string;
  holder: string;
  now: number;
  remote: string;
  leaseMs: number;
}): Promise<void> {
  const path = memberJournalFile(input.memberName);
  const current = readJournalTip(input.cwd, input.remote, path);
  if (!current.ok) return;
  const gate = journalGate(current.text, input.key, input.holder, input.now, input.leaseMs);
  if (gate !== "self") return;
  publishJournalLine(input.cwd, input.remote, path, current.tip, current.text, {
    op: "unlock",
    key: input.key,
    holder: input.holder,
    at: input.now,
  }, "journal unlock");
}

/**
 * Take the journal lock, send one follow-up, then append `accepted` and push it.
 * A held lock waits outboxBackoffMs and tries again. That wait does not count as a delivery attempt.
 * The other machine reads `accepted` and does not send.
 */
export async function deliverFollowUp(input: {
  cwd: string;
  memberName: string;
  key: string;
  holder: string;
  now: number;
  send: () => Promise<FollowUpSend>;
  remote?: string;
  leaseMs?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  /** When set, each attempt reads the clock again, so a lock lease can expire during the wait. */
  clock?: () => number;
}): Promise<FollowUpDelivery> {
  const remote = input.remote ?? "origin";
  const leaseMs = input.leaseMs ?? DEFAULT_CLAIM_LEASE_MS;
  const maxAttempts = input.maxAttempts ?? MAX_ATTEMPTS;
  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const clock = input.clock ?? (() => input.now);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const now = clock();
    const gate = await acquireFollowUpLock({
      cwd: input.cwd,
      memberName: input.memberName,
      key: input.key,
      holder: input.holder,
      now,
      remote,
      leaseMs,
    });
    if (gate === "accepted") return { type: "accepted" };
    if (gate === "acquired") {
      let sent: FollowUpSend;
      try {
        sent = await input.send();
      } catch {
        return { type: "held" };
      }
      if (!sent.ok) {
        await unlockFollowUpLock({
          cwd: input.cwd,
          memberName: input.memberName,
          key: input.key,
          holder: input.holder,
          now,
          remote,
          leaseMs,
        });
        return { type: "failed", code: sent.code };
      }
      await finishFollowUpLock({
        cwd: input.cwd,
        memberName: input.memberName,
        key: input.key,
        holder: input.holder,
        now,
        agentId: sent.agentId,
        runId: sent.runId,
        remote,
      });
      return { type: "sent", agentId: sent.agentId, runId: sent.runId };
    }
    if (attempt < maxAttempts) await sleep(outboxBackoffMs(attempt));
  }
  return { type: "held" };
}

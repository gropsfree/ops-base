/**
 * One reputation model for node, supernode, and genagent. Events are facts; the score is computed when read.
 * The folder store keeps one ledger per behavior version inside the artifact: meta/reputation/<behavior_version>/ledger.json.
 */

import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { artifactFolder, REPUTATION_DIR } from "./catalog-folder.ts";

export type ReputationEntity = "node" | "supernode" | "genagent";

/** Legacy two-value outcome; recordOutcome maps it to ok or failed. */
export type ReputationOutcome = "success" | "failure";

export type ReputationFailure = "input" | "output" | "exit" | "timeout" | "route" | "step" | "other";

export type ReputationEvent = {
  schema: 2;
  at: string;
  run: string;
  kind: ReputationEntity;
  name: string;
  behavior_version: string;
  content_hash?: string;
  event: "run" | "ask_human" | "silent_loop";
  outcome: "ok" | "failed" | "dryrun";
  /** What ran, as a call path, and the shape of its input: top-level keys and a hash, never the values. */
  context: { ran: string; input?: { keys: string[]; sha256: string } };
  duration_ms: number;
  /** Required on a failed event: its own input was rejected, its output broke the contract, the body exited, timed out, the route broke, an inner step failed, or other. */
  failure?: ReputationFailure;
  /** The error message on a failed event, or the askHuman reason; at most REASON_MAX characters. */
  reason?: string;
  caller?: { genagent: string; behavior_version: string; supernode?: string };
};

/** Additive only, so any two parts of one history sum to the whole. */
export type ReputationCounters = {
  ok: number;
  failed: number;
  dryrun: number;
  failures: Partial<Record<ReputationFailure, number>>;
};

/**
 * One entity and one behavior version. events holds the newest REPUTATION_LIMIT events; older ones are folded into counters.
 * last_failure is the last counted failure and is never evicted. ok_before is the counted ok total when it happened,
 * so the streak is the counted ok total minus ok_before.
 */
export type ReputationLedger = {
  schema: 2;
  folded: ReputationCounters;
  last_failure: (ReputationEvent & { ok_before: number }) | null;
  events: ReputationEvent[];
};

export type ReputationStore = {
  append(event: ReputationEvent): void;
  /** The newest events of one entity and behavior version, in time order; at most REPUTATION_LIMIT. */
  read(kind: ReputationEntity, name: string, behaviorVersion: string): ReputationEvent[];
  ledger(kind: ReputationEntity, name: string, behaviorVersion: string): ReputationLedger;
};

/**
 * How each kind accrues and loses reputation. One schema, different rules:
 * a node is small and runs often, so it needs more evidence; a supernode owns its route and every inner step;
 * a genagent acts freely, so one failure costs it the most, and it is also blamed for input it composed.
 */
export const REPUTATION_POLICY: Record<ReputationEntity, { minSamples: number; failureWeight: number; ownInputCounts: boolean }> = {
  node: { minSamples: 10, failureWeight: 5, ownInputCounts: false },
  supernode: { minSamples: 5, failureWeight: 5, ownInputCounts: false },
  genagent: { minSamples: 5, failureWeight: 10, ownInputCounts: true },
};

/** Raw events kept per behavior version. About 600 bytes each, so a ledger stays near 60 KB. */
export const REPUTATION_LIMIT = 100;
export const REASON_MAX = 200;
export const LEDGER_FILE = "ledger.json";

export type ReputationSummary = ReputationCounters & {
  /** Clean counted runs since the last counted failure. Any counted failure resets it to zero. */
  streak: number;
  /** Wilson lower bound with each failure weighted by the kind's policy; null below the kind's minimum sample. */
  trust: number | null;
  last_at: string | null;
  last_failure_at: string | null;
};

const ENTITY_TYPES: readonly ReputationEntity[] = ["node", "supernode", "genagent"];
const WILSON_Z_95 = 1.96;
/** A write takes milliseconds, so a lock this old belongs to a crashed writer. The default wait outlasts it. */
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 15_000;
/** behavior_version names a folder, so it must stay one path segment. */
const VERSION_SEGMENT = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

function checkKey(kind: ReputationEntity, name: string, behaviorVersion: string): void {
  if (!ENTITY_TYPES.includes(kind)) throw new Error("reputation entity_type is invalid");
  if (name.length === 0) throw new Error("reputation entity_id is empty");
  if (behaviorVersion.length === 0) throw new Error("reputation behavior_version is empty");
  if (!VERSION_SEGMENT.test(behaviorVersion)) throw new Error(`reputation behavior_version is not one path segment: ${behaviorVersion}`);
}

function checkEvent(event: ReputationEvent): void {
  checkKey(event.kind, event.name, event.behavior_version);
  if (event.schema !== 2) throw new Error(`reputation event schema is unknown: ${event.name}`);
  if (typeof event.context?.ran !== "string" || event.context.ran.length === 0) throw new Error(`reputation event has no context: ${event.name}`);
  if (!Number.isFinite(event.duration_ms) || event.duration_ms < 0) throw new Error(`reputation event has no duration: ${event.name}`);
  if (event.outcome === "failed" && event.failure === undefined) throw new Error(`reputation failure has no class: ${event.name}`);
}

/** Wilson lower bound at 95% confidence. */
export function wilson(successes: number, total: number): number {
  if (total === 0) return 0;
  const phat = successes / total;
  const z2 = WILSON_Z_95 * WILSON_Z_95;
  const center = phat + z2 / (2 * total);
  const margin = WILSON_Z_95 * Math.sqrt((phat * (1 - phat) + z2 / (4 * total)) / total);
  return (center - margin) / (1 + z2 / total);
}

/** A rejected own input is the caller's error, unless the kind's policy says the entity composed it. Dryrun never counts. */
function counted(event: ReputationEvent): "ok" | "failed" | null {
  if (event.outcome === "dryrun") return null;
  if (event.outcome === "failed" && event.failure === "input" && !REPUTATION_POLICY[event.kind].ownInputCounts) return null;
  return event.outcome;
}

function emptyCounters(): ReputationCounters {
  return { ok: 0, failed: 0, dryrun: 0, failures: {} };
}

function addEvent(counters: ReputationCounters, event: ReputationEvent): void {
  if (event.outcome === "dryrun") counters.dryrun += 1;
  if (event.outcome === "failed") {
    const cause = event.failure ?? "other";
    counters.failures[cause] = (counters.failures[cause] ?? 0) + 1;
  }
  const verdict = counted(event);
  if (verdict === "ok") counters.ok += 1;
  if (verdict === "failed") counters.failed += 1;
}

function addCounters(into: ReputationCounters, from: ReputationCounters): void {
  into.ok += from.ok;
  into.failed += from.failed;
  into.dryrun += from.dryrun;
  for (const [cause, count] of Object.entries(from.failures) as [ReputationFailure, number][]) {
    into.failures[cause] = (into.failures[cause] ?? 0) + count;
  }
}

export function emptyLedger(): ReputationLedger {
  return { schema: 2, folded: emptyCounters(), last_failure: null, events: [] };
}

function pushEvent(ledger: ReputationLedger, event: ReputationEvent, limit: number): void {
  if (counted(event) === "failed") {
    const okBefore = ledger.folded.ok + ledger.events.filter((item) => counted(item) === "ok").length;
    ledger.last_failure = { ...event, ok_before: okBefore };
  }
  ledger.events.push(event);
  while (ledger.events.length > limit) addEvent(ledger.folded, ledger.events.shift()!);
}

/** Pure: the ledger after one more event. The oldest events beyond limit fold into counters; the last failure stays. */
export function appendToLedger(ledger: ReputationLedger, event: ReputationEvent, limit = REPUTATION_LIMIT): ReputationLedger {
  const next: ReputationLedger = {
    schema: 2,
    folded: { ...ledger.folded, failures: { ...ledger.folded.failures } },
    last_failure: ledger.last_failure,
    events: [...ledger.events],
  };
  pushEvent(next, event, limit);
  return next;
}

/**
 * Summary of a ledger, or of plain events in time order. Filter plain events first for another reading;
 * a ledger's folded counters cannot be filtered, so a filtered reading covers only the newest events.
 */
export function summarize(kind: ReputationEntity, input: ReputationEvent[] | ReputationLedger): ReputationSummary {
  let ledger: ReputationLedger;
  if (Array.isArray(input)) {
    ledger = emptyLedger();
    for (const event of input) pushEvent(ledger, event, Infinity);
  } else {
    ledger = input;
  }
  const totals = emptyCounters();
  addCounters(totals, ledger.folded);
  for (const event of ledger.events) addEvent(totals, event);
  const policy = REPUTATION_POLICY[kind];
  return {
    ...totals,
    streak: totals.ok - (ledger.last_failure?.ok_before ?? 0),
    trust: totals.ok + totals.failed >= policy.minSamples ? wilson(totals.ok, totals.ok + totals.failed * policy.failureWeight) : null,
    last_at: ledger.events.at(-1)?.at ?? null,
    last_failure_at: ledger.last_failure?.at ?? null,
  };
}

function ledgerKey(kind: ReputationEntity, name: string, behaviorVersion: string): string {
  return `${kind}\u0000${name}\u0000${behaviorVersion}`;
}

/** In-process store for tests and short runs. Same ledger and same summary as the folder store. */
export function createReputationStore(): ReputationStore {
  const ledgers = new Map<string, ReputationLedger>();
  const ledgerOf = (kind: ReputationEntity, name: string, behaviorVersion: string): ReputationLedger => {
    checkKey(kind, name, behaviorVersion);
    return ledgers.get(ledgerKey(kind, name, behaviorVersion)) ?? emptyLedger();
  };
  return {
    append(event) {
      checkEvent(event);
      const key = ledgerKey(event.kind, event.name, event.behavior_version);
      ledgers.set(key, appendToLedger(ledgers.get(key) ?? emptyLedger(), event));
    },
    read: (kind, name, behaviorVersion) => ledgerOf(kind, name, behaviorVersion).events,
    ledger: ledgerOf,
  };
}

function reputationFolder(root: string, kind: ReputationEntity, name: string): { artifact: string; dir: string } {
  const artifact = join(root, artifactFolder(kind === "genagent" ? "agent" : kind, name));
  return { artifact, dir: join(artifact, REPUTATION_DIR) };
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** One writer per ledger folder across processes. A lock older than LOCK_STALE_MS is a crashed writer and is taken over. */
function withLock<T>(folder: string, waitMs: number, work: () => T): T {
  const lock = join(folder, "ledger.lock");
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue;
      }
      if (age > LOCK_STALE_MS) {
        rmSync(lock, { force: true });
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`reputation ledger is locked: ${lock}`);
      sleep(20);
    }
  }
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** Write the whole file to a temp file, flush it, then rename over the old one. A reader sees the old or the new file, never half. */
export function writeFileAtomic(file: string, text: string): void {
  const temp = `${file}.tmp`;
  const fd = openSync(temp, "w");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(temp, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 10 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw error;
      sleep(25);
    }
  }
}

/** One event per line, so a diff shows which runs were added and which were folded. */
function serializeLedger(ledger: ReputationLedger): string {
  const head = `{"schema":2,"folded":${JSON.stringify(ledger.folded)},"last_failure":${JSON.stringify(ledger.last_failure)},"events":[`;
  return ledger.events.length === 0 ? `${head}]}\n` : `${head}\n${ledger.events.map((event) => JSON.stringify(event)).join(",\n")}\n]}\n`;
}

function readLedgerFile(file: string, label: string): ReputationLedger {
  if (!existsSync(file)) return emptyLedger();
  let parsed: ReputationLedger;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as ReputationLedger;
  } catch {
    throw new Error(`reputation ledger is not JSON: ${label}`);
  }
  if (parsed.schema !== 2 || !Array.isArray(parsed.events) || parsed.folded === undefined) throw new Error(`reputation ledger schema is unknown: ${label}`);
  return parsed;
}

/**
 * Store inside each artifact folder: one ledger per behavior version, rewritten whole under a lock through a temp file and a rename.
 * An artifact without a folder in this project, such as a record listed only in ops-catalog, is not written. A broken ledger stops the read and names the file.
 */
export function folderReputationStore(root: string, options: { lockWaitMs?: number } = {}): ReputationStore {
  const lockWaitMs = options.lockWaitMs ?? LOCK_WAIT_MS;
  const locate = (kind: ReputationEntity, name: string, behaviorVersion: string) => {
    const folder = join(reputationFolder(root, kind, name).dir, behaviorVersion);
    return { folder, file: join(folder, LEDGER_FILE), label: `${name} ${behaviorVersion}/${LEDGER_FILE}` };
  };
  const ledgerOf = (kind: ReputationEntity, name: string, behaviorVersion: string): ReputationLedger => {
    checkKey(kind, name, behaviorVersion);
    const { file, label } = locate(kind, name, behaviorVersion);
    return readLedgerFile(file, label);
  };
  return {
    append(event) {
      checkEvent(event);
      if (!existsSync(reputationFolder(root, event.kind, event.name).artifact)) return;
      const { folder, file, label } = locate(event.kind, event.name, event.behavior_version);
      mkdirSync(folder, { recursive: true });
      withLock(folder, lockWaitMs, () => writeFileAtomic(file, serializeLedger(appendToLedger(readLedgerFile(file, label), event))));
    },
    read: (kind, name, behaviorVersion) => ledgerOf(kind, name, behaviorVersion).events,
    ledger: ledgerOf,
  };
}

/** Input shape for the event context: top-level keys and a short hash. Values never enter the ledger. */
export function describeInput(input: unknown): { keys: string[]; sha256: string } | undefined {
  if (input === undefined) return undefined;
  const keys = input !== null && typeof input === "object" && !Array.isArray(input) ? Object.keys(input).sort() : [];
  return { keys, sha256: createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 16) };
}

export function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > REASON_MAX ? `${message.slice(0, REASON_MAX - 1)}…` : message;
}

/** Record one plain outcome. The runtime writes richer run events itself. */
export function recordOutcome(
  store: ReputationStore,
  kind: ReputationEntity,
  name: string,
  behaviorVersion: string,
  outcome: ReputationOutcome,
  detail: Partial<Pick<ReputationEvent, "event" | "reason" | "run" | "context" | "duration_ms" | "failure">> = {},
): ReputationEvent {
  const event: ReputationEvent = {
    schema: 2,
    at: new Date().toISOString(),
    run: detail.run ?? "",
    kind,
    name,
    behavior_version: behaviorVersion,
    event: detail.event ?? "run",
    outcome: outcome === "success" ? "ok" : "failed",
    context: detail.context ?? { ran: name },
    duration_ms: detail.duration_ms ?? 0,
    ...(outcome === "failure" ? { failure: detail.failure ?? "other" } : {}),
    ...(detail.reason === undefined ? {} : { reason: detail.reason.slice(0, REASON_MAX) }),
  };
  store.append(event);
  return event;
}

/** Plain share of counted ok runs. No counted runs means zero. */
export function scoreOf(store: ReputationStore, kind: ReputationEntity, name: string, behaviorVersion: string): number {
  const summary = summarize(kind, store.ledger(kind, name, behaviorVersion));
  const total = summary.ok + summary.failed;
  return total === 0 ? 0 : summary.ok / total;
}

/** The kind's trust: weighted Wilson lower bound, or null below the kind's minimum sample. */
export function trustOf(store: ReputationStore, kind: ReputationEntity, name: string, behaviorVersion: string): number | null {
  return summarize(kind, store.ledger(kind, name, behaviorVersion)).trust;
}

/**
 * The summary of one catalog name for its current behavior version, or another one when asked.
 * Older behavior versions are listed and never counted. last_failure is the full stored event.
 */
export function reputationReport(
  root: string,
  catalog: { kind: "node" | "supernode" | "agent"; name: string; behavior_version: string }[],
  name: string,
  behaviorVersion?: string,
): {
  kind: ReputationEntity;
  name: string;
  behavior_version: string;
  policy: (typeof REPUTATION_POLICY)[ReputationEntity];
  summary: ReputationSummary;
  last_failure: ReputationLedger["last_failure"];
  versions: string[];
} {
  const record = catalog.find((row) => row.name === name);
  if (record === undefined) throw new Error(`not in the project catalog: ${name}`);
  const kind: ReputationEntity = record.kind === "agent" ? "genagent" : record.kind;
  const version = behaviorVersion ?? record.behavior_version;
  const dir = reputationFolder(root, kind, name).dir;
  const versions = existsSync(dir) ? readdirSync(dir).sort() : [];
  const ledger = folderReputationStore(root).ledger(kind, name, version);
  return { kind, name, behavior_version: version, policy: REPUTATION_POLICY[kind], summary: summarize(kind, ledger), last_failure: ledger.last_failure, versions };
}

/** Classify a thrown run error for the failure field. Messages come from node-runtime and supernode. */
export function failureOf(error: unknown): ReputationFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (/^input (misses|must be)/.test(message)) return "input";
  if (/output (misses|is not)|no output schema|returned no output/.test(message)) return "output";
  if (/ETIMEDOUT|timed out/i.test(message)) return "timeout";
  if (/exited with|node run failed/.test(message)) return "exit";
  if (/^supernode |route|branches after|needs choice|without stop|cycle/.test(message)) return "route";
  return "other";
}

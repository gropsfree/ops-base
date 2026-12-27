/** One genagent run. Dryrun from domain-catalog.yaml gates every write, send, and invoke. */

import { askHuman, createAskHumanLog, type AskHumanLog, type AskHumanReason, type AskHumanRequest } from "./askHuman.ts";
import { createDryrunChat, createDryrunStore, dryrunStoreFrom, enterDryrun, isDryrun, type GenagentAction, type GenagentActionResult, type DryrunChat, type DryrunStore } from "./genagent-mode.ts";
import { catalogArtifactNames, checkInput, contractOutput, inputContractGaps, listProjectCatalog, runGenagentAction, runNodeBody, schemaStandIn } from "./node-runtime.ts";
import type { CatalogNode } from "./nodes-list.ts";
import { createPeerInbox, sendPeerMessage, type PeerInbox, type PeerMessage } from "./peer-message.ts";
import { randomUUID } from "node:crypto";
import {
  createReputationStore,
  describeInput,
  failureOf,
  reasonOf,
  recordOutcome,
  type ReputationEvent,
  type ReputationFailure,
  type ReputationOutcome,
  type ReputationStore,
} from "./reputation.ts";
import { lockedRoute, scriptedRouter, walkRoute, type Router } from "./supernode.ts";

export type RunShared = {
  inbox: PeerInbox;
  reputation: ReputationStore;
  asks: AskHumanLog;
};

type UsedEntity = { entityType: "node" | "supernode"; name: string; behaviorVersion: string };

export type GenagentRun = {
  root: string;
  id: string;
  behaviorVersion: string;
  shared: RunShared;
  store: DryrunStore;
  chat: DryrunChat;
  used: UsedEntity[];
  /** Every node and supernode invoked, in order, for invariant checks. */
  calls: string[];
  /** Chooses the edge where a supernode route branches. In production this is the model. */
  router?: Router;
  /** One id for every reputation event of this run. */
  runId: string;
  contentHash?: string;
  /** Supernodes currently walking, innermost last. */
  within: string[];
  /** Root failure class of an error a part already recorded; an outer supernode records it as step. */
  causes: WeakMap<object, ReputationFailure>;
  /** No genagent calls: the target runs on its own, so there is no gate, no caller, and the path starts at the target. */
  direct?: boolean;
};

/** reputation defaults to process memory. The CLI passes folderReputationStore so events stay inside each artifact. */
export function createRunShared(reputation: ReputationStore = createReputationStore()): RunShared {
  return { inbox: createPeerInbox(), reputation, asks: createAskHumanLog() };
}

type Recorded = Pick<CatalogNode, "kind" | "name" | "behavior_version" | "content_hash">;

/** path is what ran, outermost first: the genagent, each walking supernode, then the target. */
function recordRun(
  run: GenagentRun,
  record: Recorded,
  path: string[],
  input: unknown,
  outcome: ReputationEvent["outcome"],
  startedAt: number,
  failed?: { failure: ReputationFailure; error: unknown },
): void {
  const parent = run.within.at(-1);
  const shape = describeInput(input);
  const event: ReputationEvent = {
    schema: 2,
    at: new Date().toISOString(),
    run: run.runId,
    kind: record.kind === "agent" ? "genagent" : record.kind,
    name: record.name,
    behavior_version: record.behavior_version,
    content_hash: record.content_hash,
    event: "run",
    outcome,
    context: { ran: path.join(" > "), ...(shape === undefined ? {} : { input: shape }) },
    duration_ms: Date.now() - startedAt,
    ...(failed === undefined ? {} : { failure: failed.failure, reason: reasonOf(failed.error) }),
    ...(record.kind === "agent" || run.direct ? {} : { caller: { genagent: run.id, behavior_version: run.behaviorVersion, ...(parent === undefined ? {} : { supernode: parent }) } }),
  };
  try {
    run.shared.reputation.append(event);
  } catch (error) {
    if (failed === undefined) throw error;
    throw new Error(`${reasonOf(error)}; the run had already failed: ${reasonOf(failed.error)}`, { cause: failed.error });
  }
}

function causeOf(run: GenagentRun, error: unknown): ReputationFailure {
  return (error !== null && typeof error === "object" ? run.causes.get(error) : undefined) ?? failureOf(error);
}

export function openGenagentRun(root: string, id: string, shared: RunShared, router?: Router): GenagentRun {
  const catalog = listProjectCatalog(root);
  const record = catalog.find((row) => row.kind === "agent" && row.name === id);
  if (record === undefined) throw new Error(`genagent is not in the project catalog: ${id}`);
  return {
    root,
    id,
    behaviorVersion: record.behavior_version,
    shared,
    store: dryrunStoreFrom(catalog, catalogArtifactNames(root)),
    chat: createDryrunChat(),
    used: [],
    calls: [],
    router,
    runId: randomUUID(),
    contentHash: record.content_hash,
    within: [],
    causes: new WeakMap(),
  };
}

/** The full project catalog. Reading is allowed in dryrun. */
export function readCatalog(run: GenagentRun): CatalogNode[] {
  return listProjectCatalog(run.root);
}

export function gateAction(run: GenagentRun, action: GenagentAction, detail: string): GenagentActionResult {
  return runGenagentAction(run.store, run.chat, run.id, action, detail);
}

/** Stops a live supernode at a dryrun inner step. walkRoute still treats a null step output as an error. */
class DryrunStop extends Error {
  constructor() {
    super("dryrun step");
    this.name = "DryrunStop";
  }
}

function outputShape(record: CatalogNode): string {
  const properties = record.output?.properties;
  if (properties === null || typeof properties !== "object" || Array.isArray(properties)) return "none";
  const keys = Object.keys(properties);
  return keys.length === 0 ? "none" : keys.join(", ");
}

/** What a dryrun node or supernode would have run. Nothing is executed. */
function wouldHaveRun(run: GenagentRun, record: CatalogNode, input: unknown): null {
  run.chat.push(`I would have run ${record.name} with ${JSON.stringify(input ?? {})}; output shape: ${outputShape(record)}`);
  return null;
}

type DryStep = { record: CatalogNode; input: unknown; path: string[] };

/**
 * Walk a dryrun supernode without writing. A contract gap is collected, not printed.
 * The caller writes the would-have lines only when this returns no gaps.
 */
async function collectDryrun(run: GenagentRun, record: CatalogNode, input: unknown): Promise<{ steps: DryStep[]; gaps: string[] }> {
  const route = lockedRoute(run.root, record.name, readCatalog(run));
  const gaps: string[] = [];
  const steps: DryStep[] = [];
  run.within.push(record.name);
  try {
    await walkRoute(record.name, route, input, async (node, value) => {
      const inner = readCatalog(run).find((row) => row.name === node && row.kind !== "agent");
      if (inner === undefined) throw new Error(`not a node or supernode in the project catalog: ${node}`);
      gaps.push(...inputContractGaps(inner.input, value, node));
      const path = run.direct ? [...run.within, node] : [run.id, ...run.within, node];
      steps.push({ record: inner, input: value, path });
      if (inner.kind === "supernode") {
        const nested = await collectDryrun(run, inner, value);
        gaps.push(...nested.gaps);
        steps.push(...nested.steps);
      }
      return schemaStandIn(inner.output);
    }, run.router);
  } finally {
    run.within.pop();
  }
  return { steps, gaps };
}

async function planSupernodeDryrun(run: GenagentRun, record: CatalogNode, input: unknown): Promise<DryStep[]> {
  const planned = await collectDryrun(run, record, input);
  if (planned.gaps.length > 0) throw new Error(`supernode ${record.name} dryrun:\n- ${planned.gaps.join("\n- ")}`);
  return planned.steps;
}

/**
 * lockedRoute rejects a supernode cycle and an unlocked inner node before the first step runs.
 * A live walk runs each step. A dryrun walk is planned in planSupernodeDryrun.
 */
async function runSupernode(run: GenagentRun, record: CatalogNode, input: unknown): Promise<Record<string, unknown> | null> {
  checkInput(record.input, input, record.name);
  const route = lockedRoute(run.root, record.name, readCatalog(run));
  run.within.push(record.name);
  try {
    const walked = await walkRoute(record.name, route, input, async (node, value) => {
      const output = await invokeNode(run, node, value);
      if (output === null) throw new DryrunStop();
      return output;
    }, run.router);
    return contractOutput(record.output, walked.output, record.name);
  } catch (error) {
    if (error instanceof DryrunStop) return null;
    throw error;
  } finally {
    run.within.pop();
  }
}

/**
 * Run a node or supernode named in domain-catalog.lock and return its contract output.
 * If the calling genagent is in dryrun, or the target itself is in dryrun, nothing runs: the would-have line is written and the result is null.
 * A dryrun supernode still walks its route and checks each inner input. On success every inner step shows its own would-have line. On a contract gap the walk throws and writes no would-have line. observe forces that walk.
 */
export async function invokeNode(run: GenagentRun, name: string, input: unknown, observe = false): Promise<Record<string, unknown> | null> {
  const record = readCatalog(run).find((row) => row.name === name);
  if (record === undefined || record.kind === "agent") throw new Error(`not a node or supernode in the project catalog: ${name}`);
  if (!run.direct && !gateAction(run, "invoke", `${name}: ${JSON.stringify(input)}`).executed) return null;
  const startedAt = Date.now();
  const path = run.direct ? [...run.within, name] : [run.id, ...run.within, name];
  if (observe || isDryrun(run.store, name)) {
    if (!observe) checkInput(record.input, input, name);
    const inner = record.kind === "supernode" ? await planSupernodeDryrun(run, record, input) : [];
    wouldHaveRun(run, record, input);
    for (const step of inner) {
      run.chat.push(`I would have run ${step.record.name} with ${JSON.stringify(step.input ?? {})}; output shape: ${outputShape(step.record)}`);
      recordRun(run, step.record, step.path, step.input, "dryrun", startedAt);
    }
    recordRun(run, record, path, input, "dryrun", startedAt);
    return null;
  }
  run.calls.push(name);
  let output: Record<string, unknown> | null;
  try {
    output = record.kind === "supernode" ? await runSupernode(run, record, input) : runNodeBody(run.root, name, input);
  } catch (error) {
    const inner = error !== null && typeof error === "object" ? run.causes.get(error) : undefined;
    recordRun(run, record, path, input, "failed", startedAt, { failure: inner === undefined ? failureOf(error) : "step", error });
    if (error !== null && typeof error === "object" && inner === undefined) run.causes.set(error, failureOf(error));
    throw error;
  }
  recordRun(run, record, path, input, output === null ? "dryrun" : "ok", startedAt);
  if (output === null) return null;
  if (!run.used.some((item) => item.name === name)) {
    run.used.push({ entityType: record.kind, name, behaviorVersion: record.behavior_version });
  }
  return output;
}

/**
 * One node or supernode run for the chat agent. choices answers each supernode branch in order; the chat agent decides them before the run.
 * A branch with no choice left stops the run with the options, so the agent can decide and run again.
 */
export async function invokeFromChat(
  root: string,
  id: string,
  name: string,
  input: unknown,
  choices?: string[],
  shared: RunShared = createRunShared(),
): Promise<{ output: Record<string, unknown> | null; calls: string[]; chat: string[] }> {
  const run = openGenagentRun(root, id, shared, choices === undefined ? undefined : scriptedRouter(choices));
  const self = { kind: "agent" as const, name: id, behavior_version: run.behaviorVersion, content_hash: run.contentHash ?? "" };
  const startedAt = Date.now();
  let output: Record<string, unknown> | null;
  try {
    output = await invokeNode(run, name, input);
  } catch (error) {
    recordRun(run, self, [id, name], input, "failed", startedAt, { failure: causeOf(run, error), error });
    throw error;
  }
  recordRun(run, self, [id, name], input, output === null ? "dryrun" : "ok", startedAt);
  return { output, calls: run.calls, chat: run.chat };
}

/**
 * Menu dryrun of one catalog item. A node or supernode uses the same observe path as a dryrun target.
 * A genagent uses the same would-have gate as its own dryrun. Nothing executes, and catalog mode is not written.
 */
export async function dryrunItem(
  root: string,
  name: string,
  input: unknown = {},
  choices?: string[],
): Promise<{ output: null; calls: string[]; chat: string[] }> {
  const record = listProjectCatalog(root).find((row) => row.name === name);
  if (record === undefined) throw new Error(`not in the project catalog: ${name}`);
  if (record.kind !== "agent") checkInput(record.input, input, name);
  const router = choices === undefined ? undefined : scriptedRouter(choices);
  if (record.kind === "agent") {
    const run = openGenagentRun(root, name, createRunShared(), router);
    enterDryrun(run.store, name);
    gateAction(run, "run", `${name}: ${JSON.stringify(input ?? {})}`);
    return { output: null, calls: [], chat: run.chat };
  }
  const run = directRun(root, record, createRunShared(), createDryrunStore(), router);
  await invokeNode(run, name, input, true);
  return { output: null, calls: run.calls, chat: run.chat };
}

function directRun(root: string, record: CatalogNode, shared: RunShared, store: DryrunStore, router?: Router): GenagentRun {
  return {
    root,
    id: record.name,
    behaviorVersion: record.behavior_version,
    shared,
    store,
    chat: createDryrunChat(),
    used: [],
    calls: [],
    router,
    runId: randomUUID(),
    within: [],
    causes: new WeakMap(),
    direct: true,
  };
}

/**
 * A node or supernode run with no calling genagent. Its own dryrun, and that of each inner step, still holds.
 * choices answers each supernode branch in order.
 */
export async function invokeDirect(
  root: string,
  name: string,
  input: unknown,
  choices?: string[],
  shared: RunShared = createRunShared(),
): Promise<{ output: Record<string, unknown> | null; calls: string[]; chat: string[] }> {
  const catalog = listProjectCatalog(root);
  const record = catalog.find((row) => row.name === name);
  if (record === undefined || record.kind === "agent") throw new Error(`not a node or supernode in the project catalog: ${name}`);
  const run = directRun(root, record, shared, dryrunStoreFrom(catalog, catalogArtifactNames(root)), choices === undefined ? undefined : scriptedRouter(choices));
  const output = await invokeNode(run, name, input);
  return { output, calls: run.calls, chat: run.chat };
}

/** In dryrun, returns null and writes the would-have line. A live sender delivers regardless of the recipient's mode. */
export function sendPeer(run: GenagentRun, to: string, text: string): PeerMessage | null {
  if (!gateAction(run, "send", `${to}: ${text}`).executed) return null;
  return sendPeerMessage(readCatalog(run), run.shared.inbox, run.id, to, text);
}

export function askHumanInRun(
  run: GenagentRun,
  input: { peerId?: string; peerBehaviorVersion?: string; about: string; stuck: string; reason: AskHumanReason; hopCount: number },
): AskHumanRequest {
  return askHuman(run.shared.reputation, run.shared.asks, {
    run: run.runId,
    ...input,
    raiserId: run.id,
    raiserBehaviorVersion: run.behaviorVersion,
  });
}

/** The whole run's outcome goes to the genagent. Each node and supernode already recorded its own step when it ran. */
export function finishRun(run: GenagentRun, outcome: ReputationOutcome): void {
  recordOutcome(run.shared.reputation, "genagent", run.id, run.behaviorVersion, outcome, {
    run: run.runId,
    context: { ran: run.calls.length === 0 ? run.id : `${run.id} > ${run.calls.join(", ")}` },
  });
}

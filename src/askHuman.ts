/** askHuman between genagents. A timely askHuman is a success for the raiser. askHuman itself is not a failure. */

import { recordOutcome, type ReputationStore } from "./reputation.ts";

export const MAX_GENAGENT_HOPS = 3;

/** Only misunderstanding and conflict need a peer. For the other reasons a peer is optional context. */
export type AskHumanReason = "loop" | "self_stuck" | "misunderstanding" | "conflict" | "too_complex" | "reputation";

export type AskHumanRequest = {
  raiserId: string;
  raiserBehaviorVersion: string;
  peerId: string;
  peerBehaviorVersion: string;
  about: string;
  stuck: string;
  reason: AskHumanReason;
  hopCount: number;
  summary: string;
};

export type Precedent = {
  firstId: string;
  firstBehaviorVersion: string;
  secondId: string;
  secondBehaviorVersion: string;
  about: string;
  resolution: string;
};

export type AskHumanLog = AskHumanRequest[];
export type PrecedentStore = Map<string, Precedent>;

/** Tools are not on the card. A reader finds them on the nodes and supernodes in the catalog. */
export type PublicContractCard = {
  name: string;
  whenToUse: string;
  notWhen: string;
  input: unknown;
  output: unknown;
};

function requireText(value: string, label: string): void {
  if (value.length === 0) throw new Error(`${label} is empty`);
}

function pairSides(
  firstId: string,
  firstBehaviorVersion: string,
  secondId: string,
  secondBehaviorVersion: string,
): [string, string, string, string] {
  const left = `${firstId}\0${firstBehaviorVersion}`;
  const right = `${secondId}\0${secondBehaviorVersion}`;
  if (left <= right) return [firstId, firstBehaviorVersion, secondId, secondBehaviorVersion];
  return [secondId, secondBehaviorVersion, firstId, firstBehaviorVersion];
}

function precedentKey(
  firstId: string,
  firstBehaviorVersion: string,
  secondId: string,
  secondBehaviorVersion: string,
  about: string,
): string {
  const [aId, aVer, bId, bVer] = pairSides(
    firstId,
    firstBehaviorVersion,
    secondId,
    secondBehaviorVersion,
  );
  return `${aId}\0${aVer}\0${bId}\0${bVer}\0${about}`;
}

export function createAskHumanLog(): AskHumanLog {
  return [];
}

export function createPrecedentStore(): PrecedentStore {
  return new Map();
}

/** One hop is one message from one genagent to another. */
export function nextHop(hopCount: number): number {
  if (!Number.isInteger(hopCount) || hopCount < 0) throw new Error("hop count is invalid");
  return hopCount + 1;
}

export function loopDetected(hopCount: number): boolean {
  if (!Number.isInteger(hopCount) || hopCount < 0) throw new Error("hop count is invalid");
  return hopCount >= MAX_GENAGENT_HOPS;
}

export function timedOut(startedAtMs: number, nowMs: number, timeoutMs: number): boolean {
  if (timeoutMs <= 0) throw new Error("timeout is invalid");
  return nowMs - startedAtMs >= timeoutMs;
}

export function publicContractCard(card: PublicContractCard): PublicContractCard {
  requireText(card.name, "card name");
  requireText(card.whenToUse, "card whenToUse");
  requireText(card.notWhen, "card notWhen");
  return {
    name: card.name,
    whenToUse: card.whenToUse,
    notWhen: card.notWhen,
    input: card.input,
    output: card.output,
  };
}

export function askHuman(
  reputation: ReputationStore,
  requests: AskHumanLog,
  input: {
    raiserId: string;
    raiserBehaviorVersion: string;
    peerId?: string;
    peerBehaviorVersion?: string;
    about: string;
    stuck: string;
    reason: AskHumanReason;
    hopCount: number;
    run?: string;
  },
): AskHumanRequest {
  requireText(input.raiserId, "raiser id");
  requireText(input.raiserBehaviorVersion, "raiser behavior_version");
  requireText(input.about, "about");
  requireText(input.stuck, "stuck");
  const peerId = input.peerId ?? "";
  const peerBehaviorVersion = input.peerBehaviorVersion ?? "";
  if (input.reason === "misunderstanding" || input.reason === "conflict") {
    requireText(peerId, "peer id");
    requireText(peerBehaviorVersion, "peer behavior_version");
  }
  const request: AskHumanRequest = {
    raiserId: input.raiserId,
    raiserBehaviorVersion: input.raiserBehaviorVersion,
    peerId,
    peerBehaviorVersion,
    about: input.about,
    stuck: input.stuck,
    reason: input.reason,
    hopCount: input.hopCount,
    summary:
      peerId.length === 0
        ? `${input.raiserId} about ${input.about}: stuck at ${input.stuck}`
        : `${input.raiserId} with ${peerId} about ${input.about}: stuck at ${input.stuck}`,
  };
  requests.push(request);
  recordOutcome(reputation, "genagent", input.raiserId, input.raiserBehaviorVersion, "success", {
    event: "ask_human",
    reason: input.reason,
    run: input.run,
    context: { ran: peerId.length === 0 ? `${input.raiserId} askHuman` : `${input.raiserId} askHuman with ${peerId}` },
  });
  return request;
}

/** A detected loop or timeout calls askHuman. Below the bound, nothing is asked. */
export function askHumanOnLoop(
  reputation: ReputationStore,
  requests: AskHumanLog,
  input: {
    raiserId: string;
    raiserBehaviorVersion: string;
    peerId: string;
    peerBehaviorVersion: string;
    about: string;
    stuck: string;
    hopCount: number;
    startedAtMs?: number;
    nowMs?: number;
    timeoutMs?: number;
  },
): AskHumanRequest | null {
  const loop = loopDetected(input.hopCount);
  const timeout =
    input.startedAtMs !== undefined &&
    input.nowMs !== undefined &&
    input.timeoutMs !== undefined &&
    timedOut(input.startedAtMs, input.nowMs, input.timeoutMs);
  if (!loop && !timeout) return null;
  return askHuman(reputation, requests, { ...input, reason: "loop" });
}

/** Staying silent after a detected loop is a failure for that genagent. */
export function recordSilence(
  reputation: ReputationStore,
  entityId: string,
  behaviorVersion: string,
): void {
  recordOutcome(reputation, "genagent", entityId, behaviorVersion, "failure", { event: "silent_loop", context: { ran: `${entityId} silent in a caught loop` } });
}

/** Stores the human resolution only when the human approved it. */
export function storePrecedent(
  store: PrecedentStore,
  input: {
    firstId: string;
    firstBehaviorVersion: string;
    secondId: string;
    secondBehaviorVersion: string;
    about: string;
    resolution: string;
    approved: boolean;
  },
): Precedent | null {
  if (!input.approved) return null;
  requireText(input.firstId, "first id");
  requireText(input.firstBehaviorVersion, "first behavior_version");
  requireText(input.secondId, "second id");
  requireText(input.secondBehaviorVersion, "second behavior_version");
  requireText(input.about, "about");
  requireText(input.resolution, "resolution");
  const [firstId, firstBehaviorVersion, secondId, secondBehaviorVersion] = pairSides(
    input.firstId,
    input.firstBehaviorVersion,
    input.secondId,
    input.secondBehaviorVersion,
  );
  const precedent: Precedent = {
    firstId,
    firstBehaviorVersion,
    secondId,
    secondBehaviorVersion,
    about: input.about,
    resolution: input.resolution,
  };
  store.set(
    precedentKey(firstId, firstBehaviorVersion, secondId, secondBehaviorVersion, input.about),
    precedent,
  );
  return precedent;
}

export function lookupPrecedent(
  store: PrecedentStore,
  firstId: string,
  firstBehaviorVersion: string,
  secondId: string,
  secondBehaviorVersion: string,
  about: string,
): Precedent | undefined {
  return store.get(
    precedentKey(firstId, firstBehaviorVersion, secondId, secondBehaviorVersion, about),
  );
}

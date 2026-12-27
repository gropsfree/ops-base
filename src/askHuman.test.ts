import { describe, expect, test } from "bun:test";
import { createReputationStore, recordOutcome, scoreOf } from "./reputation.ts";
import {
  askHuman,
  askHumanOnLoop,
  createAskHumanLog,
  createPrecedentStore,
  lookupPrecedent,
  loopDetected,
  nextHop,
  publicContractCard,
  recordSilence,
  storePrecedent,
} from "./askHuman.ts";

describe("askHuman", () => {
  test("askHuman is a positive reputation outcome for the raiser", () => {
    const reputation = createReputationStore();
    const requests = createAskHumanLog();
    askHuman(reputation, requests, {
      raiserId: "tech-lead",
      raiserBehaviorVersion: "1.0.0",
      peerId: "plan-review",
      peerBehaviorVersion: "1.0.0",
      about: "work plan",
      stuck: "repeated the same question",
      reason: "loop",
      hopCount: 3,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.summary).toBe(
      "tech-lead with plan-review about work plan: stuck at repeated the same question",
    );
    expect(scoreOf(reputation, "genagent", "tech-lead", "1.0.0")).toBe(1);
    expect(scoreOf(reputation, "genagent", "plan-review", "1.0.0")).toBe(0);
  });

  test("askHuman does not lower reputation", () => {
    const reputation = createReputationStore();
    recordOutcome(reputation, "genagent", "tech-lead", "1.0.0", "success");
    recordOutcome(reputation, "genagent", "tech-lead", "1.0.0", "failure");
    const before = scoreOf(reputation, "genagent", "tech-lead", "1.0.0");
    askHuman(reputation, createAskHumanLog(), {
      raiserId: "tech-lead",
      raiserBehaviorVersion: "1.0.0",
      peerId: "plan-review",
      peerBehaviorVersion: "1.0.0",
      about: "work plan",
      stuck: "conflict on the next step",
      reason: "conflict",
      hopCount: 2,
    });
    const after = scoreOf(reputation, "genagent", "tech-lead", "1.0.0");
    expect(before).toBe(0.5);
    expect(after).toBe(2 / 3);
    expect(after).toBeGreaterThan(before);
  });

  test("staying silent during a loop is a negative", () => {
    const reputation = createReputationStore();
    recordSilence(reputation, "tech-lead", "1.0.0");
    expect(scoreOf(reputation, "genagent", "tech-lead", "1.0.0")).toBe(0);
    recordOutcome(reputation, "genagent", "tech-lead", "1.0.0", "success");
    expect(scoreOf(reputation, "genagent", "tech-lead", "1.0.0")).toBe(0.5);
  });

  test("a precedent is stored only after human approval", () => {
    const store = createPrecedentStore();
    const draft = {
      firstId: "tech-lead",
      firstBehaviorVersion: "1.0.0",
      secondId: "plan-review",
      secondBehaviorVersion: "1.0.0",
      about: "work plan",
      resolution: "Ask once for the missing ticket id, then stop.",
    };
    expect(storePrecedent(store, { ...draft, approved: false })).toBeNull();
    expect(
      lookupPrecedent(store, "tech-lead", "1.0.0", "plan-review", "1.0.0", "work plan"),
    ).toBeUndefined();
    const stored = storePrecedent(store, { ...draft, approved: true });
    expect(stored?.resolution).toBe(draft.resolution);
    expect(
      lookupPrecedent(store, "plan-review", "1.0.0", "tech-lead", "1.0.0", "work plan")?.resolution,
    ).toBe(draft.resolution);
  });

  test("a precedent does not apply after either behavior version changes", () => {
    const store = createPrecedentStore();
    storePrecedent(store, {
      firstId: "tech-lead",
      firstBehaviorVersion: "1.0.0",
      secondId: "plan-review",
      secondBehaviorVersion: "1.0.0",
      about: "work plan",
      resolution: "Ask once for the missing ticket id, then stop.",
      approved: true,
    });
    expect(
      lookupPrecedent(store, "tech-lead", "1.0.1", "plan-review", "1.0.0", "work plan"),
    ).toBeUndefined();
    expect(
      lookupPrecedent(store, "tech-lead", "1.0.0", "plan-review", "1.0.1", "work plan"),
    ).toBeUndefined();
  });

  test("the hop counter detects a loop", () => {
    let hops = 0;
    expect(loopDetected(hops)).toBe(false);
    hops = nextHop(hops);
    hops = nextHop(hops);
    expect(loopDetected(hops)).toBe(false);
    hops = nextHop(hops);
    expect(loopDetected(hops)).toBe(true);
  });

  test("a proactive askHuman before a reputation drop is a positive outcome", () => {
    const reputation = createReputationStore();
    const requests = createAskHumanLog();
    askHuman(reputation, requests, {
      raiserId: "tech-lead",
      raiserBehaviorVersion: "1.0.0",
      about: "work plan",
      stuck: "the next failure would drop reputation",
      reason: "reputation",
      hopCount: 0,
    });
    expect(requests[0]?.reason).toBe("reputation");
    expect(scoreOf(reputation, "genagent", "tech-lead", "1.0.0")).toBe(1);
  });

  test("a genagent stuck on its own task asks without a peer", () => {
    const reputation = createReputationStore();
    const requests = createAskHumanLog();
    const solo = { raiserId: "tech-lead", raiserBehaviorVersion: "1.0.0", about: "work plan", stuck: "tests fail after three fixes", hopCount: 0 };
    expect(askHuman(reputation, requests, { ...solo, reason: "self_stuck" }).summary).toBe(
      "tech-lead about work plan: stuck at tests fail after three fixes",
    );
    expect(askHuman(reputation, requests, { ...solo, reason: "loop" }).peerId).toBe("");
    expect(() => askHuman(reputation, requests, { ...solo, reason: "conflict" })).toThrow("peer id is empty");
    expect(requests).toHaveLength(2);
  });

  test("loop detection triggers askHuman", () => {
    const reputation = createReputationStore();
    const requests = createAskHumanLog();
    const input = {
      raiserId: "tech-lead",
      raiserBehaviorVersion: "1.0.0",
      peerId: "plan-review",
      peerBehaviorVersion: "1.0.0",
      about: "work plan",
      stuck: "repeated the same question",
      hopCount: 2,
    };
    expect(askHumanOnLoop(reputation, requests, input)).toBeNull();
    const asked = askHumanOnLoop(reputation, requests, { ...input, hopCount: 3 });
    expect(asked?.reason).toBe("loop");
    expect(requests).toHaveLength(1);
    expect(scoreOf(reputation, "genagent", "tech-lead", "1.0.0")).toBe(1);
  });

  test("the public card keeps only the declared fields", () => {
    const draft = {
      name: "tech-lead",
      whenToUse: "A goal or a ticket needs a plan.",
      notWhen: "The task already has a plan.",
      input: { goal: "string" },
      output: { steps: "string[]" },
      tools: [{ name: "work-plan", action: "write" }],
      start: "work-plan",
      nodes: [{ kind: "node", name: "work-plan", version: "1.0.0" }],
      edges: [{ from: "work-plan", to: "stop", when: "plan ready" }],
      peers: ["plan-review"],
    };
    const card = publicContractCard(draft);
    expect(Object.keys(card).sort()).toEqual(["input", "name", "notWhen", "output", "whenToUse"]);
    expect(card).not.toHaveProperty("tools");
    expect(card).not.toHaveProperty("start");
    expect(card).not.toHaveProperty("nodes");
    expect(card).not.toHaveProperty("edges");
    expect(card).not.toHaveProperty("peers");
    expect(card).not.toHaveProperty("prompt");
    expect(card).not.toHaveProperty("history");
  });
});

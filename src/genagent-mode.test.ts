import { describe, expect, test } from "bun:test";
import {
  activateOnButtonClick,
  createDryrunChat,
  createDryrunStore,
  enterDryrun,
  isDryrun,
  runGenagentAction,
} from "./genagent-mode.ts";
import { formatBatchApproval } from "./batch-approval.ts";

describe("genagent dryrun mode", () => {
  test("a new genagent enters dryrun and may only read", () => {
    const store = createDryrunStore();
    const chat = createDryrunChat();
    enterDryrun(store, "plan-lead");
    expect(isDryrun(store, "plan-lead")).toBe(true);
    expect(runGenagentAction(store, chat, "plan-lead", "read", "catalog")).toEqual({
      executed: true,
      chat: null,
    });
    expect(runGenagentAction(store, chat, "plan-lead", "write", "plan.md").executed).toBe(false);
    expect(runGenagentAction(store, chat, "plan-lead", "send", "Need the ticket id.").executed).toBe(false);
    expect(runGenagentAction(store, chat, "plan-lead", "invoke", "work-plan").executed).toBe(false);
  });

  test("dryrun mode writes would-have lines to chat", () => {
    const store = createDryrunStore();
    const chat = createDryrunChat();
    enterDryrun(store, "plan-lead");
    runGenagentAction(store, chat, "plan-lead", "send", "Need the ticket id.");
    runGenagentAction(store, chat, "plan-lead", "invoke", "work-plan");
    runGenagentAction(store, chat, "plan-lead", "write", "plan.md");
    expect(runGenagentAction(store, chat, "plan-lead", "run", "bun test").executed).toBe(false);
    expect(chat).toEqual([
      "I would have sent this message: Need the ticket id.",
      "I would have called this agent or used this integration: work-plan",
      "I would have written: plan.md",
      "I would have run: bun test",
    ]);
  });

  test("only a UI button click leaves dryrun", () => {
    const store = createDryrunStore();
    const chat = createDryrunChat();
    enterDryrun(store, "plan-lead");
    expect(() => activateOnButtonClick(store, "plan-lead", "yes")).toThrow(
      "dryrun mode ends only on the Activate button click",
    );
    expect(isDryrun(store, "plan-lead")).toBe(true);
    activateOnButtonClick(store, "plan-lead", "Activate");
    expect(isDryrun(store, "plan-lead")).toBe(false);
    expect(runGenagentAction(store, chat, "plan-lead", "write", "plan.md")).toEqual({
      executed: true,
      chat: null,
    });
  });

  test("the approval message names no node and has no cost fields", () => {
    const message = formatBatchApproval(["work-plan", "plan-review"]);
    expect(message).not.toContain("work-plan");
    expect(message).not.toContain("plan-review");
    expect(message).not.toMatch(/paid|free|cost|price|subscription|token/i);
  });
});

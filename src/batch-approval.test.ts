import { describe, expect, test } from "bun:test";
import { formatBatchApproval, openBatchApproval, replyBatchApproval } from "./batch-approval.ts";

describe("batch approval", () => {
  test("the message says new nodes are needed and names none of them", () => {
    const names = ["work-plan", "plan-review", "lead-review"];
    const message = formatBatchApproval(names);
    expect(message).toBe("New nodes are needed. Reply once to approve or comment.");
    for (const name of names) expect(message).not.toContain(name);
    expect(message).not.toMatch(/paid|free|cost|price|subscription|wilson|insufficient history/i);
  });

  test("the person answers the whole list in one reply", () => {
    const batch = openBatchApproval(["work-plan", "plan-pack"]);
    expect(batch.names).toEqual(["work-plan", "plan-pack"]);
    expect(batch.message).not.toContain("work-plan");
    expect(batch.message).not.toContain("plan-pack");
    const answered = replyBatchApproval(batch, "Approve both.");
    expect(answered.reply).toBe("Approve both.");
    expect(() => replyBatchApproval(answered, "Wait.")).toThrow("batch approval already has a reply");
  });
});

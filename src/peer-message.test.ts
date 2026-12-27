import { describe, expect, test } from "bun:test";
import type { CatalogNode } from "./nodes-list.ts";
import { createPeerInbox, readPeerInbox, sendPeerMessage } from "./peer-message.ts";

function agent(name: string): CatalogNode {
  return {
    kind: "agent",
    name,
    version: "1.0.0",
    use_when: `Use ${name}.`,
    not_when: `Skip ${name}.`,
    description: `${name} record.`,
    behavior_version: "1.0.0",
    path: `genagents/${name}`,
    content_hash: "sha256:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00",
    min_core_version: "0.1.0",
    price: { amount: 0, currency: "USD", tier: "free" },
  };
}

describe("peer message", () => {
  test("a genagent delivers a short message to another genagent in the project catalog", () => {
    const catalog = [agent("tech-lead"), agent("plan-review")];
    const inbox = createPeerInbox();
    const sent = sendPeerMessage(catalog, inbox, "tech-lead", "plan-review", "Need the ticket id.");
    expect(sent).toEqual({ from: "tech-lead", to: "plan-review", text: "Need the ticket id." });
    expect(readPeerInbox(inbox, "plan-review")).toEqual([sent]);
    expect(readPeerInbox(inbox, "tech-lead")).toEqual([]);
  });

  test("a name outside the project catalog is not a peer", () => {
    const inbox = createPeerInbox();
    expect(() => sendPeerMessage([agent("tech-lead")], inbox, "tech-lead", "plan-review", "Hello.")).toThrow(
      "genagent is not in the project catalog: plan-review",
    );
  });
});

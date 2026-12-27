import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { openBatchApproval, replyBatchApproval } from "./batch-approval.ts";
import { readLocalFolder } from "./catalog-folder.ts";
import { activateGenagent, createGenagent } from "./genagent-project.ts";
import { askHumanInRun, createRunShared, finishRun, gateAction, invokeNode, openGenagentRun, readCatalog, sendPeer } from "./genagent-run.ts";
import { parseCatalog } from "./nodes-list.ts";
import { readPeerInbox } from "./peer-message.ts";
import { REPUTATION_POLICY, trustOf } from "./reputation.ts";

function put(root: string, path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

function catalogRecord(root: string, kind: string, name: string, path: string, extra = ""): string {
  const hash = readLocalFolder(root, path).hash;
  return `  - kind: ${kind}\n    name: ${name}\n    version: "1.0.0"\n    use_when: Use ${name}.\n    not_when: Skip ${name}.\n    description: ${name} record.\n    behavior_version: "1.0.0"\n    path: ${path}\n    content_hash: ${hash}\n    min_core_version: "0.1.0"\n    price: { amount: 0, currency: USD, tier: free }\n    entry: { input: json, path: ${entryPath(kind)} }\n${extra}`;
}

function entryPath(kind: string): string {
  return kind === "node" ? "scripts/run.mjs" : kind === "supernode" ? "route.ts" : "genagent.yaml";
}

const siteCheckBody = `let text = "";
process.stdin.on("data", (chunk) => (text += chunk));
process.stdin.on("end", () => {
  const input = JSON.parse(text || "{}");
  process.stdout.write(JSON.stringify({ checked: true, site: input.site, internal: "hidden" }));
});
`;
const siteCheckOutput = "    output:\n      type: object\n      required: [checked]\n      properties:\n        checked: { type: boolean }\n        site: { type: string }\n";

function lockRecord(kind: string, name: string, path: string): string {
  return `  - kind: ${kind}\n    name: ${name}\n    version: 1.0.0\n    behavior_version: 1.0.0\n    path: ${path}\n`;
}

const builtByLlm = `id: cleaning-lead
purpose: Turn a cleaning order into a crew plan.
version: "1.0.0"
behavior_version: "1.0.0"
card:
  name: cleaning-lead
  when_to_use: A cleaning order needs a site check and a crew plan.
  not_when: The order already has a crew plan.
  input: A cleaning order.
  output: A crew plan.
start: site-check
nodes:
  - kind: node
    name: site-check
    version: "1.0.0"
    required: true
  - kind: node
    name: work-plan
    version: "1.0.0"
edges:
  - from: site-check
    to: work-plan
    when: site checked
tools:
  - name: site-check
    action: read
  - name: work-plan
    action: write
  - name: route-script
    action: run
peers: [tech-lead]
`;

const noRemote = (async (input: string | URL | Request) => {
  const url = String(input);
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
  if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
  if (url.includes("path=domain-catalog.yaml")) {
    return json({ type: "file", encoding: "base64", content: Buffer.from("nodes: []\n").toString("base64") });
  }
  return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
}) as typeof fetch;

function create(root: string, id: string, approved: boolean, fetchImpl: typeof fetch = noRemote) {
  return createGenagent(root, id, approved, {}, fetchImpl);
}

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "ops-genagent-v1-"));
  put(root, "nodes/work-plan/node.yaml", "work-plan body\n");
  put(root, "nodes/site-check/scripts/run.mjs", siteCheckBody);
  put(root, "genagents/tech-lead/genagent.yaml", "id: tech-lead\n");
  put(
    root,
    "domain-catalog.yaml",
    `# project catalog\nnodes:\n${catalogRecord(root, "node", "work-plan", "nodes/work-plan")}${catalogRecord(root, "node", "site-check", "nodes/site-check", siteCheckOutput)}supernodes: []\ngenagents:\n${catalogRecord(root, "agent", "tech-lead", "genagents/tech-lead")}`,
  );
  put(
    root,
    "domain-catalog.lock",
    `nodes:\n${lockRecord("node", "work-plan", "nodes/work-plan")}supernodes: []\ngenagents:\n${lockRecord("agent", "tech-lead", "genagents/tech-lead")}`,
  );
  put(root, "genagents/cleaning-lead/genagent.yaml", builtByLlm);
  return root;
}

describe("genagent v1 end to end", () => {
  test("create in dryrun, watch would-have lines, click the button, then run for real", async () => {
    const root = project();
    const shared = createRunShared();
    const lockBefore = readFileSync(join(root, "domain-catalog.lock"), "utf8");

    const asked = await create(root, "cleaning-lead", false);
    expect(asked).toEqual({
      status: "needs_approval",
      names: ["site-check"],
      message: "New nodes are needed. Reply once to approve or comment.",
    });
    expect(asked.status === "needs_approval" ? asked.message : "").not.toContain("site-check");
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).toBe(lockBefore);
    if (asked.status !== "needs_approval") throw new Error("expected one approval message");
    const batch = replyBatchApproval(openBatchApproval(asked.names), "approve");
    expect(() => replyBatchApproval(batch, "again")).toThrow("already has a reply");

    expect(await create(root, "cleaning-lead", true)).toEqual({ status: "dryrun", id: "cleaning-lead" });
    const catalogText = readFileSync(join(root, "domain-catalog.yaml"), "utf8");
    expect(catalogText.startsWith("# project catalog")).toBe(true);
    expect(parseCatalog(catalogText).find((row) => row.name === "cleaning-lead")?.mode).toBe("dryrun");
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).toContain("name: site-check");
    await expect(create(root, "cleaning-lead", true)).rejects.toThrow("catalog already lists cleaning-lead");
    expect(readdirSync(join(root, "genagents/cleaning-lead"), { recursive: true }).map(String).some((path) => path.endsWith(".mmd"))).toBe(false);
    const skill = readFileSync(join(import.meta.dir, "..", ".claude", "skills", "build-genagent", "SKILL.md"), "utf8");
    expect(skill).toContain("Do not draw, generate, or show a Mermaid diagram for a genagent.");
    expect(skill).not.toMatch(/stateDiagram|Draw three views|show the Mermaid/i);

    const dryrun = openGenagentRun(root, "cleaning-lead", shared);
    expect(readCatalog(dryrun).map((row) => row.name).sort()).toEqual(["cleaning-lead", "site-check", "tech-lead", "work-plan"]);
    expect(await invokeNode(dryrun, "site-check", { site: "office" })).toBeNull();
    expect(sendPeer(dryrun, "tech-lead", "Crew plan is ready for review.")).toBeNull();
    expect(gateAction(dryrun, "write", "plans/office.md").executed).toBe(false);
    expect(gateAction(dryrun, "run", "route-script: create, run, and delete route.ts").executed).toBe(false);
    expect(dryrun.chat).toEqual([
      'I would have called this agent or used this integration: site-check: {"site":"office"}',
      "I would have sent this message: tech-lead: Crew plan is ready for review.",
      "I would have written: plans/office.md",
      "I would have run: route-script: create, run, and delete route.ts",
    ]);
    expect(readPeerInbox(shared.inbox, "tech-lead")).toEqual([]);

    expect(() => activateGenagent(root, "cleaning-lead", "yes")).toThrow("only on the Activate button click");
    expect(parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).find((row) => row.name === "cleaning-lead")?.mode).toBe("dryrun");
    activateGenagent(root, "cleaning-lead", "Activate");
    expect(parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).find((row) => row.name === "cleaning-lead")?.mode).toBe("live");
    expect(() => activateGenagent(root, "cleaning-lead", "Activate")).toThrow("not in dryrun");

    const live = openGenagentRun(root, "cleaning-lead", shared);
    expect(await invokeNode(live, "site-check", { site: "office" })).toEqual({ checked: true, site: "office" });
    expect(sendPeer(live, "tech-lead", "Crew plan is ready for review.")).toEqual({
      from: "cleaning-lead",
      to: "tech-lead",
      text: "Crew plan is ready for review.",
    });
    put(root, "genagents/site-lead/genagent.yaml", "id: site-lead\n");
    writeFileSync(
      join(root, "domain-catalog.yaml"),
      readFileSync(join(root, "domain-catalog.yaml"), "utf8").replace(
        "genagents:\n",
        `genagents:\n${catalogRecord(root, "agent", "site-lead", "genagents/site-lead", "    mode: dryrun\n")}`,
      ),
    );
    const liveAgain = openGenagentRun(root, "cleaning-lead", shared);
    expect(sendPeer(liveAgain, "site-lead", "Need a site check.")).toEqual({
      from: "cleaning-lead",
      to: "site-lead",
      text: "Need a site check.",
    });
    expect(readPeerInbox(shared.inbox, "site-lead")).toEqual([
      { from: "cleaning-lead", to: "site-lead", text: "Need a site check." },
    ]);
    const recipient = openGenagentRun(root, "site-lead", shared);
    expect(gateAction(recipient, "write", "plans/site.md").executed).toBe(false);
    expect(recipient.chat).toEqual(["I would have written: plans/site.md"]);
    expect(gateAction(live, "write", "plans/office.md").executed).toBe(true);
    expect(live.chat).toEqual([]);
    expect(askHumanInRun(live, { about: "office order", stuck: "two sites overlap", reason: "too_complex", hopCount: 0 }).summary).toBe(
      "cleaning-lead about office order: stuck at two sites overlap",
    );
    await expect(invokeNode(live, "tech-lead", "read its graph")).rejects.toThrow("not a node or supernode");
    finishRun(live, "success");

    for (let i = 0; i < REPUTATION_POLICY.genagent.minSamples; i += 1) finishRun(openGenagentRun(root, "cleaning-lead", shared), "failure");
    expect(trustOf(shared.reputation, "genagent", "cleaning-lead", "1.0.0")).not.toBeNull();
    expect(trustOf(shared.reputation, "node", "site-check", "1.0.0")).toBeNull();
  });

  test("a genagent.yaml without the card is not created", async () => {
    const root = project();
    put(root, "genagents/cleaning-lead/genagent.yaml", builtByLlm.replace(/card:[\s\S]*?start:/, "start:"));
    await expect(create(root, "cleaning-lead", true)).rejects.toThrow("card must be a record");
  });

  test("the card holds only its five fields, never the internal ones", async () => {
    const root = project();
    for (const field of ["tools", "nodes", "edges", "start", "peers"]) {
      put(root, "genagents/cleaning-lead/genagent.yaml", builtByLlm.replace("  output: A crew plan.\n", `  output: A crew plan.\n  ${field}: []\n`));
      await expect(create(root, "cleaning-lead", true)).rejects.toThrow(
        `genagent.yaml card holds only name, when_to_use, not_when, input, output; remove: ${field}`,
      );
    }
  });

  test("a genagent folder may hold more files, and the hash covers all of them", async () => {
    const root = project();
    put(root, "genagents/cleaning-lead/notes/checklist.md", "Check every room.\n");
    expect(await create(root, "cleaning-lead", true)).toEqual({ status: "dryrun", id: "cleaning-lead" });
    const folder = readLocalFolder(root, "genagents/cleaning-lead");
    expect(folder.files.map((file) => file.path)).toEqual(["genagent.yaml", "notes/checklist.md"]);
    const record = parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).find((row) => row.name === "cleaning-lead");
    expect(record?.content_hash).toBe(folder.hash);
    expect(record?.entry).toEqual({ input: "json", path: "genagent.yaml" });
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).not.toContain("content_hash:");
  });

  test("a genagent folder without genagent.yaml is not created", async () => {
    const root = project();
    put(root, "genagents/notes-only/readme.md", "No agent file.\n");
    await expect(create(root, "notes-only", true)).rejects.toThrow("genagents/notes-only/genagent.yaml is missing");
  });

  test("a catalog part that is not yet locked is not added by create", async () => {
    const root = project();
    const yaml = `nodes:
  - name: site-check
    version: "1.0.0"
    use_when: A site must be checked.
    not_when: The site is already checked.
    description: Check a site.
    behavior_version: "1.0.0"
    content_hash: sha256:${"0".repeat(64)}
    min_core_version: "0.1.0"
    price: { amount: 0, currency: USD, tier: free }
    entry: { input: json, path: scripts/run.mjs }
`;
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
      if (url.includes("path=domain-catalog.yaml")) {
        return json({ type: "file", encoding: "base64", content: Buffer.from(yaml).toString("base64") });
      }
      return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
    }) as typeof fetch;
    await expect(create(root, "cleaning-lead", true, fetchImpl)).rejects.toThrow(
      "assemble catalog part site-check first",
    );
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).not.toContain("name: site-check");
  });

  test("a catalog part locked without a hash is not used by create", async () => {
    const root = project();
    writeFileSync(
      join(root, "domain-catalog.lock"),
      `nodes:\n${lockRecord("node", "work-plan", "nodes/work-plan")}${lockRecord("node", "site-check", "nodes/site-check")}supernodes: []\ngenagents:\n${lockRecord("agent", "tech-lead", "genagents/tech-lead")}`,
    );
    const yaml = `nodes:
  - name: site-check
    version: "1.0.0"
    use_when: A site must be checked.
    not_when: The site is already checked.
    description: Check a site.
    behavior_version: "1.0.0"
    content_hash: sha256:${"0".repeat(64)}
    min_core_version: "0.1.0"
    price: { amount: 0, currency: USD, tier: free }
    entry: { input: json, path: scripts/run.mjs }
`;
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
      if (url.includes("path=domain-catalog.yaml")) {
        return json({ type: "file", encoding: "base64", content: Buffer.from(yaml).toString("base64") });
      }
      return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
    }) as typeof fetch;
    await expect(create(root, "cleaning-lead", true, fetchImpl)).rejects.toThrow(
      "catalog part site-check is locked without a catalog hash",
    );
  });

  test("create refuses to lock a part when ops-catalog cannot be read", async () => {
    const root = project();
    const down = (async () => new Response(JSON.stringify({ namespaces: [] }), { status: 200 })) as typeof fetch;
    await expect(create(root, "cleaning-lead", true, down)).rejects.toThrow(
      "cannot verify catalog parts:",
    );
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).not.toContain("name: site-check");
  });

  test("mode is accepted on a node, a supernode, and a genagent", () => {
    const row = (kind: string) =>
      `  - kind: ${kind}\n    name: x\n    version: "1.0.0"\n    use_when: u\n    not_when: n\n    description: d\n    behavior_version: "1.0.0"\n    content_hash: sha256:${"0".repeat(64)}\n    min_core_version: "0.1.0"\n    price: { amount: 0, currency: USD, tier: free }\n    entry: { input: json, path: ${entryPath(kind)} }\n    mode: dryrun\n`;
    expect(parseCatalog(`genagents:\n${row("agent")}`)[0].mode).toBe("dryrun");
    expect(parseCatalog(`nodes:\n${row("node")}`)[0].mode).toBe("dryrun");
    expect(parseCatalog(`supernodes:\n${row("supernode")}`)[0].mode).toBe("dryrun");
    expect(() => parseCatalog(`nodes:\n${row("node").replace("mode: dryrun", "mode: paused")}`)).toThrow("mode must be dryrun or live");
  });
});

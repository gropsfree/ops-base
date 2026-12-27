import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { hashFiles } from "./catalog-folder.ts";
import { execute } from "./execute.ts";
import {
  activateOnButtonClick,
  createDryrunChat,
  createDryrunStore,
  enterDryrun,
} from "./genagent-mode.ts";
import { listProjectCatalog, loadNodeBody, runGenagentAction } from "./node-runtime.ts";

const output = async (root: string, name: string) => JSON.parse(await execute(root, name, {})).output;

const body = "note-recall fixture body\n";
const hash = hashFiles([{ path: "body.txt", bytes: Buffer.from(body) }]);

function setup(): string {
  const root = mkdtempSync(join(tmpdir(), "ops-node-"));
  const dir = join(root, "nodes", "note-recall");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "body.txt"), body);
  writeFileSync(
    join(root, "domain-catalog.yaml"),
    `nodes:\n  - kind: node\n    name: note-recall\n    version: "1.0.0"\n    use_when: u\n    not_when: n\n    description: d\n    behavior_version: "1.0.0"\n    path: nodes/note-recall\n    content_hash: ${hash}\n    min_core_version: "0.1.0"\n    price: { amount: 0, currency: USD, tier: free }\n    entry: { input: json, path: body.txt }\n`,
  );
  writeFileSync(
    join(root, "domain-catalog.lock"),
    "nodes:\n  - name: note-recall\n    path: nodes/note-recall\n",
  );
  return root;
}

describe("ops_node_load", () => {
  test("loads the body from the path in domain-catalog.lock", async () => {
    const root = setup();
    expect(loadNodeBody(root, "note-recall")).toEqual({
      path: "nodes/note-recall",
      body,
    });
  });

  test("a genagent run can list the full project catalog while the lock still pins load", async () => {
    const root = mkdtempSync(join(tmpdir(), "ops-catalog-run-"));
    const record = (kind: string, name: string, path: string) =>
      `  - kind: ${kind}\n    name: ${name}\n    version: "1.0.0"\n    use_when: Use ${name}.\n    not_when: Skip ${name}.\n    description: ${name} record.\n    behavior_version: "1.0.0"\n    path: ${path}\n    content_hash: sha256:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00\n    min_core_version: "0.1.0"\n    price: { amount: 0, currency: USD, tier: free }\n    entry: { input: json, path: ${kind === "agent" ? "genagent.yaml" : "scripts/run.mjs"} }\n`;
    writeFileSync(
      join(root, "domain-catalog.yaml"),
      `nodes:\n${record("node", "note-recall", "nodes/note-recall")}${record("node", "work-plan", "nodes/work-plan")}supernodes:\n${record("supernode", "plan-pack", "supernodes/plan-pack")}genagents:\n${record("agent", "tech-lead", "genagents/tech-lead")}`,
    );
    writeFileSync(join(root, "domain-catalog.lock"), "nodes:\n  - name: note-recall\n    path: nodes/note-recall\n");
    expect(listProjectCatalog(root).map((row) => row.name).sort()).toEqual([
      "note-recall",
      "plan-pack",
      "tech-lead",
      "work-plan",
    ]);
    expect(() => loadNodeBody(root, "work-plan")).toThrow("node is not in domain-catalog.lock: work-plan");
  });

  test("a lock path must name the same artifact, and a catalog hash must be valid", () => {
    const root = setup();
    writeFileSync(join(root, "domain-catalog.lock"), "nodes:\n  - name: note-recall\n    path: nodes/work-plan\n");
    expect(() => loadNodeBody(root, "note-recall")).toThrow(
      "domain-catalog.lock path is outside the artifact folder for note-recall",
    );
    writeFileSync(
      join(root, "domain-catalog.lock"),
      "nodes:\n  - name: note-recall\n    path: nodes/note-recall\n    content_hash: not-a-hash\n",
    );
    expect(() => loadNodeBody(root, "note-recall")).toThrow("domain-catalog.lock hash is invalid for note-recall");
  });

  test("a lock that lists the same name twice is an error", async () => {
    const root = setup();
    writeFileSync(
      join(root, "domain-catalog.lock"),
      "nodes:\n  - name: note-recall\n    path: nodes/note-recall\n  - name: note-recall\n    path: nodes/other\n",
    );
    expect(() => loadNodeBody(root, "note-recall")).toThrow("domain-catalog.lock lists note-recall more than once");
  });

  test("a missing body file is an error", async () => {
    const root = setup();
    rmSync(join(root, "nodes", "note-recall", "body.txt"));
    expect(() => loadNodeBody(root, "note-recall")).toThrow("catalog nodes/note-recall is empty");
  });

  test("a catalog artifact loads from the project folder and refuses a hash that does not match the lock", () => {
    const root = setup();
    const paid = "paid review\n";
    const dir = join(root, "nodes", "paid-review");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "body.txt"), paid);
    const hash = hashFiles([{ path: "body.txt", bytes: Buffer.from(paid) }]);
    writeFileSync(
      join(root, "domain-catalog.lock"),
      `nodes:\n  - name: paid-review\n    path: nodes/paid-review\n    content_hash: ${hash}\n`,
    );
    expect(loadNodeBody(root, "paid-review")).toEqual({ path: "nodes/paid-review", body: paid });
    writeFileSync(join(dir, "body.txt"), "changed\n");
    expect(() => loadNodeBody(root, "paid-review")).toThrow("catalog artifact paid-review does not match the hash in domain-catalog.lock");
  });

  test("a run drops fields the contract does not name and fails on a missing required field", async () => {
    const root = mkdtempSync(join(tmpdir(), "ops-node-run-"));
    const dir = join(root, "nodes", "echo");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "run.mjs"), 'process.stdout.write(JSON.stringify({ answer: 42, secret: "body detail" }));\n');
    writeFileSync(join(dir, "scripts", "helper.mjs"), "export const unused = true;\n");
    writeFileSync(join(root, "domain-catalog.lock"), "nodes:\n  - name: echo\n    path: nodes/echo\n");
    const catalog = (required: string) =>
      `nodes:\n  - kind: node\n    name: echo\n    version: "1.0.0"\n    use_when: u\n    not_when: n\n    description: d\n    behavior_version: "1.0.0"\n    path: nodes/echo\n    content_hash: sha256:${"0".repeat(64)}\n    min_core_version: "0.1.0"\n    price: { amount: 0, currency: USD, tier: free }\n    entry: { input: json, path: scripts/run.mjs }\n    output:\n      type: object\n      required: [${required}]\n      properties:\n        answer: { type: number }\n        missing: { type: string }\n`;
    writeFileSync(join(root, "domain-catalog.yaml"), catalog("answer"));
    expect(await output(root, "echo")).toEqual({ answer: 42 });
    writeFileSync(join(root, "domain-catalog.yaml"), catalog("missing"));
    await expect(output(root, "echo")).rejects.toThrow("node output misses missing: echo");
  });

  test("the run starts the script entry.path names and nothing else", async () => {
    const root = mkdtempSync(join(tmpdir(), "ops-node-entry-"));
    const dir = join(root, "nodes", "echo");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts", "main.mjs"), 'process.stdout.write(JSON.stringify({ answer: 7 }));\n');
    writeFileSync(join(root, "domain-catalog.lock"), "nodes:\n  - name: echo\n    path: nodes/echo\n");
    const catalog = (entry: string) =>
      `nodes:\n  - kind: node\n    name: echo\n    version: "1.0.0"\n    use_when: u\n    not_when: n\n    description: d\n    behavior_version: "1.0.0"\n    path: nodes/echo\n    content_hash: sha256:${"0".repeat(64)}\n    min_core_version: "0.1.0"\n    price: { amount: 0, currency: USD, tier: free }\n    entry: ${entry}\n    output:\n      type: object\n      required: [answer]\n      properties:\n        answer: { type: number }\n`;
    writeFileSync(join(root, "domain-catalog.yaml"), catalog("{ input: json, path: scripts/main.mjs }"));
    expect(await output(root, "echo")).toEqual({ answer: 7 });
    writeFileSync(join(root, "domain-catalog.yaml"), catalog("{ input: json, path: scripts/run.mjs }"));
    await expect(output(root, "echo")).rejects.toThrow("entry path is missing: nodes/echo/scripts/run.mjs");
  });

  test("an entry that names a file which is not a script does not run", async () => {
    await expect(output(setup(), "note-recall")).rejects.toThrow("entry path is not a script: nodes/note-recall/body.txt");
  });

  test("dryrun mode blocks a write and returns the would-have chat line", () => {
    const store = createDryrunStore();
    const chat = createDryrunChat();
    enterDryrun(store, "plan-lead");
    expect(runGenagentAction(store, chat, "plan-lead", "write", "plan.md")).toEqual({
      executed: false,
      chat: "I would have written: plan.md",
    });
    expect(chat).toEqual(["I would have written: plan.md"]);
  });

  test("a UI button click lets the genagent write", () => {
    const store = createDryrunStore();
    const chat = createDryrunChat();
    enterDryrun(store, "plan-lead");
    activateOnButtonClick(store, "plan-lead", "Activate");
    expect(runGenagentAction(store, chat, "plan-lead", "write", "plan.md")).toEqual({
      executed: true,
      chat: null,
    });
  });
});

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { parse } from "yaml";
import { applyGrant } from "./apply-grant.ts";
import { readLocalFolder } from "./catalog-folder.ts";
import { parseCatalog } from "./nodes-list.ts";

function put(root: string, path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

function grantDir(): { dir: string; hash: string } {
  const dir = mkdtempSync(join(tmpdir(), "ops-grant-pack-"));
  put(dir, "nodes/site-check/scripts/run.mjs", "export {}\n");
  const hash = readLocalFolder(dir, "nodes/site-check").hash;
  put(
    dir,
    "domain-catalog.yaml",
    `nodes:
  - kind: node
    name: site-check
    version: "1.0.0"
    use_when: A site must be checked.
    not_when: The site is already checked.
    description: Check a site.
    behavior_version: "1.0.0"
    path: nodes/site-check
    content_hash: ${hash}
    min_core_version: "0.1.0"
    price: { amount: 0, currency: USD, tier: free }
    mode: dryrun
    entry: { input: json, path: scripts/run.mjs }
supernodes: []
genagents: []
`,
  );
  put(
    dir,
    "domain-catalog.lock",
    `nodes:
  - kind: node
    name: site-check
    version: "1.0.0"
    behavior_version: "1.0.0"
    path: nodes/site-check
    content_hash: ${hash}
supernodes: []
genagents: []
`,
  );
  return { dir, hash };
}

describe("applyGrant", () => {
  test("copies the folder and writes the dryrun record and the catalog hash", () => {
    const { dir, hash } = grantDir();
    const root = mkdtempSync(join(tmpdir(), "ops-grant-client-"));
    put(root, "domain-catalog.yaml", "nodes: []\nsupernodes: []\ngenagents: []\n");
    put(root, "domain-catalog.lock", "nodes: []\nsupernodes: []\ngenagents: []\n");
    expect(applyGrant(root, dir)).toEqual({ names: ["site-check"] });
    expect(readLocalFolder(root, "nodes/site-check").hash).toBe(hash);
    const record = parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).find((row) => row.name === "site-check");
    expect(record?.mode).toBe("dryrun");
    expect(record?.content_hash).toBe(hash);
    const lock = parse(readFileSync(join(root, "domain-catalog.lock"), "utf8")) as { nodes: { name: string; content_hash: string }[] };
    expect(lock.nodes).toEqual([expect.objectContaining({ name: "site-check", content_hash: hash })]);
  });

  test("refuses a grant whose folder does not match the lock hash", () => {
    const { dir } = grantDir();
    put(dir, "nodes/site-check/scripts/run.mjs", "changed\n");
    const root = mkdtempSync(join(tmpdir(), "ops-grant-client-"));
    put(root, "domain-catalog.yaml", "nodes: []\nsupernodes: []\ngenagents: []\n");
    put(root, "domain-catalog.lock", "nodes: []\nsupernodes: []\ngenagents: []\n");
    expect(() => applyGrant(root, dir)).toThrow("does not match the hash in domain-catalog.lock");
    expect(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).toBe("nodes: []\nsupernodes: []\ngenagents: []\n");
  });

  test("a name the client already lists with another hash leaves the client folder untouched", () => {
    const { dir } = grantDir();
    const root = mkdtempSync(join(tmpdir(), "ops-grant-client-"));
    put(root, "nodes/site-check/scripts/run.mjs", "client body\n");
    const own = readLocalFolder(root, "nodes/site-check").hash;
    const catalog = readFileSync(join(dir, "domain-catalog.yaml"), "utf8").replace(/content_hash: \S+/, `content_hash: ${own}`).replace("    mode: dryrun\n", "");
    put(root, "domain-catalog.yaml", catalog);
    put(root, "domain-catalog.lock", "nodes: []\nsupernodes: []\ngenagents: []\n");
    expect(() => applyGrant(root, dir)).toThrow("catalog already lists site-check with a different hash");
    expect(readFileSync(join(root, "nodes/site-check/scripts/run.mjs"), "utf8")).toBe("client body\n");
    expect(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).toBe(catalog);
  });

  test("applying the same package again keeps the local reputation ledger and adds no second row", () => {
    const { dir } = grantDir();
    const root = mkdtempSync(join(tmpdir(), "ops-grant-client-"));
    applyGrant(root, dir);
    put(root, "nodes/site-check/meta/reputation/1.0.0/ledger.json", "{}\n");
    const catalog = readFileSync(join(root, "domain-catalog.yaml"), "utf8");
    const lock = readFileSync(join(root, "domain-catalog.lock"), "utf8");
    expect(applyGrant(root, dir)).toEqual({ names: ["site-check"] });
    expect(readFileSync(join(root, "nodes/site-check/meta/reputation/1.0.0/ledger.json"), "utf8")).toBe("{}\n");
    expect(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).toBe(catalog);
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).toBe(lock);
  });
});

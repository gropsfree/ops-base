import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { parse } from "yaml";
import { assembleCatalog } from "./assemble.ts";
import { hashFiles, readLocalFolder } from "./catalog-folder.ts";

/** Assembly hashes the body and never runs it, so any script text will do. */
const body = 'process.stdout.write(JSON.stringify({ steps: [] }));\n';

function catalog(minCoreVersion: string): string {
  return `nodes:
  - name: work-plan
    version: "1.0.0"
    use_when: Tech lead has a goal or a ticket and must break it into steps.
    not_when: The task already has a plan.
    description: Turn a goal into a work plan.
    behavior_version: "1.0.0"
    content_hash: CONTENT_HASH
    min_core_version: "${minCoreVersion}"
    price: { amount: 0, currency: USD, tier: free }
    actions: [write]
    entry: { input: json, path: scripts/run.mjs }
`;
}

const emptyCatalog = (async (input: string | URL | Request) => {
  const url = String(input);
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
  if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
  if (url.includes("path=domain-catalog.yaml")) {
    return json({ type: "file", encoding: "base64", content: Buffer.from("nodes: []\n").toString("base64") });
  }
  if (url.includes("/repos/")) return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
  return new Response("", { status: 404 });
}) as typeof fetch;

function setup(minCoreVersion: string): string {
  const root = mkdtempSync(join(tmpdir(), "ops-assemble-"));
  mkdirSync(join(root, "nodes", "work-plan", "scripts"), { recursive: true });
  writeFileSync(join(root, "nodes", "work-plan", "scripts", "run.mjs"), body);
  writeFileSync(join(root, "domain-catalog.yaml"), catalog(minCoreVersion).replace("CONTENT_HASH", readLocalFolder(root, "nodes/work-plan").hash));
  return root;
}

describe("assembleCatalog", () => {
  test("writes domain-catalog.lock with the path, and no catalog hash for a client-created artifact", async () => {
    const root = setup("0.1.0");
    await assembleCatalog(root, ["work-plan"], "0.1.0", {}, emptyCatalog);
    const lock = parse(readFileSync(join(root, "domain-catalog.lock"), "utf8")) as {
      nodes: { name: string; path: string; content_hash?: string }[];
    };
    expect(lock.nodes).toEqual([
      {
        name: "work-plan",
        version: "1.0.0",
        kind: "node",
        behavior_version: "1.0.0",
        path: "nodes/work-plan",
      },
    ]);
  });

  test("tier base and tier pro from ops-catalog both stay in the lock", async () => {
    const root = setup("0.1.0");
    const baseBody = "short plan\n";
    const proBody = "full plan\n";
    const entry = (name: string, tier: string, bodyText: string) => `  - name: ${name}
    version: "1.0.0"
    use_when: A plan is required.
    not_when: A plan already exists.
    description: ${name}
    behavior_version: "1.0.0"
    content_hash: ${hashFiles([{ path: "body.txt", bytes: Buffer.from(bodyText) }])}
    min_core_version: "0.1.0"
    price: { amount: ${tier === "pro" ? 10 : 0}, currency: USD, tier: ${tier} }
    entry: { input: json, path: scripts/run.mjs }
`;
    const yaml = `nodes:\n${entry("short-plan", "base", baseBody)}${entry("paid-review", "pro", proBody)}`;
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      const file = (text: string) => json({ type: "file", encoding: "base64", content: Buffer.from(text).toString("base64") });
      if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
      if (url.includes("path=nodes%2Fshort-plan%2Fbody.txt")) return file(baseBody);
      if (url.includes("path=nodes%2Fpaid-review%2Fbody.txt")) return file(proBody);
      if (url.includes("path=nodes%2Fshort-plan")) {
        return json({ type: "dir", entries: [{ name: "body.txt", path: "nodes/short-plan/body.txt", type: "file" }] });
      }
      if (url.includes("path=nodes%2Fpaid-review")) {
        return json({ type: "dir", entries: [{ name: "body.txt", path: "nodes/paid-review/body.txt", type: "file" }] });
      }
      if (url.includes("path=domain-catalog.yaml")) return file(yaml);
      return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
    }) as typeof fetch;
    await assembleCatalog(root, ["short-plan", "paid-review"], "0.1.0", { OPS_CATALOG_READ_TOKEN: "read-token" }, fetchImpl);
    const lock = parse(readFileSync(join(root, "domain-catalog.lock"), "utf8")) as { nodes: { name: string; content_hash: string }[] };
    expect(lock.nodes.map((node) => [node.name, node.content_hash])).toEqual([
      ["short-plan", hashFiles([{ path: "body.txt", bytes: Buffer.from(baseBody) }])],
      ["paid-review", hashFiles([{ path: "body.txt", bytes: Buffer.from(proBody) }])],
    ]);
  });

  test("the same chosen name twice stops assembly and does not write the lock", async () => {
    const root = setup("0.1.0");
    await expect(assembleCatalog(root, ["work-plan", "work-plan"], "0.1.0", {}, emptyCatalog)).rejects.toThrow(
      "assembly stopped: work-plan is listed more than once",
    );
    expect(() => readFileSync(join(root, "domain-catalog.lock"))).toThrow();
  });

  test("a node keeps its own specs, and a project spec name inside it stops assembly", async () => {
    const root = mkdtempSync(join(tmpdir(), "ops-assemble-"));
    mkdirSync(join(root, "specs"));
    writeFileSync(join(root, "specs", "catalog.md"), "project\n");
    const folder = join(root, "nodes", "work-plan");
    mkdirSync(join(folder, "scripts"), { recursive: true });
    mkdirSync(join(folder, "specs"));
    writeFileSync(join(folder, "scripts", "run.mjs"), body);
    writeFileSync(join(folder, "specs", "plan-steps.md"), "own\n");
    writeFileSync(
      join(folder, "specs", "INDEX.md"),
      "| Spec | Covers | Code | Project specs |\n|---|---|---|---|\n| `plan-steps.md` | How a goal becomes steps. | `scripts/run.mjs` | `catalog.md` |\n",
    );
    const rehash = () => writeFileSync(join(root, "domain-catalog.yaml"), catalog("0.1.0").replace("CONTENT_HASH", readLocalFolder(root, "nodes/work-plan").hash));
    rehash();
    await assembleCatalog(root, ["work-plan"], "0.1.0", {}, emptyCatalog);
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).toContain("nodes/work-plan");

    rmSync(join(root, "domain-catalog.lock"));
    writeFileSync(join(folder, "specs", "catalog.md"), "copy\n");
    rehash();
    await expect(assembleCatalog(root, ["work-plan"], "0.1.0", {}, emptyCatalog)).rejects.toThrow(
      "assembly stopped: nodes/work-plan: specs/catalog.md has the name of a project spec",
    );
    expect(() => readFileSync(join(root, "domain-catalog.lock"))).toThrow();
  });

  test("ops_catalog_assemble without names is refused", () => {
    const ran = spawnSync(process.execPath, [join(import.meta.dir, "cli.ts"), "ops_catalog_assemble"], { encoding: "utf8" });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("ops_catalog_assemble requires one or more artifact names");
  });

  test("a newer min_core_version stops assembly and does not write the lock", async () => {
    const root = setup("9.0.0");
    await expect(assembleCatalog(root, ["work-plan"], "0.1.0", {}, emptyCatalog)).rejects.toThrow(
      "assembly stopped: core 0.1.0 is older than min_core_version 9.0.0 required by work-plan",
    );
    expect(() => readFileSync(join(root, "domain-catalog.lock"))).toThrow();
  });
});

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { createCatalogServer, filterCatalog } from "./mcp-catalog.ts";
import type { CatalogNode } from "./nodes-list.ts";

const noteRecall = {
  kind: "node" as const,
  name: "note-recall",
  version: "1.0.0",
  use_when: "A later step must recall a saved note.",
  not_when: "The reply is one shot and nothing later reads the note.",
  description: "Fixture catalog record for a saved note.",
  behavior_version: "1.0.0",
  path: "nodes/note-recall",
  content_hash: "sha256:b691490475008c69c7c1c359a4e3174f3fa174a91384b6d80855a7954ee37bb9",
  min_core_version: "0.1.0",
  price: { amount: 0, currency: "USD", tier: "free" },
  entry: { input: "json", path: "scripts/run.mjs" },
};

function writeCatalog(text: string): string {
  const root = mkdtempSync(join(tmpdir(), "ops-mcp-"));
  writeFileSync(join(root, "domain-catalog.yaml"), text);
  return root;
}

const oneNode = `nodes:
  - name: note-recall
    version: "1.0.0"
    use_when: A later step must recall a saved note.
    not_when: The reply is one shot and nothing later reads the note.
    description: Fixture catalog record for a saved note.
    behavior_version: "1.0.0"
    content_hash: sha256:b691490475008c69c7c1c359a4e3174f3fa174a91384b6d80855a7954ee37bb9
    min_core_version: "0.1.0"
    price: { amount: 0, currency: USD, tier: free }
    entry: { input: json, path: scripts/run.mjs }
`;

const noRemote = (async () => new Response(JSON.stringify({ namespaces: [] }), { status: 200 })) as typeof fetch;

async function callList(
  root: string,
  env: NodeJS.ProcessEnv = {},
  fetchImpl: typeof fetch = noRemote,
): Promise<{ nodes: unknown; texts: string[] }> {
  const client = new Client({ name: "ops-catalog-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    client.connect(clientTransport),
    createCatalogServer(root, env, fetchImpl).connect(serverTransport),
  ]);
  const result = await client.callTool({ name: "ops_nodes_list", arguments: {} });
  const texts = (result.content ?? []).flatMap((block) => (block.type === "text" ? [block.text] : []));
  await client.close();
  if (texts.length === 0) throw new Error("ops_nodes_list returned no text");
  return { nodes: JSON.parse(texts[0]), texts };
}

describe("ops_nodes_list MCP tool", () => {
  test("returns the note-recall contract", async () => {
    const { nodes } = await callList(writeCatalog(oneNode));
    expect(nodes).toEqual([noteRecall]);
    expect(JSON.stringify(nodes)).not.toContain("body.txt");
  });

  test("an empty catalog returns an empty list", async () => {
    expect((await callList(writeCatalog("nodes: []\n"))).nodes).toEqual([]);
  });

  test("a read token loads ops-catalog and returns tier base and tier pro", async () => {
    const urls: string[] = [];
    let authorization = "";
    const yaml = `nodes:
  - name: short-plan
    version: "1.0.0"
    use_when: A short plan is enough.
    not_when: The full plan is required.
    description: Short plan.
    behavior_version: "1.0.0"
    content_hash: sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    min_core_version: "0.1.0"
    price: { amount: 0, currency: USD, tier: base }
    entry: { input: json, path: scripts/run.mjs }
  - name: paid-review
    version: "1.0.0"
    use_when: A full review is required.
    not_when: The change is already reviewed.
    description: Full review.
    behavior_version: "1.0.0"
    content_hash: sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
    min_core_version: "0.1.0"
    price: { amount: 10, currency: USD, tier: pro }
    entry: { input: json, path: scripts/run.mjs }
`;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
      if (url.includes("path=domain-catalog.yaml")) {
        return json({ type: "file", encoding: "base64", content: Buffer.from(yaml).toString("base64") });
      }
      return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
    }) as typeof fetch;
    const { nodes, texts } = await callList(writeCatalog(oneNode), { OPS_CATALOG_READ_TOKEN: "read-token" }, fetchImpl);
    const listed = nodes as { name: string; price: { tier: string } }[];
    expect(listed.map((node) => [node.name, node.price.tier])).toEqual([
      ["note-recall", "free"],
      ["short-plan", "base"],
      ["paid-review", "pro"],
    ]);
    expect(authorization).toBe("Bearer read-token");
    expect(urls.some((url) => url.includes("filter=ops-catalog"))).toBe(true);
    expect(texts).toHaveLength(1);
    expect(JSON.stringify(nodes)).not.toContain("body.txt");
  });

  test("an invalid local domain-catalog.yaml returns the error", async () => {
    const failed = await callList(writeCatalog("nodes: [\n"));
    expect(failed.nodes).toEqual([]);
    expect(failed.texts[1]?.startsWith("domain-catalog.yaml is invalid:")).toBe(true);
  });

  test("an invalid read token keeps the local list and returns the error", async () => {
    const fetchImpl = (async () => new Response("", { status: 401 })) as typeof fetch;
    const failed = await callList(writeCatalog(oneNode), { OPS_CATALOG_READ_TOKEN: "read-token" }, fetchImpl);
    const listed = failed.nodes as { name: string }[];
    expect(listed.map((node) => node.name)).toEqual(["note-recall"]);
    expect(failed.texts[1]).toBe("catalog read token is invalid");
  });
});

const workPlan = {
  ...noteRecall,
  name: "work-plan",
  use_when: "Tech lead has a goal or a ticket and must break it into steps, dependencies, an estimate, and risks.",
  not_when: "The task already has a plan.",
  description: "Turn a goal or a ticket into a work plan.",
};

describe("filterCatalog", () => {
  test("a task sentence keeps the node whose contract shares a word", () => {
    const kept = filterCatalog([noteRecall, workPlan] as CatalogNode[], "ticket plan estimate risks");
    expect(kept.map((node) => node.name)).toEqual(["work-plan"]);
  });

  test("a Russian task keeps the node whose contract shares a word", () => {
    const plan = {
      ...workPlan,
      use_when: "Нужно разбить цель на шаги, зависимости, оценку и риски.",
      description: "План работы по цели или тикету.",
    };
    const kept = filterCatalog([noteRecall, plan] as CatalogNode[], "план работы");
    expect(kept.map((node) => node.name)).toEqual(["work-plan"]);
  });
});

describe("stdio entry", () => {
  test.each([
    ["modern", { pin: "2026-07-28" }],
    ["legacy", "legacy"],
  ] as const)("a %s client starts the server and lists both tools", async (era, mode) => {
    const repo = join(import.meta.dir, "..");
    const client = new Client({ name: "ops-catalog-test", version: "0.0.0" }, { versionNegotiation: { mode } });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(repo, "src", "mcp-catalog.ts")], cwd: repo }));
    try {
      expect(client.getProtocolEra()).toBe(era);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(["ops_dryrun", "ops_nodes_list"]);
    } finally {
      await client.close();
    }
  }, 20000);
});

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { opsNodesList, parseCatalog, readCatalogFolder, stripLocalProvenance } from "./nodes-list.ts";

const noteRecall = {
  kind: "node" as const,
  name: "note-recall",
  version: "1.0.0",
  use_when: "A later step must recall a saved note.",
  not_when: "The reply is one shot and nothing later reads the note.",
  description: "Fixture catalog record for a saved note.",
  behavior_version: "1.0.0",
  path: "nodes/note-recall",
  content_hash: "sha256:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00",
  min_core_version: "0.1.0",
  price: { amount: 0, currency: "USD", tier: "free" },
  entry: { input: "json", path: "scripts/run.mjs" },
};

function writeCatalog(text: string): string {
  const root = mkdtempSync(join(tmpdir(), "ops-catalog-"));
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
    content_hash: sha256:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00
    min_core_version: "0.1.0"
    price: { amount: 0, currency: USD, tier: free }
    entry: { input: json, path: scripts/run.mjs }
`;

const noRemote = (async () => new Response(JSON.stringify({ namespaces: [] }), { status: 200 })) as typeof fetch;

describe("ops_nodes_list", () => {
  test("returns the fields of one catalog record", async () => {
    expect((await opsNodesList(writeCatalog(oneNode), {}, noRemote)).nodes).toEqual([noteRecall]);
  });

  test("an empty catalog returns an empty list", async () => {
    expect((await opsNodesList(writeCatalog("nodes: []\n"), {}, noRemote)).nodes).toEqual([]);
  });

  test("a missing domain-catalog.yaml is an empty local list", async () => {
    const root = mkdtempSync(join(tmpdir(), "ops-catalog-missing-"));
    expect((await opsNodesList(root, {}, noRemote)).nodes).toEqual([]);
  });

  test("the same name in two sections is rejected", () => {
    expect(() =>
      parseCatalog(`${oneNode}genagents:
  - name: note-recall
    version: "1.0.0"
    use_when: A later step must recall a saved note.
    not_when: The reply is one shot and nothing later reads the note.
    description: Fixture catalog record for a saved note.
    behavior_version: "1.0.0"
    content_hash: sha256:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00
    min_core_version: "0.1.0"
    price: { amount: 0, currency: USD, tier: free }
    entry: { input: json, path: genagent.yaml }
`),
    ).toThrow("catalog name note-recall is listed more than once");
  });

  test("a record kind must match its section", () => {
    expect(() => parseCatalog(oneNode.replace("  - name: note-recall", "  - kind: agent\n    name: note-recall"))).toThrow(
      "catalog kind must be node",
    );
  });

  test("a catalog name must be lowercase with hyphens", () => {
    expect(() => parseCatalog(oneNode.replace("note-recall", "Note_Recall"))).toThrow("catalog name is invalid");
  });

  test("actions, hashes, and versions are checked", () => {
    expect(() => parseCatalog(`${oneNode}    actions: [explode]\n`)).toThrow(
      "catalog field actions must be a list of read, write, or external_send",
    );
    expect(() => parseCatalog(oneNode.replace(/sha256:[0-9a-f]+/, "not-a-hash"))).toThrow(
      "catalog field content_hash must be sha256 and 64 hex digits",
    );
    expect(parseCatalog(oneNode.replace(/sha256:[0-9a-f]+/, "SHA256:C0FFEE00C0FFEE00C0FFEE00C0FFEE00C0FFEE00C0FFEE00C0FFEE00C0FFEE00"))[0]?.content_hash).toBe(
      "sha256:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00",
    );
    expect(() => parseCatalog(oneNode.replace('version: "1.0.0"', 'version: "1.0"'))).toThrow("catalog field version must be a semver");
  });

  test("a truncated Origin listing is an error", async () => {
    let pages = 0;
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/namespaces")) {
        pages += 1;
        return new Response(JSON.stringify({ namespaces: [{ namespace: { slug: "acme" } }], nextPageToken: "more" }), {
          status: 200,
        });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const listed = await opsNodesList(writeCatalog(oneNode), { OPS_CATALOG_READ_TOKEN: "read" }, fetchImpl);
    expect(pages).toBe(10);
    expect(listed.nodes.map((node) => node.name)).toEqual(["note-recall"]);
    expect(listed.listError).toBe("catalog listing is truncated");
  });

  test("an invalid local domain-catalog.yaml is an error, not a crash", async () => {
    const listed = await opsNodesList(writeCatalog("nodes: [\n"), {}, noRemote);
    expect(listed.nodes).toEqual([]);
    expect(listed.listError?.startsWith("domain-catalog.yaml is invalid:")).toBe(true);
  });

  test("a granted name already in the project catalog is listed once", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
      if (url.includes("path=domain-catalog.yaml")) {
        return json({ type: "file", encoding: "base64", content: Buffer.from(oneNode).toString("base64") });
      }
      return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
    }) as typeof fetch;
    const listed = await opsNodesList(writeCatalog(oneNode), { OPS_CATALOG_READ_TOKEN: "read" }, fetchImpl);
    expect(listed.nodes.map((node) => node.name)).toEqual(["note-recall"]);
    expect(listed.listError).toBeUndefined();
  });

  test("a file name with two dots stays inside the artifact folder", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
      if (url.includes("/repos/acme?")) return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
      if (url.includes("path=nodes%2Fwork-plan%2Ffile..txt")) {
        return json({ type: "file", encoding: "base64", content: Buffer.from("dots\n").toString("base64") });
      }
      if (url.includes("path=nodes%2Fwork-plan")) {
        return json({ entries: [{ name: "file..txt", path: "nodes/work-plan/file..txt", type: "file" }] });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const folder = await readCatalogFolder({ OPS_CATALOG_READ_TOKEN: "read" }, "work-plan", fetchImpl, "node");
    expect("error" in folder ? folder.error : folder.files.map((file) => file.path)).toEqual(["file..txt"]);
  });

  test("an Origin entry name with a slash is refused", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
      if (url.includes("/repos/acme?")) return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
      if (url.includes("path=nodes%2Fwork-plan")) {
        return json({ entries: [{ name: "sub/file.txt", path: "nodes/work-plan/sub/file.txt", type: "file" }] });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const folder = await readCatalogFolder({ OPS_CATALOG_READ_TOKEN: "read" }, "work-plan", fetchImpl, "node");
    expect(folder).toEqual({ error: "catalog path is outside nodes/work-plan/" });
  });

  test("an Origin symlink in an artifact folder is refused", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
      if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
      if (url.includes("/repos/acme?")) return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
      if (url.includes("path=nodes%2Fwork-plan")) {
        return json({ entries: [{ name: "link", path: "nodes/work-plan/link", type: "symlink" }] });
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;
    const folder = await readCatalogFolder({ OPS_CATALOG_READ_TOKEN: "read" }, "work-plan", fetchImpl, "node");
    expect(folder).toEqual({ error: "catalog nodes/work-plan contains a symlink" });
  });

  test("entry is required and holds only input json and a path inside the folder", () => {
    const withEntry = (entry: string) => oneNode.replace("    entry: { input: json, path: scripts/run.mjs }\n", entry);
    expect(parseCatalog(oneNode)[0].entry).toEqual({ input: "json", path: "scripts/run.mjs" });
    expect(() => parseCatalog(withEntry(""))).toThrow("catalog field entry is required");
    expect(() => parseCatalog(withEntry("    entry: { input: json, ref: later-runner }\n"))).toThrow("entry holds only input and path; remove: ref");
    expect(() => parseCatalog(withEntry("    entry: { input: text, path: scripts/run.mjs }\n"))).toThrow("entry.input must be json");
    expect(() => parseCatalog(withEntry("    entry: { input: json, path: ../secret.mjs }\n"))).toThrow("must stay inside the artifact folder");
    const agent = oneNode.replace("nodes:", "genagents:");
    expect(() => parseCatalog(agent)).toThrow("entry.path of a genagent must be genagent.yaml");
  });

  test("a contract schema holds only type, required, properties, items, and enum", () => {
    const withSchema = (schema: string) => `${oneNode}    output:\n${schema}`;
    expect(parseCatalog(withSchema("      type: object\n      properties:\n        tags: { type: array, items: { type: string, enum: [a, b] } }\n"))[0].output).toEqual({
      type: "object",
      properties: { tags: { type: "array", items: { type: "string", enum: ["a", "b"] } } },
    });
    expect(() => parseCatalog(withSchema("      type: object\n      description: Long prose.\n"))).toThrow(
      "catalog field output holds only type, required, properties, items, enum; remove: description",
    );
    expect(() => parseCatalog(withSchema("      type: object\n      properties:\n        goal: { type: string, title: Goal }\n"))).toThrow(
      "catalog field output.properties.goal holds only type, required, properties, items, enum; remove: title",
    );
  });

  test("leftover provenance keys are stripped from the local catalog and lock", async () => {
    const root = writeCatalog(`${oneNode}    provenance: local\n`);
    writeFileSync(
      join(root, "domain-catalog.lock"),
      `nodes:\n  - name: note-recall\n    version: 1.0.0\n    behavior_version: 1.0.0\n    path: nodes/note-recall\n    provenance: base\n`,
    );
    stripLocalProvenance(root);
    expect(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).not.toContain("provenance");
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).not.toContain("provenance");
    expect((await opsNodesList(root, {}, noRemote)).nodes[0]?.name).toBe("note-recall");
  });
});

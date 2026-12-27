import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { createGenagent } from "./genagent-project.ts";
import { parseCatalog } from "./nodes-list.ts";
import { artifactSpecProblems, checkTaskName, findRouteFile, projectSpecNames, writeSkeleton } from "./skeleton.ts";

describe("artifact skeleton", () => {
  test("ops_skeleton writes the reserved folders and does not overwrite", async () => {
    const root = mkdtempSync(join(tmpdir(), "ops-skeleton-"));
    cpSync(join(import.meta.dir, "..", "skeletons"), join(root, "skeletons"), { recursive: true });
    expect(writeSkeleton(root, "node", "clean-room")).toEqual({ path: "nodes/clean-room" });
    expect(existsSync(join(root, "nodes/clean-room/scripts/run.mjs"))).toBe(true);
    expect(existsSync(join(root, "nodes/clean-room/config/.gitkeep"))).toBe(true);
    expect(existsSync(join(root, "nodes/clean-room/meta/.gitkeep"))).toBe(true);
    expect(existsSync(join(root, "nodes/clean-room/specs"))).toBe(false);
    expect(() => writeSkeleton(root, "node", "clean-room")).toThrow("artifact folder already exists: nodes/clean-room");

    expect(writeSkeleton(root, "supernode", "order-desk")).toEqual({ path: "supernodes/order-desk" });
    expect(readFileSync(join(root, "supernodes/order-desk/route.ts"), "utf8")).toContain("export const route");
    expect(existsSync(join(root, "supernodes/order-desk/scripts/.gitkeep"))).toBe(true);
    expect(existsSync(join(root, "supernodes/order-desk/specs"))).toBe(false);
    expect(writeSkeleton(root, "genagent", "site-lead")).toEqual({ path: "genagents/site-lead" });
    const yaml = readFileSync(join(root, "genagents/site-lead/genagent.yaml"), "utf8");
    expect(yaml).toContain("id: site-lead");
    expect(yaml).toContain("name: site-lead");
    expect(yaml).not.toContain("ARTIFACT_ID");
    expect(existsSync(join(root, "genagents/site-lead/specs"))).toBe(false);
    writeFileSync(join(root, "domain-catalog.yaml"), "nodes: []\nsupernodes: []\ngenagents: []\n");
    expect(existsSync(join(root, "domain-catalog.lock"))).toBe(false);
    expect(await createGenagent(root, "site-lead", true)).toEqual({ status: "dryrun", id: "site-lead" });
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).toContain("name: site-lead");
  });

  test("a new name says the task: two or more words, none of them vague", () => {
    const root = mkdtempSync(join(tmpdir(), "ops-skeleton-name-"));
    cpSync(join(import.meta.dir, "..", "skeletons"), join(root, "skeletons"), { recursive: true });
    expect(() => writeSkeleton(root, "node", "planner")).toThrow("name must say the task in two or more words, like card-check: planner");
    expect(() => writeSkeleton(root, "node", "plan-helper")).toThrow("name must say the task; drop helper: plan-helper");
    expect(() => writeSkeleton(root, "genagent", "tech-agent")).toThrow("name must say the task; drop agent: tech-agent");
    expect(() => checkTaskName("Card_Check")).toThrow("catalog name is invalid");
    for (const row of parseCatalog(readFileSync(join(import.meta.dir, "..", "domain-catalog.yaml"), "utf8"))) {
      expect(() => checkTaskName(row.name)).not.toThrow();
    }
  });

  test("the runtime finds one supernode route", () => {
    expect(findRouteFile(["route.ts", "route.mmd", "config/.gitkeep"], "supernodes/order-desk")).toBe("route.ts");
    expect(() => findRouteFile(["body.ts"], "supernodes/order-desk")).toThrow("supernode must hold one route file");
  });
});

describe("specs inside an artifact", () => {
  const project = new Set(["index.md", "catalog.md", "reputation.md"]);
  const header = "| Spec | Covers | Code | Project specs |\n|---|---|---|---|\n";
  const folder = (index: string | null, extra: Record<string, string> = {}) =>
    Object.entries({ "scripts/run.mjs": "run", "scripts/lib/parse.mjs": "lib", ...(index === null ? {} : { "specs/INDEX.md": index }), ...extra }).map(
      ([path, text]) => ({ path, bytes: Buffer.from(text) }),
    );
  const row = "| `gaps.md` | Which gaps the node reports. | `scripts/run.mjs`, `scripts/lib/` | `reputation.md` |\n";

  test("no specs/ is fine, and a full index links every spec to code of the folder and to project specs", () => {
    expect(artifactSpecProblems(folder(null), project)).toEqual([]);
    expect(artifactSpecProblems(folder(`# Specs\n\n${header}${row}`, { "specs/gaps.md": "spec" }), project)).toEqual([]);
  });

  test("an empty placeholder, a missing index, or an index without rows is refused", () => {
    expect(artifactSpecProblems(folder(null, { "specs/.gitkeep": "keep" }), project)).toEqual([
      "specs/.gitkeep is not a kebab-case Markdown file directly in specs/",
      "specs/ has no INDEX.md",
    ]);
    expect(artifactSpecProblems(folder(header), project)).toEqual(["specs/INDEX.md lists no spec; remove specs/ until the first spec"]);
    expect(artifactSpecProblems(folder("| Spec | Code |\n|---|---|\n"), project)).toEqual([
      "specs/INDEX.md: its table must start with the header | Spec | Covers | Code | Project specs |",
    ]);
  });

  test("spec names are kebab-case Markdown directly in specs/ and never take a project spec name", () => {
    const problems = artifactSpecProblems(
      folder(header + row, { "specs/gaps.md": "spec", "specs/Gaps_v2.md": "x", "specs/catalog.md": "copy", "specs/deep/x.md": "x" }),
      project,
    );
    expect(problems).toEqual([
      "specs/Gaps_v2.md is not a kebab-case Markdown file directly in specs/",
      "specs/catalog.md has the name of a project spec",
      "specs/deep/x.md is not a kebab-case Markdown file directly in specs/",
    ]);
  });

  test("the index lists every spec once and points only at real code and real project specs", () => {
    const index = `${header}${row}${row}| \`ghost.md\` |  | \`scripts/gone.mjs\`, \`specs/gaps.md\`, \`meta/\` | \`nowhere.md\` |\n`;
    expect(artifactSpecProblems(folder(index, { "specs/gaps.md": "spec", "specs/orphan.md": "spec" }), project)).toEqual([
      "specs/INDEX.md row gaps.md is listed twice",
      "specs/INDEX.md row ghost.md names no spec file in specs/",
      "specs/INDEX.md row ghost.md does not say what it covers",
      "specs/INDEX.md row ghost.md covers scripts/gone.mjs, which is not code of this folder",
      "specs/INDEX.md row ghost.md covers specs/gaps.md, which is not code of this folder",
      "specs/INDEX.md row ghost.md covers meta/, which is not code of this folder",
      "specs/INDEX.md row ghost.md names project spec nowhere.md, which does not exist",
      "specs/orphan.md is not listed in specs/INDEX.md",
    ]);
    const noCode = `${header}| \`gaps.md\` | Gaps. | — | — |\n`;
    expect(artifactSpecProblems(folder(noCode, { "specs/gaps.md": "spec" }), project)).toEqual(["specs/INDEX.md row gaps.md names no file of this folder it covers"]);
  });

  test("a project without a root specs/ cannot check project spec names, and does not reject them", () => {
    const client = mkdtempSync(join(tmpdir(), "ops-client-"));
    expect(projectSpecNames(client)).toBeNull();
    mkdirSync(join(client, "specs"));
    writeFileSync(join(client, "specs", "Catalog.md"), "project\n");
    expect([...(projectSpecNames(client) ?? [])]).toEqual(["catalog.md"]);
    expect(artifactSpecProblems(folder(header + row, { "specs/gaps.md": "spec" }), null)).toEqual([]);
  });
});

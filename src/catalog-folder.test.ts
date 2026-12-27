import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { parse } from "yaml";
import { hashFiles, readLocalFolder } from "./catalog-folder.ts";
import { parseCatalog } from "./nodes-list.ts";
import { artifactSpecProblems, projectSpecNames } from "./skeleton.ts";

const file = (path: string, text: string | Buffer) => ({ path, bytes: Buffer.isBuffer(text) ? text : Buffer.from(text) });

describe("folder hash", () => {
  test("a text file hashes the same with CRLF and LF line endings", () => {
    const lf = hashFiles([file("genagent.yaml", "id: a\npurpose: b\n"), file("notes/x.md", "one\ntwo\n")]);
    const crlf = hashFiles([file("genagent.yaml", "id: a\r\npurpose: b\r\n"), file("notes\\x.md", "one\r\ntwo\r\n")]);
    expect(crlf).toBe(lf);
    expect(hashFiles([file("genagent.yaml", "id: a\npurpose: c\n"), file("notes/x.md", "one\ntwo\n")])).not.toBe(lf);
  });

  test("a binary file with a NUL byte hashes its raw bytes", () => {
    const lf = hashFiles([file("blob.bin", Buffer.from([0, 10, 1]))]);
    const crlf = hashFiles([file("blob.bin", Buffer.from([0, 13, 10, 1]))]);
    expect(crlf).not.toBe(lf);
  });
});

describe("hashes in this repository", () => {
  test("every catalog record and lock row matches its folder", () => {
    const root = join(import.meta.dir, "..");
    const catalog = parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8"));
    const lockPath = join(root, "domain-catalog.lock");
    const lock = (existsSync(lockPath) ? parse(readFileSync(lockPath, "utf8")) : {}) as Record<string, { name: string; content_hash: string }[] | null>;
    const locked = new Map(["nodes", "supernodes", "genagents"].flatMap((key) => (lock[key] ?? []).map((row) => [row.name, row.content_hash] as const)));
    const drift: string[] = [];
    for (const record of catalog) {
      const hash = readLocalFolder(root, record.path).hash;
      if (record.content_hash !== hash) drift.push(`domain-catalog.yaml ${record.name}: ${record.content_hash}, folder ${hash}`);
      const pinned = locked.get(record.name);
      if (pinned !== undefined && pinned !== hash) drift.push(`domain-catalog.lock ${record.name}: ${pinned}, folder ${hash}`);
    }
    expect(drift).toEqual([]);
  });

  test("every artifact keeps only its own specs, and the root specs/ stays project-level", () => {
    const root = join(import.meta.dir, "..");
    const projectSpecs = projectSpecNames(root);
    const problems = parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).flatMap((record) =>
      artifactSpecProblems(readLocalFolder(root, record.path).files, projectSpecs).map((problem) => `${record.path}: ${problem}`),
    );
    expect(problems).toEqual([]);
  });

  test("text files in this repository use LF line endings", () => {
    const root = join(import.meta.dir, "..");
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === ".git" || name === "node_modules") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else {
          const bytes = readFileSync(path);
          if (!bytes.includes(0) && bytes.includes(13)) bad.push(path.slice(root.length + 1));
        }
      }
    };
    walk(root);
    expect(bad).toEqual([]);
  });
});

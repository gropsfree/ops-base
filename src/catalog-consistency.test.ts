/**
 * Every artifact of domain-catalog.yaml is whole, and every row of domain-catalog.lock matches its catalog record.
 * The names come from the two files, so a new artifact is covered without an edit here, and an empty catalog gives no tests.
 * The source repository publishes its artifacts, so each one must have specs and a test. In a client project both are
 * optional, and a lock row may wait for its folder: there the check is skipped, and its name says what is missing.
 * Folder hashes and the rules of specs/INDEX.md are checked in catalog-folder.test.ts.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { parse } from "yaml";
import { readLocalFolder } from "./catalog-folder.ts";
import { listProjectCatalog } from "./node-runtime.ts";
import { specPath } from "./skeleton.ts";

const root = join(import.meta.dir, "..");
const lockPath = join(root, "domain-catalog.lock");
/** The manifest never ships, so only the source repository has it. */
const publishes = existsSync(join(root, "_base-manifest.yaml"));
const ARTIFACT_TEST = /^scripts\/.+\.test\.(ts|js|mjs)$/;

/** Blank lines and Markdown headings say nothing. */
function isEmpty(bytes: Buffer): boolean {
  return bytes.toString("utf8").split("\n").every((line) => line.trim().length === 0 || line.startsWith("#"));
}

const records = listProjectCatalog(root);
const lock = (existsSync(lockPath) ? parse(readFileSync(lockPath, "utf8")) : null) as Record<string, Record<string, unknown>[] | null> | null;

describe("catalog consistency", () => {
  for (const record of records) {
    const files = existsSync(join(root, record.path)) ? readLocalFolder(root, record.path).files : [];
    const specs = files.filter((file) => specPath(file.path));
    const tests = files.filter((file) => ARTIFACT_TEST.test(file.path));
    const missing = [...(specs.length === 0 ? ["specs/"] : []), ...(tests.length === 0 ? ["a test in scripts/"] : [])];

    test(`${record.path} has its entry file, and none of its specs and tests is empty`, () => {
      expect(files.map((file) => file.path)).toContain(record.entry.path);
      expect([...specs, ...tests].filter((file) => isEmpty(file.bytes)).map((file) => file.path)).toEqual([]);
    });

    test.skipIf(missing.length > 0 && !publishes)(`${record.path} has specs and a test${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""}`, () => {
      expect(missing).toEqual([]);
    });
  }

  for (const row of ["nodes", "supernodes", "genagents"].flatMap((section) => lock?.[section] ?? [])) {
    const record = records.find((item) => item.name === row.name);
    test.skipIf(record === undefined && !publishes)(`lock row ${row.name} ${record === undefined ? "has no catalog record" : "matches its catalog record"}`, () => {
      expect(record).toMatchObject(row);
    });
  }
});

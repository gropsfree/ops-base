/**
 * Runs every locked artifact of domain-catalog.yaml three ways: the engine, the CLI, and the catalog MCP server.
 * The names come from the catalog, so a new artifact is covered without an edit here, and an empty catalog gives no tests.
 * Everything runs one after another on a temporary copy, so no reputation, catalog, or lock of the project changes.
 * A body runs for real only when the project already runs it live and its actions are read only. Any other body stays in
 * dryrun: a test must not write or send, and it must not replace the Activate click.
 */

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parse, stringify } from "yaml";
import { KIND_FOLDER } from "./catalog-folder.ts";
import { execute } from "./execute.ts";
import { dryrunStoreFrom, isDryrun } from "./genagent-mode.ts";
import { readGenagentFile } from "./genagent-project.ts";
import { catalogArtifactNames, listProjectCatalog, lockedNames } from "./node-runtime.ts";
import type { CatalogNode } from "./nodes-list.ts";
import { lockedRoute, STOP } from "./supernode.ts";

type Schema = { type?: unknown; required?: unknown; properties?: Record<string, Schema>; items?: Schema; enum?: unknown[] };
type Plan = { input: unknown; choose: string[]; refused?: boolean };
type Result = { output: Record<string, unknown> | null; calls: string[]; chat: string[] };

const root = join(import.meta.dir, "..");
const RUN_LIMIT_MS = 60_000;
const START_LIMIT_MS = 20_000;
/** Optional file of an artifact whose body needs a more exact input than the contract types can give. */
const SAMPLE_FILE = "scripts/sample-input.json";

const records = listProjectCatalog(root);
const locked = records.length > 0 && existsSync(join(root, "domain-catalog.lock")) ? lockedNames(root) : new Set<string>();

function sample(schema: Schema | undefined): unknown {
  if (schema?.enum !== undefined && schema.enum.length > 0) return schema.enum[0];
  if (schema?.type === "number" || schema?.type === "integer") return 1;
  if (schema?.type === "boolean") return true;
  if (schema?.type === "array") return schema.items === undefined ? [] : [sample(schema.items)];
  if (schema?.type === "object") return sampleObject(schema);
  return "sample";
}

function requiredKeys(schema: Schema | undefined): string[] {
  return Array.isArray(schema?.required) ? schema.required.map(String) : [];
}

function sampleObject(schema: Schema | undefined): Record<string, unknown> {
  return Object.fromEntries(requiredKeys(schema).map((key) => [key, sample(schema?.properties?.[key])]));
}

function inputOf(copy: string, record: CatalogNode): unknown {
  const file = join(copy, record.path, SAMPLE_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : sampleObject(record.input);
}

/** One answer for each fork of a supernode, in the order the run asks: a step not seen yet, else the shortest way to stop. */
function forkAnswers(copy: string, name: string, catalog: CatalogNode[]): string[] {
  if (catalog.find((row) => row.name === name)?.kind !== "supernode") return [];
  const route = lockedRoute(copy, name, catalog);
  const next = (at: string) => route.edges.filter((edge) => edge.from === at).map((edge) => edge.to);
  const stepsToStop = (from: string) => {
    let layer = [from];
    let steps = 0;
    for (; !layer.includes(STOP); steps += 1) layer = [...new Set(layer.flatMap(next))];
    return steps;
  };
  const answers: string[] = [];
  const seen = new Set<string>();
  for (let at = route.start; at !== STOP; ) {
    seen.add(at);
    answers.push(...forkAnswers(copy, at, catalog));
    const options = next(at);
    at = options.find((option) => option !== STOP && !seen.has(option)) ?? options.sort((a, b) => stepsToStop(a) - stepsToStop(b))[0];
    if (options.length > 1) answers.push(at);
  }
  return answers;
}

/** A genagent takes the input of the first opening part that no other opening part fits. With no such part the engine must refuse. */
function planFor(copy: string, record: CatalogNode, catalog: CatalogNode[]): Plan {
  if (record.kind !== "agent") return { input: inputOf(copy, record), choose: forkAnswers(copy, record.name, catalog) };
  const parts = readGenagentFile(copy, record.name).firstParts.flatMap((name) => catalog.filter((row) => row.name === name));
  for (const part of parts) {
    const input = inputOf(copy, part);
    const fits = parts.filter((other) => requiredKeys(other.input).every((key) => key in Object(input)));
    if (fits.length === 1 && fits[0] === part) return { input, choose: forkAnswers(copy, part.name, catalog) };
  }
  return { input: {}, choose: [], refused: true };
}

/** The copy sits under node_modules: packages resolve from there, git ignores it, and `bun test` does not look into it. */
function copyProject(): string {
  const cache = join(root, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  const copy = mkdtempSync(join(cache, "ops-example-runs-"));
  for (const path of ["package.json", "tsconfig.json", "domain-catalog.yaml", "domain-catalog.lock", "src", ...Object.values(KIND_FOLDER)]) {
    if (existsSync(join(root, path))) cpSync(join(root, path), join(copy, path), { recursive: true });
  }
  const catalogPath = join(copy, "domain-catalog.yaml");
  const doc = parse(readFileSync(catalogPath, "utf8")) as Record<string, { actions?: string[]; mode?: string }[] | null>;
  for (const row of [...(doc.nodes ?? []), ...(doc.supernodes ?? [])]) {
    const readsOnly = row.actions !== undefined && row.actions.length > 0 && row.actions.every((action) => action === "read");
    if (!readsOnly) row.mode = "dryrun";
  }
  writeFileSync(catalogPath, stringify(doc));
  return copy;
}

if (records.length > 0) {
  describe("catalog runs", () => {
    let copy = "";
    let catalog: CatalogNode[] = [];
    let client: Client | undefined;
    const plans = new Map<string, Plan>();

    const planOf = (record: CatalogNode): Plan => {
      const plan = plans.get(record.name) ?? planFor(copy, record, catalog);
      plans.set(record.name, plan);
      return plan;
    };

    /** Either the contract output came back, or the would-have lines say what was held. */
    const check = (record: CatalogNode, text: string) => {
      const result = JSON.parse(text) as Result;
      if (result.output === null) expect(result.chat.length).toBeGreaterThan(0);
      else expect(result.calls.length).toBeGreaterThan(0);
      if (record.kind === "node") {
        expect(result.output === null).toBe(isDryrun(dryrunStoreFrom(catalog, catalogArtifactNames(copy)), record.name));
      }
    };

    beforeAll(() => {
      copy = copyProject();
      catalog = listProjectCatalog(copy);
    }, START_LIMIT_MS);

    afterAll(async () => {
      await client?.close();
      if (copy.length > 0) rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }, START_LIMIT_MS);

    for (const record of records) {
      const ready = locked.has(record.name);
      const title = ready ? record.path : `${record.path} is not in domain-catalog.lock`;

      test.skipIf(!ready)(`${title}: the engine runs it`, async () => {
        const { input, choose, refused } = planOf(record);
        const run = execute(copy, record.name, input, { choose: choose.length > 0 ? choose : undefined });
        if (refused) await expect(run).rejects.toThrow(`opening part of ${record.name}`);
        else check(record, await run);
      }, RUN_LIMIT_MS);

      test.skipIf(!ready)(`${title}: ops_execute runs it`, () => {
        const { input, choose, refused } = planOf(record);
        const args = [join(copy, "src", "cli.ts"), "ops_execute", record.name, JSON.stringify(input), ...(choose.length > 0 ? ["--choose", choose.join(",")] : [])];
        const ran = spawnSync(process.execPath, args, { cwd: copy, encoding: "utf8", timeout: RUN_LIMIT_MS });
        if (refused) {
          expect(ran.stderr).toContain(`opening part of ${record.name}`);
          return;
        }
        expect({ status: ran.status, stderr: ran.stderr }).toEqual({ status: 0, stderr: "" });
        check(record, ran.stdout);
      }, RUN_LIMIT_MS);

      test.skipIf(!ready)(`${title}: the catalog server gives its dryrun`, async () => {
        if (client === undefined) {
          const started = new Client({ name: "ops-example-runs", version: "0.0.0" });
          await started.connect(new StdioClientTransport({ command: process.execPath, args: [join(copy, "src", "mcp-catalog.ts")], cwd: copy }));
          client = started;
        }
        const { input, choose } = planOf(record);
        const answer = await client.callTool({ name: "ops_dryrun", arguments: { name: record.name, input: Object(input), ...(choose.length > 0 ? { choose } : {}) } });
        const text = (answer.content ?? []).flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
        expect({ text, isError: answer.isError ?? false }).toEqual({ text: expect.stringContaining(record.name), isError: false });
        expect(JSON.parse(text)).toMatchObject({ output: null, calls: [] });
      }, RUN_LIMIT_MS);
    }
  });
}

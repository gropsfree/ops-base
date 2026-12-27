/** Load a node folder from the path recorded in domain-catalog.lock. A catalog artifact must still match the lock hash. */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { artifactFolder, kindOfFolder, readLocalFolder } from "./catalog-folder.ts";
import {
  runGenagentAction as runDryrunAction,
  type GenagentAction,
  type GenagentActionResult,
  type DryrunChat,
  type DryrunStore,
} from "./genagent-mode.ts";
import { parseCatalog, stripLocalProvenance, type CatalogNode } from "./nodes-list.ts";

export type LoadedNode = {
  path: string;
  body: string;
};

function lockRows(root: string): Record<string, unknown>[] {
  stripLocalProvenance(root);
  const text = readFileSync(join(root, "domain-catalog.lock"), "utf8");
  const parsed: unknown = parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("domain-catalog.lock must be a document");
  }
  const doc = parsed as Record<string, unknown>;
  const rows: Record<string, unknown>[] = [];
  for (const key of ["nodes", "supernodes", "genagents"]) {
    const list = doc[key];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) throw new Error(`domain-catalog.lock ${key} must be a list`);
    for (const entry of list) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
      rows.push(entry as Record<string, unknown>);
    }
  }
  if (rows.length === 0 && !Array.isArray(doc.nodes)) throw new Error("domain-catalog.lock nodes must be a list");
  return rows;
}

/** Every name pinned in domain-catalog.lock. */
export function lockedNames(root: string): Set<string> {
  return new Set(lockRows(root).flatMap((row) => (typeof row.name === "string" && row.name.length > 0 ? [row.name] : [])));
}

export function lockEntry(root: string, name: string): { path: string; content_hash?: string; kind: "node" | "supernode" | "agent" } {
  const rows = lockRows(root);
  const seen = new Set<string>();
  for (const row of rows) {
    if (typeof row.name !== "string" || row.name.length === 0) continue;
    if (seen.has(row.name)) throw new Error(`domain-catalog.lock lists ${row.name} more than once`);
    seen.add(row.name);
  }
  for (const row of rows) {
    if (row.name !== name) continue;
    if (typeof row.path !== "string" || row.path.length === 0) {
      throw new Error(`domain-catalog.lock path is missing for ${name}`);
    }
    const kind = kindOfFolder(row.path);
    const parts = row.path.split("/");
    if (!kind || parts.length !== 2 || parts.some((part) => part.length === 0 || part === "." || part === "..") || row.path !== artifactFolder(kind, name)) {
      throw new Error(`domain-catalog.lock path is outside the artifact folder for ${name}`);
    }
    if (row.content_hash !== undefined && (typeof row.content_hash !== "string" || !/^sha256:[0-9a-f]{64}$/.test(row.content_hash))) {
      throw new Error(`domain-catalog.lock hash is invalid for ${name}`);
    }
    return typeof row.content_hash === "string" ? { path: row.path, content_hash: row.content_hash, kind } : { path: row.path, kind };
  }
  throw new Error(`node is not in domain-catalog.lock: ${name}`);
}

/** Names whose lock row carries the catalog hash. Those artifacts came from ops-catalog. */
export function catalogArtifactNames(root: string): Set<string> {
  try {
    return new Set(lockRows(root).flatMap((row) => (typeof row.name === "string" && typeof row.content_hash === "string" ? [row.name] : [])));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return new Set();
    throw error;
  }
}

/** A catalog artifact runs only while its folder still matches the hash pinned in domain-catalog.lock. */
export function assertCatalogHash(root: string, name: string): void {
  const entry = lockEntry(root, name);
  if (entry.content_hash === undefined) return;
  const hash = readLocalFolder(root, entry.path).hash;
  if (hash !== entry.content_hash) throw new Error(`catalog artifact ${name} does not match the hash in domain-catalog.lock`);
}

function textOf(files: { path: string; bytes: Buffer }[]): string {
  if (files.length === 1) return files[0].bytes.toString("utf8");
  return files.map((file) => file.path).join("\n");
}

/** Full project catalog for discovery. The lock still decides what a run may load. */
export function listProjectCatalog(root: string): CatalogNode[] {
  try {
    stripLocalProvenance(root);
    return parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

/** Check dryrun mode before a write, send, or invoke. A blocked action becomes a chat line. */
export function runGenagentAction(
  store: DryrunStore,
  chat: DryrunChat,
  id: string,
  action: GenagentAction,
  detail: string,
): GenagentActionResult {
  return runDryrunAction(store, chat, id, action, detail);
}

export const NODE_RUN_TIMEOUT_MS = 30_000;

const SCRIPT = /\.(mjs|js|ts)$/;

/** The script the contract's entry names. */
export function nodeEntryFile(record: CatalogNode | undefined, files: string[], folder: string): string {
  if (record === undefined) throw new Error(`catalog record is missing: ${folder}`);
  const { path } = record.entry;
  if (!files.includes(path)) throw new Error(`entry path is missing: ${folder}/${path}`);
  if (!SCRIPT.test(path)) throw new Error(`entry path is not a script: ${folder}/${path}`);
  return path;
}

/** Every file of an artifact folder, relative to it. */
export function folderFiles(root: string, path: string): string[] {
  try {
    return readLocalFolder(root, path).files.map((file) => file.path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new Error(`node body is missing: ${path}`);
    throw error;
  }
}

/** A value that misses a field of input.required does not start the step. */
export function checkInput(schema: Record<string, unknown> | undefined, value: unknown, name: string): void {
  const required = Array.isArray(schema?.required) ? schema.required : [];
  if (required.length === 0) return;
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`input must be an object: ${name}`);
  for (const key of required) if (typeof key === "string" && !(key in value)) throw new Error(`input misses ${key}: ${name}`);
}

function schemaProperties(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  const properties = schema?.properties;
  return properties !== null && typeof properties === "object" && !Array.isArray(properties) ? properties : {};
}

function foundType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function sampleFor(spec: unknown): unknown {
  const type = spec !== null && typeof spec === "object" && !Array.isArray(spec) ? (spec as { type?: unknown }).type : undefined;
  if (type === "number" || type === "integer") return 0;
  if (type === "boolean") return false;
  if (type === "array") return [];
  if (type === "object") return {};
  return "";
}

function typeFits(spec: unknown, value: unknown): boolean {
  const type = spec !== null && typeof spec === "object" && !Array.isArray(spec) ? (spec as { type?: unknown }).type : undefined;
  if (typeof type !== "string") return true;
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "array") return Array.isArray(value);
  if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  return foundType(value) === type;
}

/**
 * Gaps between one step input and its schema. Empty when the value satisfies the schema.
 * Each line names the step, the field, the expected type, and what was found.
 */
export function inputContractGaps(schema: Record<string, unknown> | undefined, value: unknown, step: string): string[] {
  const properties = schemaProperties(schema);
  const required = Array.isArray(schema?.required) ? schema.required.filter((key): key is string => typeof key === "string") : [];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [`step ${step} input: expected an object, found ${foundType(value)}`];
  }
  const gaps: string[] = [];
  const keys = new Set([...required, ...Object.keys(properties)]);
  for (const key of keys) {
    if (!(key in value)) {
      if (!required.includes(key)) continue;
      const expected = (properties[key] as { type?: unknown } | undefined)?.type;
      gaps.push(`step ${step} input ${key}: expected ${typeof expected === "string" ? expected : "a value"}, found nothing`);
    } else if (!typeFits(properties[key], value[key])) {
      const expected = (properties[key] as { type?: unknown }).type;
      gaps.push(`step ${step} input ${key}: expected ${String(expected)}, found ${foundType(value[key])}`);
    }
  }
  return gaps;
}

/** The output a dryrun step would pass on: one sample for every field its output schema names. */
export function schemaStandIn(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.keys(schemaProperties(schema)).map((key) => [key, sampleFor(schemaProperties(schema)[key])]));
}

export function contractOutput(schema: Record<string, unknown> | undefined, value: Record<string, unknown>, name: string): Record<string, unknown> {
  if (schema === undefined) throw new Error(`catalog record has no output schema: ${name}`);
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) if (typeof key === "string" && !(key in value)) throw new Error(`node output misses ${key}: ${name}`);
  const properties = schema.properties;
  if (properties === null || typeof properties !== "object" || Array.isArray(properties)) return {};
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(properties)) if (key in value) output[key] = value[key];
  return output;
}

/**
 * Run the body named by domain-catalog.lock in a separate process: JSON input on stdin, JSON output on stdout.
 * Only the output fields named by the catalog contract come back. The script is the one entry.path names.
 * A catalog artifact also has to match the hash in domain-catalog.lock.
 */
export function runNodeBody(root: string, name: string, input: unknown, timeoutMs = NODE_RUN_TIMEOUT_MS): Record<string, unknown> {
  const entry = lockEntry(root, name);
  if (entry.kind === "supernode") throw new Error(`a supernode runs through its route, not as one body: ${name}`);
  if (entry.kind === "agent") throw new Error(`a genagent is not run as a node body: ${name}`);
  assertCatalogHash(root, name);
  const record = listProjectCatalog(root).find((row) => row.name === name);
  const file = nodeEntryFile(record, folderFiles(root, entry.path), entry.path);
  checkInput(record?.input, input, name);
  const folder = join(root, entry.path);
  const result = spawnSync(process.execPath, [join(folder, file)], {
    cwd: folder,
    input: JSON.stringify(input ?? {}),
    encoding: "utf8",
    timeout: timeoutMs,
  });
  if (result.error) throw new Error(`node run failed: ${name}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`node run failed: ${name} exited with ${result.status}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error(`node output is not JSON: ${name}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`node output is not an object: ${name}`);
  return contractOutput(record?.output, parsed as Record<string, unknown>, name);
}

/** Read the body named by domain-catalog.lock for the author. A run uses runNodeBody. The folder is the one in this repository. */
export function loadNodeBody(root: string, name: string): LoadedNode {
  const entry = lockEntry(root, name);
  assertCatalogHash(root, name);
  try {
    const local = readLocalFolder(root, entry.path);
    return { path: local.path, body: textOf(local.files) };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(`node body is missing: ${entry.path}`);
    }
    throw error;
  }
}

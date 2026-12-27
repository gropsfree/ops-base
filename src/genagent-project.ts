/** Create a genagent in dryrun from its workflow file. A button click makes it live. */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, isSeq, parse, parseDocument, type Document } from "yaml";
import { formatBatchApproval } from "./batch-approval.ts";
import { artifactFolder, GENAGENT_FILE, readLocalFolder } from "./catalog-folder.ts";
import { activateOnButtonClick, dryrunStoreFrom } from "./genagent-mode.ts";
import { catalogArtifactNames, lockEntry } from "./node-runtime.ts";
import { parseCatalog, readOpsCatalog, stripLocalProvenance } from "./nodes-list.ts";
import { checkTaskName } from "./skeleton.ts";
import { checkSupernode } from "./supernode.ts";

export type GenagentFile = {
  id: string;
  purpose: string;
  version: string;
  behaviorVersion: string;
  whenToUse: string;
  notWhen: string;
  nodes: string[];
  /** Parts a run may open with: start, else edge sources no edge leads to, else every node. */
  firstParts: string[];
};

export type CreateResult =
  | { status: "needs_approval"; message: string; names: string[] }
  | { status: "dryrun"; id: string };

const SEMVER = /^\d+\.\d+\.\d+$/;
const ACTIONS = new Set(["read", "write", "external_send", "run"]);
/** The public card. The agent's tools, nodes, edges, start, and peers are internal and stay out of it. */
const CARD_FIELDS = ["name", "when_to_use", "not_when", "input", "output"];

function record(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${GENAGENT_FILE} ${field} must be a record`);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${GENAGENT_FILE} ${field} must be a list`);
  return value;
}

function text(row: Record<string, unknown>, field: string, label = field): string {
  const value = row[field];
  if (typeof value !== "string" || value.length === 0) throw new Error(`${GENAGENT_FILE} ${label} must be a non-empty string`);
  return value;
}

function semver(row: Record<string, unknown>, field: string): string {
  const value = text(row, field);
  if (!SEMVER.test(value)) throw new Error(`${GENAGENT_FILE} ${field} must be a semver`);
  return value;
}

function tools(value: unknown, field: string): void {
  for (const item of list(value, field)) {
    const tool = record(item, field);
    text(tool, "name", `${field} name`);
    if (typeof tool.action !== "string" || !ACTIONS.has(tool.action)) {
      throw new Error(`${GENAGENT_FILE} ${field} action must be read, write, external_send, or run`);
    }
  }
}

/** Check the required fields of the genagent workflow file. A run reads only the parts it may open with. */
export function readGenagentFile(root: string, id: string): GenagentFile {
  const path = `${artifactFolder("agent", id)}/${GENAGENT_FILE}`;
  let source: string;
  try {
    source = readFileSync(join(root, path), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new Error(`${path} is missing`);
    throw error;
  }
  const doc = record(parse(source), "document");
  if (doc.id !== id) throw new Error(`${GENAGENT_FILE} id must be ${id}`);
  const card = record(doc.card, "card");
  if (card.name !== id) throw new Error(`${GENAGENT_FILE} card name must be ${id}`);
  if (card.input === undefined || card.output === undefined) throw new Error(`${GENAGENT_FILE} card needs input and output`);
  const extra = Object.keys(card).filter((key) => !CARD_FIELDS.includes(key));
  if (extra.length > 0) {
    throw new Error(`${GENAGENT_FILE} card holds only ${CARD_FIELDS.join(", ")}; remove: ${extra.join(", ")}`);
  }
  tools(doc.tools, "tools");
  if (list(doc.peers, "peers").some((peer) => typeof peer !== "string" || peer.length === 0)) {
    throw new Error(`${GENAGENT_FILE} peers must be genagent names`);
  }
  const nodes = doc.nodes === undefined ? [] : list(doc.nodes, "nodes").map((item) => {
    const node = record(item, "nodes");
    if (node.kind !== "node" && node.kind !== "supernode") throw new Error(`${GENAGENT_FILE} nodes kind must be node or supernode`);
    semver(node, "version");
    return text(node, "name", "nodes name");
  });
  if (doc.start !== undefined && !nodes.includes(text(doc, "start"))) throw new Error(`${GENAGENT_FILE} start must name an item in nodes`);
  const edges = doc.edges === undefined ? [] : list(doc.edges, "edges").map((item) => record(item, "edges"));
  const targets = new Set(edges.map((edge) => edge.to));
  const sources = nodes.filter((name) => edges.some((edge) => edge.from === name) && !targets.has(name));
  const firstParts = doc.start !== undefined ? [doc.start as string] : sources.length > 0 ? sources : nodes;
  return {
    id,
    purpose: text(doc, "purpose"),
    version: semver(doc, "version"),
    behaviorVersion: semver(doc, "behavior_version"),
    whenToUse: text(card, "when_to_use", "card when_to_use"),
    notWhen: text(card, "not_when", "card not_when"),
    nodes,
    firstParts,
  };
}

function lockNames(lock: Document): Set<string> {
  const names = new Set<string>();
  for (const key of ["nodes", "supernodes", "genagents"]) {
    const items = lock.get(key);
    if (!isSeq(items)) continue;
    for (const item of items.items) if (isMap(item) && typeof item.get("name") === "string") names.add(item.get("name") as string);
  }
  return names;
}

function append(doc: Document, key: string, value: Record<string, unknown>): void {
  const items = doc.get(key, true);
  if (isSeq(items)) {
    items.add(doc.createNode(value));
    items.flow = false;
  } else {
    doc.set(key, doc.createNode([value]));
  }
}

const LOCK_SECTION = { node: "nodes", supernode: "supernodes", agent: "genagents" } as const;

/**
 * Add the genagent to domain-catalog.yaml in dryrun and to domain-catalog.lock.
 * Nodes it names that are in the catalog but not in the lock need one batch approval first.
 * A part that is not yet locked, or is locked without a catalog hash, is checked against ops-catalog.
 * If that catalog cannot be read, create refuses rather than lock a catalog copy without a hash.
 */
export async function createGenagent(
  root: string,
  id: string,
  approved: boolean,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<CreateResult> {
  checkTaskName(id);
  stripLocalProvenance(root);
  const file = readGenagentFile(root, id);
  const folder = readLocalFolder(root, artifactFolder("agent", id));
  const catalogPath = join(root, "domain-catalog.yaml");
  const lockPath = join(root, "domain-catalog.lock");
  const catalogText = readFileSync(catalogPath, "utf8");
  const catalog = parseCatalog(catalogText);
  if (catalog.some((row) => row.name === id)) throw new Error(`catalog already lists ${id}`);
  const lock = parseDocument(existsSync(lockPath) ? readFileSync(lockPath, "utf8") : "nodes: []\nsupernodes: []\ngenagents: []\n");
  const locked = lockNames(lock);
  const missing = file.nodes.filter((name) => !locked.has(name));
  const lockedAfter = new Set([...locked, ...missing]);
  for (const name of missing) {
    const row = catalog.find((item) => item.name === name);
    if (row === undefined) throw new Error(`add the catalog record for ${name} first`);
    if (row.kind === "supernode") checkSupernode(root, name, { catalog, locked: lockedAfter });
  }
  const unverified = file.nodes.filter((name) => {
    if (!locked.has(name)) return true;
    return lockEntry(root, name).content_hash === undefined;
  });
  if (unverified.length > 0) {
    const remote = await readOpsCatalog(env, fetchImpl);
    if ("error" in remote) throw new Error(`cannot verify catalog parts: ${remote.error}`);
    const catalogNames = new Set(remote.nodes.map((node) => node.name));
    for (const name of unverified) {
      if (!catalogNames.has(name)) continue;
      if (!locked.has(name)) throw new Error(`assemble catalog part ${name} first`);
      throw new Error(`catalog part ${name} is locked without a catalog hash`);
    }
  }
  if (missing.length > 0 && !approved) {
    return { status: "needs_approval", message: formatBatchApproval(missing), names: missing };
  }
  for (const name of missing) {
    const row = catalog.find((item) => item.name === name)!;
    const pinned = readLocalFolder(root, row.path);
    if (pinned.hash !== row.content_hash) throw new Error(`content hash of ${name} does not match the body`);
    append(lock, LOCK_SECTION[row.kind], {
      kind: row.kind,
      name,
      version: row.version,
      behavior_version: row.behavior_version,
      path: row.path,
    });
  }
  const catalogDoc = parseDocument(catalogText);
  append(catalogDoc, "genagents", {
    kind: "agent",
    name: id,
    version: file.version,
    use_when: file.whenToUse,
    not_when: file.notWhen,
    description: file.purpose,
    behavior_version: file.behaviorVersion,
    path: folder.path,
    content_hash: folder.hash,
    min_core_version: "0.1.0",
    price: { amount: 0, currency: "USD", tier: "free" },
    mode: "dryrun",
    entry: { input: "json", path: GENAGENT_FILE },
  });
  append(lock, "genagents", {
    kind: "agent",
    name: id,
    version: file.version,
    behavior_version: file.behaviorVersion,
    path: folder.path,
  });
  writeFileSync(catalogPath, catalogDoc.toString());
  writeFileSync(lockPath, lock.toString());
  return { status: "dryrun", id };
}

/** Leave dryrun. click is the answer of the Activate button, not a boolean flag. */
export function activateGenagent(root: string, id: string, click: string): void {
  const catalogPath = join(root, "domain-catalog.yaml");
  const catalogText = readFileSync(catalogPath, "utf8");
  activateOnButtonClick(dryrunStoreFrom(parseCatalog(catalogText), catalogArtifactNames(root)), id, click);
  const doc = parseDocument(catalogText);
  for (const key of ["nodes", "supernodes", "genagents"]) {
    const items = doc.get(key);
    if (!isSeq(items)) continue;
    const row = items.items.find((item) => isMap(item) && item.get("name") === id);
    if (!isMap(row)) continue;
    row.set("mode", "live");
    writeFileSync(catalogPath, doc.toString());
    return;
  }
  throw new Error(`not in the project catalog: ${id}`);
}

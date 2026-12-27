/** Copy a granted package into this project and merge its catalog record and lock row. */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import { readLocalFolder } from "./catalog-folder.ts";
import { lockEntry } from "./node-runtime.ts";
import { parseCatalog, stripLocalProvenance } from "./nodes-list.ts";

const LOCK_SECTION = { node: "nodes", supernode: "supernodes", agent: "genagents" } as const;

function append(doc: ReturnType<typeof parseDocument>, key: string, value: Record<string, unknown>): void {
  const items = doc.get(key, true);
  if (isSeq(items)) {
    items.add(doc.createNode(value));
    items.flow = false;
  } else {
    doc.set(key, doc.createNode([value]));
  }
}

function readDoc(path: string, fallback: string): ReturnType<typeof parseDocument> {
  try {
    return parseDocument(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return parseDocument(fallback);
    throw error;
  }
}

/** Apply a cloned grant directory: folders, catalog records in dryrun, and lock rows with the catalog hash. */
export function applyGrant(root: string, grantDir: string): { names: string[] } {
  stripLocalProvenance(root);
  const granted = parseCatalog(readFileSync(join(grantDir, "domain-catalog.yaml"), "utf8"));
  const lock = parseCatalogLock(grantDir);
  const catalogPath = join(root, "domain-catalog.yaml");
  const lockPath = join(root, "domain-catalog.lock");
  const catalogDoc = readDoc(catalogPath, "nodes: []\nsupernodes: []\ngenagents: []\n");
  const lockDoc = readDoc(lockPath, "nodes: []\nsupernodes: []\ngenagents: []\n");
  const local = existsSync(catalogPath) ? parseCatalog(readFileSync(catalogPath, "utf8")) : [];
  const checked: { record: (typeof granted)[number]; hash: string; listed: boolean; locked: boolean }[] = [];
  for (const record of granted) {
    const row = lock.find((item) => item.name === record.name);
    if (row === undefined || row.content_hash === undefined) {
      throw new Error(`grant lock is missing the catalog hash for ${record.name}`);
    }
    if (row.content_hash !== record.content_hash) {
      throw new Error(`grant lock hash of ${record.name} does not match the catalog record`);
    }
    const sourceHash = readLocalFolder(grantDir, record.path).hash;
    if (sourceHash !== row.content_hash) {
      throw new Error(`catalog artifact ${record.name} does not match the hash in domain-catalog.lock`);
    }
    const existing = local.find((item) => item.name === record.name);
    if (existing !== undefined && existing.content_hash !== record.content_hash) {
      throw new Error(`catalog already lists ${record.name} with a different hash`);
    }
    let locked = false;
    if (existsSync(lockPath)) {
      try {
        const pinned = lockEntry(root, record.name);
        locked = true;
        if (pinned.content_hash !== row.content_hash) {
          throw new Error(`domain-catalog.lock already pins ${record.name} with a different hash`);
        }
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith("node is not in domain-catalog.lock:")) throw error;
      }
    }
    checked.push({ record, hash: row.content_hash, listed: existing !== undefined, locked });
  }
  const names: string[] = [];
  for (const { record, hash: expected, listed, locked } of checked) {
    const target = join(root, record.path);
    if (!existsSync(target) || readLocalFolder(root, record.path).hash !== expected) {
      mkdirSync(join(root, record.path, ".."), { recursive: true });
      if (existsSync(target)) rmSync(target, { recursive: true, force: true });
      cpSync(join(grantDir, record.path), target, { recursive: true });
      const hash = readLocalFolder(root, record.path).hash;
      if (hash !== expected) throw new Error(`catalog artifact ${record.name} does not match the hash in domain-catalog.lock`);
    }
    if (!listed) {
      append(catalogDoc, LOCK_SECTION[record.kind], {
        kind: record.kind,
        name: record.name,
        version: record.version,
        use_when: record.use_when,
        not_when: record.not_when,
        description: record.description,
        behavior_version: record.behavior_version,
        path: record.path,
        content_hash: record.content_hash,
        min_core_version: record.min_core_version,
        price: record.price,
        ...(record.actions === undefined ? {} : { actions: record.actions }),
        ...(record.input === undefined ? {} : { input: record.input }),
        ...(record.output === undefined ? {} : { output: record.output }),
        mode: "dryrun",
        entry: record.entry,
      });
    }
    if (!locked) {
      append(lockDoc, LOCK_SECTION[record.kind], {
        kind: record.kind,
        name: record.name,
        version: record.version,
        behavior_version: record.behavior_version,
        path: record.path,
        content_hash: expected,
      });
    }
    names.push(record.name);
  }
  writeFileSync(catalogPath, catalogDoc.toString());
  writeFileSync(lockPath, lockDoc.toString());
  return { names };
}

function parseCatalogLock(grantDir: string): { name: string; content_hash?: string }[] {
  const doc = parseDocument(readFileSync(join(grantDir, "domain-catalog.lock"), "utf8"));
  const rows: { name: string; content_hash?: string }[] = [];
  for (const key of ["nodes", "supernodes", "genagents"]) {
    const items = doc.get(key);
    if (!isSeq(items)) continue;
    for (const item of items.items) {
      if (!isMap(item) || typeof item.get("name") !== "string") continue;
      const hash = item.get("content_hash");
      rows.push({
        name: item.get("name") as string,
        ...(typeof hash === "string" ? { content_hash: hash } : {}),
      });
    }
  }
  return rows;
}

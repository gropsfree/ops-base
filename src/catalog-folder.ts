/** Folder hash for one catalog artifact. The file list is not stored in domain-catalog.yaml. */

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";

export type ArtifactKind = "node" | "supernode" | "agent";

export const KIND_FOLDER: Record<ArtifactKind, string> = {
  node: "nodes",
  supernode: "supernodes",
  agent: "genagents",
};

export function artifactFolder(kind: ArtifactKind, name: string): string {
  return `${KIND_FOLDER[kind]}/${name}`;
}

/** Reputation events inside an artifact folder. They belong to one ops project: not hashed, not loaded, not delivered. */
export const REPUTATION_DIR = "meta/reputation";

export function isReputationPath(rel: string): boolean {
  const path = rel.replaceAll("\\", "/");
  return path === REPUTATION_DIR || path.startsWith(`${REPUTATION_DIR}/`);
}

/** The workflow file of a genagent. Version 1 has this one name. */
export const GENAGENT_FILE = "genagent.yaml";

export function kindOfFolder(path: string): ArtifactKind | undefined {
  if (path === "nodes" || path.startsWith("nodes/")) return "node";
  if (path === "supernodes" || path.startsWith("supernodes/")) return "supernode";
  if (path === "genagents" || path.startsWith("genagents/")) return "agent";
  return undefined;
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A text file hashes with CRLF read as LF, so a checkout with either line ending gives one hash. A file with a NUL byte is binary and hashes as is. */
export function hashBytes(bytes: Buffer): Buffer {
  if (bytes.includes(0)) return bytes;
  return Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
}

/** Stable folder hash: sorted relative paths, each file's line-normalized bytes, then one digest. */
export function hashFiles(files: { path: string; bytes: Buffer }[]): string {
  const lines = files
    .map((file) => `${file.path.replaceAll("\\", "/")}\0${sha256(hashBytes(file.bytes))}`)
    .sort()
    .join("\n");
  return `sha256:${sha256(`${lines}\n`)}`;
}

function walk(root: string, folder: string, prefix: string, into: { path: string; bytes: Buffer }[]) {
  for (const name of readdirSync(join(root, folder, prefix))) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (isReputationPath(rel)) continue;
    const full = join(root, folder, rel);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`catalog ${folder} contains a symlink`);
    if (stat.isDirectory()) walk(root, folder, rel, into);
    else into.push({ path: rel.replaceAll("\\", "/"), bytes: readFileSync(full) });
  }
}

export function readLocalFolder(root: string, folder: string): { path: string; files: { path: string; bytes: Buffer }[]; hash: string } {
  const files: { path: string; bytes: Buffer }[] = [];
  walk(root, folder, "", files);
  if (files.length === 0) throw new Error(`catalog ${folder} is empty`);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { path: folder, files, hash: hashFiles(files) };
}

/** Set content_hash on one record of domain-catalog.yaml. A missing record throws before anything is written. */
export function writeCatalogHash(root: string, section: "nodes" | "supernodes", name: string, hash: string): void {
  const catalogPath = join(root, "domain-catalog.yaml");
  const doc = parseDocument(readFileSync(catalogPath, "utf8"));
  const items = doc.get(section);
  const row = isSeq(items) ? items.items.find((item) => isMap(item) && item.get("name") === name) : undefined;
  if (!isMap(row)) throw new Error(`domain-catalog.yaml ${section} does not list ${name}`);
  row.set("content_hash", hash);
  writeFileSync(catalogPath, doc.toString());
}

/**
 * Set content_hash of a node record from its folder. The same last step as a supernode build.
 * A missing record or folder writes nothing, so the stale hash keeps the node out of domain-catalog.lock.
 */
export function buildNode(root: string, name: string): { name: string; content_hash: string } {
  const hash = readLocalFolder(root, artifactFolder("node", name)).hash;
  writeCatalogHash(root, "nodes", name, hash);
  return { name, content_hash: hash };
}

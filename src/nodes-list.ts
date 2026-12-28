/** ops_nodes_list — local domain-catalog.yaml plus every node in the Origin repo ops-catalog. */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, isSeq, parse, parseDocument } from "yaml";
import { artifactFolder, GENAGENT_FILE, hashFiles, isReputationPath, type ArtifactKind } from "./catalog-folder.ts";

export type CatalogPrice = {
  amount: number;
  currency: string;
  tier: string;
};

export type CatalogNode = {
  kind: ArtifactKind;
  name: string;
  version: string;
  use_when: string;
  not_when: string;
  description: string;
  behavior_version: string;
  path: string;
  content_hash: string;
  min_core_version: string;
  price: CatalogPrice;
  actions?: string[];
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  mode?: "dryrun" | "live";
  entry: CatalogEntry;
};

/** One public entry: JSON input and a path inside the artifact folder. It does not say what runs inside. */
export type CatalogEntry = {
  input: "json";
  path: string;
};

export type CatalogLoad = {
  nodes: CatalogNode[];
  catalogHashes: ReadonlyMap<string, string>;
  listError?: string;
};

const ORIGIN = "https://api.cursor.com/v1/origin";
const CATALOG_REPO = "ops-catalog";
const ARTIFACT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTENT_HASH = /^sha256:[0-9a-f]{64}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const ACTIONS = new Set(["read", "write", "external_send"]);

function asText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`catalog field ${field} must be a non-empty string`);
  }
  return value;
}

function asSemver(value: unknown, field: string): string {
  const text = asText(value, field);
  if (!SEMVER.test(text)) throw new Error(`catalog field ${field} must be a semver`);
  return text;
}

function asHash(value: unknown): string {
  const text = asText(value, "content_hash").toLowerCase();
  if (!CONTENT_HASH.test(text)) throw new Error("catalog field content_hash must be sha256 and 64 hex digits");
  return text;
}

function asPrice(value: unknown): CatalogPrice {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("catalog field price must be an object");
  }
  const row = value as Record<string, unknown>;
  if (typeof row.amount !== "number" || !Number.isFinite(row.amount) || row.amount < 0) {
    throw new Error("catalog field price.amount must be a non-negative number");
  }
  return {
    amount: row.amount,
    currency: asText(row.currency, "price.currency"),
    tier: asText(row.tier, "price.tier"),
  };
}

function asEntry(value: unknown): CatalogEntry {
  if (value === undefined) throw new Error("catalog field entry is required");
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("catalog field entry must be an object");
  }
  const row = value as Record<string, unknown>;
  const extra = Object.keys(row).filter((key) => key !== "input" && key !== "path");
  if (extra.length > 0) throw new Error(`catalog field entry holds only input and path; remove: ${extra.join(", ")}`);
  if (row.input !== "json") throw new Error("catalog field entry.input must be json");
  const path = asText(row.path, "entry.path");
  if (path.includes("\\") || path.startsWith("/") || path.split("/").some((part) => part.length === 0 || part === "." || part === "..")) {
    throw new Error("catalog field entry.path must stay inside the artifact folder");
  }
  return { input: "json", path };
}

const SCHEMA_KEYS = new Set(["type", "required", "properties", "items", "enum"]);

/** A contract schema is what the model receives as structured output: only type, required, properties, items, and enum. */
function asSchema(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`catalog field ${field} must be an object`);
  }
  const row = value as Record<string, unknown>;
  const extra = Object.keys(row).filter((key) => !SCHEMA_KEYS.has(key));
  if (extra.length > 0) {
    throw new Error(`catalog field ${field} holds only ${[...SCHEMA_KEYS].join(", ")}; remove: ${extra.join(", ")}`);
  }
  if (row.properties !== undefined) {
    if (row.properties === null || typeof row.properties !== "object" || Array.isArray(row.properties)) {
      throw new Error(`catalog field ${field}.properties must be an object`);
    }
    for (const [key, item] of Object.entries(row.properties)) asSchema(item, `${field}.properties.${key}`);
  }
  if (row.items !== undefined) asSchema(row.items, `${field}.items`);
  return row;
}

function asKind(value: unknown, fallback: ArtifactKind): ArtifactKind {
  if (value === undefined) return fallback;
  if (value !== "node" && value !== "supernode" && value !== "agent") {
    throw new Error("catalog field kind must be node, supernode, or agent");
  }
  return value;
}

function recordFrom(value: unknown, fallback: ArtifactKind): CatalogNode {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("catalog node must be a record");
  }
  const row = value as Record<string, unknown>;
  const kind = asKind(row.kind, fallback);
  if (kind !== fallback) throw new Error(`catalog kind must be ${fallback}`);
  const name = asText(row.name, "name");
  if (!ARTIFACT_NAME.test(name)) throw new Error("catalog name is invalid");
  const node: CatalogNode = {
    kind,
    name,
    version: asSemver(row.version, "version"),
    use_when: asText(row.use_when, "use_when"),
    not_when: asText(row.not_when, "not_when"),
    description: asText(row.description, "description"),
    behavior_version: asSemver(row.behavior_version, "behavior_version"),
    path: row.path === undefined ? artifactFolder(kind, name) : asText(row.path, "path"),
    content_hash: asHash(row.content_hash),
    min_core_version: asSemver(row.min_core_version, "min_core_version"),
    price: asPrice(row.price),
    entry: asEntry(row.entry),
  };
  if (node.path !== artifactFolder(kind, name)) {
    throw new Error(`catalog path must be ${artifactFolder(kind, name)}`);
  }
  if (kind === "agent" && node.entry.path !== GENAGENT_FILE) {
    throw new Error(`catalog field entry.path of a genagent must be ${GENAGENT_FILE}`);
  }
  if (row.actions !== undefined) {
    if (!Array.isArray(row.actions) || row.actions.some((item) => typeof item !== "string" || !ACTIONS.has(item))) {
      throw new Error("catalog field actions must be a list of read, write, or external_send");
    }
    node.actions = row.actions;
  }
  if (row.input !== undefined) node.input = asSchema(row.input, "input");
  if (row.output !== undefined) node.output = asSchema(row.output, "output");
  if (row.mode !== undefined) {
    if (row.mode !== "dryrun" && row.mode !== "live") {
      throw new Error("catalog field mode must be dryrun or live");
    }
    node.mode = row.mode;
  }
  return node;
}

function section(doc: Record<string, unknown>, key: string, kind: ArtifactKind): CatalogNode[] {
  const value = doc[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`catalog ${key} must be a list`);
  return value.map((item) => recordFrom(item, kind));
}

/** Parse a catalog document. Missing sections, or empty lists, return []. */
export function parseCatalog(text: string): CatalogNode[] {
  const parsed: unknown = parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("domain-catalog.yaml must be a document");
  }
  const doc = parsed as Record<string, unknown>;
  const nodes = [...section(doc, "nodes", "node"), ...section(doc, "supernodes", "supernode"), ...section(doc, "genagents", "agent")];
  const seen = new Set<string>();
  for (const node of nodes) {
    if (seen.has(node.name)) throw new Error(`catalog name ${node.name} is listed more than once`);
    seen.add(node.name);
  }
  return nodes;
}

function statusError(status: number, token?: string): string {
  if (token && (status === 401 || status === 403)) return "catalog read token is invalid";
  return "catalog repository is unavailable";
}

function readToken(env: NodeJS.ProcessEnv): string | undefined {
  const token = env.OPS_CATALOG_READ_TOKEN?.trim();
  return token || undefined;
}

async function originJson(token: string | undefined, path: string, fetchImpl: typeof fetch): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const response = await fetchImpl(`${ORIGIN}${path}`, {
      headers,
    });
    if (!response.ok) return { status: response.status, body: null };
    try {
      return { status: response.status, body: await response.json() };
    } catch {
      return { status: response.status, body: null };
    }
  } catch {
    return { status: 0, body: null };
  }
}

async function pages(
  token: string | undefined,
  path: string,
  field: string,
  fetchImpl: typeof fetch,
): Promise<{ items: unknown[] } | { error: string }> {
  const items: unknown[] = [];
  let pageToken = "";
  for (let i = 0; i < 10; i += 1) {
    const suffix = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
    const got = await originJson(token, `${path}${suffix}`, fetchImpl);
    if (got.status !== 200 || got.body === null || typeof got.body !== "object") return { error: statusError(got.status, token) };
    const body = got.body as Record<string, unknown>;
    if (Array.isArray(body[field])) items.push(...body[field]);
    pageToken = typeof body.nextPageToken === "string" ? body.nextPageToken : "";
    if (!pageToken) return { items };
  }
  return { error: "catalog listing is truncated" };
}

export async function locateOpsCatalog(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ owner: string; repo: string } | { error: string }> {
  return locate(CATALOG_REPO, readToken(env), fetchImpl);
}

async function locate(
  repo: string,
  token: string | undefined,
  fetchImpl: typeof fetch,
): Promise<{ owner: string; repo: string } | { error: string }> {
  const namespaces = await pages(token, "/namespaces?pageSize=100", "namespaces", fetchImpl);
  if ("error" in namespaces) return namespaces;
  const matches: { owner: string; repo: string }[] = [];
  for (const item of namespaces.items) {
    if (item === null || typeof item !== "object") continue;
    const slug = (item as { namespace?: { slug?: string } }).namespace?.slug;
    if (!slug) continue;
    const repos = await pages(
      token,
      `/repos/${encodeURIComponent(slug)}?filter=${encodeURIComponent(repo)}&pageSize=100`,
      "repositories",
      fetchImpl,
    );
    if ("error" in repos) return repos;
    for (const entry of repos.items) {
      if (entry === null || typeof entry !== "object") continue;
      const row = entry as { name?: string; owner?: { slug?: string } };
      if (row.name !== repo) continue;
      matches.push({ owner: row.owner?.slug || slug, repo });
    }
  }
  if (matches.length === 0) return { error: "catalog repository is unavailable" };
  if (matches.length > 1) return { error: "catalog repository is ambiguous" };
  return matches[0];
}

export function insideFolder(folder: string, path: string): boolean {
  if (!path.startsWith(`${folder}/`)) return false;
  return path
    .slice(folder.length + 1)
    .split("/")
    .every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

export function decodeFile(body: unknown): Buffer | undefined {
  if (body === null || typeof body !== "object") return undefined;
  const row = body as { type?: string; encoding?: string; content?: string };
  if (row.type === "dir" || typeof row.content !== "string") return undefined;
  return Buffer.from(row.content.replaceAll("\n", ""), row.encoding === "base64" || row.encoding === undefined ? "base64" : "utf8");
}

async function catalogFile(
  token: string | undefined,
  owner: string,
  repo: string,
  path: string,
  fetchImpl: typeof fetch,
): Promise<{ bytes: Buffer } | { error: string }> {
  const got = await originJson(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents?path=${encodeURIComponent(path)}`,
    fetchImpl,
  );
  if (got.status !== 200) return { error: statusError(got.status, token) };
  const bytes = decodeFile(got.body);
  if (!bytes) return { error: "catalog repository is unavailable" };
  return { bytes };
}

export type FolderFile = { path: string; bytes: Buffer };

export type RemoteEntry = { name: string; path: string; type: string };

export type RemoteContents =
  | { kind: "dir"; entries: RemoteEntry[] }
  | { kind: "file"; bytes: Buffer }
  | { error: string };

/** Walk one artifact folder through a contents reader. GitHub folder reads use this walk. */
export async function listRemoteFolder(
  folder: string,
  readPath: (path: string) => Promise<RemoteContents>,
  prefix = "",
): Promise<FolderFile[] | { error: string }> {
  const listed = await readPath(prefix ? `${folder}/${prefix}` : folder);
  if ("error" in listed) return listed;
  if (listed.kind !== "dir") return { error: "catalog repository is unavailable" };
  const files: FolderFile[] = [];
  for (const entry of listed.entries) {
    if (entry.name.length === 0 || entry.name === "." || entry.name === "..") continue;
    if (entry.name.includes("/") || entry.name.includes("\\")) {
      return { error: `catalog path is outside ${folder}/` };
    }
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (isReputationPath(rel)) continue;
    const path = entry.path || `${folder}/${rel}`;
    if (!insideFolder(folder, path)) {
      return { error: `catalog path is outside ${folder}/` };
    }
    if (entry.type === "dir") {
      const nested = await listRemoteFolder(folder, readPath, rel);
      if ("error" in nested) return nested;
      files.push(...nested);
      continue;
    }
    if (entry.type === "symlink") return { error: `catalog ${folder} contains a symlink` };
    const file = await readPath(path);
    if ("error" in file) return file;
    if (file.kind !== "file") return { error: "catalog repository is unavailable" };
    files.push({ path: rel, bytes: file.bytes });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

async function listOriginFolder(
  token: string | undefined,
  owner: string,
  repo: string,
  folder: string,
  fetchImpl: typeof fetch,
  prefix = "",
): Promise<FolderFile[] | { error: string }> {
  const listed = await originJson(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents?path=${encodeURIComponent(prefix ? `${folder}/${prefix}` : folder)}`,
    fetchImpl,
  );
  if (listed.status !== 200 || listed.body === null || typeof listed.body !== "object") {
    return { error: statusError(listed.status, token) };
  }
  const entries = (listed.body as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return { error: "catalog repository is unavailable" };
  const files: FolderFile[] = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object") continue;
    const row = entry as { name?: string; path?: string; type?: string };
    if (typeof row.name !== "string" || row.name.length === 0 || row.name === "." || row.name === "..") continue;
    if (row.name.includes("/") || row.name.includes("\\")) {
      return { error: `catalog path is outside ${folder}/` };
    }
    const rel = prefix ? `${prefix}/${row.name}` : row.name;
    if (isReputationPath(rel)) continue;
    const path = row.path || `${folder}/${rel}`;
    if (!insideFolder(folder, path)) {
      return { error: `catalog path is outside ${folder}/` };
    }
    if (row.type === "dir") {
      const nested = await listOriginFolder(token, owner, repo, folder, fetchImpl, rel);
      if ("error" in nested) return nested;
      files.push(...nested);
      continue;
    }
    if (row.type === "symlink") return { error: `catalog ${folder} contains a symlink` };
    const file = await catalogFile(token, owner, repo, path, fetchImpl);
    if ("error" in file) return file;
    files.push({ path: rel, bytes: file.bytes });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

async function locateArtifact(
  token: string | undefined,
  fetchImpl: typeof fetch,
  name: string,
  kind?: ArtifactKind,
): Promise<{ owner: string; repo: string; folder: string } | { error: string }> {
  const located = await locate(CATALOG_REPO, token, fetchImpl);
  if ("error" in located) return located;
  const kinds: ArtifactKind[] = kind ? [kind] : ["node", "supernode", "agent"];
  for (const item of kinds) {
    const folder = artifactFolder(item, name);
    const listed = await originJson(
      token,
      `/repos/${encodeURIComponent(located.owner)}/${encodeURIComponent(located.repo)}/contents?path=${encodeURIComponent(folder)}`,
      fetchImpl,
    );
    if (listed.status === 200) return { owner: located.owner, repo: located.repo, folder };
  }
  return { error: `catalog folder for ${name} is unavailable` };
}

/** Read every file of one artifact folder from ops-catalog. */
export async function readCatalogFolder(
  env: NodeJS.ProcessEnv,
  name: string,
  fetchImpl: typeof fetch = fetch,
  kind?: ArtifactKind,
): Promise<{ path: string; files: FolderFile[]; hash: string } | { error: string }> {
  const token = readToken(env);
  const located = await locateArtifact(token, fetchImpl, name, kind);
  if ("error" in located) return located;
  const files = await listOriginFolder(token, located.owner, located.repo, located.folder, fetchImpl);
  if ("error" in files) return files;
  if (files.length === 0) return { error: `catalog ${located.folder} is empty` };
  return { path: located.folder, files, hash: hashFiles(files) };
}

/** Records published in ops-catalog. A client grant copies these folders. */
export async function readOpsCatalog(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ nodes: CatalogNode[] } | { error: string }> {
  const token = readToken(env);
  const located = await locate(CATALOG_REPO, token, fetchImpl);
  if ("error" in located) return located;
  const file = await catalogFile(token, located.owner, located.repo, "domain-catalog.yaml", fetchImpl);
  if ("error" in file) return file;
  try {
    return { nodes: parseCatalog(file.bytes.toString("utf8")) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: `${CATALOG_REPO} domain-catalog.yaml is invalid: ${message}` };
  }
}

function stripProvenanceDoc(text: string): { text: string; changed: boolean } {
  const doc = parseDocument(text);
  let changed = false;
  for (const key of ["nodes", "supernodes", "genagents"]) {
    const items = doc.get(key);
    if (!isSeq(items)) continue;
    for (const item of items.items) {
      if (!isMap(item) || !item.has("provenance")) continue;
      item.delete("provenance");
      changed = true;
    }
  }
  return changed ? { text: doc.toString(), changed } : { text, changed };
}

/** Drop leftover provenance keys from the project's domain-catalog.yaml and domain-catalog.lock. */
export function stripLocalProvenance(root: string): void {
  for (const name of ["domain-catalog.yaml", "domain-catalog.lock"]) {
    const path = join(root, name);
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
    const stripped = stripProvenanceDoc(text);
    if (stripped.changed) writeFileSync(path, stripped.text);
  }
}

function localCatalog(root: string): CatalogNode[] | { error: string } {
  try {
    stripLocalProvenance(root);
    return parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    const message = error instanceof Error ? error.message : String(error);
    return { error: `domain-catalog.yaml is invalid: ${message}` };
  }
}

/**
 * Local nodes, plus every node in ops-catalog.
 * A missing domain-catalog.yaml is an empty local list. tier is stored and not applied.
 */
export async function opsNodesList(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<CatalogLoad> {
  const errors: string[] = [];
  const nodes: CatalogNode[] = [];
  const catalogHashes = new Map<string, string>();
  const local = localCatalog(root);
  if ("error" in local) errors.push(local.error);
  else nodes.push(...local);
  const remote = await readOpsCatalog(env, fetchImpl);
  if ("error" in remote) errors.push(remote.error);
  else {
    for (const node of remote.nodes) catalogHashes.set(node.name, node.content_hash);
    const owned = new Set(nodes.map((node) => node.name));
    for (const node of remote.nodes) if (!owned.has(node.name)) nodes.push(node);
  }
  return errors.length === 0 ? { nodes, catalogHashes } : { nodes, catalogHashes, listError: errors.join("; ") };
}

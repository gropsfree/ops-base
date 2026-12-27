/** Assembly writes domain-catalog.lock. The model only chooses names. */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { readLocalFolder } from "./catalog-folder.ts";
import { opsNodesList, readCatalogFolder, stripLocalProvenance, type CatalogNode } from "./nodes-list.ts";
import { artifactSpecProblems, projectSpecNames } from "./skeleton.ts";
import { checkSupernode } from "./supernode.ts";

type LockEntry = {
  kind: CatalogNode["kind"];
  name: string;
  version: string;
  behavior_version: string;
  path: string;
  content_hash?: string;
};

function semver(value: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value);
  if (!match) throw new Error(`assembly stopped: ${value} is not a semver`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** True when the client's core is older than the node's minimum. */
export function coreIsOlder(coreVersion: string, minCoreVersion: string): boolean {
  const core = semver(coreVersion);
  const min = semver(minCoreVersion);
  for (let i = 0; i < 3; i += 1) {
    if (core[i] !== min[i]) return core[i] < min[i];
  }
  return false;
}

async function entryFor(
  root: string,
  node: CatalogNode,
  catalogHash: string | undefined,
  coreVersion: string,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
  locked: ReadonlySet<string>,
): Promise<LockEntry> {
  if (coreIsOlder(coreVersion, node.min_core_version)) {
    throw new Error(
      `assembly stopped: core ${coreVersion} is older than min_core_version ${node.min_core_version} required by ${node.name}`,
    );
  }
  const catalogArtifact = catalogHash !== undefined;
  const pinned = await bodyOf(root, node, catalogArtifact, env, fetchImpl);
  const expected = catalogHash ?? node.content_hash;
  if (pinned.hash !== expected) {
    throw new Error(`assembly stopped: content hash of ${node.name} does not match the body`);
  }
  if (node.kind === "supernode") {
    let local = true;
    try {
      readLocalFolder(root, node.path);
    } catch {
      local = false;
    }
    if (local) {
      try {
        checkSupernode(root, node.name, { locked, folder: pinned.path });
      } catch (error) {
        throw new Error(`assembly stopped: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (!catalogArtifact) {
      throw new Error(`assembly stopped: node body is missing: ${node.path}`);
    }
  }
  return {
    kind: node.kind,
    name: node.name,
    version: node.version,
    behavior_version: node.behavior_version,
    path: pinned.path,
    ...(catalogHash === undefined ? {} : { content_hash: catalogHash }),
  };
}

async function bodyOf(
  root: string,
  node: CatalogNode,
  catalogArtifact: boolean,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
): Promise<{ path: string; hash: string }> {
  let folder: { path: string; hash: string; files: { path: string; bytes: Buffer }[] };
  try {
    folder = readLocalFolder(root, node.path);
  } catch (error) {
    if (!catalogArtifact) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`assembly stopped: ${message}`);
    }
    const remote = await readCatalogFolder(env, node.name, fetchImpl, node.kind);
    if ("error" in remote) throw new Error(`assembly stopped: ${remote.error}`);
    folder = remote;
  }
  const problems = artifactSpecProblems(folder.files, projectSpecNames(root));
  if (problems.length > 0) throw new Error(`assembly stopped: ${folder.path}: ${problems.join("; ")}`);
  return { path: folder.path, hash: folder.hash };
}

/** Check each chosen node, then write domain-catalog.lock. A mismatch throws and does not write the lock. */
export async function assembleCatalog(
  root: string,
  names: string[],
  coreVersion: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  stripLocalProvenance(root);
  const loaded = await opsNodesList(root, env, fetchImpl);
  if (loaded.listError) throw new Error(`assembly stopped: ${loaded.listError}`);
  const entries: LockEntry[] = [];
  const chosen = new Set<string>();
  for (const name of names) {
    if (chosen.has(name)) throw new Error(`assembly stopped: ${name} is listed more than once`);
    chosen.add(name);
    const match = loaded.nodes.find((node) => node.name === name);
    if (match === undefined) throw new Error(`assembly stopped: ${name} is not in the catalog`);
    entries.push(await entryFor(root, match, loaded.catalogHashes.get(name), coreVersion, env, fetchImpl, new Set(names)));
  }
  writeFileSync(
    join(root, "domain-catalog.lock"),
    stringify({
      nodes: entries.filter((entry) => entry.kind === "node"),
      supernodes: entries.filter((entry) => entry.kind === "supernode"),
      "genagents": entries.filter((entry) => entry.kind === "agent"),
    }),
  );
}

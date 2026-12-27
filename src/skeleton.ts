/** Version 1 artifact folders. Reserved directories stay empty until a later version reads them. */

import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { artifactFolder, GENAGENT_FILE, type ArtifactKind } from "./catalog-folder.ts";

export const RESERVED_DIRS = ["scripts", "config", "meta"] as const;
export const ROUTE_FILES = ["route.ts", "route.js", "route.mjs"] as const;

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KINDS = new Set(["node", "supernode", "genagent"]);
const VAGUE_WORDS = new Set([
  "agent", "base", "common", "core", "default", "demo", "example", "generic", "genagent", "helper", "main", "manager",
  "misc", "node", "sample", "service", "stuff", "supernode", "temp", "test", "thing", "tmp", "tool", "tools", "util", "utils",
]);

/** A model may pick an artifact by its name alone, so a new name says the task: two or more words, none of them vague. */
export function checkTaskName(name: string): void {
  if (!NAME.test(name)) throw new Error("catalog name is invalid");
  const words = name.split("-");
  if (words.length < 2) throw new Error(`name must say the task in two or more words, like card-check: ${name}`);
  const vague = words.filter((word) => VAGUE_WORDS.has(word));
  if (vague.length > 0) throw new Error(`name must say the task; drop ${vague.join(", ")}: ${name}`);
}

function kindOf(kind: string): ArtifactKind {
  if (kind === "genagent") return "agent";
  if (kind === "node" || kind === "supernode") return kind;
  throw new Error("ops_skeleton kind must be node, supernode, or genagent");
}

/** Copy skeletons/<kind>/ into the artifact folder. Does not write domain-catalog.yaml. */
export function writeSkeleton(root: string, kind: string, name: string): { path: string } {
  if (!KINDS.has(kind)) throw new Error("ops_skeleton kind must be node, supernode, or genagent");
  checkTaskName(name);
  const folder = artifactFolder(kindOf(kind), name);
  const dest = join(root, folder);
  if (existsSync(dest)) throw new Error(`artifact folder already exists: ${folder}`);
  const source = join(root, "skeletons", kind);
  if (!existsSync(source)) throw new Error(`skeleton is missing: skeletons/${kind}`);
  cpSync(source, dest, { recursive: true });
  if (kind === "genagent") {
    const yamlPath = join(dest, GENAGENT_FILE);
    writeFileSync(yamlPath, readFileSync(yamlPath, "utf8").replaceAll("ARTIFACT_ID", name));
  }
  return { path: folder };
}

/** The supernode route body at the folder root. */
export function findRouteFile(files: string[], folder: string): string {
  const found = ROUTE_FILES.filter((path) => files.includes(path));
  if (found.length !== 1) {
    throw new Error(`supernode must hold one route file route.ts, route.js, or route.mjs: ${folder}`);
  }
  return found[0];
}

export function reservedPath(path: string): boolean {
  return RESERVED_DIRS.some((dir) => path === dir || path.startsWith(`${dir}/`));
}

/** Specs of areas inside one artifact. They are part of its folder and ship with it; project specs stay in the root specs/. */
export const SPECS_DIR = "specs";

export function specPath(path: string): boolean {
  return path === SPECS_DIR || path.startsWith(`${SPECS_DIR}/`);
}

export const SPECS_INDEX = "INDEX.md";
export const SPECS_INDEX_HEADER = ["Spec", "Covers", "Code", "Project specs"];
const SPEC_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

/** A name that starts with this stays in ops-dev and never ships to the client. */
export const INTERNAL_PREFIX = "_";

/**
 * Lowercased names of the project specs in the root specs/, as an artifact index names them; they never go inside an artifact.
 * Null where the root has no specs/: there a reference to a project spec cannot be checked.
 */
export function projectSpecNames(root: string): Set<string> | null {
  const dir = join(root, SPECS_DIR);
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir)
    .filter((name) => name.endsWith(".md") && !name.startsWith(INTERNAL_PREFIX))
    .map((name) => name.toLowerCase());
  return names.length === 0 ? null : new Set(names);
}

type IndexRow = { spec: string; covers: string; code: string[]; project: string[] };

function ticked(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1].trim());
}

function parseSpecIndex(text: string): IndexRow[] | string {
  const table = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith("|"));
  const cells = (line: string) => line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
  if (table.length < 2 || cells(table[0]).join("|") !== SPECS_INDEX_HEADER.join("|") || !/^\|[\s|:-]+\|$/.test(table[1])) {
    return `its table must start with the header | ${SPECS_INDEX_HEADER.join(" | ")} |`;
  }
  const rows: IndexRow[] = [];
  for (const line of table.slice(2)) {
    const row = cells(line);
    if (row.length !== SPECS_INDEX_HEADER.length) return `row ${line} must have ${SPECS_INDEX_HEADER.length} cells`;
    const spec = ticked(row[0]);
    if (spec.length !== 1) return `row ${line} must name one spec in backticks`;
    rows.push({ spec: spec[0], covers: row[1], code: ticked(row[2]), project: ticked(row[3]) });
  }
  return rows;
}

/**
 * An artifact's specs/ is optional. When present it holds INDEX.md and at least one spec, each a kebab-case Markdown file
 * directly in specs/ that does not take a project spec's name. INDEX.md lists every spec once, with what it covers,
 * the files of this folder it covers, and the project specs that hold the shared rule.
 */
export function artifactSpecProblems(files: { path: string; bytes: Buffer }[], projectSpecs: ReadonlySet<string> | null): string[] {
  const inSpecs = files.filter((file) => specPath(file.path));
  if (inSpecs.length === 0) return [];
  const problems: string[] = [];
  const specs = new Set<string>();
  let index: Buffer | undefined;
  for (const file of inSpecs) {
    const name = file.path.slice(SPECS_DIR.length + 1);
    if (name === SPECS_INDEX) index = file.bytes;
    else if (!SPEC_NAME.test(name)) problems.push(`${file.path} is not a kebab-case Markdown file directly in ${SPECS_DIR}/`);
    else if (projectSpecs?.has(name)) problems.push(`${file.path} has the name of a project spec`);
    else specs.add(name);
  }
  if (index === undefined) return [...problems, `${SPECS_DIR}/ has no ${SPECS_INDEX}`];
  const rows = parseSpecIndex(index.toString("utf8"));
  if (typeof rows === "string") return [...problems, `${SPECS_DIR}/${SPECS_INDEX}: ${rows}`];
  if (rows.length === 0) problems.push(`${SPECS_DIR}/${SPECS_INDEX} lists no spec; remove ${SPECS_DIR}/ until the first spec`);
  const paths = files.map((file) => file.path);
  const listed = new Set<string>();
  for (const row of rows) {
    const where = `${SPECS_DIR}/${SPECS_INDEX} row ${row.spec}`;
    if (listed.has(row.spec)) problems.push(`${where} is listed twice`);
    listed.add(row.spec);
    if (!specs.has(row.spec)) problems.push(`${where} names no spec file in ${SPECS_DIR}/`);
    if (row.covers.length === 0) problems.push(`${where} does not say what it covers`);
    if (row.code.length === 0) problems.push(`${where} names no file of this folder it covers`);
    for (const code of row.code) {
      const target = code.replace(/\/$/, "");
      const inside = paths.some((path) => path === target || path.startsWith(`${target}/`));
      if (!inside || specPath(target) || target.startsWith("meta/")) problems.push(`${where} covers ${code}, which is not code of this folder`);
    }
    for (const name of row.project) {
      if (!SPEC_NAME.test(name)) problems.push(`${where} names project spec ${name}, which is not a spec name`);
      else if (projectSpecs && !projectSpecs.has(name)) problems.push(`${where} names project spec ${name}, which does not exist`);
    }
  }
  for (const name of specs) if (!listed.has(name)) problems.push(`${SPECS_DIR}/${name} is not listed in ${SPECS_DIR}/${SPECS_INDEX}`);
  return problems;
}

/** Supernode files outside the route body, route.mmd, the reserved directories, and its own specs. */
export function supernodeExtraFiles(files: string[], routeFile: string, mermaid: string): string[] {
  return files.filter((path) => path !== routeFile && path !== mermaid && !reservedPath(path) && !specPath(path));
}
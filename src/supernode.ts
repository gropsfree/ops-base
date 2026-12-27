/** Supernode route. The body file exports the route as data; route.mmd is generated from it and never written by hand. */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifactFolder, buildNode, readLocalFolder, writeCatalogHash } from "./catalog-folder.ts";
import { assertCatalogHash, folderFiles, listProjectCatalog, lockedNames, lockEntry, NODE_RUN_TIMEOUT_MS } from "./node-runtime.ts";
import { findRouteFile, SPECS_DIR, supernodeExtraFiles } from "./skeleton.ts";
import { parseCatalog, type CatalogNode } from "./nodes-list.ts";

export type RouteEdge = { from: string; to: string };

export type SupernodeRoute = {
  start: string;
  nodes: string[];
  edges: RouteEdge[];
  required: string[];
};

export type RouteChoice = { supernode: string; from: string; options: string[]; output: Record<string, unknown> };
export type Router = (choice: RouteChoice) => string | Promise<string>;
export type RouteStep = (node: string, input: unknown) => Promise<Record<string, unknown> | null>;

export const STOP = "stop";
export const MERMAID_FILE = "route.mmd";
export const MAX_ROUTE_STEPS = 32;
const ROUTE_FIELDS = new Set(["start", "nodes", "edges", "required"]);
const PRINTER = fileURLToPath(new URL("./route-print.ts", import.meta.url));

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function routeShape(value: unknown, name: string): SupernodeRoute {
  const fail = (what: string) => new Error(`supernode route ${name}: ${what}`);
  const names = (list: unknown, field: string): string[] => {
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string" || item.length === 0)) throw fail(`${field} must be a list of names`);
    return list;
  };
  if (!isRecord(value)) throw fail("route must be an object");
  for (const key of Object.keys(value)) if (!ROUTE_FIELDS.has(key)) throw fail(`unknown field ${key}`);
  if (typeof value.start !== "string" || value.start.length === 0) throw fail("start must be a node name");
  const nodes = names(value.nodes, "nodes");
  if (nodes.length === 0) throw fail("nodes must not be empty");
  if (!Array.isArray(value.edges)) throw fail("edges must be a list");
  const edges = value.edges.map((edge) => {
    if (!isRecord(edge) || typeof edge.from !== "string" || typeof edge.to !== "string" || Object.keys(edge).length !== 2) {
      throw fail("each edge holds only from and to");
    }
    return { from: edge.from, to: edge.to };
  });
  return { start: value.start, nodes, edges, required: value.required === undefined ? [] : names(value.required, "required") };
}

/** Load the route from the body in a separate process. Reserved directories and specs/ may sit beside the body and route.mmd. */
function readRoute(root: string, folder: string, name: string): SupernodeRoute {
  const files = folderFiles(root, folder);
  const file = findRouteFile(files, folder);
  const extra = supernodeExtraFiles(files, file, MERMAID_FILE);
  if (extra.length > 0) {
    throw new Error(`supernode folder ${folder} holds only its body, ${MERMAID_FILE}, the reserved directories, and ${SPECS_DIR}/; remove ${extra.join(", ")}`);
  }
  const result = spawnSync(process.execPath, [PRINTER, join(root, folder, file)], {
    cwd: join(root, folder),
    encoding: "utf8",
    timeout: NODE_RUN_TIMEOUT_MS,
  });
  if (result.error) throw new Error(`supernode route did not load: ${name}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`supernode route did not load: ${name}: ${result.stderr.trim() || `exit ${result.status}`}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error(`supernode route is not JSON data: ${name}`);
  }
  return routeShape(parsed, name);
}

function reach(next: Map<string, string[]>, from: string, blocked?: string): Set<string> {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length > 0) {
    for (const to of next.get(queue.shift()!) ?? []) {
      if (to === blocked || seen.has(to)) continue;
      seen.add(to);
      queue.push(to);
    }
  }
  return seen;
}

function joinGaps(from: Record<string, unknown> | undefined, to: Record<string, unknown> | undefined): string[] {
  const required = Array.isArray(to?.required) ? to.required.filter((key): key is string => typeof key === "string") : [];
  const properties = isRecord(from?.properties) ? from.properties : {};
  return required.filter((key) => !(key in properties));
}

/**
 * What a route is checked against beyond the catalog. routeOf reads another supernode's route, for the cycle check.
 * locked is the set of names domain-catalog.lock holds, or will hold once this lock write lands; build passes none.
 */
export type RouteScope = {
  routeOf?: (supernode: CatalogNode) => SupernodeRoute;
  locked?: ReadonlySet<string>;
};

function cycleProblems(name: string, route: SupernodeRoute, catalog: CatalogNode[], routeOf: NonNullable<RouteScope["routeOf"]>): string[] {
  const problems: string[] = [];
  const visited = new Set<string>();
  const visit = (nodes: string[], path: string[]) => {
    for (const node of nodes) {
      const row = catalog.find((item) => item.name === node && item.kind === "supernode");
      if (row === undefined) continue;
      const at = path.indexOf(node);
      if (at !== -1) {
        if (path.length > 1) problems.push(`supernode cycle: ${[...path.slice(at), node].join(" -> ")}`);
        continue;
      }
      if (visited.has(node)) continue;
      visited.add(node);
      let inner: SupernodeRoute;
      try {
        inner = routeOf(row);
      } catch (error) {
        problems.push(`inner supernode ${node}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      visit(inner.nodes, [...path, node]);
    }
  };
  visit(route.nodes, [name]);
  return problems;
}

/** Every static rule of a route. All problems are reported together; any problem rejects the route. */
export function validateRoute(name: string, route: SupernodeRoute, catalog: CatalogNode[], scope: RouteScope = {}): void {
  const problems: string[] = [];
  const self = catalog.find((row) => row.name === name && row.kind === "supernode");
  if (self === undefined) problems.push(`${name} is not a supernode in the project catalog`);
  else if (self.output === undefined) problems.push(`${name} has no output schema`);
  const names = new Set(route.nodes);
  if (names.size !== route.nodes.length) problems.push("nodes repeat a name");
  const records = new Map<string, CatalogNode>();
  for (const node of route.nodes) {
    const row = catalog.find((item) => item.name === node);
    if (node === STOP) problems.push(`${STOP} is reserved and is not a node name`);
    else if (node === name) problems.push(`${name} lists itself`);
    else if (row === undefined || row.kind === "agent") problems.push(`${node} is not a node or supernode in the project catalog`);
    else if (row.output === undefined) problems.push(`${node} has no output schema`);
    else records.set(node, row);
    if (row !== undefined && row.kind !== "agent") {
      if (scope.locked !== undefined && !scope.locked.has(node)) problems.push(`${node} is not in domain-catalog.lock; lock it together with ${name}`);
    }
  }
  if (scope.routeOf !== undefined) problems.push(...cycleProblems(name, route, catalog, scope.routeOf));
  if (!names.has(route.start)) problems.push(`start ${route.start} is not in nodes`);
  const next = new Map<string, string[]>(route.nodes.map((node) => [node, []]));
  const edgeKeys = new Set<string>();
  for (const edge of route.edges) {
    const key = `${edge.from} -> ${edge.to}`;
    if (edgeKeys.has(key)) problems.push(`edge ${key} repeats`);
    edgeKeys.add(key);
    if (!names.has(edge.from)) problems.push(`edge ${key} starts outside nodes`);
    else if (edge.to !== STOP && !names.has(edge.to)) problems.push(`edge ${key} ends outside nodes`);
    else next.get(edge.from)!.push(edge.to);
  }
  for (const node of route.required) if (!names.has(node)) problems.push(`required ${node} is not in nodes`);
  if (names.has(route.start)) {
    const reached = reach(next, route.start);
    for (const node of route.nodes) {
      if (!reached.has(node)) problems.push(`${node} is unreachable from start`);
      else if (!reach(next, node).has(STOP)) problems.push(`${node} never reaches stop`);
    }
    for (const node of route.required) {
      if (names.has(node) && node !== route.start && reach(next, route.start, node).has(STOP)) {
        problems.push(`required ${node} can be skipped on the way to stop`);
      }
    }
  }
  if (self !== undefined && records.has(route.start)) {
    for (const key of joinGaps(self.input, records.get(route.start)!.input)) problems.push(`start ${route.start} needs input ${key}, which ${name} input does not name`);
  }
  for (const edge of route.edges) {
    const from = records.get(edge.from);
    if (from === undefined) continue;
    const to = edge.to === STOP ? self : records.get(edge.to);
    if (to === undefined) continue;
    const target = edge.to === STOP ? `${name} output` : `${edge.to} input`;
    for (const key of joinGaps(from.output, edge.to === STOP ? to.output : to.input)) {
      problems.push(`edge ${edge.from} -> ${edge.to}: ${target} needs ${key}, which ${edge.from} output does not name`);
    }
  }
  if (problems.length > 0) throw new Error(`supernode route ${name} is invalid:\n- ${problems.join("\n- ")}`);
}

/** Deterministic Mermaid view of a route. Node ids are positions, so names never clash with Mermaid syntax. */
export function routeMermaid(route: SupernodeRoute): string {
  const id = new Map(route.nodes.map((node, index) => [node, `n${index + 1}`]));
  const required = new Set(route.required);
  const lines = ["%% Generated from the supernode body by ops_build. Do not edit.", "flowchart TD", "  start((start))"];
  for (const node of route.nodes) lines.push(`  ${id.get(node)}["${node}"]${required.has(node) ? ":::required" : ""}`);
  lines.push("  stop((stop))", `  start --> ${id.get(route.start)}`);
  for (const edge of route.edges) lines.push(`  ${id.get(edge.from)} --> ${edge.to === STOP ? "stop" : id.get(edge.to)}`);
  if (required.size > 0) lines.push("  classDef required stroke-width:3px");
  return `${lines.join("\n")}\n`;
}

function localScope(root: string, locked?: ReadonlySet<string>): RouteScope {
  return { locked, routeOf: (supernode) => readRoute(root, supernode.path, supernode.name) };
}

/**
 * The one route check: before a lock row, before a run, and in CI. route.mmd must equal the generated view.
 * Pass locked when the check guards a lock row or a run.
 */
export function checkSupernode(
  root: string,
  name: string,
  options: { catalog?: CatalogNode[]; folder?: string; locked?: ReadonlySet<string> } = {},
): SupernodeRoute {
  const folder = options.folder ?? artifactFolder("supernode", name);
  const catalog = options.catalog ?? listProjectCatalog(root);
  const declared = catalog.find((row) => row.name === name)?.entry;
  if (declared !== undefined && declared.path !== findRouteFile(folderFiles(root, folder), folder)) {
    throw new Error(`entry.path must name the route file: ${name}`);
  }
  const route = readRoute(root, folder, name);
  validateRoute(name, route, catalog, localScope(root, options.locked));
  let written: string;
  try {
    written = readFileSync(join(root, folder, MERMAID_FILE), "utf8");
  } catch {
    throw new Error(`${folder}/${MERMAID_FILE} is missing; run ops_build ${name}`);
  }
  if (written.replaceAll("\r\n", "\n") !== routeMermaid(route)) {
    throw new Error(`${folder}/${MERMAID_FILE} does not match the body; run ops_build ${name} and do not edit it by hand`);
  }
  return route;
}

/** The route pinned by domain-catalog.lock, checked before the run. A catalog supernode must still match its lock hash. */
export function lockedRoute(root: string, name: string, catalog: CatalogNode[]): SupernodeRoute {
  const entry = lockEntry(root, name);
  if (entry.kind !== "supernode") throw new Error(`not a supernode in domain-catalog.lock: ${name}`);
  assertCatalogHash(root, name);
  return checkSupernode(root, name, { catalog, folder: entry.path, locked: lockedNames(root) });
}

/**
 * Validate the route, write route.mmd, and set content_hash on the catalog record.
 * An invalid route writes nothing, so the stale hash keeps the supernode out of domain-catalog.lock.
 */
export function buildSupernode(root: string, name: string): { name: string; content_hash: string } {
  const folder = artifactFolder("supernode", name);
  const route = readRoute(root, folder, name);
  validateRoute(name, route, parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8")), localScope(root));
  writeFileSync(join(root, folder, MERMAID_FILE), routeMermaid(route));
  const hash = readLocalFolder(root, folder).hash;
  writeCatalogHash(root, "supernodes", name, hash);
  return { name, content_hash: hash };
}

/**
 * One build for a node or a supernode: ops_build <name>. The kind comes from the catalog record.
 * A supernode first checks its route and writes route.mmd; then both set content_hash from the folder.
 */
export function buildArtifact(root: string, name: string): { name: string; content_hash: string } {
  const record = parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).find((row) => row.name === name);
  if (record === undefined) throw new Error(`domain-catalog.yaml does not list ${name}`);
  if (record.kind === "agent") throw new Error(`ops_build takes a node or a supernode; ops_genagent_create writes the hash of ${name}`);
  return record.kind === "supernode" ? buildSupernode(root, name) : buildNode(root, name);
}

/**
 * Walk a checked route. One outgoing edge is followed; a branch asks the router, which is the model.
 * The output of a step is the input of the next. Required steps need no run-time check: validateRoute proved stop is unreachable without them.
 */
export async function walkRoute(
  name: string,
  route: SupernodeRoute,
  input: unknown,
  step: RouteStep,
  router?: Router,
): Promise<{ output: Record<string, unknown>; path: string[] }> {
  const path: string[] = [];
  let at = route.start;
  let value = input;
  for (;;) {
    if (path.length === MAX_ROUTE_STEPS) throw new Error(`supernode ${name} took ${MAX_ROUTE_STEPS} steps without reaching stop`);
    path.push(at);
    const output = await step(at, value);
    if (output === null) throw new Error(`supernode ${name}: step ${at} returned no output`);
    const options = route.edges.filter((edge) => edge.from === at).map((edge) => edge.to);
    let choice = options[0];
    if (options.length > 1) {
      if (router === undefined) throw new Error(`supernode ${name} branches after ${at}; the run needs a router; options: ${options.join(", ")}`);
      choice = await router({ supernode: name, from: at, options, output });
      if (!options.includes(choice)) throw new Error(`supernode ${name}: router chose ${choice} after ${at}; allowed: ${options.join(", ")}`);
    }
    if (choice === STOP) return { output, path };
    at = choice;
    value = output;
  }
}

/**
 * Answers branch choices from a list, in order, and records each question.
 * Tests use it as the fake model; execute uses it for the choices the chat agent made before the run.
 */
export function scriptedRouter(script: string[]): Router & { asked: RouteChoice[] } {
  const asked: RouteChoice[] = [];
  const router = (choice: RouteChoice) => {
    asked.push(choice);
    const answer = script[asked.length - 1];
    if (answer === undefined) {
      throw new Error(`supernode ${choice.supernode} needs choice ${asked.length} after ${choice.from}; options: ${choice.options.join(", ")}`);
    }
    return answer;
  };
  return Object.assign(router, { asked });
}

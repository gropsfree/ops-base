import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { assembleCatalog } from "./assemble.ts";
import { readLocalFolder } from "./catalog-folder.ts";
import { execute } from "./execute.ts";
import { createRunShared, dryrunItem, invokeFromChat, invokeNode, openGenagentRun } from "./genagent-run.ts";
import { assertInvariants } from "./invariant-helpers.ts";
import { listProjectCatalog, runNodeBody } from "./node-runtime.ts";
import { parseCatalog, type CatalogNode } from "./nodes-list.ts";
import { buildArtifact, buildSupernode, checkSupernode, MAX_ROUTE_STEPS, routeMermaid, scriptedRouter, validateRoute, walkRoute, type SupernodeRoute } from "./supernode.ts";

function put(root: string, path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

const body = (extra: Record<string, unknown>) => `let text = "";
process.stdin.on("data", (chunk) => (text += chunk));
process.stdin.on("end", () => process.stdout.write(JSON.stringify({ ...JSON.parse(text || "{}"), ...${JSON.stringify(extra)} })));
`;

const schema = (required: string[], properties: string[]) =>
  `      type: object\n      required: [${required.join(", ")}]\n      properties:${properties.length === 0 ? " {}" : ""}\n${properties.map((key) => `        ${key}: {}\n`).join("")}`;

function record(root: string, kind: string, name: string, input: string, output: string, hash?: string, extra = ""): string {
  const path = `${kind === "node" ? "nodes" : kind === "supernode" ? "supernodes" : "genagents"}/${name}`;
  return `  - kind: ${kind}\n    name: ${name}\n    version: "1.0.0"\n    use_when: Use ${name}.\n    not_when: Skip ${name}.\n    description: ${name} record.\n    behavior_version: "1.0.0"\n    path: ${path}\n    content_hash: ${hash ?? readLocalFolder(root, path).hash}\n    min_core_version: "0.1.0"\n    price: { amount: 0, currency: USD, tier: free }\n    entry: { input: json, path: ${entryPath(kind)} }\n${extra}    input:\n${input}    output:\n${output}`;
}

function entryPath(kind: string): string {
  return kind === "node" ? "scripts/run.mjs" : kind === "supernode" ? "route.ts" : "genagent.yaml";
}

function lockRow(kind: string, name: string, path: string): string {
  return `  - kind: ${kind}\n    name: ${name}\n    version: 1.0.0\n    behavior_version: 1.0.0\n    path: ${path}\n`;
}

const deskRoute: SupernodeRoute = {
  start: "intake",
  nodes: ["intake", "quote", "review"],
  edges: [
    { from: "intake", to: "quote" },
    { from: "quote", to: "review" },
    { from: "quote", to: "stop" },
    { from: "review", to: "stop" },
  ],
  required: ["quote"],
};

const routeBody = (route: unknown) => `export const route = ${JSON.stringify(route, null, 2)};\n`;

function project(route: unknown = deskRoute, agentExtra = ""): string {
  const root = mkdtempSync(join(tmpdir(), "ops-supernode-"));
  put(root, "nodes/intake/scripts/run.mjs", body({ size: "m" }));
  put(root, "nodes/quote/scripts/run.mjs", body({ price: 100 }));
  put(root, "nodes/review/scripts/run.mjs", body({ reviewed: true }));
  put(root, "supernodes/order-desk/route.ts", routeBody(route));
  put(root, "genagents/desk-lead/genagent.yaml", "id: desk-lead\n");
  put(
    root,
    "domain-catalog.yaml",
    `# project catalog\nnodes:\n${record(root, "node", "intake", schema(["order"], ["order"]), schema(["order", "size"], ["order", "size"]))}${record(root, "node", "quote", schema(["order", "size"], ["order", "size"]), schema(["price"], ["order", "price"]))}${record(root, "node", "review", schema(["price"], ["order", "price"]), schema(["reviewed"], ["order", "price", "reviewed"]))}supernodes:\n${record(root, "supernode", "order-desk", schema(["order"], ["order"]), schema(["price"], ["order", "price"]), `sha256:${"0".repeat(64)}`)}genagents:\n${record(root, "agent", "desk-lead", schema([], []), schema([], []), undefined, agentExtra)}`,
  );
  return root;
}

/** Build the supernode, then pin everything in domain-catalog.lock. */
function built(route: unknown = deskRoute, agentExtra = ""): string {
  const root = project(route, agentExtra);
  buildSupernode(root, "order-desk");
  put(
    root,
    "domain-catalog.lock",
    `nodes:\n${["intake", "quote", "review"].map((name) => lockRow("node", name, `nodes/${name}`)).join("")}supernodes:\n${lockRow("supernode", "order-desk", "supernodes/order-desk")}genagents:\n${lockRow("agent", "desk-lead", "genagents/desk-lead")}`,
  );
  return root;
}

const emptyCatalog = (async (input: string | URL | Request) => {
  const url = String(input);
  const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
  if (url.includes("/namespaces")) return json({ namespaces: [{ namespace: { slug: "acme" } }] });
  if (url.includes("path=domain-catalog.yaml")) return json({ type: "file", encoding: "base64", content: Buffer.from("nodes: []\n").toString("base64") });
  if (url.includes("/repos/")) return json({ repositories: [{ name: "ops-catalog", owner: { slug: "acme" } }] });
  return new Response("", { status: 404 });
}) as typeof fetch;

/** Add supernode outer, which calls order-desk, and point order-desk back at outer. */
function withCycle(root: string): void {
  put(root, "supernodes/outer/route.ts", routeBody({ start: "order-desk", nodes: ["order-desk"], edges: [{ from: "order-desk", to: "stop" }] }));
  put(root, "supernodes/order-desk/route.ts", routeBody({ ...deskRoute, nodes: [...deskRoute.nodes, "outer"], edges: [...deskRoute.edges, { from: "quote", to: "outer" }, { from: "outer", to: "stop" }] }));
  const outer = record(root, "supernode", "outer", schema(["order"], ["order"]), schema(["price"], ["order", "price"]), `sha256:${"0".repeat(64)}`);
  put(root, "domain-catalog.yaml", readFileSync(join(root, "domain-catalog.yaml"), "utf8").replace("genagents:\n", `${outer}genagents:\n`));
}

describe("supernode route", () => {
  test("ops_build takes a node and a supernode by name and returns the same shape for both", () => {
    const root = project();
    expect(buildArtifact(root, "intake")).toEqual({ name: "intake", content_hash: readLocalFolder(root, "nodes/intake").hash });
    expect(buildArtifact(root, "order-desk")).toEqual({ name: "order-desk", content_hash: readLocalFolder(root, "supernodes/order-desk").hash });
    const catalog = parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8"));
    expect(catalog.find((row) => row.name === "intake")?.content_hash).toBe(readLocalFolder(root, "nodes/intake").hash);
    expect(catalog.find((row) => row.name === "order-desk")?.content_hash).toBe(readLocalFolder(root, "supernodes/order-desk").hash);
    expect(() => buildArtifact(root, "desk-lead")).toThrow("ops_genagent_create writes the hash of desk-lead");
    expect(() => buildArtifact(root, "nobody")).toThrow("domain-catalog.yaml does not list nobody");
  });

  test("a node edit changes the hash, and ops_build writes the new one; a missing folder writes nothing", () => {
    const root = project();
    const first = buildArtifact(root, "intake").content_hash;
    put(root, "nodes/intake/scripts/run.mjs", body({ size: "l" }));
    const rebuilt = buildArtifact(root, "intake").content_hash;
    expect(rebuilt).not.toBe(first);
    expect(rebuilt).toBe(readLocalFolder(root, "nodes/intake").hash);
    rmSync(join(root, "nodes/review"), { recursive: true });
    const kept = readFileSync(join(root, "domain-catalog.yaml"), "utf8");
    expect(() => buildArtifact(root, "review")).toThrow();
    expect(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).toBe(kept);
  });

  test("build writes the generated Mermaid snapshot and the folder hash", () => {
    const root = project();
    const result = buildSupernode(root, "order-desk");
    expect(readFileSync(join(root, "supernodes/order-desk/route.mmd"), "utf8")).toBe(`%% Generated from the supernode body by ops_build. Do not edit.
flowchart TD
  start((start))
  n1["intake"]
  n2["quote"]:::required
  n3["review"]
  stop((stop))
  start --> n1
  n1 --> n2
  n2 --> n3
  n2 --> stop
  n3 --> stop
  classDef required stroke-width:3px
`);
    const catalogText = readFileSync(join(root, "domain-catalog.yaml"), "utf8");
    expect(catalogText.startsWith("# project catalog")).toBe(true);
    expect(result.content_hash).toBe(readLocalFolder(root, "supernodes/order-desk").hash);
    expect(parseCatalog(catalogText).find((row) => row.name === "order-desk")?.content_hash).toBe(result.content_hash);
    expect(checkSupernode(root, "order-desk")).toEqual(deskRoute);
  });

  test("a Mermaid file that drifts from the body fails the check", () => {
    const root = project();
    expect(() => checkSupernode(root, "order-desk")).toThrow("route.mmd is missing; run ops_build order-desk");
    buildSupernode(root, "order-desk");
    put(root, "supernodes/order-desk/route.mmd", routeMermaid(deskRoute).replace("n2 --> stop", "n1 --> stop"));
    expect(() => checkSupernode(root, "order-desk")).toThrow("does not match the body");
    put(root, "supernodes/order-desk/route.mmd", routeMermaid(deskRoute).replaceAll("\n", "\r\n"));
    expect(checkSupernode(root, "order-desk")).toEqual(deskRoute);
  });

  test("an invalid route reports every problem and build writes nothing", () => {
    const root = project({ ...deskRoute, required: ["review"], edges: deskRoute.edges.filter((edge) => edge.from !== "review") });
    const before = readFileSync(join(root, "domain-catalog.yaml"), "utf8");
    let message = "";
    try {
      buildSupernode(root, "order-desk");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("supernode route order-desk is invalid:\n- review never reaches stop\n- required review can be skipped on the way to stop");
    expect(existsSync(join(root, "supernodes/order-desk/route.mmd"))).toBe(false);
    expect(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).toBe(before);
  });

  test("static rules: names, edges, reachability, required steps, and schema joins", () => {
    const catalog = listProjectCatalog(project());
    const invalid = (route: Partial<SupernodeRoute>) => () => validateRoute("order-desk", { ...deskRoute, ...route }, catalog);
    expect(invalid({ nodes: ["intake", "quote", "review", "desk-lead"] })).toThrow("desk-lead is not a node or supernode in the project catalog");
    expect(invalid({ nodes: ["intake", "quote", "review", "order-desk"] })).toThrow("order-desk lists itself");
    expect(invalid({ start: "quote" })).toThrow("intake is unreachable from start");
    expect(invalid({ edges: [...deskRoute.edges, { from: "review", to: "ghost" }] })).toThrow("edge review -> ghost ends outside nodes");
    expect(invalid({ edges: [...deskRoute.edges, { from: "intake", to: "quote" }] })).toThrow("edge intake -> quote repeats");
    expect(invalid({ required: ["ghost"] })).toThrow("required ghost is not in nodes");
    expect(invalid({ edges: [{ from: "intake", to: "review" }, ...deskRoute.edges] })).toThrow(
      "edge intake -> review: review input needs price, which intake output does not name",
    );
    expect(invalid({ edges: [{ from: "intake", to: "stop" }, ...deskRoute.edges] })).toThrow(
      "edge intake -> stop: order-desk output needs price, which intake output does not name",
    );
    expect(invalid({ start: "quote", nodes: ["quote", "review"], edges: deskRoute.edges.slice(1) })).toThrow(
      "start quote needs input size, which order-desk input does not name",
    );
  });

  test("a supernode call cycle fails validation, and a back edge between nodes may stay when stop is reachable", () => {
    const catalog = listProjectCatalog(project());
    const back: SupernodeRoute = {
      start: "intake",
      nodes: ["intake", "quote"],
      edges: [
        { from: "intake", to: "quote" },
        { from: "quote", to: "intake" },
        { from: "quote", to: "stop" },
      ],
      required: ["quote"],
    };
    expect(() => validateRoute("order-desk", back, catalog)).not.toThrow();
    expect(() =>
      validateRoute("order-desk", { ...back, edges: back.edges.filter((edge) => edge.to !== "stop") }, catalog),
    ).toThrow("never reaches stop");
    const row = (name: string) => ({ kind: "supernode" as const, name, output: { type: "object", properties: {} } }) as CatalogNode;
    const nested = {
      outer: { start: "left", nodes: ["left"], edges: [{ from: "left", to: "stop" }], required: [] },
      left: { start: "right", nodes: ["right"], edges: [{ from: "right", to: "stop" }], required: [] },
      right: { start: "left", nodes: ["left"], edges: [{ from: "left", to: "stop" }], required: [] },
    };
    expect(() =>
      validateRoute("outer", nested.outer, [row("outer"), row("left"), row("right")], {
        routeOf: (item) => nested[item.name as "left" | "right"],
      }),
    ).toThrow("supernode cycle: left -> right -> left");
  });

  test("a cycle between supernodes is rejected at build and at assembly", async () => {
    const root = project();
    withCycle(root);
    expect(() => buildSupernode(root, "order-desk")).toThrow("supernode cycle: order-desk -> outer -> order-desk");
    expect(() => buildSupernode(root, "outer")).toThrow("supernode cycle: outer -> order-desk -> outer");
    expect(existsSync(join(root, "supernodes/order-desk/route.mmd"))).toBe(false);
  });

  test("an inner node outside the lock is rejected at assembly and before the first step", async () => {
    const root = project();
    buildSupernode(root, "order-desk");
    await expect(assembleCatalog(root, ["intake", "quote", "order-desk"], "0.1.0", {}, emptyCatalog)).rejects.toThrow(
      "assembly stopped: supernode route order-desk is invalid:\n- review is not in domain-catalog.lock; lock it together with order-desk",
    );
    expect(existsSync(join(root, "domain-catalog.lock"))).toBe(false);

    const locked = built();
    const lock = readFileSync(join(locked, "domain-catalog.lock"), "utf8");
    put(locked, "domain-catalog.lock", lock.replace("  - kind: node\n    name: review\n    version: 1.0.0\n    behavior_version: 1.0.0\n    path: nodes/review\n", ""));
    const run = openGenagentRun(locked, "desk-lead", createRunShared(), scriptedRouter(["review"]));
    await expect(invokeNode(run, "order-desk", { order: "o1" })).rejects.toThrow("review is not in domain-catalog.lock");
    assertInvariants(run.calls, [{ never: "intake" }]);
  });

  test("an inner catalog step is not rejected for coming from ops-catalog", () => {
    expect(() => validateRoute("order-desk", deskRoute, listProjectCatalog(project()))).not.toThrow();
  });

  test("the folder holds one body and route.mmd; the body exports data only", () => {
    const root = project();
    put(root, "supernodes/order-desk/notes.md", "hand notes\n");
    expect(() => buildSupernode(root, "order-desk")).toThrow("holds only its body, route.mmd, the reserved directories, and specs/; remove notes.md");
    const reserved = project();
    put(reserved, "supernodes/order-desk/config/.gitkeep", "");
    expect(() => buildSupernode(reserved, "order-desk")).not.toThrow();
    const other = project({ ...deskRoute, when: "always" });
    expect(() => buildSupernode(other, "order-desk")).toThrow("supernode route order-desk: unknown field when");
    const none = project();
    put(none, "supernodes/order-desk/route.ts", "export const graph = {};\n");
    expect(() => buildSupernode(none, "order-desk")).toThrow("the supernode body must export route");
  });

  test("the lock does not take a supernode whose Mermaid drifted", async () => {
    const root = project();
    buildSupernode(root, "order-desk");
    const names = ["intake", "quote", "review", "order-desk"];
    await assembleCatalog(root, names, "0.1.0", {}, emptyCatalog);
    const lock = readFileSync(join(root, "domain-catalog.lock"), "utf8");
    expect(lock).toContain("name: order-desk");

    const builtHash = parseCatalog(readFileSync(join(root, "domain-catalog.yaml"), "utf8")).find((row) => row.name === "order-desk")!.content_hash;
    put(root, "supernodes/order-desk/route.mmd", routeMermaid(deskRoute).replace("n2 --> stop", "n1 --> stop"));
    put(root, "domain-catalog.yaml", readFileSync(join(root, "domain-catalog.yaml"), "utf8").replace(builtHash, readLocalFolder(root, "supernodes/order-desk").hash));
    await expect(assembleCatalog(root, names, "0.1.0", {}, emptyCatalog)).rejects.toThrow(
      "assembly stopped: supernodes/order-desk/route.mmd does not match the body",
    );
    expect(readFileSync(join(root, "domain-catalog.lock"), "utf8")).toBe(lock);
  });
});

describe("supernode run", () => {
  test("invariants hold for every branch the scripted model can choose", async () => {
    const root = built();
    for (const choice of ["stop", "review"]) {
      const router = scriptedRouter([choice]);
      const run = openGenagentRun(root, "desk-lead", createRunShared(), router);
      const output = await invokeNode(run, "order-desk", { order: "o1" });
      expect(output).toEqual({ order: "o1", price: 100 });
      expect(router.asked.map((asked) => [asked.from, asked.options])).toEqual([["quote", ["review", "stop"]]]);
      assertInvariants(run.calls, [
        { always: "quote" },
        { before: "intake", then: "quote" },
        { before: "quote", then: "review" },
        ...(choice === "stop" ? [{ never: "review" }] : [{ always: "review" }]),
      ]);
      expect(run.used.map((item) => item.name).sort()).toEqual([...new Set(run.calls)].sort());
    }
  });

  test("a branch without a router, or a choice outside the edges, stops the run", async () => {
    const root = built();
    await expect(invokeNode(openGenagentRun(root, "desk-lead", createRunShared()), "order-desk", { order: "o1" })).rejects.toThrow(
      "supernode order-desk branches after quote; the run needs a router",
    );
    await expect(
      invokeNode(openGenagentRun(root, "desk-lead", createRunShared(), scriptedRouter(["intake"])), "order-desk", { order: "o1" }),
    ).rejects.toThrow("router chose intake after quote; allowed: review, stop");
    await expect(invokeNode(openGenagentRun(root, "desk-lead", createRunShared(), scriptedRouter([])), "order-desk", { order: "o1" })).rejects.toThrow(
      "supernode order-desk needs choice 1 after quote; options: review, stop",
    );
  });

  test("input contract, dryrun, hand edits, and the direct body runner", async () => {
    const root = built();
    const run = openGenagentRun(root, "desk-lead", createRunShared(), scriptedRouter(["stop"]));
    await expect(invokeNode(run, "order-desk", {})).rejects.toThrow("input misses order: order-desk");
    expect(() => runNodeBody(root, "order-desk", { order: "o1" })).toThrow("a supernode runs through its route, not as one body");

    const dryrun = openGenagentRun(built(deskRoute, "    mode: dryrun\n"), "desk-lead", createRunShared(), scriptedRouter(["stop"]));
    expect(await invokeNode(dryrun, "order-desk", { order: "o1" })).toBeNull();
    expect(dryrun.calls).toEqual([]);
    expect(dryrun.chat).toEqual(['I would have called this agent or used this integration: order-desk: {"order":"o1"}']);

    put(root, "supernodes/order-desk/route.mmd", "flowchart TD\n");
    await expect(invokeNode(run, "order-desk", { order: "o1" })).rejects.toThrow("does not match the body");
  });

  test("a step that returns no output is an error", async () => {
    const route: SupernodeRoute = { start: "a", nodes: ["a"], edges: [{ from: "a", to: "stop" }], required: [] };
    await expect(walkRoute("bare", route, {}, async () => null)).rejects.toThrow("step a returned no output");
  });

  test("a dryrun genagent does not open a dryrun supernode", async () => {
    const root = built(deskRoute, "    mode: dryrun\n");
    writeFileSync(join(root, "domain-catalog.yaml"), readFileSync(join(root, "domain-catalog.yaml"), "utf8").replace("name: order-desk\n", "name: order-desk\n    mode: dryrun\n"));
    const run = openGenagentRun(root, "desk-lead", createRunShared(), scriptedRouter(["stop"]));
    expect(await invokeNode(run, "order-desk", { order: "o1" })).toBeNull();
    expect(run.chat).toEqual(['I would have called this agent or used this integration: order-desk: {"order":"o1"}']);
    expect(run.chat.some((line) => line.startsWith("I would have run "))).toBe(false);
  });

  test("a loop that never chooses stop hits the step cap", async () => {
    const loop: SupernodeRoute = { start: "a", nodes: ["a", "b"], edges: [{ from: "a", to: "b" }, { from: "b", to: "a" }, { from: "b", to: "stop" }], required: [] };
    const steps: string[] = [];
    const step = async (node: string) => {
      steps.push(node);
      return {};
    };
    await expect(walkRoute("loop", loop, {}, step, () => "a")).rejects.toThrow(`supernode loop took ${MAX_ROUTE_STEPS} steps without reaching stop`);
    expect(steps.length).toBe(MAX_ROUTE_STEPS);
  });
});

describe("dryrun on a node or supernode", () => {
  const mark = (root: string, name: string) => {
    writeFileSync(join(root, "domain-catalog.yaml"), readFileSync(join(root, "domain-catalog.yaml"), "utf8").replace(`name: ${name}\n`, `name: ${name}\n    mode: dryrun\n`));
  };

  test("a live genagent calling a dryrun node writes would-have and does not execute", async () => {
    const root = built();
    mark(root, "quote");
    const run = openGenagentRun(root, "desk-lead", createRunShared());
    expect(await invokeNode(run, "quote", { order: "o1", size: "m" })).toBeNull();
    expect(run.calls).toEqual([]);
    expect(run.chat).toEqual(['I would have run quote with {"order":"o1","size":"m"}; output shape: order, price']);
    await expect(invokeNode(run, "quote", { order: "o1" })).rejects.toThrow("input misses size: quote");
  });

  test("a dryrun genagent calling a live node writes would-have and does not execute", async () => {
    const root = built(deskRoute, "    mode: dryrun\n");
    const run = openGenagentRun(root, "desk-lead", createRunShared());
    expect(await invokeNode(run, "quote", { order: "o1", size: "m" })).toBeNull();
    expect(run.calls).toEqual([]);
    expect(run.chat).toEqual(['I would have called this agent or used this integration: quote: {"order":"o1","size":"m"}']);
  });

  test("a dryrun supernode with a dryrun inner node shows both as would-have", async () => {
    const root = built();
    mark(root, "order-desk");
    mark(root, "quote");
    const run = openGenagentRun(root, "desk-lead", createRunShared(), scriptedRouter(["stop"]));
    expect(await invokeNode(run, "order-desk", { order: "o1" })).toBeNull();
    expect(run.calls).toEqual([]);
    expect(run.chat[0]).toBe('I would have run order-desk with {"order":"o1"}; output shape: order, price');
    expect(run.chat.some((line) => line.startsWith("I would have run quote "))).toBe(true);
    expect(await invokeFromChat(root, "desk-lead", "order-desk", { order: "o1" }, ["stop"])).toMatchObject({ output: null, calls: [] });
  });

  test("a live supernode stops when an inner node is in dryrun, and later steps do not run", async () => {
    const root = built();
    mark(root, "quote");
    const run = openGenagentRun(root, "desk-lead", createRunShared(), scriptedRouter(["review"]));
    expect(await invokeNode(run, "order-desk", { order: "o1" })).toBeNull();
    expect(run.calls).toEqual(["order-desk", "intake"]);
    expect(run.chat).toEqual(['I would have run quote with {"order":"o1","size":"m"}; output shape: order, price']);
  });
});

describe("running from chat", () => {
  test("execute walks a supernode with the choices made before the run, or names the branch it needs", async () => {
    const root = built();
    expect(JSON.parse(await execute(root, "order-desk", { order: "o1" }, { choose: ["review"] }))).toEqual({
      output: { order: "o1", price: 100 },
      calls: ["order-desk", "intake", "quote", "review"],
      chat: [],
    });
    await expect(execute(root, "order-desk", { order: "o1" })).rejects.toThrow(
      "supernode order-desk branches after quote; the run needs a router; options: review, stop",
    );
    await expect(execute(root, "order-desk", { order: "o1" }, { choose: [] })).rejects.toThrow("options: review, stop");
    const dryrun = built();
    writeFileSync(join(dryrun, "domain-catalog.yaml"), readFileSync(join(dryrun, "domain-catalog.yaml"), "utf8").replace("name: order-desk\n", "name: order-desk\n    mode: dryrun\n"));
    expect(JSON.parse(await execute(dryrun, "order-desk", { order: "o1" }, { choose: ["stop"] }))).toMatchObject({
      output: null,
      calls: [],
      chat: expect.arrayContaining(['I would have run order-desk with {"order":"o1"}; output shape: order, price']),
    });
    await expect(execute(root, "order-desk", {}, { choose: ["review"] })).rejects.toThrow("input misses order: order-desk");
    expect(await invokeFromChat(built(deskRoute, "    mode: dryrun\n"), "desk-lead", "order-desk", { order: "o1" }, ["stop"])).toEqual({
      output: null,
      calls: [],
      chat: ['I would have called this agent or used this integration: order-desk: {"order":"o1"}'],
    });
  });

  test("menu dryrun of a supernode walks the route and runs no body", async () => {
    const root = built();
    expect(await dryrunItem(root, "order-desk", { order: "o1" }, ["review"])).toEqual({
      output: null,
      calls: [],
      chat: [
        'I would have run order-desk with {"order":"o1"}; output shape: order, price',
        'I would have run intake with {"order":"o1"}; output shape: order, size',
        'I would have run quote with {"order":"","size":""}; output shape: order, price',
        'I would have run review with {"order":"","price":""}; output shape: order, price, reviewed',
      ],
    });
    expect((await dryrunItem(root, "order-desk", { order: "o1" }, ["review"])).chat.join("\n")).not.toMatch(/expected|found|dryrun:/);
    await expect(dryrunItem(root, "order-desk", {}, ["review"])).rejects.toThrow("input misses order: order-desk");
  });

  test("dryrun of a supernode names a contract gap and writes no would-have line", async () => {
    const root = built();
    const catalog = readFileSync(join(root, "domain-catalog.yaml"), "utf8");
    const at = catalog.indexOf("    name: quote\n");
    writeFileSync(join(root, "domain-catalog.yaml"), catalog.slice(0, at) + catalog.slice(at).replace("        size: {}\n", "        size: { type: number }\n"));
    expect(() => checkSupernode(root, "order-desk")).not.toThrow();
    await expect(dryrunItem(root, "order-desk", { order: "o1" }, ["stop"])).rejects.toThrow(
      "supernode order-desk dryrun:\n- step quote input size: expected number, found string",
    );
    writeFileSync(join(root, "domain-catalog.yaml"), readFileSync(join(root, "domain-catalog.yaml"), "utf8").replace("name: order-desk\n", "name: order-desk\n    mode: dryrun\n"));
    const run = openGenagentRun(root, "desk-lead", createRunShared(), scriptedRouter(["stop"]));
    await expect(invokeNode(run, "order-desk", { order: "o1" })).rejects.toThrow("step quote input size: expected number, found string");
    expect(run.chat).toEqual([]);
  });
});

describe("supernodes in this repository", () => {
  test("every supernode in this repository passes the route check and matches its generated Mermaid", () => {
    const root = join(import.meta.dir, "..");
    for (const row of listProjectCatalog(root).filter((item) => item.kind === "supernode")) {
      expect(() => checkSupernode(root, row.name)).not.toThrow();
    }
  });
});

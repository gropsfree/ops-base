import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLocalFolder } from "./catalog-folder.ts";
import {
  appendToLedger,
  createReputationStore,
  describeInput,
  emptyLedger,
  failureOf,
  folderReputationStore,
  LEDGER_FILE,
  REASON_MAX,
  reasonOf,
  recordOutcome,
  REPUTATION_LIMIT,
  REPUTATION_POLICY,
  reputationReport,
  scoreOf,
  summarize,
  trustOf,
  wilson,
  writeFileAtomic,
  type ReputationEntity,
  type ReputationEvent,
} from "./reputation.ts";

function event(kind: ReputationEntity, outcome: ReputationEvent["outcome"], extra: Partial<ReputationEvent> = {}): ReputationEvent {
  return {
    schema: 2,
    at: "2026-12-20T10:00:00.000Z",
    run: "r",
    kind,
    name: "x",
    behavior_version: "1.0.0",
    event: "run",
    outcome,
    context: { ran: "tech-lead > x" },
    duration_ms: 5,
    ...extra,
  };
}

describe("reputation store", () => {
  test("a new triple starts at zero", () => {
    const store = createReputationStore();
    expect(scoreOf(store, "genagent", "tech-lead", "1.0.0")).toBe(0);
  });

  test("success and failure stay on one behavior version", () => {
    const store = createReputationStore();
    recordOutcome(store, "genagent", "tech-lead", "1.0.0", "success");
    recordOutcome(store, "genagent", "tech-lead", "1.0.0", "success");
    recordOutcome(store, "genagent", "tech-lead", "1.0.0", "failure");
    expect(scoreOf(store, "genagent", "tech-lead", "1.0.0")).toBe(2 / 3);
  });

  test("a new behavior version starts at zero", () => {
    const store = createReputationStore();
    recordOutcome(store, "genagent", "tech-lead", "1.0.0", "success");
    expect(scoreOf(store, "genagent", "tech-lead", "1.0.1")).toBe(0);
    expect(scoreOf(store, "genagent", "tech-lead", "1.0.0")).toBe(1);
  });

  test("two entities do not share a score, even with one name", () => {
    const store = createReputationStore();
    recordOutcome(store, "genagent", "tech-lead", "1.0.0", "success");
    recordOutcome(store, "genagent", "work-plan-flow", "1.0.0", "failure");
    recordOutcome(store, "node", "work-plan", "1.0.0", "success");
    expect(scoreOf(store, "genagent", "tech-lead", "1.0.0")).toBe(1);
    expect(scoreOf(store, "genagent", "work-plan-flow", "1.0.0")).toBe(0);
    expect(scoreOf(store, "genagent", "work-plan", "1.0.0")).toBe(0);
    expect(scoreOf(store, "node", "work-plan", "1.0.1")).toBe(0);
  });

  test("Wilson lower bound matches the 95 percent formula for 8 successes in 10", () => {
    const z = 1.96;
    const n = 10;
    const phat = 0.8;
    const z2 = z * z;
    const expected = (phat + z2 / (2 * n) - z * Math.sqrt((phat * (1 - phat) + z2 / (4 * n)) / n)) / (1 + z2 / n);
    expect(wilson(8, 10)).toBeCloseTo(expected, 12);
    expect(expected).toBeCloseTo(0.490157, 6);
  });

  test("below the kind's minimum sample trust is null, not zero", () => {
    const store = createReputationStore();
    expect(trustOf(store, "genagent", "tech-lead", "1.0.0")).toBeNull();
    for (let i = 0; i < REPUTATION_POLICY.genagent.minSamples - 1; i += 1) recordOutcome(store, "genagent", "tech-lead", "1.0.0", "success");
    expect(trustOf(store, "genagent", "tech-lead", "1.0.0")).toBeNull();
    recordOutcome(store, "genagent", "tech-lead", "1.0.0", "success");
    expect(trustOf(store, "genagent", "tech-lead", "1.0.0")).not.toBeNull();
    for (let i = 0; i < REPUTATION_POLICY.supernode.minSamples; i += 1) recordOutcome(store, "node", "work-plan", "1.0.0", "success");
    expect(trustOf(store, "node", "work-plan", "1.0.0")).toBeNull();
  });
});

describe("reputation accrues slowly and drops fast", () => {
  test("one failure costs more than many clean runs earn, and the streak resets", () => {
    const clean = Array.from({ length: 20 }, () => event("node", "ok"));
    const before = summarize("node", clean);
    const after = summarize("node", [...clean, event("node", "failed", { failure: "exit" })]);
    expect(before.streak).toBe(20);
    expect(after.streak).toBe(0);
    expect(after.trust!).toBeLessThan(before.trust! - 0.15);
    const recovered = summarize("node", [...clean, event("node", "failed", { failure: "exit" }), event("node", "ok")]);
    expect(recovered.trust!).toBeLessThan(before.trust!);
    expect(recovered.streak).toBe(1);
  });

  test("a genagent loses more for one failure than a node with the same history", () => {
    const history = [...Array.from({ length: 20 }, () => event("node", "ok")), event("node", "failed", { failure: "other" })];
    const node = summarize("node", history);
    const genagent = summarize("genagent", history.map((item) => ({ ...item, kind: "genagent" as const })));
    expect(genagent.trust!).toBeLessThan(node.trust!);
  });

  test("a rejected own input is the caller's error for a node and a supernode, and the genagent's own", () => {
    for (const kind of ["node", "supernode"] as const) {
      const summary = summarize(kind, [event(kind, "ok"), event(kind, "failed", { failure: "input" })]);
      expect(summary).toMatchObject({ ok: 1, failed: 0, streak: 1, failures: { input: 1 } });
    }
    expect(summarize("genagent", [event("genagent", "ok"), event("genagent", "failed", { failure: "input" })])).toMatchObject({ ok: 1, failed: 1, streak: 0 });
  });

  test("dryrun is reported and never counted", () => {
    expect(summarize("supernode", [event("supernode", "dryrun"), event("supernode", "ok")])).toMatchObject({ ok: 1, failed: 0, dryrun: 1, streak: 1 });
  });

  test("a run error names its failure class", () => {
    expect(failureOf(new Error("input misses card: card-check"))).toBe("input");
    expect(failureOf(new Error("node output misses goal: card-check"))).toBe("output");
    expect(failureOf(new Error("node run failed: card-check exited with 1"))).toBe("exit");
    expect(failureOf(new Error("node run failed: card-check: spawnSync bun ETIMEDOUT"))).toBe("timeout");
    expect(failureOf(new Error("supernode card-to-plan branches after card-check; the run needs a router"))).toBe("route");
    expect(failureOf(new Error("something else"))).toBe("other");
  });
});

describe("folder reputation store", () => {
  function project(): string {
    const root = mkdtempSync(join(tmpdir(), "ops-reputation-"));
    mkdirSync(join(root, "nodes", "card-check", "scripts"), { recursive: true });
    writeFileSync(join(root, "nodes", "card-check", "scripts", "run.mjs"), "process.stdout.write('{}');\n");
    return root;
  }

  test("events stay inside the artifact, one ledger per behavior version, and do not change its hash", () => {
    const root = project();
    const before = readLocalFolder(root, "nodes/card-check").hash;
    const store = folderReputationStore(root);
    store.append(event("node", "ok", { name: "card-check", at: "2026-11-30T23:59:59.000Z" }));
    store.append(event("node", "failed", { name: "card-check", failure: "exit", at: "2026-12-01T00:00:00.000Z" }));
    store.append(event("node", "ok", { name: "card-check", behavior_version: "2.0.0" }));
    const folder = join(root, "nodes", "card-check", "meta", "reputation");
    expect(readdirSync(folder).sort()).toEqual(["1.0.0", "2.0.0"]);
    expect(readdirSync(join(folder, "1.0.0"))).toEqual([LEDGER_FILE]);
    const text = readFileSync(join(folder, "1.0.0", LEDGER_FILE), "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.split("\n").filter((line) => line.startsWith('{"schema":2,"at"'))).toHaveLength(2);
    expect(store.read("node", "card-check", "1.0.0").map((item) => item.outcome)).toEqual(["ok", "failed"]);
    expect(summarize("node", store.read("node", "card-check", "2.0.0"))).toMatchObject({ ok: 1, failed: 0 });
    expect(readLocalFolder(root, "nodes/card-check").hash).toBe(before);
    expect(readLocalFolder(root, "nodes/card-check").files.map((file) => file.path)).toEqual(["scripts/run.mjs"]);
  });

  test("the report reads the current behavior version and lists older ones without counting them", () => {
    const root = project();
    const store = folderReputationStore(root);
    store.append(event("node", "failed", { name: "card-check", failure: "exit" }));
    store.append(event("node", "ok", { name: "card-check", behavior_version: "1.1.0" }));
    const catalog = [{ kind: "node" as const, name: "card-check", behavior_version: "1.1.0" }];
    expect(reputationReport(root, catalog, "card-check")).toMatchObject({
      kind: "node",
      behavior_version: "1.1.0",
      versions: ["1.0.0", "1.1.0"],
      summary: { ok: 1, failed: 0, streak: 1, trust: null },
      policy: REPUTATION_POLICY.node,
    });
    expect(reputationReport(root, catalog, "card-check", "1.0.0").summary).toMatchObject({ ok: 0, failed: 1, failures: { exit: 1 } });
    expect(() => reputationReport(root, catalog, "missing")).toThrow("not in the project catalog: missing");
  });

  test("an artifact without a local folder is not written, and a broken ledger stops the read", () => {
    const root = project();
    const store = folderReputationStore(root);
    store.append(event("node", "ok", { name: "remote-only" }));
    expect(() => readdirSync(join(root, "nodes", "remote-only"))).toThrow();
    const dir = join(root, "nodes", "card-check", "meta", "reputation", "1.0.0");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, LEDGER_FILE), "{not json\n");
    expect(() => store.read("node", "card-check", "1.0.0")).toThrow("reputation ledger is not JSON: card-check 1.0.0/ledger.json");
    expect(() => store.append(event("node", "ok", { name: "card-check" }))).toThrow("reputation ledger is not JSON");
  });

  test("a write goes through a temp file and a rename, under a lock, and leaves neither behind", () => {
    const root = project();
    const store = folderReputationStore(root);
    const dir = join(root, "nodes", "card-check", "meta", "reputation", "1.0.0");
    store.append(event("node", "ok", { name: "card-check" }));
    expect(readdirSync(dir)).toEqual([LEDGER_FILE]);

    writeFileSync(join(dir, `${LEDGER_FILE}.tmp`), '{"schema":2,"fold');
    expect(store.read("node", "card-check", "1.0.0")).toHaveLength(1);
    store.append(event("node", "ok", { name: "card-check" }));
    expect(readdirSync(dir)).toEqual([LEDGER_FILE]);
    expect(store.read("node", "card-check", "1.0.0")).toHaveLength(2);

    writeFileSync(join(dir, "ledger.lock"), "");
    expect(() => folderReputationStore(root, { lockWaitMs: 50 }).append(event("node", "ok", { name: "card-check" }))).toThrow("reputation ledger is locked");
    expect(store.read("node", "card-check", "1.0.0")).toHaveLength(2);
    const stale = new Date(Date.now() - 60_000);
    utimesSync(join(dir, "ledger.lock"), stale, stale);
    store.append(event("node", "ok", { name: "card-check" }));
    expect(readdirSync(dir)).toEqual([LEDGER_FILE]);
    expect(store.read("node", "card-check", "1.0.0")).toHaveLength(3);
  });

  test("writeFileAtomic replaces the whole file and keeps the old one when the temp write never renames", () => {
    const root = project();
    const file = join(root, "f.json");
    writeFileAtomic(file, "old\n");
    writeFileAtomic(file, "new\n");
    expect(readFileSync(file, "utf8")).toBe("new\n");
    expect(readdirSync(root).filter((item) => item.startsWith("f.json"))).toEqual(["f.json"]);
  });

  test("the folder store keeps the same ledger as the memory store past the limit", () => {
    const root = project();
    const folder = folderReputationStore(root);
    const memory = createReputationStore();
    for (let i = 0; i < REPUTATION_LIMIT + 5; i += 1) {
      const item = event("node", i === 2 ? "failed" : "ok", { name: "card-check", run: `r${i}`, ...(i === 2 ? { failure: "exit" } : {}) });
      folder.append(item);
      memory.append(item);
    }
    expect(folder.ledger("node", "card-check", "1.0.0")).toEqual(memory.ledger("node", "card-check", "1.0.0"));
    expect(folder.read("node", "card-check", "1.0.0")).toHaveLength(REPUTATION_LIMIT);
    expect(reputationReport(root, [{ kind: "node", name: "card-check", behavior_version: "1.0.0" }], "card-check").last_failure).toMatchObject({ run: "r2", failure: "exit" });
  });
});

describe("reputation ledgers stay out of git", () => {
  test(".gitignore drops every file under meta/reputation/ and keeps meta/.gitkeep, and each skeleton still has meta/.gitkeep", () => {
    const repo = join(import.meta.dir, "..");
    const scratch = mkdtempSync(join(tmpdir(), "ops-ignore-"));
    expect(spawnSync("git", ["init", "-q"], { cwd: scratch }).status).toBe(0);
    writeFileSync(join(scratch, ".gitignore"), readFileSync(join(repo, ".gitignore")));
    const ignored = (path: string) => spawnSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: scratch }).status === 0;
    for (const folder of ["nodes/card-check", "supernodes/card-to-plan", "genagents/tech-lead"]) {
      for (const file of [LEDGER_FILE, "ledger.lock", `${LEDGER_FILE}.tmp`]) expect(ignored(`${folder}/meta/reputation/1.0.0/${file}`)).toBe(true);
      expect(ignored(`${folder}/meta/.gitkeep`)).toBe(false);
    }
    for (const kind of ["node", "supernode", "genagent"]) {
      expect(ignored(`skeletons/${kind}/meta/.gitkeep`)).toBe(false);
      expect(readFileSync(join(repo, "skeletons", kind, "meta", ".gitkeep"), "utf8").length).toBeGreaterThan(0);
    }
  });
});

describe("reputation event and ledger limit", () => {
  test("the event carries what ran, the input shape, the duration, and on a failure its class and reason", () => {
    expect(describeInput({ card: "secret text", repo: "x" })).toEqual({ keys: ["card", "repo"], sha256: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(JSON.stringify(describeInput({ card: "secret text" }))).not.toContain("secret");
    expect(describeInput(undefined)).toBeUndefined();
    expect(reasonOf(new Error("x".repeat(500)))).toHaveLength(REASON_MAX);
    const store = createReputationStore();
    expect(() => store.append(event("node", "failed"))).toThrow("reputation failure has no class: x");
    expect(() => store.append(event("node", "ok", { context: { ran: "" } }))).toThrow("reputation event has no context: x");
    expect(() => store.append({ ...event("node", "ok"), duration_ms: Number.NaN })).toThrow("reputation event has no duration: x");
    expect(() => store.append({ ...event("node", "ok"), schema: 1 as unknown as 2 })).toThrow("reputation event schema is unknown: x");
    for (const version of ["../1.0.0", "1.0.0/x", "..", "1.0.0\\x"]) {
      expect(() => store.read("node", "x", version)).toThrow("reputation behavior_version is not one path segment");
    }
  });

  test("only the newest events stay raw; older ones fold into additive counters and the summary does not change", () => {
    const history = Array.from({ length: REPUTATION_LIMIT + 30 }, (_, i) =>
      i % 25 === 3 ? event("node", "failed", { failure: i % 2 === 0 ? "input" : "exit", run: `r${i}` }) : event("node", i % 40 === 7 ? "dryrun" : "ok", { run: `r${i}` }),
    );
    const store = createReputationStore();
    for (const item of history) store.append(item);
    const ledger = store.ledger("node", "x", "1.0.0");
    expect(ledger.events).toHaveLength(REPUTATION_LIMIT);
    expect(ledger.events[0].run).toBe("r30");
    expect(ledger.folded.ok + ledger.folded.failed + ledger.folded.dryrun + (ledger.folded.failures.input ?? 0)).toBe(30);
    expect(summarize("node", ledger)).toEqual(summarize("node", history));
  });

  test("the last failure is kept apart and survives the limit, and the streak counts past the fold", () => {
    const store = createReputationStore();
    store.append(event("genagent", "ok", { run: "first" }));
    store.append(event("genagent", "failed", { failure: "route", reason: "needs choice", run: "bad", at: "2026-12-01T00:00:00.000Z" }));
    for (let i = 0; i < REPUTATION_LIMIT * 2; i += 1) store.append(event("genagent", "ok", { run: `ok${i}` }));
    const ledger = store.ledger("genagent", "x", "1.0.0");
    expect(ledger.events.some((item) => item.outcome === "failed")).toBe(false);
    expect(ledger.last_failure).toMatchObject({ run: "bad", failure: "route", reason: "needs choice", ok_before: 1 });
    expect(summarize("genagent", ledger)).toMatchObject({ ok: 1 + REPUTATION_LIMIT * 2, failed: 1, streak: REPUTATION_LIMIT * 2, last_failure_at: "2026-12-01T00:00:00.000Z" });
    store.append(event("genagent", "failed", { failure: "exit", run: "worse" }));
    expect(store.ledger("genagent", "x", "1.0.0").last_failure).toMatchObject({ run: "worse", ok_before: 1 + REPUTATION_LIMIT * 2 });
    expect(summarize("genagent", store.ledger("genagent", "x", "1.0.0")).streak).toBe(0);
  });

  test("a rejected node input is not its failure, so it does not replace the kept last failure", () => {
    const ledger = [event("node", "failed", { failure: "exit", run: "own" }), event("node", "failed", { failure: "input", run: "caller" })].reduce(
      (acc, item) => appendToLedger(acc, item),
      emptyLedger(),
    );
    expect(ledger.last_failure?.run).toBe("own");
  });
});

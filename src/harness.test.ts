import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { gradeStructure } from "./grade.ts";
import { allPassed, runnerConfig, runRoot, schemaForSkill, toLogLine, type RunRecord } from "./harness.ts";

const allowedFields = [
  "case_id",
  "error",
  "latency",
  "outcome",
  "passed",
  "skill",
  "timestamp",
  "tokens",
];

function expectSafeLog(line: Record<string, unknown>): void {
  expect(Object.keys(line).sort()).toEqual(allowedFields);
  expect(line.request).toBeUndefined();
  expect(line.response).toBeUndefined();
  expect(line.output).toBeUndefined();
}

const root = join(import.meta.dir, "..");

describe("skill harness", () => {
  test("the schema comes from the skill id and passes", () => {
    const graded = gradeStructure(schemaForSkill("build-genagent"));
    expect(graded.passed).toBe(true);
    expect(graded.stumbled_at).toBeNull();
  });

  test("schema failure is named", () => {
    const graded = gradeStructure({
      type: "object",
      properties: { tools: { type: "array", items: { type: "string", enum: ["other"] } } },
    });
    expect(graded.passed).toBe(false);
    expect(graded.stumbled_at).toBe("schema");
    expect(JSON.stringify(graded)).not.toContain("other");
  });

  test("golden failure is named", () => {
    const graded = gradeStructure({
      type: "object",
      properties: { note: { type: "string" } },
    });
    expect(graded.passed).toBe(false);
    expect(graded.stumbled_at).toBe("golden");
    expect(JSON.stringify(graded)).not.toContain("note");
  });

  test("the model is pinned on the runner, not as a floating alias", () => {
    expect(runnerConfig.model).not.toMatch(/\s|latest/);
    expect(runnerConfig.trials).toBeGreaterThan(1);
  });

  test("repo run logs only safe fields and every trial passes", () => {
    const { records } = runRoot(root);
    expect(records.length).toBe(runnerConfig.trials * 3);
    expect(allPassed(records)).toBe(true);
    expect([...new Set(records.map((entry) => entry.skill))]).toEqual(["build-genagent", "build-node", "build-supernode"]);
    for (const entry of records) {
      const line = JSON.parse(toLogLine(entry)) as RunRecord & { request?: string; response?: string };
      expectSafeLog(line);
      expect(line.case_id).toBe(line.skill);
      expect(line.passed).toBe(true);
      expect(line.error).toBe(false);
      expect(line.outcome).toBe("pass");
      expect(line.tokens).toBe(0);
      expect(typeof line.latency).toBe("number");
      expect(JSON.stringify(line)).not.toContain(runnerConfig.model);
      expect(JSON.stringify(line)).not.toContain("request");
    }
  });

  test("a structural check runs only when pii is strictly false", () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-eval-"));
    mkdirSync(join(dir, ".claude", "skills", "build-genagent"), { recursive: true });
    writeFileSync(
      join(dir, ".claude", "skills", "build-genagent", "SKILL.md"),
      "---\nname: build-genagent\ndescription: x\n---\n",
    );
    mkdirSync(join(dir, "eval", "cases"), { recursive: true });
    writeFileSync(
      join(dir, "eval", "cases", "build-genagent.json"),
      JSON.stringify({
        id: "build-genagent",
        pii: true,
        request: "mail from a named person",
        response: "domain-secretary",
      }),
    );
    const { records } = runRoot(dir);
    expect(records).toHaveLength(runnerConfig.trials);
    expect(allPassed(records)).toBe(false);
    for (const entry of records) {
      const line = JSON.parse(toLogLine(entry)) as Record<string, unknown>;
      expectSafeLog(line);
      expect(line.passed).toBe(false);
      expect(line.error).toBe(true);
      expect(line.outcome).toBe("pii");
      const text = JSON.stringify(line);
      expect(text).not.toContain("mail from a named person");
      expect(text).not.toContain("domain-secretary");
      expect(text).not.toContain("request");
    }
  });

  test("a missing pii flag is not a structural pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-eval-"));
    mkdirSync(join(dir, ".claude", "skills", "build-genagent"), { recursive: true });
    writeFileSync(join(dir, ".claude", "skills", "build-genagent", "SKILL.md"), "---\nname: build-genagent\n---\n");
    mkdirSync(join(dir, "eval", "cases"), { recursive: true });
    writeFileSync(join(dir, "eval", "cases", "build-genagent.json"), JSON.stringify({ id: "build-genagent" }));
    const { records } = runRoot(dir);
    expect(records.every((entry) => entry.outcome === "pii" && entry.passed === false)).toBe(true);
  });

  test("a skill without a case writes no records", () => {
    const dir = mkdtempSync(join(tmpdir(), "ops-eval-"));
    mkdirSync(join(dir, ".claude", "skills", "empty-block"), { recursive: true });
    writeFileSync(join(dir, ".claude", "skills", "empty-block", "SKILL.md"), "---\nname: empty-block\n---\n");
    const result = runRoot(dir);
    expect(result.records).toEqual([]);
    expect(allPassed(result.records)).toBe(false);
  });
});

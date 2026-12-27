/** Grade each skill case. Several independent trials; every trial must pass. */

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { gradeStructure, type Schema } from "./grade.ts";

/** Model pin and trial count live here, not in case files. */
export const runnerConfig = {
  model: "claude-sonnet-4-5-20250929",
  trials: 3,
} as const;

export type RunRecord = {
  skill: string;
  case_id: string;
  timestamp: string;
  passed: boolean;
  error: boolean;
  outcome: string;
  tokens: number;
  latency: number;
};

const logFields = [
  "skill",
  "case_id",
  "timestamp",
  "passed",
  "error",
  "outcome",
  "tokens",
  "latency",
] as const;

type CaseItem = { id: string; pii: unknown };

export function discoverSkills(root: string): string[] {
  const names = new Set<string>();
  walk(root, names);
  return [...names].sort();
}

function walk(dir: string, names: Set<string>): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, names);
    else if (entry.name === "SKILL.md") names.add(dir.split(/[\\/]/).pop() ?? dir);
  }
}

/** Structural schema is derived from the skill id. It is not a file. */
export function schemaForSkill(skill: string): Schema {
  return {
    type: "object",
    additionalProperties: false,
    required: ["id"],
    properties: {
      id: { type: "string", enum: [skill] },
      tools: {
        type: "array",
        minItems: 1,
        items: { type: "string", enum: ["read", "write", "external_send"] },
      },
    },
  };
}

function readCase(path: string): CaseItem {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  return { id: typeof raw.id === "string" ? raw.id : "", pii: raw.pii };
}

function record(skill: string, passed: boolean, outcome: string, started: number): RunRecord {
  return {
    skill,
    case_id: skill,
    timestamp: new Date().toISOString(),
    passed,
    error: !passed,
    outcome,
    tokens: 0,
    latency: Math.max(0, Math.trunc(performance.now() - started)),
  };
}

function gradeTrial(skill: string, item: CaseItem): RunRecord {
  const started = performance.now();
  if (item.id !== skill) return record(skill, false, "id", started);
  if (item.pii !== false) return record(skill, false, "pii", started);
  const graded = gradeStructure(schemaForSkill(skill));
  return record(skill, graded.passed, graded.passed ? "pass" : (graded.stumbled_at ?? "error"), started);
}

export function runSkill(root: string, skill: string): RunRecord[] {
  const path = join(root, "eval", "cases", `${skill}.json`);
  if (!existsSync(path)) return [];
  const item = readCase(path);
  const records: RunRecord[] = [];
  for (let trial = 0; trial < runnerConfig.trials; trial += 1) {
    records.push(gradeTrial(skill, item));
  }
  return records;
}

export function runRoot(root: string): { records: RunRecord[] } {
  const records = discoverSkills(root).flatMap((skill) => runSkill(root, skill));
  return { records };
}

export function allPassed(records: RunRecord[]): boolean {
  return records.length > 0 && records.every((item) => item.passed);
}

export function toLogLine(entry: RunRecord): string {
  const line: Record<string, string | number | boolean> = {};
  for (const key of logFields) line[key] = entry[key];
  return JSON.stringify(line);
}

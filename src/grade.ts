/** Structural checks. No content and no model calls. */

export type Schema = {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  items?: Schema;
  minItems?: number;
};

export type Check = { name: string; passed: boolean; detail: string | null };

export type Grade = {
  passed: boolean;
  stumbled_at: string | null;
  checks: Check[];
};

const TOOLS = new Set(["read", "write", "external_send"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function schemaOk(schema: Schema | null): boolean {
  if (schema === null || schema.type !== "object" || !isObject(schema.properties)) return false;
  for (const key of schema.required ?? []) {
    if (!(key in schema.properties)) return false;
  }
  for (const property of Object.values(schema.properties)) {
    if (typeof property.type !== "string") return false;
  }
  const tools = schema.properties.tools;
  if (tools === undefined) return true;
  const names = tools.items?.enum;
  if (tools.type !== "array" || tools.items?.type !== "string" || names === undefined) return false;
  return names.every((name) => typeof name === "string" && TOOLS.has(name));
}

function embedsContent(schema: Schema): boolean {
  if ("const" in schema) return true;
  if (schema.type === "string" && schema.enum === undefined) return true;
  if (schema.properties !== undefined) {
    for (const property of Object.values(schema.properties)) {
      if (embedsContent(property)) return true;
    }
  }
  if (schema.items !== undefined && embedsContent(schema.items)) return true;
  return false;
}

function check(name: string, passed: boolean): Check {
  return { name, passed, detail: passed ? null : name };
}

export function gradeStructure(schema: Schema | null): Grade {
  const checks = [check("schema", schemaOk(schema)), check("golden", schemaOk(schema) && !embedsContent(schema))];
  const stumbled = checks.find((item) => !item.passed);
  return {
    passed: checks.every((item) => item.passed),
    stumbled_at: stumbled === undefined ? null : stumbled.name,
    checks,
  };
}

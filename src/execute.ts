/**
 * The one launch adapter: execute(name, input) → string. The string is JSON of { output, calls, chat }.
 * A node runs its body, a supernode walks its route, and a genagent opens with the one part its input fits.
 */
import { readGenagentFile } from "./genagent-project.ts";
import { createRunShared, invokeDirect, invokeFromChat, type RunShared } from "./genagent-run.ts";
import { listProjectCatalog } from "./node-runtime.ts";
import type { CatalogNode } from "./nodes-list.ts";

export type ExecuteOptions = {
  /** Answers to supernode branches, in order. */
  choose?: string[];
  shared?: RunShared;
};

export async function execute(root: string, name: string, input: unknown, options: ExecuteOptions = {}): Promise<string> {
  const shared = options.shared ?? createRunShared();
  const catalog = listProjectCatalog(root);
  const record = catalog.find((row) => row.name === name);
  if (record === undefined) throw new Error(`not in the project catalog: ${name}`);
  const result = record.kind === "agent"
    ? await invokeFromChat(root, name, firstPart(root, name, catalog, input), input, options.choose, shared)
    : await invokeDirect(root, name, input, options.choose, shared);
  return JSON.stringify(result);
}

/** The one opening part whose input.required the input holds; none or several is an error that names the parts. */
function firstPart(root: string, id: string, catalog: CatalogNode[], input: unknown): string {
  const keys = input !== null && typeof input === "object" && !Array.isArray(input) ? Object.keys(input) : [];
  const parts = readGenagentFile(root, id).firstParts.map((name) => {
    const declared = catalog.find((row) => row.name === name)?.input?.required;
    const required = Array.isArray(declared) ? declared.map(String) : [];
    return { name, required, fits: required.every((key) => keys.includes(key)) };
  });
  const fits = parts.filter((part) => part.fits);
  if (fits.length === 1) return fits[0].name;
  const options = parts.map((part) => `${part.name} (${part.required.join(", ") || "no required input"})`).join(", ");
  throw new Error(
    fits.length === 0
      ? `no opening part of ${id} takes this input; parts: ${options}`
      : `input fits more than one opening part of ${id}: ${fits.map((part) => part.name).join(", ")}`,
  );
}

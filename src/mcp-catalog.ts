/** Catalog MCP server. stdio, no separate authentication. List returns the contract, not the body. Dryrun writes would-have lines and runs nothing. */

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { join } from "node:path";
import { z } from "zod";
import { dryrunItem } from "./genagent-run.ts";
import { opsNodesList, type CatalogNode } from "./nodes-list.ts";

/** Keep nodes whose use_when, description, or name matches the task. No task returns the whole list. */
export function filterCatalog(nodes: CatalogNode[], task?: string): CatalogNode[] {
  const needle = task?.trim().toLowerCase();
  if (!needle) return nodes;
  const words = needle.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 4);
  return nodes.filter((node) => {
    const haystack = `${node.use_when}\n${node.description}\n${node.name}`.toLowerCase();
    if (haystack.includes(needle)) return true;
    return words.some((word) => haystack.includes(word));
  });
}

export function createCatalogServer(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): McpServer {
  const server = new McpServer({ name: "ops-catalog", version: "0.1.0" });
  server.registerTool(
    "ops_nodes_list",
    {
      description: "List the catalog contracts of nodes, supernodes, and generative agents for assembly. Never returns a body.",
      inputSchema: z.strictObject({
        task: z.string().optional().describe("Keeps only records whose use_when, description, or name matches."),
      }),
    },
    async ({ task }) => {
      let loaded;
      try {
        loaded = await opsNodesList(root, env, fetchImpl);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { content: [{ type: "text", text: "[]" }, { type: "text", text: message }], isError: true };
      }
      const nodes = filterCatalog(loaded.nodes, task);
      const content: { type: "text"; text: string }[] = [{ type: "text", text: JSON.stringify(nodes) }];
      if (loaded.listError) content.push({ type: "text", text: loaded.listError });
      return { content };
    },
  );
  server.registerTool(
    "ops_dryrun",
    {
      description: "Dryrun one catalog name. Nothing executes; returns the would-have chat lines.",
      inputSchema: z.strictObject({
        name: z.string(),
        input: z.record(z.string(), z.unknown()).optional(),
        choose: z.array(z.string()).optional().describe("Supernode fork answers, in order."),
      }),
    },
    async ({ name, input, choose }) => {
      try {
        const result = await dryrunItem(root, name, input ?? {}, choose);
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { content: [{ type: "text", text: message }], isError: true };
      }
    },
  );
  return server;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  serveStdio(() => createCatalogServer(root));
}

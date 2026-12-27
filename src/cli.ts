/** bun src/cli.ts — eval trials, `ops_skeleton`, `ops_node_load <name>`, `ops_build <name>`, `ops_reputation <name>`, `ops_execute <name> <json>`, `ops_catalog_assemble <name...>`, `ops_grant_apply <dir>`, or a genagent command. */

import { join } from "node:path";
import type { GenagentAction } from "./genagent-mode.ts";
import { loadNodeBody } from "./node-runtime.ts";

const root = join(import.meta.dir, "..");
const command = process.argv[2];
const args = process.argv.slice(3);
const ACTIONS = new Set(["read", "write", "send", "invoke", "run"]);

async function run(task: () => unknown | Promise<unknown>): Promise<void> {
  try {
    console.log(JSON.stringify(await task()));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

if (command === "ops_node_load") {
  const name = args[0];
  if (name === undefined || name.length === 0) fail("ops_node_load requires a node name");
  else await run(() => loadNodeBody(root, name));
} else if (command === "ops_skeleton") {
  const [kind, name] = args;
  if (kind === undefined || name === undefined || name.length === 0) fail("ops_skeleton requires <node|supernode|genagent> <name>");
  else {
    const { writeSkeleton } = await import("./skeleton.ts");
    await run(() => writeSkeleton(root, kind, name));
  }
} else if (command === "ops_build") {
  const name = args[0];
  if (name === undefined || name.length === 0) fail("ops_build requires a node or supernode name");
  else {
    const { buildArtifact } = await import("./supernode.ts");
    await run(() => buildArtifact(root, name));
  }
} else if (command === "ops_catalog_assemble") {
  const names = args;
  if (names.length === 0 || names.some((name) => name.length === 0)) {
    fail("ops_catalog_assemble requires one or more artifact names");
  } else {
    const { assembleCatalog } = await import("./assemble.ts");
    await run(async () => {
      await assembleCatalog(root, names, "0.1.0");
      return { lock: "domain-catalog.lock", names };
    });
  }
} else if (command === "ops_genagent_create") {
  const id = args[0];
  if (id === undefined || id.length === 0) fail("ops_genagent_create requires a genagent id");
  else {
    const { createGenagent } = await import("./genagent-project.ts");
    await run(() => createGenagent(root, id, args.includes("--approved")));
  }
} else if (command === "ops_genagent_activate") {
  const id = args[0];
  if (id === undefined || id.length === 0) fail("ops_genagent_activate requires a catalog name");
  else {
    const { activateGenagent } = await import("./genagent-project.ts");
    await run(() => {
      const clickAt = args.indexOf("--click");
      activateGenagent(root, id, clickAt === -1 ? "" : (args[clickAt + 1] ?? ""));
      return { id, mode: "live" };
    });
  }
} else if (command === "ops_execute") {
  const [name, inputText, ...rest] = args;
  const flag = rest.indexOf("--choose");
  const choose = flag === -1 ? undefined : (rest[flag + 1] ?? "").split(",").filter((item) => item.length > 0);
  let input: unknown;
  try {
    input = inputText === undefined ? undefined : JSON.parse(inputText);
  } catch {
    input = undefined;
  }
  if (name === undefined || input === undefined || (flag !== -1 && choose!.length === 0)) {
    fail("ops_execute requires <name> <json-input> [--choose <step,step,...>]");
  } else {
    const { execute } = await import("./execute.ts");
    const { createRunShared } = await import("./genagent-run.ts");
    const { folderReputationStore } = await import("./reputation.ts");
    try {
      console.log(await execute(root, name, input, { choose, shared: createRunShared(folderReputationStore(root)) }));
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }
} else if (command === "ops_reputation") {
  const [name, version] = args;
  if (name === undefined || name.length === 0) fail("ops_reputation requires <name> [behavior_version]");
  else {
    const { reputationReport } = await import("./reputation.ts");
    const { listProjectCatalog } = await import("./node-runtime.ts");
    await run(() => reputationReport(root, listProjectCatalog(root), name, version));
  }
} else if (command === "ops_genagent_action") {
  const [id, action, ...detail] = args;
  if (id === undefined || action === undefined || !ACTIONS.has(action) || detail.length === 0) {
    fail("ops_genagent_action requires <id> <read|write|send|invoke|run> <detail>");
  } else {
    const { createRunShared, gateAction, openGenagentRun } = await import("./genagent-run.ts");
    await run(() => gateAction(openGenagentRun(root, id, createRunShared()), action as GenagentAction, detail.join(" ")));
  }
} else if (command === "ops_grant_apply") {
  const dir = args[0];
  if (dir === undefined || dir.length === 0) fail("ops_grant_apply requires a grant directory");
  else {
    const { applyGrant } = await import("./apply-grant.ts");
    await run(() => applyGrant(root, dir));
  }
} else if (command === undefined) {
  const { allPassed, runRoot, toLogLine } = await import("./harness.ts");
  const { records } = runRoot(root);
  for (const entry of records) console.log(toLogLine(entry));
  if (!allPassed(records)) process.exitCode = 1;
} else {
  fail(`unknown command ${command}`);
}

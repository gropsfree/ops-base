/** Dryrun mode for a new genagent. Read is allowed. Write, send, invoke, run, and wait stay in chat until a button click. */

export type GenagentRunMode = "dryrun" | "live";
export type GenagentAction = "read" | "write" | "send" | "invoke" | "run" | "wait";

export type DryrunStore = Map<string, GenagentRunMode>;
export type DryrunChat = string[];

export type GenagentActionResult = {
  executed: boolean;
  chat: string | null;
};

export function createDryrunStore(): DryrunStore {
  return new Map();
}

export function createDryrunChat(): DryrunChat {
  return [];
}

/**
 * A record with mode dryrun starts in dryrun, for a genagent, a node, or a supernode.
 * A catalog artifact stays in dryrun until mode is live. A client-created record without mode is live.
 */
export function dryrunStoreFrom(
  rows: readonly { kind: string; name: string; mode?: GenagentRunMode }[],
  catalogArtifacts: ReadonlySet<string> = new Set(),
): DryrunStore {
  const store = createDryrunStore();
  for (const row of rows) {
    if (row.mode === "live") continue;
    if (row.mode === "dryrun" || catalogArtifacts.has(row.name)) store.set(row.name, "dryrun");
  }
  return store;
}

export function enterDryrun(store: DryrunStore, id: string): void {
  if (id.length === 0) throw new Error("genagent id is empty");
  store.set(id, "dryrun");
}

export function modeOf(store: DryrunStore, id: string): GenagentRunMode {
  return store.get(id) ?? "live";
}

export function isDryrun(store: DryrunStore, id: string): boolean {
  return modeOf(store, id) === "dryrun";
}

/** The activate button answer. A spoken yes is a different string and does not leave dryrun. */
export const ACTIVATE_CLICK = "Activate";

/** Only the Activate button answer leaves dryrun. A boolean flag is not a click. */
export function activateOnButtonClick(store: DryrunStore, id: string, click: string): void {
  if (click !== ACTIVATE_CLICK) throw new Error("dryrun mode ends only on the Activate button click");
  if (!store.has(id)) throw new Error(`genagent is not in dryrun: ${id}`);
  store.set(id, "live");
}

function wouldHave(action: GenagentAction, detail: string): string {
  if (action === "send") return `I would have sent this message: ${detail}`;
  if (action === "invoke") return `I would have called this agent or used this integration: ${detail}`;
  if (action === "run") return `I would have run: ${detail}`;
  if (action === "wait") return `I would have waited for: ${detail}`;
  return `I would have written: ${detail}`;
}

/** In dryrun, only read is executed. Every other action appends its would-have line to chat. */
export function runGenagentAction(
  store: DryrunStore,
  chat: DryrunChat,
  id: string,
  action: GenagentAction,
  detail: string,
): GenagentActionResult {
  if (action === "read" || !isDryrun(store, id)) {
    return { executed: true, chat: null };
  }
  const line = wouldHave(action, detail);
  chat.push(line);
  return { executed: false, chat: line };
}

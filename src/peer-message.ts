/** Short genagent-to-genagent messages. Any genagent in the project catalog may receive one. peers is not a gate. */

import type { CatalogNode } from "./nodes-list.ts";

export const MAX_PEER_MESSAGE = 280;

export type PeerMessage = {
  from: string;
  to: string;
  text: string;
};

export type PeerInbox = Map<string, PeerMessage[]>;

export function createPeerInbox(): PeerInbox {
  return new Map();
}

function genagentInCatalog(catalog: readonly CatalogNode[], name: string): boolean {
  return catalog.some((row) => row.kind === "agent" && row.name === name);
}

export function sendPeerMessage(
  catalog: readonly CatalogNode[],
  inbox: PeerInbox,
  from: string,
  to: string,
  text: string,
): PeerMessage {
  if (from.length === 0 || to.length === 0) throw new Error("peer name is empty");
  if (from === to) throw new Error("a genagent does not message itself");
  if (text.length === 0) throw new Error("peer message is empty");
  if (text.length > MAX_PEER_MESSAGE) throw new Error("peer message is too long");
  if (!genagentInCatalog(catalog, from)) throw new Error(`genagent is not in the project catalog: ${from}`);
  if (!genagentInCatalog(catalog, to)) throw new Error(`genagent is not in the project catalog: ${to}`);
  const message: PeerMessage = { from, to, text };
  const current = inbox.get(to) ?? [];
  current.push(message);
  inbox.set(to, current);
  return message;
}

export function readPeerInbox(inbox: PeerInbox, name: string): PeerMessage[] {
  return [...(inbox.get(name) ?? [])];
}

import {
  appendPruned,
  deliveryExpired,
  listJournalFiles,
  loadMemberDeliveries,
} from "../../src/outbox.ts";

/**
 * Append a pruned line for each expired key on branch journal, then push that branch.
 * The file is not rewritten. Branch outbox is not checked out and is not pushed.
 */
export async function pruneJournals(
  root: string,
  now: number,
  remote = "origin",
): Promise<{ removed: number; committed: string[] }> {
  const listed = listJournalFiles(root, remote);
  if (!listed.ok) return { removed: 0, committed: [] };
  let removed = 0;
  let pushed = false;
  for (const file of listed.files) {
    const deliveries = await loadMemberDeliveries(root, file.member, remote);
    if (deliveries === null) continue;
    for (const row of deliveries.delivered) {
      if (!deliveryExpired(row, now)) continue;
      const wrote = await appendPruned(root, file.member, row.key, now, remote);
      if (!wrote) continue;
      removed += 1;
      pushed = true;
    }
  }
  return { removed, committed: pushed ? ["journal"] : [] };
}

export async function runPrune(root = process.cwd(), now = Date.now()): Promise<{ removed: number; committed: string[] }> {
  const remote = process.env.JOURNAL_REMOTE ?? "origin";
  return pruneJournals(root, now, remote);
}

if (import.meta.main) {
  const result = await runPrune();
  console.log(JSON.stringify(result));
}

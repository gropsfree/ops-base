/** One chat message says new nodes are needed. The person answers once. Names stay off the message. */

export type BatchApproval = {
  message: string;
  names: string[];
  reply: string | null;
};

/** The chat line. It states that new nodes are needed and names none of them. */
export function formatBatchApproval(names: readonly string[]): string {
  if (names.length === 0) throw new Error("batch approval list is empty");
  return "New nodes are needed. Reply once to approve or comment.";
}

export function openBatchApproval(names: readonly string[]): BatchApproval {
  return {
    message: formatBatchApproval(names),
    names: [...names],
    reply: null,
  };
}

export function replyBatchApproval(batch: BatchApproval, reply: string): BatchApproval {
  if (batch.reply !== null) throw new Error("batch approval already has a reply");
  if (reply.length === 0) throw new Error("batch approval reply is empty");
  return { ...batch, reply };
}

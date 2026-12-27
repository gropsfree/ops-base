# Journal and prune

Status: live. Freshness: 2026-12-19.

## Behavior

The journal is an append-only file per member: `.claude/journal/<encoded plain name>.jsonl` on branch `journal`. A fresh clone does not contain this branch. The delivery script fetches it from the remote itself; a separate `git fetch` before delivery is not needed. No branch on the remote means an empty journal. A failed fetch is not an empty journal.

A line stores `expiresAt`: thirty days from creation. An expired line does not open delivery: the decision is stop `expired`, and no claim is sent. The file is not rewritten because of expiry.

Prune appends a `pruned` line and pushes only branch `journal`. It does not delete a lock line or an accepted line. It does not touch a key held by a fresh lock. It does not push branch `outbox`: such a push would wake delivery.

Folding the journal after `pruned` removes this key. Only after that can the same message text be delivered again. This is not deletion of the file history but removal of the ban on a repeat.

A failed journal read must not be treated as an empty file: otherwise the next write would erase the history. No remote branch: an empty journal is acceptable. A failed fetch or a failed read of an existing file is not an empty journal.

The create / follow-up rules are in `specs/outbox.md`.

## Boundaries

In scope: branch `journal`, the line lifetime, refusing delivery on an expired line, the prune script, the nightly journal-retention automation.

Out of scope: the choice of create or follow-up, the catalog, grants.

The automations JSON has the `journalDir` field. The current scripts read the journal from the git branch, not from the working tree of the default branch.

## Invariants

- Lines are only appended.
- Prune does not delete lock and accepted lines.
- Prune does not push `outbox`.
- An expired line does not by itself allow a repeat. A repeat of the same text is possible after `pruned`.
- While the line is live, the same text without a new date stays the same message.

## Check scenarios

- A fresh clone: delivery first fetches `journal`.
- A line older than thirty days: delivery stops as expired and does not resend.
- Prune: pruned appears in the journal, lock and accepted are in place, `outbox` is not pushed.
- After pruned, the same text can be delivered again.
- A live lock within its lease: prune does not mark this key.
- A large journal is read in full, not as an empty file.

## Update when

- A change to the line lifetime or to the text repeat rule.
- A change to which lines prune may touch.
- A change to the journal branch, the file path, or the way the branch is fetched.
- A change to what counts as a failed journal read.
- A change to whether expiry opens a repeat delivery.

## Freshness

The spec was checked against the code on 2026-12-19. If the journal rule changed and the date did not, the spec is stale.

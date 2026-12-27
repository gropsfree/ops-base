/**
 * Invariants over the calls of one run (GenagentRun.calls, or a walkRoute path).
 * They grade the route a model took without fixing the exact sequence, so a new model may reorder free steps and still pass.
 */

export type Invariant =
  | { never: string }
  | { always: string }
  /** When then runs, before has already run. A run without then holds it. */
  | { before: string; then: string };

function violation(calls: string[], invariant: Invariant): string | null {
  if ("never" in invariant) return calls.includes(invariant.never) ? `${invariant.never} must never run` : null;
  if ("always" in invariant) return calls.includes(invariant.always) ? null : `${invariant.always} must run`;
  const then = calls.indexOf(invariant.then);
  if (then === -1) return null;
  const first = calls.indexOf(invariant.before);
  return first !== -1 && first < then ? null : `${invariant.before} must run before ${invariant.then}`;
}

/** Every broken invariant, in the order given. An empty list means the run holds them all. */
export function invariantViolations(calls: string[], invariants: Invariant[]): string[] {
  return invariants.flatMap((invariant) => {
    const broken = violation(calls, invariant);
    return broken === null ? [] : [broken];
  });
}

/** Throw one error that lists every broken invariant and the calls that broke them. */
export function assertInvariants(calls: string[], invariants: Invariant[]): void {
  const broken = invariantViolations(calls, invariants);
  if (broken.length > 0) throw new Error(`run broke ${broken.length} invariant(s):\n- ${broken.join("\n- ")}\ncalls: ${calls.join(" -> ") || "(none)"}`);
}

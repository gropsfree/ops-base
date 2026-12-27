import { describe, expect, test } from "bun:test";
import { assertInvariants, invariantViolations } from "./invariant-helpers.ts";

describe("invariant helpers", () => {
  const calls = ["intake", "quote", "review"];

  test("a run that holds every invariant passes, whatever the order of free steps", () => {
    expect(invariantViolations(calls, [{ always: "quote" }, { never: "refund" }, { before: "intake", then: "quote" }])).toEqual([]);
    expect(invariantViolations(["quote", "intake"], [{ before: "review", then: "publish" }])).toEqual([]);
  });

  test("every broken invariant is listed, in the order given", () => {
    expect(invariantViolations(calls, [{ never: "review" }, { always: "publish" }, { before: "review", then: "quote" }])).toEqual([
      "review must never run",
      "publish must run",
      "review must run before quote",
    ]);
    expect(invariantViolations(["quote"], [{ before: "intake", then: "quote" }])).toEqual(["intake must run before quote"]);
  });

  test("assertInvariants throws once with the violations and the calls", () => {
    expect(() => assertInvariants(calls, [{ never: "review" }, { always: "publish" }])).toThrow(
      "run broke 2 invariant(s):\n- review must never run\n- publish must run\ncalls: intake -> quote -> review",
    );
    expect(() => assertInvariants([], [{ always: "quote" }])).toThrow("calls: (none)");
  });
});

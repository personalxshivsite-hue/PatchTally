import assert from "node:assert/strict";
import test from "node:test";
import { budget } from "../src/budget.js";

function input(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    capMicros: 100,
    settledMicros: 20,
    pendingMicros: 10,
    items: [
      { id: "task-1", upperBoundMicros: 40 },
      { id: "task-2", upperBoundMicros: 40 },
      { id: "task-3", upperBoundMicros: null },
      { id: "task-4", upperBoundMicros: 20 },
    ],
    ...overrides,
  };
}

test("plans ordered hard bounds without exceeding settled plus pending plus selected", () => {
  const original = input();
  const plan = budget(original);

  assert.deepEqual(plan, {
    status: "ready",
    capMicros: 100,
    settledMicros: 20,
    pendingMicros: 10,
    committedMicros: 30,
    plannedMicros: 60,
    upperBoundMicros: 90,
    remainingMicros: 10,
    dispatch: [
      { id: "task-1", upperBoundMicros: 40 },
      { id: "task-4", upperBoundMicros: 20 },
    ],
    held: [
      { id: "task-2", reason: "cap_exceeded" },
      { id: "task-3", reason: "missing_upper_bound" },
    ],
  });
  assert.equal(
    plan.committedMicros! + plan.plannedMicros,
    plan.upperBoundMicros,
  );
  assert.ok(plan.upperBoundMicros! <= plan.capMicros);
  assert.equal((original.items as unknown[]).length, 4);
});

test("unknown settled or pending amounts block the entire batch", () => {
  for (const unknownAmount of [
    input({ settledMicros: null }),
    input({ pendingMicros: null }),
  ]) {
    const plan = budget(unknownAmount);
    assert.equal(plan.status, "blocked");
    assert.deepEqual(plan.dispatch, []);
    assert.equal(plan.committedMicros, null);
    assert.equal(plan.upperBoundMicros, null);
    assert.equal(plan.remainingMicros, null);
    assert.ok(plan.held.every((item) => item.reason === "unknown_commitments"));
  }
});

test("blocks dispatch when known commitments already exceed the cap", () => {
  const plan = budget(
    input({ capMicros: 50, settledMicros: 40, pendingMicros: 11 }),
  );
  assert.equal(plan.status, "over_cap");
  assert.equal(plan.committedMicros, 51);
  assert.equal(plan.upperBoundMicros, 51);
  assert.deepEqual(plan.dispatch, []);
  assert.ok(plan.held.every((item) => item.reason === "commitments_over_cap"));
});

test("requires safe integer micro-USD amounts and never coerces values", () => {
  for (const capMicros of [
    -1,
    1.5,
    "100",
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(
      () => budget(input({ capMicros })),
      /nonnegative safe integer/,
    );
  }
  for (const settledMicros of [-1, 0.25, "20", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => budget(input({ settledMicros })),
      /nonnegative safe integer/,
    );
  }
  for (const upperBoundMicros of [-1, 3.2, "40", Number.MAX_SAFE_INTEGER + 1]) {
    const items = [{ id: "job", upperBoundMicros }];
    assert.throws(() => budget(input({ items })), /nonnegative safe integer/);
  }
});

test("rejects unbounded schemas, duplicate ids, and unsafe ids", () => {
  assert.throws(
    () => budget({ ...input(), note: "extra" }),
    /exactly these keys/,
  );
  assert.throws(
    () =>
      budget(
        input({
          items: [
            { id: "same", upperBoundMicros: 1 },
            { id: "same", upperBoundMicros: 2 },
          ],
        }),
      ),
    /unique ids/,
  );
  for (const id of ["../x", "https://host", "space here", "x".repeat(65)]) {
    assert.throws(
      () => budget(input({ items: [{ id, upperBoundMicros: 1 }] })),
      /safe identifier/,
    );
  }
});

test("rejects sparse item arrays and item objects with extra fields", () => {
  assert.throws(() => budget(input({ items: new Array(1) })), /dense array/);
  assert.throws(
    () =>
      budget(
        input({
          items: [{ id: "task", upperBoundMicros: 1, prompt: "private" }],
        }),
      ),
    /exactly these keys/,
  );
});

test("accepts an empty batch when existing commitments fit", () => {
  const plan = budget(input({ items: [] }));
  assert.equal(plan.status, "ready");
  assert.deepEqual(plan.dispatch, []);
  assert.equal(plan.remainingMicros, 70);
});

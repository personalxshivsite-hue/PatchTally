import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcile } from "../src/reconcile.js";

function input(
  providerCharges: Array<{ id: string; costMicros: number | null }>,
  localEstimates: Array<{ id: string; estimatedCostMicros: number | null }>,
): object {
  return { version: 1, providerCharges, localEstimates };
}

test("reconciles matching IDs and reports provider minus estimate", () => {
  const result = reconcile(
    input(
      [
        { id: "request-a", costMicros: 1_200 },
        { id: "request-b", costMicros: 500 },
      ],
      [
        { id: "request-a", estimatedCostMicros: 1_000 },
        { id: "request-b", estimatedCostMicros: 600 },
      ],
    ),
  );

  assert.equal(result.complete, true);
  assert.equal(result.commonIds, 2);
  assert.equal(result.comparableIds, 2);
  assert.equal(result.differingIds, 2);
  assert.equal(result.providerTotalMicros, 1_700);
  assert.equal(result.localEstimateTotalMicros, 1_600);
  assert.equal(result.comparableDifferenceMicros, 100);
  assert.deepEqual(result.issues, []);
});

test("deduplicates exact repeated records without double-counting", () => {
  const result = reconcile(
    input(
      [
        { id: "request-a", costMicros: 1_200 },
        { id: "request-a", costMicros: 1_200 },
      ],
      [{ id: "request-a", estimatedCostMicros: 1_000 }],
    ),
  );

  assert.equal(result.complete, true);
  assert.equal(result.providerRecords, 2);
  assert.equal(result.providerUniqueIds, 1);
  assert.equal(result.providerDuplicates, 1);
  assert.equal(result.providerTotalMicros, 1_200);
  assert.equal(result.comparableDifferenceMicros, 200);
  assert.ok(result.issues.includes("provider_duplicates"));
});

test("conflicting values for one ID are unknown and excluded from totals", () => {
  const result = reconcile(
    input(
      [
        { id: "request-a", costMicros: 1_000 },
        { id: "request-a", costMicros: 1_100 },
      ],
      [{ id: "request-a", estimatedCostMicros: 900 }],
    ),
  );

  assert.equal(result.complete, false);
  assert.equal(result.providerConflictIds, 1);
  assert.equal(result.conflictIds, 1);
  assert.equal(result.unknownProviderAmounts, 1);
  assert.equal(result.providerTotalMicros, null);
  assert.equal(result.localEstimateTotalMicros, 900);
  assert.equal(result.comparableIds, 0);
  assert.equal(result.comparableDifferenceMicros, null);
});

test("keeps unmatched IDs and unknown amounts visible in aggregate status", () => {
  const result = reconcile(
    input(
      [
        { id: "provider-only", costMicros: 100 },
        { id: "unknown-cost", costMicros: null },
      ],
      [
        { id: "local-only", estimatedCostMicros: 80 },
        { id: "unknown-cost", estimatedCostMicros: 70 },
      ],
    ),
  );

  assert.equal(result.complete, false);
  assert.equal(result.providerOnlyIds, 1);
  assert.equal(result.localOnlyIds, 1);
  assert.equal(result.commonIds, 1);
  assert.equal(result.comparableIds, 0);
  assert.equal(result.unknownProviderAmounts, 1);
  assert.equal(result.providerTotalMicros, null);
  assert.equal(result.localEstimateTotalMicros, 150);
  assert.equal(result.comparableDifferenceMicros, null);
  assert.ok(result.issues.includes("unmatched_provider_ids"));
  assert.ok(result.issues.includes("unmatched_local_ids"));
  assert.ok(result.issues.includes("unknown_provider_amounts"));
});

test("reports a safe known-side total when the other side has conflicts", () => {
  const result = reconcile(
    input(
      [
        { id: "x", costMicros: 10 },
        { id: "x", costMicros: 11 },
      ],
      [
        { id: "x", estimatedCostMicros: 5 },
        { id: "y", estimatedCostMicros: 8 },
      ],
    ),
  );

  assert.equal(result.providerTotalMicros, null);
  assert.equal(result.localEstimateTotalMicros, 13);
  assert.equal(result.conflictIds, 1);
  assert.equal(result.localOnlyIds, 1);
});

test("rejects invalid shape, unknown keys, unsafe IDs, and invalid amounts", () => {
  const valid = input([{ id: "safe-id", costMicros: 10 }], []);
  assert.throws(
    () => reconcile({ ...(valid as object), extra: true }),
    TypeError,
  );
  assert.throws(
    () => reconcile({ version: 2, providerCharges: [], localEstimates: [] }),
    TypeError,
  );
  assert.throws(
    () => reconcile(input([{ id: "../secret", costMicros: 10 }], [])),
    TypeError,
  );
  assert.throws(
    () =>
      reconcile(input([{ id: "x", costMicros: Number.MAX_SAFE_INTEGER }], [])),
    TypeError,
  );
  assert.throws(
    () => reconcile(input([{ id: "x", costMicros: -1 }], [])),
    TypeError,
  );
  assert.throws(
    () =>
      reconcile({
        version: 1,
        providerCharges: [],
        localEstimates: [],
        note: "secret",
      }),
    TypeError,
  );
});

test("rejects sparse arrays, accessor fields, and record overflow", () => {
  const sparse = new Array(1);
  assert.throws(() => reconcile(input(sparse as never, [])), TypeError);

  const accessorInput = { providerCharges: [], localEstimates: [] };
  Object.defineProperty(accessorInput, "version", {
    enumerable: true,
    get: () => 1,
  });
  assert.throws(() => reconcile(accessorInput), TypeError);

  assert.throws(
    () =>
      reconcile({
        version: 1,
        providerCharges: Array.from({ length: 10_001 }, () => ({
          id: "x",
          costMicros: 1,
        })),
        localEstimates: [],
      }),
    TypeError,
  );
});

test("sum overflow becomes unknown instead of an imprecise number", () => {
  const charges = Array.from({ length: 10 }, (_, index) => ({
    id: `id-${index}`,
    costMicros: 1_000_000_000_000_000,
  }));
  const estimates = charges.map(({ id }) => ({ id, estimatedCostMicros: 0 }));
  const result = reconcile(input(charges, estimates));

  assert.equal(result.complete, false);
  assert.equal(result.providerTotalMicros, null);
  assert.equal(result.localEstimateTotalMicros, 0);
  assert.equal(result.comparableDifferenceMicros, null);
  assert.ok(result.issues.includes("aggregate_overflow"));
});

test("empty input is valid but cannot be called a complete reconciliation", () => {
  const result = reconcile(input([], []));

  assert.equal(result.complete, false);
  assert.equal(result.providerTotalMicros, 0);
  assert.equal(result.localEstimateTotalMicros, 0);
  assert.equal(result.comparableDifferenceMicros, null);
  assert.deepEqual(result.issues, ["no_records"]);
});

test("returns aggregates only and does not echo request IDs", () => {
  const secret = "sensitive-request-id";
  const result = reconcile(
    input(
      [{ id: secret, costMicros: 10 }],
      [{ id: secret, estimatedCostMicros: 8 }],
    ),
  );

  assert.equal(JSON.stringify(result).includes(secret), false);
});

test("net difference is independent of intermediate overflow", () => {
  const ids = Array.from({ length: 20 }, (_, i) => i);
  const run = (order: number[]) =>
    reconcile({
      version: 1,
      providerCharges: order.map((i) => ({
        id: String(i),
        costMicros: i < 10 ? 1e15 : 0,
      })),
      localEstimates: order.map((i) => ({
        id: String(i),
        estimatedCostMicros: i < 10 ? 0 : 1e15,
      })),
    });
  assert.equal(run(ids).comparableDifferenceMicros, 0);
  assert.deepEqual(run(ids), run(ids.sort((a, b) => (a % 10) - (b % 10))));
});

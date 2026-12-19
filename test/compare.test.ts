import test from "node:test";
import assert from "node:assert/strict";
import { compare } from "../src/compare.js";
import type { Attempt, Pair, Study } from "../src/types.js";

const attempt = (
  costMicros: number | null,
  reviewSeconds: number | null,
  tokens: number | null,
): Attempt => ({
  costMicros,
  reviewSeconds,
  tokens,
});

function study(tasks: Pair[]): Study {
  return {
    version: 1,
    synthetic: true,
    commit: "abc123",
    evaluator: "test evaluator",
    environment: "test environment",
    baseline: "baseline",
    candidate: "candidate",
    tasks,
  };
}

function pair(
  id: string,
  baselineStatus: Pair["baseline"]["status"],
  candidateStatus: Pair["candidate"]["status"],
  baselineAttempts: Attempt[],
  candidateAttempts: Attempt[],
): Pair {
  return {
    id,
    baseline: { status: baselineStatus, attempts: baselineAttempts },
    candidate: { status: candidateStatus, attempts: candidateAttempts },
  };
}

test("aggregates every attempt and permits review only when cost drops without quality or review loss", () => {
  const report = compare(
    study([
      pair(
        "a",
        "accepted",
        "accepted",
        [attempt(100, 20, 1000), attempt(50, 5, 500)],
        [attempt(80, 20, 800)],
      ),
      pair(
        "b",
        "failed",
        "accepted",
        [attempt(100, 10, 900)],
        [attempt(90, 10, 850), attempt(30, 2, 100)],
      ),
    ]),
  );

  assert.equal(report.baseline.attempts, 3);
  assert.equal(report.candidate.attempts, 3);
  assert.equal(report.baseline.costMicros, 250);
  assert.equal(report.candidate.costMicros, 200);
  assert.equal(report.baseline.reviewSeconds, 35);
  assert.equal(report.candidate.reviewSeconds, 32);
  assert.equal(report.baseline.accepted, 1);
  assert.equal(report.candidate.accepted, 2);
  assert.equal(report.gains, 1);
  assert.equal(report.verdict, "review");
});

test("rejects an explicit regression and candidate critical finding", () => {
  const regression = compare(
    study([
      pair(
        "a",
        "accepted",
        "failed",
        [attempt(100, 10, 100)],
        [attempt(50, 5, 50)],
      ),
    ]),
  );
  assert.equal(regression.verdict, "reject");
  assert.equal(regression.regressions, 1);

  const critical = compare(
    study([
      pair(
        "a",
        "accepted",
        "critical",
        [attempt(100, 10, 100)],
        [attempt(50, 5, 50)],
      ),
    ]),
  );
  assert.equal(critical.verdict, "reject");
  assert.equal(critical.candidate.critical, 1);
});

test("incomplete runs or missing required measurements are inconclusive", () => {
  const incomplete = compare(
    study([
      pair(
        "a",
        "accepted",
        "incomplete",
        [attempt(100, 10, 100)],
        [attempt(50, 5, 50)],
      ),
    ]),
  );
  assert.equal(incomplete.verdict, "inconclusive");

  const incompleteWithoutAttempts = compare(
    study([pair("a", "accepted", "incomplete", [attempt(100, 10, 100)], [])]),
  );
  assert.equal(incompleteWithoutAttempts.candidate.costMicros, null);
  assert.equal(incompleteWithoutAttempts.candidate.reviewSeconds, null);
  assert.equal(incompleteWithoutAttempts.verdict, "inconclusive");

  const missing = compare(
    study([
      pair(
        "a",
        "accepted",
        "accepted",
        [attempt(100, 10, 100)],
        [attempt(null, 5, 50)],
      ),
    ]),
  );
  assert.equal(missing.candidate.costMicros, null);
  assert.equal(missing.verdict, "inconclusive");
});

test("nulls and numeric overflow remain unknown, and no improvement is inconclusive", () => {
  const overflow = compare(
    study([
      pair(
        "a",
        "accepted",
        "accepted",
        [attempt(Number.MAX_SAFE_INTEGER, 10, 100)],
        [attempt(1, 10, 50)],
      ),
      pair(
        "b",
        "failed",
        "failed",
        [attempt(1, 10, 100)],
        [attempt(1, 10, 50)],
      ),
    ]),
  );
  assert.equal(overflow.baseline.costMicros, null);
  assert.equal(overflow.verdict, "inconclusive");

  const same = compare(
    study([
      pair(
        "a",
        "accepted",
        "accepted",
        [attempt(100, 10, null)],
        [attempt(100, 10, null)],
      ),
    ]),
  );
  assert.equal(same.baseline.tokens, null);
  assert.equal(same.verdict, "inconclusive");
});

test("empty studies are inconclusive", () => {
  assert.equal(compare(study([])).verdict, "inconclusive");
});

test("zero accepted candidate cannot be reviewed and incomplete baseline is not counted as a gain", () => {
  const report = compare(
    study([
      pair(
        "a",
        "failed",
        "failed",
        [attempt(100, 10, 100)],
        [attempt(50, 5, 50)],
      ),
      pair(
        "b",
        "incomplete",
        "accepted",
        [attempt(100, 10, 100)],
        [attempt(50, 5, 50)],
      ),
    ]),
  );
  assert.equal(report.candidate.accepted, 1);
  assert.equal(report.gains, 0);

  const noAccepted = compare(
    study([
      pair(
        "a",
        "failed",
        "failed",
        [attempt(100, 10, 100)],
        [attempt(50, 5, 50)],
      ),
    ]),
  );
  assert.equal(noAccepted.verdict, "inconclusive");
});

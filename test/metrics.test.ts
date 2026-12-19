import test from "node:test";
import assert from "node:assert/strict";
import type { Observation } from "../src/analysis-types.js";
import { summarize } from "../src/metrics.js";

function agent(label: string, ...results: Observation[]) {
  return { label, requested: "model-" + label, results };
}

function obs(
  elapsedMs: number | null,
  tokens: number | null,
  status: Observation["status"] = "accepted",
): Observation {
  return { elapsedMs, tokens, status };
}

test("counts finished failures and compares each candidate to the same baseline in assignment order", () => {
  const baseline = agent(
    "base",
    obs(20, 3, "failed"),
    obs(2, 1),
    obs(8, 1),
    obs(3, 1),
  );
  const original = structuredClone(baseline);
  const report = summarize(
    ["z", "a", "b", "c"],
    [
      baseline,
      agent("next", obs(10, 2), obs(12, 0, "failed"), obs(8, 1), obs(2, 1)),
      agent("last", obs(2, 1), obs(2, 1), obs(8, 1), obs(3, 1)),
    ],
    12,
  );
  assert.deepEqual(baseline, original);
  assert.equal(report.assigned, 12);
  assert.deepEqual(report.agents[0], {
    ...original,
    accepted: 3,
    failed: 1,
    incomplete: 0,
    totalMs: 33,
    meanMs: 8.25,
    medianMs: 5.5,
    tokens: 6,
  });
  assert.deepEqual(report.pairs[0], {
    candidate: "next",
    gains: 1,
    regressions: 1,
    faster: 2,
    slower: 1,
    tied: 1,
    timedPairs: 4,
    elapsedChangePct: (-1 / 33) * 100,
    tokenChangePct: (-2 / 6) * 100,
    largestEffect: {
      task: "z",
      deltaMs: -10,
      withoutTaskChangePct: (9 / 13) * 100,
    },
  });
  assert.equal(report.pairs[1].elapsedChangePct, (-18 / 33) * 100);
});

test("incomplete work suppresses totals but preserves complete paired outcomes", () => {
  const report = summarize(
    ["a", "b", "c"],
    [
      agent("base", obs(8, 1), obs(0, 2, "failed"), obs(3, 1)),
      agent(
        "other",
        obs(9, 4, "incomplete"),
        obs(1, 2),
        obs(null, null, "incomplete"),
      ),
    ],
    5,
  );
  assert.equal(report.calls, 5);
  assert.equal(report.assigned, 6);
  assert.equal(report.agents[0].medianMs, 3);
  const { totalMs, meanMs, medianMs, tokens, incomplete } = report.agents[1];
  assert.deepEqual(
    [totalMs, meanMs, medianMs, tokens, incomplete],
    [null, null, null, null, 2],
  );
  assert.deepEqual(report.pairs[0], {
    candidate: "other",
    gains: 1,
    regressions: 0,
    faster: 0,
    slower: 1,
    tied: 0,
    timedPairs: 1,
    elapsedChangePct: null,
    tokenChangePct: null,
    largestEffect: null,
  });
});

test("missing measurements suppress only their own metric", () => {
  const report = summarize(
    ["a"],
    [
      agent("base", obs(4, 2)),
      agent("untimed", obs(null, 3, "failed")),
      agent("unmetered", obs(8, null)),
    ],
    3,
  );
  const [untimed, unmetered] = report.pairs;
  assert.equal(untimed.regressions, 1);
  assert.equal(untimed.timedPairs, 0);
  assert.equal(untimed.elapsedChangePct, null);
  assert.equal(untimed.tokenChangePct, 50);
  assert.equal(report.agents[2].tokens, null);
  assert.equal(unmetered.tokenChangePct, null);
  assert.equal(unmetered.elapsedChangePct, 100);
  assert.deepEqual(unmetered.largestEffect, {
    task: "a",
    deltaMs: 4,
    withoutTaskChangePct: null,
  });
});

test("zero measurements are observed but zero denominators have no percent change", () => {
  const report = summarize(
    ["a"],
    [agent("base", obs(0, 0)), agent("other", obs(0, 1))],
    2,
  );
  assert.equal(report.agents[0].medianMs, 0);
  assert.equal(report.pairs[0].tied, 1);
  assert.equal(report.pairs[0].elapsedChangePct, null);
  assert.equal(report.pairs[0].tokenChangePct, null);
});

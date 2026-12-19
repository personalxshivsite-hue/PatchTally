import assert from "node:assert/strict";
import test from "node:test";
import { html } from "../src/html.js";
import type { Report } from "../src/types.js";

const report: Report = {
  study: {
    version: 1,
    synthetic: true,
    commit: "commit-secret-1234",
    evaluator: "evaluator-private",
    environment: "host-private",
    baseline: "model-baseline-private",
    candidate: "model-candidate-private",
    tasks: [
      {
        id: "task-private-01",
        baseline: {
          status: "accepted",
          attempts: [{ costMicros: 125000, reviewSeconds: 59, tokens: 1000 }],
        },
        candidate: {
          status: "critical",
          attempts: [{ costMicros: 250000, reviewSeconds: 3723, tokens: 2000 }],
        },
      },
      {
        id: "task-private-02",
        baseline: { status: "failed", attempts: [] },
        candidate: {
          status: "accepted",
          attempts: [{ costMicros: null, reviewSeconds: null, tokens: null }],
        },
      },
    ],
  },
  baseline: {
    accepted: 1,
    critical: 0,
    incomplete: 0,
    attempts: 2,
    costMicros: 125000,
    reviewSeconds: 59,
    tokens: 1000,
    costPerAcceptedMicros: 125000,
  },
  candidate: {
    accepted: 1,
    critical: 1,
    incomplete: 0,
    attempts: 2,
    costMicros: 250000,
    reviewSeconds: 3723,
    tokens: 2000,
    costPerAcceptedMicros: 250000,
  },
  regressions: 1,
  gains: 1,
  verdict: "reject",
  reasons: ["A private reason containing host details"],
};

test("renders paired outcomes and resource accounting", () => {
  const output = html(report);

  assert.match(output, /PatchTally/);
  assert.match(output, /Pair 01/);
  assert.match(output, /Accepted/);
  assert.match(output, /Critical/);
  assert.match(output, /Resource accounting/);
  assert.match(output, /\$0\.125/);
  assert.match(output, /1h 02m 03s/);
  assert.match(output, /Reject candidate/);
});

test("omits identifying fields and emits a static self-contained document", () => {
  const output = html(report);

  for (const privateValue of [
    "commit-secret-1234",
    "evaluator-private",
    "host-private",
    "model-baseline-private",
    "model-candidate-private",
    "task-private-01",
    "host details",
  ]) {
    assert.equal(
      output.includes(privateValue),
      false,
      `unexpected private value: ${privateValue}`,
    );
  }
  assert.match(output, /^<!doctype html>/i);
  assert.doesNotMatch(output, /<script\b/i);
  assert.doesNotMatch(output, /\b(?:src|href)="https?:/i);
  assert.match(output, /identifiers omitted/);
});

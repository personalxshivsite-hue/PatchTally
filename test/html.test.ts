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
          attempts: [
            { costMicros: 250000, reviewSeconds: 3723, tokens: 2000 },
            { costMicros: 125000, reviewSeconds: 30, tokens: 500 },
          ],
        },
      },
      {
        id: "task-private-02",
        baseline: { status: "failed", attempts: [] },
        candidate: {
          status: "accepted",
          attempts: [{ costMicros: 0, reviewSeconds: null, tokens: null }],
        },
      },
    ],
  },
  baseline: {
    accepted: 1,
    critical: 0,
    incomplete: 0,
    attempts: 1,
    costMicros: 125000,
    reviewSeconds: 59,
    tokens: 1000,
    costPerAcceptedMicros: 125000,
  },
  candidate: {
    accepted: 1,
    critical: 1,
    incomplete: 0,
    attempts: 3,
    costMicros: 375000,
    reviewSeconds: 3753,
    tokens: 2500,
    costPerAcceptedMicros: 375000,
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
  assert.match(output, /\+\$0\.25/);
  assert.match(output, /\$0\.375/);
  assert.match(output, /2 attempts · retries included/);
  assert.match(output, /1h 02m 33s/);
  assert.match(output, /Reject candidate/);
});

test("marks partial and absent per-task costs without treating unknown as zero", () => {
  const unknownReport: Report = {
    ...report,
    study: {
      ...report.study,
      tasks: report.study.tasks.map((pair, index) =>
        index === 0
          ? {
              ...pair,
              candidate: {
                ...pair.candidate,
                attempts: [
                  { costMicros: 250000, reviewSeconds: 3723, tokens: 2000 },
                  { costMicros: null, reviewSeconds: 30, tokens: 500 },
                ],
              },
            }
          : {
              ...pair,
              candidate: {
                ...pair.candidate,
                attempts: [
                  { costMicros: null, reviewSeconds: null, tokens: null },
                ],
              },
            },
      ),
    },
    candidate: {
      ...report.candidate,
      costMicros: null,
      costPerAcceptedMicros: null,
    },
  };
  const output = html(unknownReport);

  assert.match(output, /Unavailable/);
  assert.match(output, /Partial · \$0\.25/);
  assert.match(output, /Known for 1 of 2 attempts/);
  assert.match(output, /Unknown/);
  assert.match(output, /No attempts/);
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

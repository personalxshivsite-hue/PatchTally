import assert from 'node:assert/strict';

const fixedNow = Date.parse('2025-01-01T00:00:00.000Z');

// A deliberately incomplete reference implementation and a fixed implementation.
// These are ordinary JavaScript examples, not coding-model outputs.
const baselineParser = (value) => {
  const seconds = Number(value);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
};

const candidateParser = (value, nowMs) => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);

  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) return null;
  return Math.max(0, dateMs - nowMs);
};

const cases = [
  { id: 'retry-after-seconds', value: '4', expectedMs: 4000 },
  {
    id: 'retry-after-http-date',
    value: new Date(fixedNow + 5000).toUTCString(),
    expectedMs: 5000,
  },
  { id: 'retry-after-negative', value: '-3', expectedMs: 0 },
];

function evaluate(parser, testCase) {
  try {
    assert.equal(parser(testCase.value, fixedNow), testCase.expectedMs);
    return 'accepted';
  } catch {
    return 'failed';
  }
}

const emptyAttempt = () => ({ costMicros: null, reviewSeconds: null, tokens: null });

const study = {
  version: 1,
  synthetic: true,
  commit: 'uncommitted-example',
  evaluator: 'node-assert',
  environment: `${process.version}-${process.platform}-${process.arch}`,
  baseline: 'original-parser',
  candidate: 'fixed-parser',
  tasks: cases.map((testCase) => ({
    id: testCase.id,
    baseline: {
      status: evaluate(baselineParser, testCase),
      attempts: [emptyAttempt()],
    },
    candidate: {
      status: evaluate(candidateParser, testCase),
      attempts: [emptyAttempt()],
    },
  })),
};

process.stdout.write(`${JSON.stringify(study, null, 2)}\n`);

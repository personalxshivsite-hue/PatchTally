import assert from "node:assert/strict";
import test from "node:test";
import { validate } from "../src/validate.js";

function makeRun(
  status = "accepted",
  attempts: unknown[] = [
    {
      costMicros: 1_200,
      reviewSeconds: 8,
      tokens: 4_200,
    },
  ],
): Record<string, unknown> {
  return { status, attempts };
}

function makeTask(id = "task-001"): Record<string, unknown> {
  return {
    id,
    baseline: makeRun(),
    candidate: makeRun("incomplete", []),
  };
}

function makeStudy(tasks: unknown[] = [makeTask()]): Record<string, unknown> {
  return {
    version: 1,
    synthetic: true,
    commit: "a1b2c3d4",
    evaluator: "patchtally-v1",
    environment: "linux-node22",
    baseline: "model-a",
    candidate: "model-b",
    tasks,
  };
}

test("accepts a valid study and returns a fresh allowlisted copy", () => {
  const input = makeStudy();
  const output = validate(input);

  assert.deepEqual(output, input);
  assert.notStrictEqual(output, input);
  assert.notStrictEqual(output.tasks, input.tasks as unknown[]);
  assert.notStrictEqual(output.tasks[0], (input.tasks as unknown[])[0]);
});

test("allows empty attempts only for incomplete runs", () => {
  const task = makeTask();
  (task as { baseline: Record<string, unknown> }).baseline = makeRun(
    "incomplete",
    [],
  );
  assert.equal(
    validate(makeStudy([task])).tasks[0].baseline.attempts.length,
    0,
  );

  const invalidTask = makeTask();
  (invalidTask as { baseline: Record<string, unknown> }).baseline = makeRun(
    "accepted",
    [],
  );
  assert.throws(() => validate(makeStudy([invalidTask])), /nonempty/);
});

test("rejects unknown keys at every object level", () => {
  assert.throws(
    () => validate({ ...makeStudy(), prompt: "private" }),
    /exactly these keys/,
  );

  const task = makeTask();
  (task as { notes: string }).notes = "free text";
  assert.throws(() => validate(makeStudy([task])), /exactly these keys/);

  const taskWithExtraRunKey = makeTask();
  (taskWithExtraRunKey as { baseline: Record<string, unknown> }).baseline = {
    ...makeRun(),
    command: "secret",
  };
  assert.throws(
    () => validate(makeStudy([taskWithExtraRunKey])),
    /exactly these keys/,
  );

  const taskWithExtraAttemptKey = makeTask();
  const baseline = taskWithExtraAttemptKey.baseline as Record<string, unknown>;
  baseline.attempts = [
    { costMicros: 1, reviewSeconds: 2, tokens: 3, prompt: "private" },
  ];
  assert.throws(
    () => validate(makeStudy([taskWithExtraAttemptKey])),
    /exactly these keys/,
  );
});

test("rejects unsafe or oversized identifiers", () => {
  for (const id of [
    "",
    "../private",
    "C:\\Users\\me",
    "https://example.test",
    "<script>",
    "has space",
    "x".repeat(65),
  ]) {
    assert.throws(() => validate(makeStudy([makeTask(id)])), /safe identifier/);
  }

  assert.throws(
    () => validate({ ...makeStudy(), commit: "../secret" }),
    /safe identifier/,
  );
});

test("requires unique task ids and valid study version", () => {
  assert.throws(
    () => validate(makeStudy([makeTask("same"), makeTask("same")])),
    /unique ids/,
  );
  assert.throws(() => validate({ ...makeStudy(), version: 2 }), /version/);
});

test("rejects invalid metric values and non-incomplete runs without attempts", () => {
  const badValues: unknown[] = [
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ];
  for (const bad of badValues) {
    const task = makeTask();
    const baseline = task.baseline as Record<string, unknown>;
    baseline.attempts = [{ costMicros: bad, reviewSeconds: 2, tokens: 3 }];
    assert.throws(
      () => validate(makeStudy([task])),
      /nonnegative safe integer/,
    );
  }

  const task = makeTask();
  const baseline = task.baseline as Record<string, unknown>;
  baseline.attempts = [
    { costMicros: 1_000_000_000_000_001, reviewSeconds: 2, tokens: 3 },
  ];
  assert.throws(() => validate(makeStudy([task])), /no greater than/);
});

test("enforces task, per-run attempt, and total attempt limits", () => {
  assert.throws(
    () =>
      validate(
        makeStudy(
          Array.from({ length: 1_001 }, (_, index) =>
            makeTask(`task-${index}`),
          ),
        ),
      ),
    /at most 1000/,
  );

  const manyAttemptsTask = makeTask();
  (manyAttemptsTask as { baseline: Record<string, unknown> }).baseline =
    makeRun(
      "accepted",
      Array.from({ length: 101 }, () => ({
        costMicros: null,
        reviewSeconds: null,
        tokens: null,
      })),
    );
  assert.throws(
    () => validate(makeStudy([manyAttemptsTask])),
    /at most 100 items/,
  );

  const tooManyTotal = Array.from({ length: 51 }, (_, index) => {
    const task = makeTask(`task-${index}`);
    const attempts = Array.from({ length: 100 }, () => ({
      costMicros: null,
      reviewSeconds: null,
      tokens: null,
    }));
    (task as { baseline: Record<string, unknown> }).baseline = makeRun(
      "accepted",
      attempts,
    );
    (task as { candidate: Record<string, unknown> }).candidate = makeRun(
      "accepted",
      attempts,
    );
    return task;
  });
  assert.throws(
    () => validate(makeStudy(tooManyTotal)),
    /no more than 10000 attempts/,
  );
});

test("rejects sparse arrays and arrays with extra properties", () => {
  const sparse = new Array(1);
  assert.throws(() => validate(makeStudy(sparse)), /dense array/);

  const tasks = [makeTask()];
  Object.assign(tasks, { extra: true });
  assert.throws(() => validate(makeStudy(tasks)), /dense array/);
});

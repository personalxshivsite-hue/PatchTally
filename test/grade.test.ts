import test from "node:test";
import assert from "node:assert/strict";
import { grade, tasks } from "../src/grade.js";

test("the five fixed JavaScript traces have the independently checked outputs", () => {
  const expected: Record<string, string> = {
    "js-default-nullish": "334",
    "js-map-parseint": "10,NaN,1",
    "js-sparse-map": "3|false|4",
    "js-short-circuit-increments": "2|4|4",
    "js-microtask-order": "spq",
  };

  assert.equal(tasks.length, 5);
  for (const [id, output] of Object.entries(expected)) {
    assert.equal(grade(id, output), true, `${id} should accept ${output}`);
    assert.equal(
      grade(id, `${output}\n`),
      false,
      `${id} should reject whitespace`,
    );
    assert.equal(
      grade(id, `${output}x`),
      false,
      `${id} should reject extra text`,
    );
  }
});

test("unknown ids and incorrect answers are rejected", () => {
  assert.equal(grade("unknown-task", "334"), false);
  assert.equal(grade("js-default-nullish", "344"), false);
});

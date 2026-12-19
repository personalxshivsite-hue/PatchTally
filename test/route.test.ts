import assert from "node:assert/strict";
import test from "node:test";
import { route } from "../src/route.js";

test("routes each explicit task class deterministically", () => {
  assert.deepEqual(route({ taskClass: "exploration" }), {
    model: "gpt-6-luna",
    effort: "high",
  });
  assert.deepEqual(route({ taskClass: "routine" }), {
    model: "gpt-6-luna",
    effort: "high",
  });
  assert.deepEqual(route({ taskClass: "implementation" }), {
    model: "gpt-6-sol",
    effort: "high",
  });
  assert.deepEqual(route({ taskClass: "complex" }), {
    model: "gpt-6-astra",
    effort: "high",
  });
  assert.deepEqual(route({ taskClass: "architecture" }), {
    model: "gpt-6-astra",
    effort: "xhigh",
  });
});

test("an exact-class rule overrides only the selected default", () => {
  assert.deepEqual(
    route({
      taskClass: "implementation",
      rules: {
        implementation: { model: "gpt-6-astra", effort: "xhigh" },
        routine: { model: "gpt-6-luna", effort: "high" },
      },
    }),
    { model: "gpt-6-astra", effort: "xhigh" },
  );
});

test("rejects missing or unsupported task classes", () => {
  assert.throws(() => route({}), /taskClass/);
  assert.throws(() => route({ taskClass: "other" }), /taskClass/);
});

test("rejects unknown top-level and rule keys", () => {
  assert.throws(() => route({ taskClass: "routine", fallback: true }), /key/);
  assert.throws(
    () => route({ taskClass: "routine", rules: { other: {} } }),
    /key/,
  );
  assert.throws(
    () =>
      route({
        taskClass: "routine",
        rules: { routine: { model: "gpt-6-luna", effort: "high", note: "x" } },
      }),
    /key/,
  );
});

test("rejects models and efforts outside the allowlists", () => {
  assert.throws(
    () =>
      route({
        taskClass: "routine",
        rules: { routine: { model: "gpt-6-other", effort: "high" } },
      }),
    /model/,
  );
  assert.throws(
    () =>
      route({
        taskClass: "routine",
        rules: { routine: { model: "gpt-6-luna", effort: "low" } },
      }),
    /effort/,
  );
});

test("rejects non-plain objects and accessors", () => {
  assert.throws(() => route([]), /plain object/);
  assert.throws(() => route(new Date()), /plain object/);
  const input = Object.defineProperty({}, "taskClass", {
    enumerable: true,
    get: () => "routine",
  });
  assert.throws(() => route(input), /data properties/);
});

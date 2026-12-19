import assert from "node:assert/strict";
import test from "node:test";
import { copilot, cursor } from "../src/providers/editor.js";

test("Copilot builds a silent prompt call with a single safe model argument", () => {
  const prompt = 'print this literally: "a; b"\nno shell parsing';
  assert.deepEqual(copilot.build(prompt, "claude-sonnet-4"), {
    command: "copilot",
    args: ["--prompt", prompt, "--silent", "--model", "claude-sonnet-4"],
  });
  assert.deepEqual(copilot.build("plain prompt"), {
    command: "copilot",
    args: ["--prompt", "plain prompt", "--silent"],
  });
  assert.deepEqual(copilot.parse("  answer\n"), {
    answer: "answer",
    tokens: null,
  });
});

test("Cursor uses print mode and leaves CLI permissions at their defaults", () => {
  const prompt = "Review this code; do not execute shell commands";
  const invocation = cursor.build(prompt, "claude-4-sonnet");
  assert.deepEqual(invocation, {
    command: "agent",
    args: ["-p", prompt, "--model", "claude-4-sonnet"],
  });
  assert.equal(invocation.args.includes("--force"), false);
  assert.equal(invocation.args.includes("--trust"), false);
  assert.deepEqual(cursor.parse(" first line\nsecond line \n"), {
    answer: "first line\nsecond line",
    tokens: null,
  });
});

test("both adapters reject model values that could add CLI flags", () => {
  assert.throws(() => copilot.build("prompt", "--allow-all-tools"), /model/);
  assert.throws(() => cursor.build("prompt", "model name"), /model/);
});

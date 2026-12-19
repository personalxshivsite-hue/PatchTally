import assert from "node:assert/strict";
import test from "node:test";
import { opencode, qwen } from "../src/providers/open.js";

test("OpenCode builds a documented run command with one prompt argument", () => {
  assert.deepEqual(opencode.build("fix it", "openai/gpt-5"), {
    command: "opencode",
    args: ["run", "--model", "openai/gpt-5", "fix it"],
  });
  assert.deepEqual(opencode.build("fix it"), {
    command: "opencode",
    args: ["run", "fix it"],
  });
});

test("OpenCode parser returns plain reply and does not invent usage", () => {
  assert.deepEqual(opencode.parse("  fixed\n"), {
    answer: "fixed",
    tokens: null,
  });
  assert.throws(() => opencode.parse(" \n"), /no answer/);
});

test("Qwen Code builds headless JSON mode and sends prompt on stdin", () => {
  assert.deepEqual(qwen.build("fix it", "qwen3-coder-plus"), {
    command: "qwen",
    args: ["--output-format", "json", "--model", "qwen3-coder-plus"],
    stdin: "fix it",
  });
});

test("Qwen Code reads the single successful result and reported tokens", () => {
  const stdout = JSON.stringify([
    { type: "system", subtype: "session_start" },
    {
      type: "assistant",
      message: { content: [{ type: "text", text: "done" }] },
    },
    {
      type: "result",
      subtype: "success",
      is_error: false,
      terminal_reason: "completed",
      result: "done",
      usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
    },
  ]);
  assert.deepEqual(qwen.parse(stdout), { answer: "done", tokens: 25 });
});

test("Qwen Code leaves missing token counts unknown and rejects bad terminals", () => {
  const missingUsage = JSON.stringify([
    { type: "result", subtype: "success", is_error: false, result: "done" },
  ]);
  assert.deepEqual(qwen.parse(missingUsage), { answer: "done", tokens: null });
  assert.throws(
    () =>
      qwen.parse(
        JSON.stringify([
          { type: "result", subtype: "success", is_error: false, result: "" },
        ]),
      ),
    /usable answer/,
  );
  assert.throws(
    () =>
      qwen.parse(
        JSON.stringify([
          {
            type: "result",
            subtype: "success",
            is_error: false,
            terminal_reason: "max_tokens",
            result: "truncated",
          },
        ]),
      ),
    /usable answer/,
  );
});

test("builders reject malformed model identifiers and prompts", () => {
  assert.throws(() => opencode.build("fix it", "--auto"), /model/);
  assert.throws(() => qwen.build("fix it", "qwen model"), /model/);
  assert.throws(() => opencode.build(""), /prompt/);
  assert.throws(() => qwen.build("bad\0prompt"), /prompt/);
});

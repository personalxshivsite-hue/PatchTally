import test from "node:test";
import assert from "node:assert/strict";
import { claude, gemini } from "../src/providers/google.js";

test("Claude builds a one-shot JSON invocation with tools and persistence disabled", () => {
  assert.deepEqual(claude.build("give exact output", "sonnet"), {
    command: "claude",
    args: [
      "--print",
      "--output-format",
      "json",
      "--tools",
      "",
      "--no-session-persistence",
      "--model",
      "sonnet",
      "give exact output",
    ],
  });
  assert.deepEqual(claude.build("-prompt"), {
    command: "claude",
    args: [
      "--print",
      "--output-format",
      "json",
      "--tools",
      "",
      "--no-session-persistence",
      "-prompt",
    ],
  });
});

test("Claude parses exact result and complete usage, rejecting errors and invalid counts", () => {
  assert.deepEqual(
    claude.parse(
      JSON.stringify({
        type: "result",
        result: "334",
        usage: {
          input_tokens: 12,
          output_tokens: 3,
          cache_creation_input_tokens: 4,
          cache_read_input_tokens: 5,
        },
      }),
    ),
    { answer: "334", tokens: 24 },
  );
  assert.deepEqual(
    claude.parse(
      JSON.stringify({
        is_error: true,
        result: "334",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    ),
    { answer: "", tokens: 2 },
  );
  assert.equal(
    claude.parse('{"result":"x","usage":{"input_tokens":-1,"output_tokens":1}}')
      .tokens,
    null,
  );
  assert.deepEqual(claude.parse("not-json"), { answer: "", tokens: null });
});

test("Gemini uses headless JSON and read-only plan mode", () => {
  assert.deepEqual(gemini.build("answer", "gemini-2.5-flash"), {
    command: "gemini",
    args: [
      "--prompt",
      "answer",
      "--output-format",
      "json",
      "--approval-mode",
      "plan",
      "--model",
      "gemini-2.5-flash",
    ],
  });
  assert.equal(gemini.build("hello").command, "gemini");
});

test("Gemini parses response and per-model token totals without accepting bad output", () => {
  assert.deepEqual(
    gemini.parse(
      JSON.stringify({
        response: "spq",
        stats: {
          models: {
            first: { tokens: { prompt: 10, candidates: 2, total: 12 } },
            second: { api: { totalTokens: 7 } },
          },
        },
      }),
    ),
    { answer: "spq", tokens: 19 },
  );
  assert.deepEqual(
    gemini.parse(
      '{"response":"ok","stats":{"models":{"m":{"tokens":{"total":-1}}}}}',
    ),
    {
      answer: "ok",
      tokens: null,
    },
  );
  assert.deepEqual(
    gemini.parse('{"response":"x","error":{"message":"failed"}}'),
    {
      answer: "",
      tokens: null,
    },
  );
  assert.deepEqual(gemini.parse("not-json"), { answer: "", tokens: null });
});

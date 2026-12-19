import assert from "node:assert/strict";
import { test } from "node:test";
import { grok } from "../src/providers/grok.js";

test("builds documented Grok Build headless argv without a live call", () => {
  const call = grok.build("Compute 6 * 7", "grok-4.6");
  assert.equal(call.command, "grok");
  assert.deepEqual(call.args, [
    "-m",
    "grok-4.6",
    "-p",
    "Compute 6 * 7",
    "--output-format",
    "json",
    "--no-auto-update",
    "--no-subagents",
    "--tools",
    "read_file,grep,list_dir",
  ]);
  assert.equal(call.stdin, undefined);
});

test("omits the optional model argument when not supplied", () => {
  const call = grok.build("hello");
  assert.deepEqual(call.args.slice(0, 2), ["-p", "hello"]);
});

test("parses answer and exact total usage including cached tokens", () => {
  const result = grok.parse(
    JSON.stringify({
      text: "42",
      stopReason: "end_turn",
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 20,
        cache_creation_input_tokens: 2,
        output_tokens: 5,
        reasoning_tokens: 3,
        total_tokens: 37,
      },
    }),
  );
  assert.deepEqual(result, { answer: "42", tokens: 37 });
});

test("derives total only when all documented usage buckets are present", () => {
  const result = grok.parse(
    JSON.stringify({
      text: "done",
      stopReason: "end_turn",
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 20,
        cache_creation_input_tokens: 2,
        output_tokens: 5,
      },
    }),
  );
  assert.equal(result.tokens, 37);

  const partial = grok.parse(
    JSON.stringify({
      text: "done",
      stopReason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
  );
  assert.equal(partial.tokens, null);
});

test("unknown, inconsistent, incomplete, or overflowing usage stays unknown", () => {
  const inconsistent = grok.parse(
    JSON.stringify({
      text: "done",
      stopReason: "end_turn",
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 2,
        cache_creation_input_tokens: 0,
        output_tokens: 3,
        total_tokens: 99,
      },
    }),
  );
  assert.equal(inconsistent.tokens, null);

  const incomplete = grok.parse(
    JSON.stringify({
      text: "done",
      stopReason: "end_turn",
      usage_is_incomplete: true,
      usage: { total_tokens: 10 },
    }),
  );
  assert.equal(incomplete.tokens, null);

  const overflow = grok.parse(
    JSON.stringify({
      text: "done",
      stopReason: "end_turn",
      usage: {
        input_tokens: Number.MAX_SAFE_INTEGER,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 1,
        output_tokens: 1,
      },
    }),
  );
  assert.equal(overflow.tokens, null);
});

test("rejects errors, incomplete stops, missing text, and malformed JSON", () => {
  assert.throws(
    () => grok.parse(JSON.stringify({ type: "error", message: "private" })),
    /did not complete a turn/,
  );
  assert.throws(
    () =>
      grok.parse(JSON.stringify({ text: "partial", stopReason: "max_tokens" })),
    /did not complete a turn/,
  );
  assert.throws(
    () => grok.parse(JSON.stringify({ stopReason: "end_turn" })),
    /did not complete a turn/,
  );
  assert.throws(() => grok.parse("not-json"), /did not return JSON/);
});

test("returns refusal text as a completed but gradeable answer", () => {
  assert.deepEqual(
    grok.parse(
      JSON.stringify({ text: "I cannot do that.", stopReason: "refusal" }),
    ),
    { answer: "I cannot do that.", tokens: null },
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "../src/codex.js";

function jsonl(...records: unknown[]): string {
  return records.map((record) => JSON.stringify(record)).join("\n");
}

function session(id = "private-session-id"): object {
  return { type: "session_meta", payload: { id, cwd: "/private/project" } };
}

function usage(
  input: number,
  cached: number,
  output: number,
  reasoning: number,
): object {
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    total_tokens: input + output,
  };
}

function tokenCount(
  totals: object,
  last?: object,
  extraPayload: Record<string, unknown> = {},
): object {
  return {
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: totals,
        ...(last ? { last_token_usage: last } : {}),
      },
      ...extraPayload,
    },
  };
}

test("uses the latest cumulative snapshot without adding last usage again", () => {
  const result = inspect(
    jsonl(
      session(),
      tokenCount(usage(1_000, 800, 100, 20), usage(100, 80, 20, 5)),
      tokenCount(usage(2_200, 1_100, 350, 60), usage(1_200, 300, 250, 40)),
    ),
  );

  assert.equal(result.complete, true);
  assert.equal(result.source, "cumulative_snapshot");
  assert.deepEqual(result.tokens, {
    inputTokens: 2_200,
    cachedInputTokens: 1_100,
    freshInputTokens: 1_100,
    outputTokens: 350,
    reasoningOutputTokens: 60,
    totalTokens: 2_550,
  });
});

test("marks last-only records incomplete even with distinct turn IDs", () => {
  const result = inspect(
    jsonl(
      session(),
      {
        type: "event_msg",
        payload: {
          type: "token_count",
          turn_id: "turn-1",
          info: { last_token_usage: usage(100, 70, 20, 5) },
        },
      },
      {
        type: "event_msg",
        payload: {
          type: "token_count",
          turn_id: "turn-2",
          info: { last_token_usage: usage(120, 60, 30, 8) },
        },
      },
    ),
  );

  assert.equal(result.complete, false);
  assert.equal(result.source, "last_usage_reports");
  assert.ok(result.issues.includes("incomplete_usage"));
  assert.equal(result.tokens.inputTokens, 220);
  assert.equal(result.tokens.outputTokens, 50);
});

test("does not sum ambiguous last-usage records", () => {
  const result = inspect(
    jsonl(
      session(),
      {
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: usage(100, 70, 20, 5) },
        },
      },
      {
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: usage(100, 70, 20, 5) },
        },
      },
    ),
  );

  assert.equal(result.complete, false);
  assert.equal(result.source, "unknown");
  assert.ok(result.issues.includes("ambiguous_last_usage"));
  assert.equal(result.tokens.inputTokens, null);
});

test("decreasing cumulative counters make the usage unknown", () => {
  const result = inspect(
    jsonl(
      session(),
      tokenCount(usage(1_000, 800, 100, 20)),
      tokenCount(usage(900, 700, 90, 18)),
    ),
  );

  assert.equal(result.complete, false);
  assert.equal(result.source, "unknown");
  assert.ok(result.issues.includes("decreasing_counters"));
  assert.equal(result.tokens.totalTokens, null);
});

test("mixed session IDs make usage unknown", () => {
  const result = inspect(
    jsonl(session("first-private-id"), tokenCount(usage(1_000, 800, 100, 20)), {
      type: "session_meta",
      payload: { id: "second-private-id" },
    }),
  );

  assert.equal(result.sessionCount, 2);
  assert.equal(result.complete, false);
  assert.equal(result.source, "unknown");
  assert.ok(result.issues.includes("mixed_sessions"));
  assert.equal(result.tokens.inputTokens, null);
});

test("invalid cached-input counts are rejected instead of clamped", () => {
  const result = inspect(jsonl(session(), tokenCount(usage(10, 11, 1, 0))));

  assert.equal(result.complete, false);
  assert.equal(result.source, "unknown");
  assert.ok(result.issues.includes("invalid_counters"));
  assert.equal(result.tokens.cachedInputTokens, null);
});

test("malformed lines make the session total unknown", () => {
  const result = inspect(
    `${jsonl(session(), tokenCount(usage(10, 4, 2, 0)))}\nnot-json`,
  );

  assert.equal(result.malformedLines, 1);
  assert.equal(result.complete, false);
  assert.equal(result.source, "unknown");
  assert.equal(result.tokens.inputTokens, null);
});

test("missing session identity cannot be certified as a single rollout", () => {
  const result = inspect(jsonl(tokenCount(usage(10, 4, 2, 0))));

  assert.equal(result.sessionCount, 0);
  assert.equal(result.complete, false);
  assert.equal(result.source, "unknown");
  assert.ok(result.issues.includes("missing_session_id"));
});

test("output contains only aggregates and does not echo rollout secrets", () => {
  const secret = "never-return-this-prompt-or-path";
  const result = inspect(
    jsonl(
      { type: "session_meta", payload: { id: secret, cwd: `/tmp/${secret}` } },
      tokenCount(usage(10, 4, 2, 0)),
      {
        type: "response_item",
        payload: { text: secret, arguments: { secret } },
      },
    ),
  );

  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(result.records, 3);
});

test("conflicting totals are unknown", () => {
  const result = inspect(
    jsonl(
      session(),
      tokenCount({ ...usage(100, 40, 50, 10), total_tokens: 1 }),
    ),
  );
  assert.ok(result.issues.includes("invalid_counters"));
  assert.equal(result.tokens.totalTokens, null);
});

test("missing intermediate readings cannot conceal a counter decrease", () => {
  const result = inspect(
    jsonl(
      session(),
      tokenCount(usage(100, 10, 10, 1)),
      tokenCount({ output_tokens: 15 }),
      tokenCount(usage(90, 10, 30, 1)),
    ),
  );
  assert.equal(result.complete, false);
  assert.ok(result.issues.includes("decreasing_counters"));
});

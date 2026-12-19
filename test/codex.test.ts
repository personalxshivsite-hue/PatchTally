import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect, inspectFile } from "../src/codex.js";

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

function withRollout(run: (path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "patchtally-"));
  try {
    run(join(dir, "session.jsonl"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("file inspection handles split UTF-8, CRLF, initial BOM and unterminated EOF", () => {
  withRollout((path) => {
    const prefix = '{"session_id":"';
    const padding = " ".repeat(65535 - Buffer.byteLength("\uFEFF" + prefix));
    const text =
      padding + prefix + '🌱"}\r\n\n' + jsonl(tokenCount(usage(5, 1, 2, 0)));
    writeFileSync(path, "\uFEFF" + text);
    assert.deepEqual(inspectFile(path), inspect(text));
    writeFileSync(path, "\n\uFEFF{}\n[]\n{");
    assert.equal(inspectFile(path).malformedLines, 3);
    writeFileSync(path, Buffer.from([0x7b, 0x7d, 10, 0xc3]));
    assert.throws(() => inspectFile(path), /utf-8/i);
  });
});

test("the 8 MiB byte limit includes CR and excludes LF", () => {
  withRollout((path) => {
    const line = " ".repeat(8 * 1024 * 1024 - 2) + "{}";
    writeFileSync(path, line + "\n{}");
    assert.deepEqual(inspectFile(path), inspect("{}\n{}"));
    writeFileSync(path, line + "\r\n");
    assert.throws(() => inspectFile(path), /8 MiB/);
  });
});

function delta(turn_id: string, last_token_usage: object) {
  return { type: "token_count", turn_id, last_token_usage };
}

test("delta sums omit fields missing in any report and unsafe sums", () => {
  const result = inspect(
    jsonl(
      session(),
      delta("one", { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 1 }),
      delta("two", { input_tokens: 1 }),
      delta("three", { input_tokens: 2, output_tokens: 2 }),
    ),
  );
  assert.equal(result.tokens.inputTokens, null);
  assert.equal(result.tokens.outputTokens, null);
  assert.deepEqual(result.issues, ["incomplete_usage"]);
});

test("turn ID budget counts distinct UTF-8 bytes and only affects last-only mode", () => {
  const id = "é".repeat(2 * 1024 * 1024);
  const report = { input_tokens: 1 };
  const text = jsonl(
    session(),
    delta(id, report),
    delta(id, report),
    delta("a" + id.slice(1) + "b", report),
  );
  assert.deepEqual(inspect(text).issues, [
    "ambiguous_last_usage",
    "incomplete_usage",
  ]);
  const more = text + "\n" + jsonl(delta("x", report));
  assert.throws(() => inspect(more), /Turn ID limit/);
  assert.deepEqual(inspect(more + "\n" + jsonl(tokenCount(report))).issues, [
    "incomplete_usage",
    "mixed_usage_modes",
  ]);
});

test("last-only mode accepts 100000 distinct turn IDs and rejects one more", () => {
  const text =
    jsonl(session()) +
    "\n" +
    Array.from({ length: 100_000 }, (_, i) =>
      jsonl(delta(String(i), { input_tokens: 1 })),
    ).join("\n");
  assert.equal(inspect(text).tokens.inputTokens, 100_000);
  assert.throws(
    () => inspect(text + "\n" + jsonl(delta("extra", { input_tokens: 1 }))),
    /Turn ID limit/,
  );
});

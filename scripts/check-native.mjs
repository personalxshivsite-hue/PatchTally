import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/src/cli.js", import.meta.url));
const binary = fileURLToPath(
  new URL(
    "../native/target/release/patchtally-native" +
      (process.platform === "win32" ? ".exe" : ""),
    import.meta.url,
  ),
);
const cliVersion = spawnSync(process.execPath, [cli, "--version"], {
  encoding: "utf8",
});
const nativeVersion = spawnSync(binary, ["--version"], { encoding: "utf8" });
assert.equal(cliVersion.status, 0);
assert.equal(nativeVersion.status, 0);
assert.equal(
  nativeVersion.stdout.trim(),
  cliVersion.stdout.trim().replace("patchtally ", "patchtally-native "),
);
const secret = "private-fixture-7ab39";
const meta = { type: "session_meta", payload: { id: secret } };
const usage = (n) => ({
  input_tokens: n * 10,
  cached_input_tokens: n * 4,
  output_tokens: n * 2,
  reasoning_output_tokens: n,
  total_tokens: n * 12,
});
const compact = (fields) => ({ type: "token_count", ...fields });
const snapshot = (n) => ({
  type: "event_msg",
  payload: compact({ info: { total_token_usage: usage(n) } }),
});
const partial = (fields) => compact({ total_token_usage: fields });
const delta = (id, n = 1) =>
  compact({ turn_id: id, last_token_usage: usage(n) });
const lines = (...rows) =>
  rows
    .map((row) => (typeof row === "string" ? row : JSON.stringify(row)))
    .join("\n");

function* seededCases() {
  let seed = 0x51a7cafe;
  const next = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  for (const mode of ["snapshots", "deltas", "mixed"]) {
    const rows = [meta];
    let total = 0;
    for (let i = 0; i < 512; i++) {
      total += next(7);
      const choices = ["", " \t", { prompt: secret }, { session_id: secret }];
      if (mode !== "deltas")
        choices.push(snapshot(total), partial({ input_tokens: total * 10 }));
      if (mode !== "snapshots") choices.push(delta(secret + i, next(25)));
      if (mode === "mixed")
        choices.push("{", "[]", compact({}), partial({ output_tokens: -1 }));
      rows.push(choices[next(choices.length)]);
    }
    yield ["seeded " + mode, lines(...rows)];
  }
}

function* boundaries() {
  const limit = 8 * 1024 * 1024;
  const record = JSON.stringify({ prompt: secret });
  const exact = record.padEnd(limit);
  yield ["line at byte limit", lines(meta, exact, snapshot(1))];
  yield ["CR over byte limit", lines(meta, exact + "\r", snapshot(1)), true];
  yield [
    "long malformed record",
    lines(meta, record.slice(0, -1).padEnd(262144), snapshot(1)),
  ];

  // Two distinct UTF-8 IDs of 4 MiB each, then one additional byte.
  const prefix = "🌍".repeat(limit / 8 - 1);
  const pair = lines(meta, delta(prefix + "0001"), delta(prefix + "0002"));
  yield ["turn bytes at limit", pair];
  const over = lines(pair, delta("x"));
  yield ["turn bytes exceeded", over, true];
  yield ["snapshot supersedes excess turn IDs", lines(over, snapshot(1))];

  const turns = Array.from({ length: 100_001 }, (_, i) =>
    JSON.stringify(
      compact({ turn_id: String(i), last_token_usage: { input_tokens: 1 } }),
    ),
  );
  yield ["too many distinct turns", lines(meta, turns.join("\n")), true];
  turns[100_000] = turns[0];
  yield ["duplicate at turn count limit", lines(meta, turns.join("\n"))];
}

function* cases() {
  yield* seededCases();
  yield* boundaries();
  yield [
    "equivalent escaped IDs",
    lines(meta, '{"session_id":"\\u0070rivate-fixture-7ab39"}', snapshot(1)),
  ];
  yield [
    "session ID whitespace preserved",
    lines(meta, { session_id: secret + " " }, snapshot(1)),
  ];
  yield [
    "session ID fallback",
    lines(
      { type: "session_meta", payload: { id: "\u00a0", session_id: secret } },
      snapshot(1),
    ),
  ];
  yield [
    "malformed escapes",
    lines(
      meta,
      '"\\uZZZZ"',
      '{"x":"\\q"}',
      '{"x":01}',
      '{"x":true,}',
      snapshot(1),
    ),
  ];
  yield ["empty", ""];
  yield ["blank", "\t\r\n\u00a0\n\ufeff\n\u2028"];
  yield [
    "BOM and CRLF",
    "\ufeff" + lines(meta, snapshot(1), "").replaceAll("\n", "\r\n"),
  ];
  yield ["embedded BOM", lines(meta, "\ufeff{}", snapshot(1))];
  yield [
    "malformed",
    lines(
      meta,
      "null",
      "[]",
      "false",
      "1",
      '"x"',
      "{",
      secret,
      "{}",
      snapshot(2),
    ),
  ];
  yield ["no session", lines({ session_id: " \t" }, snapshot(3))];
  yield [
    "mixed sessions",
    lines(meta, { session_id: "a", payload: { session_id: "b" } }, snapshot(1)),
  ];
  yield [
    "ignored",
    lines(meta, {
      type: "response_item",
      payload: delta(secret),
      prompt: secret,
    }),
  ];
  yield [
    "missing usage",
    lines(meta, compact({ info: null }), partial({}), snapshot(2)),
  ];
  yield [
    "partial",
    lines(meta, partial({ input_tokens: 3, output_tokens: 2 })),
  ];
  yield [
    "decrease across gap",
    lines(
      meta,
      snapshot(3),
      partial({ input_tokens: 31 }),
      partial({ output_tokens: 5 }),
    ),
  ];
  yield ["mixed", lines(meta, delta(secret), snapshot(1))];
  yield [
    "both modes",
    lines(meta, { ...delta(secret), total_token_usage: usage(3) }),
  ];
  yield ["single delta", lines(meta, delta())];
  yield [
    "duplicate turn",
    lines(meta, delta(secret), delta("2"), delta(secret)),
  ];
  yield ["missing turn", lines(meta, delta(" "), delta("2"))];
  yield [
    "turn locations",
    lines(
      meta,
      delta(secret),
      compact({ info: { turn_id: "2", last_token_usage: usage(2) } }),
      compact({ payload: { turn: { id: "3" }, last_token_usage: usage(3) } }),
      { type: "event_msg", turn_id: "4", payload: delta() },
    ),
  ];
  yield [
    "overflow",
    lines(
      meta,
      delta("1"),
      compact({
        turn_id: "2",
        last_token_usage: { input_tokens: Number.MAX_SAFE_INTEGER },
      }),
    ),
  ];
  for (const raw of [
    "-0",
    "1.5",
    "1e2",
    "1e400",
    "9007199254740991",
    "9007199254740992",
    "-1",
    "null",
    '"3"',
    "true",
  ]) {
    yield [
      "number " + raw,
      lines(
        meta,
        '{"type":"token_count","total_token_usage":{"input_tokens":' +
          raw +
          "}}",
      ),
    ];
  }
  for (const [key, value] of Object.entries({
    cached_input_tokens: 11,
    reasoning_output_tokens: 3,
    total_tokens: 13,
  })) {
    yield [key, lines(meta, partial({ ...usage(1), [key]: value }))];
  }
  yield [
    "monotonic",
    lines(meta, ...Array.from({ length: 5000 }, (_, i) => snapshot(i >> 1))),
  ];
  yield [
    "split UTF-8",
    lines('{"x":"' + " ".repeat(65529) + '🌍"}', meta, snapshot(1)),
  ];
  yield [
    "truncated UTF-8",
    Buffer.concat([
      Buffer.from(lines(meta, snapshot(1))),
      Buffer.from([0xf0, 0x9f]),
    ]),
    true,
  ];
  yield [
    "invalid UTF-8",
    Buffer.concat([
      Buffer.from(secret),
      Buffer.from([0xff, 10]),
      Buffer.from(lines(meta)),
    ]),
    true,
  ];
  yield ["oversized line", secret + "x".repeat(8 * 1024 * 1024), true];
}

const dir = mkdtempSync(join(tmpdir(), "patchtally-"));
const path = join(dir, secret + ".jsonl");
function run(engine, name, reject) {
  const result = spawnSync(
    process.execPath,
    [cli, "inspect", path, "--engine", engine],
    {
      encoding: "utf8",
      timeout: 10000,
    },
  );
  const label = name + " (" + engine + ")";
  if (result.error) throw result.error;
  for (const stream of [result.stdout, result.stderr]) {
    assert(!stream.includes(secret), label + " leaked fixture data");
  }
  assert.equal(result.signal, null, label);
  if (reject) {
    assert(result.status > 0, label + " expected rejection");
    assert.equal(result.stdout, "", label);
    assert(result.stderr.trim(), label + " missing diagnostic");
    return result.status;
  }
  assert.equal(result.status, 0, label + " " + result.stderr);
  return JSON.parse(result.stdout);
}

let count = 0;
try {
  for (const [name, data, reject = false] of cases()) {
    writeFileSync(path, data);
    const expected = run("node", name, reject);
    assert.deepStrictEqual(run("rust", name, reject), expected, name);
    count++;
  }
  console.log("Node and Rust agreed on " + count + " inspection fixtures.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

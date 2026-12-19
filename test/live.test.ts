import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { benchmark, decode } from "../src/live.js";
import { validate } from "../src/validate.js";
import { tasks } from "../src/grade.js";
const plan = JSON.parse(readFileSync("examples/live.json", "utf8"));
test("bounded alternating dispatch, private output and no replay over existing receipt", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "run.json");
  const efforts: string[] = [];
  const call = ({ effort }: { effort: string }, prompt: string) => {
    efforts.push(effort);
    return (
      JSON.stringify({
        type: "item.completed",
        item: {
          type: "agent_message",
          text: tasks.find((t) => t.prompt === prompt)!.expected,
        },
      }) +
      "\n" +
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 40, cached_input_tokens: 10, output_tokens: 8 },
      })
    );
  };
  assert.throws(() => benchmark({ ...plan, maxCalls: 9 }, file, call));
  assert.equal(efforts.length, 0);
  assert.deepEqual(benchmark(plan, file, call), { calls: 10, failed: false });
  assert.deepEqual(efforts.slice(0, 4), ["high", "xhigh", "xhigh", "high"]);
  const study = validate(JSON.parse(readFileSync(file, "utf8")));
  assert.ok(
    study.tasks.every(
      (t) =>
        t.candidate.status === "accepted" &&
        t.baseline.attempts[0].tokens === 48,
    ),
  );
  assert.throws(() => benchmark(plan, file, call));
  assert.equal(efforts.length, 10);
});
test("stop on failed authentication even when CLI exits zero", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "run.json");
  assert.deepEqual(
    benchmark(plan, file, () =>
      JSON.stringify({ type: "turn.failed", error: "SECRET" }),
    ),
    { failed: true, calls: 1 },
  );
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes("SECRET"));
  assert.ok(
    validate(JSON.parse(raw)).tasks.every(
      (t) => t.baseline.status === "incomplete",
    ),
  );
  assert.throws(() => decode('{"type":"turn.completed"}', "x"));
});

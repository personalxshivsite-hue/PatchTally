import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Analysis } from "../src/analysis-types.js";
import { tasks } from "../src/grade.js";
import { matrix } from "../src/matrix.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [cli, "analyze", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: "" },
  });

function fixture(t: TestContext, stop: "none" | "one" | "all" = "none") {
  const root = mkdtempSync(join(tmpdir(), "SecretMarker-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "matrix run");
  matrix("codex=a,codex=b,codex=c", dir, 15, undefined, (call) => {
    const model = call.args[call.args.indexOf("-m") + 1];
    if (stop === "all") throw Error("SecretMarker");
    if (stop === "one" && model === "b") return "SecretMarker";
    const task = tasks.find((x) => call.stdin?.includes(x.prompt))!;
    const text = model === "c" ? "SecretMarker" : task.expected;
    return [
      { type: "item.completed", item: { type: "agent_message", text } },
      { type: "turn.completed", usage: { input_tokens: 3, output_tokens: 2 } },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n");
  });
  return dir;
}

function report(dir: string): Analysis {
  const result = run(dir, "--format", "json");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /SecretMarker|Trace this JavaScript/,
  );
  return JSON.parse(result.stdout);
}

function reject(...args: string[]) {
  const result = run(...args);
  assert.equal(result.status, 2, args.join(" "));
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.trim());
  assert.doesNotMatch(result.stderr, /SecretMarker|SyntaxError|node:internal/);
}

test("analyze reads a BOM/CRLF matrix in plan order and ignores old HTML", (t) => {
  const dir = fixture(t);
  for (const name of [
    "plan.json",
    "summary.json",
    "events.jsonl",
    "codex-2.json",
    "codex-3.json",
  ]) {
    const path = join(dir, name);
    writeFileSync(
      path,
      "\uFEFF" + readFileSync(path, "utf8").replace(/\r?\n/g, "\r\n"),
    );
  }
  writeFileSync(join(dir, "index.html"), "<script>SecretMarker</script>");
  rmSync(join(dir, "codex-2.html"));
  const data = report(dir);
  assert.equal(data.version, 1);
  assert.equal(data.suite, "js-trace-v1");
  assert.equal(data.assigned, 15);
  assert.equal(data.calls, 15);
  assert.deepEqual(
    data.tasks,
    tasks.map((x) => x.id),
  );
  assert.deepEqual(
    data.agents.map((a) => [a.requested, a.accepted, a.failed, a.tokens]),
    [
      ["codex=a", 5, 0, 25],
      ["codex=b", 5, 0, 25],
      ["codex=c", 0, 5, 25],
    ],
  );
  assert.deepEqual(
    data.pairs.map((p) => [p.candidate, p.regressions]),
    [
      ["codex-2", 0],
      ["codex-3", 5],
    ],
  );
  const text = run(dir);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /codex-2/);
  assert.equal(text.stdout, run(dir, "--format", "text").stdout);
  assert.doesNotMatch(text.stdout, /SecretMarker/);
  const out = join(dir, "new-analysis.html");
  const html = run(dir, "--format", "html", "--out", out);
  assert.equal(html.status, 0, html.stderr);
  const body = readFileSync(out, "utf8");
  assert.match(body, /<html/i);
  assert.match(body, /codex-3/);
  assert.doesNotMatch(body, /SecretMarker/);
  reject(dir, "--format", "json", "--out", out);
  assert.equal(readFileSync(out, "utf8"), body);
});

test("a response error stops only its own arm and leaves uncalled tasks incomplete", (t) => {
  const data = report(fixture(t, "one"));
  assert.equal(data.calls, 11);
  assert.equal(data.agents[1].incomplete, 5);
  assert.equal(data.agents[1].results[4].elapsedMs, null);
  assert.equal(data.agents[2].failed, 5);
});

test("all execution failures remain analyzable without a finished pair", (t) => {
  const data = report(fixture(t, "all"));
  assert.equal(data.calls, 3);
  assert.ok(data.agents.every((a) => a.incomplete === 5 && a.tokens === null));
  assert.equal(data.pairs[0].elapsedChangePct, null);
});

test("analyze rejects inappropriate flags, missing arguments and extra paths", (t) => {
  const dir = fixture(t);
  reject();
  reject(dir, dir);
  reject(dir, "--format", "SecretMarker");
  reject(dir, "--out");
  reject(dir, "--live");
  reject(dir, "--format", "text", "--format", "json");
  reject(join(dir, "SecretMarker"));
});

test("audit rejects invalid event sequences and metrics before writing a report", (t) => {
  const dir = fixture(t);
  const path = join(dir, "events.jsonl");
  const out = join(dir, "new-analysis.json");
  const lines = readFileSync(path, "utf8").trim().split("\n");
  const pending = JSON.parse(lines[0]);
  const end = JSON.parse(lines[1]);
  const tail = lines.slice(2);
  for (const [index, rows] of [
    lines.slice(0, -1),
    lines.slice(0, -2),
    [lines[0], lines[1], ...lines],
    ["{SecretMarker", ...lines.slice(1)],
    [lines[1], lines[0], ...tail],
    // Swap the first two agents while retaining consecutive call numbers.
    [2, 3, 0, 1]
      .map((i, j) =>
        JSON.stringify({ ...JSON.parse(lines[i]), call: j < 2 ? 1 : 2 }),
      )
      .concat(lines.slice(4)),
    [JSON.stringify({ ...pending, task: tasks[1].id }), lines[1], ...tail],
    ...[
      { agent: "codex-2" },
      { call: 2 },
      { elapsedMs: -1 },
      { elapsedMs: 0.5 },
      { error: "execution" },
      { answer: "SecretMarker" },
      { run: { ...end.run, status: "failed" } },
    ].map((change) => [
      lines[0],
      JSON.stringify({ ...end, ...change }),
      ...tail,
    ]),
  ].entries()) {
    writeFileSync(path, rows.join("\n") + "\n");
    assert.doesNotThrow(
      () => reject(dir, "--out", out),
      "journal mutation " + (index + 1),
    );
    assert.ok(!existsSync(out));
  }
});

test("audit cross-checks plan, summary, and both sides of every study", (t) => {
  const dir = fixture(t);
  function tamper(file: string, edit: (data: any) => void) {
    const path = join(dir, file);
    const original = readFileSync(path, "utf8");
    const data = JSON.parse(original);
    edit(data);
    writeFileSync(path, JSON.stringify(data));
    assert.doesNotThrow(() => reject(dir), file + " " + edit.toString());
    writeFileSync(path, original);
  }
  tamper("plan.json", (p) => p.maxCalls++);
  tamper("plan.json", (p) => (p.agents[1].label = "../SecretMarker"));
  tamper("plan.json", (p) => (p.agents[1].requested = p.agents[0].requested));
  tamper("summary.json", (s) => s.calls--);
  tamper("summary.json", (s) => s.agents[0].accepted--);
  tamper("summary.json", (s) => (s.agents[1].requested = "codex=SecretMarker"));
  tamper("summary.json", (s) => (s.agents[2].prompt = "SecretMarker"));
  tamper("codex-2.json", (s) => s.tasks.reverse());
  tamper("codex-2.json", (s) => (s.synthetic = true));
  tamper("codex-3.json", (s) => s.tasks[1].baseline.attempts[0].tokens++);
  tamper(
    "codex-3.json",
    (s) => (s.tasks[2].candidate.attempts[0].costMicros = 1),
  );
  tamper(
    "codex-3.json",
    (s) => (s.tasks[3].candidate.attempts[0].SecretMarker = true),
  );
  rmSync(join(dir, "codex-3.json"));
  reject(dir);
});

test("new matrix runs save the same analysis that an offline replay produces", (t) => {
  const dir = fixture(t, "one");
  assert.deepEqual(
    report(dir),
    JSON.parse(readFileSync(join(dir, "analysis.json"), "utf8")),
  );
  assert.match(
    readFileSync(join(dir, "index.html"), "utf8"),
    /href="analysis.html"/,
  );
  const rendered = run(dir, "--format", "html");
  assert.equal(rendered.status, 0, rendered.stderr);
  assert.equal(
    rendered.stdout.trim(),
    readFileSync(join(dir, "analysis.html"), "utf8").trim(),
  );
  // Precomputed summaries and dashboards are never read as evidence.
  writeFileSync(join(dir, "analysis.json"), "SecretMarker");
  writeFileSync(join(dir, "analysis.html"), "SecretMarker");
  assert.equal(report(dir).calls, 11);
});

test("audit rejects ambiguous fields and unsafe input sizes", (t) => {
  const dir = fixture(t);
  const path = join(dir, "plan.json");
  const original = readFileSync(path, "utf8");
  for (const text of [
    original.replace("{", '{"maxCalls":0,'),
    original.replace('"maxCalls": 15', '"maxCalls": 15.00000000000000001'),
    original.padEnd(1024 * 1024 + 1, " "),
    Buffer.concat([Buffer.from(original), Buffer.from([255])]),
  ]) {
    writeFileSync(path, text);
    reject(dir);
  }
});

test("audit checks local models and text-only token counts even across matching files", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pt-offline-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "local");
  matrix("ollama=a,aider=b", dir, 10, undefined, () => "334");
  assert.equal(report(dir).agents[1].tokens, null);
  for (const file of ["plan.json", "summary.json"]) {
    const path = join(dir, file);
    writeFileSync(path, readFileSync(path, "utf8").replace("aider=b", "aider"));
  }
  reject(dir);
  for (const file of ["plan.json", "summary.json"]) {
    const path = join(dir, file);
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace('"aider"', '"aider=b"'),
    );
  }
  for (const file of ["events.jsonl", "aider-2.json"]) {
    const path = join(dir, file);
    writeFileSync(
      path,
      readFileSync(path, "utf8").replaceAll(/"tokens":\s*null/g, '"tokens":1'),
    );
  }
  reject(dir);
});

test("demo labels every export and highlights the regression behind equal scores", () => {
  assert.match(run("--demo").stdout, /SYNTHETIC/);
  const html = run("--demo", "--format", "html");
  assert.match(html.stdout, /Synthetic example/);
  assert.match(html.stdout, /Equal pass counts, 1 regression/);
  const json = report("--demo");
  assert.equal(json.synthetic, true);
  assert.equal(json.pairs[0].gains, 1);
  assert.equal(json.pairs[0].regressions, 1);
  assert.deepEqual(
    json.agents.map((a) => a.accepted),
    [4, 4],
  );
  reject("--demo", "--live");
});

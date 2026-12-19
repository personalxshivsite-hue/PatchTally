import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
test("demo reproduces the all-assigned result", () => {
  const result = run("demo", "--format", "json", "--check");
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.regressions, 4);
  assert.equal(report.candidate.costPerAcceptedMicros, 22000000);
  assert.equal(report.baseline.accepted, 9);
  assert.equal(run("doctor").status, 0);
});
test("reject invalid invocations", () => {
  for (const args of [
    ["compare"],
    ["demo", "--format", "xml"],
    ["demo", "--out"],
    ["demo", "--check", "--check"],
    ["inspect", "--check"],
  ])
    assert.equal(run(...args).status, 2);
});
test("withhold identifiers and refuse overwrites", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "study.json");
  const data = JSON.parse(
    readFileSync(new URL("../../examples/demo.json", import.meta.url), "utf8"),
  );
  data.tasks[0].id = "SecretMarker";
  data.commit = "SecretMarker";
  const raw = JSON.stringify(data);
  writeFileSync(file, raw);
  for (const fmt of ["json", "html", "text", "markdown"]) {
    const result = run("compare", file, "--format", fmt);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.length > 50);
    assert.doesNotMatch(result.stdout, /SecretMarker/);
  }
  assert.equal(run("demo", "--out", file).status, 2);
  assert.equal(readFileSync(file, "utf8"), raw);
  writeFileSync(file, "{SecretMarker");
  const bad = run("compare", file);
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr, /SecretMarker/);
});
test("executable sample remains inconclusive without cost data", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pt-example-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "sample.json");
  const sample = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../../examples/benchmark.mjs", import.meta.url))],
    { encoding: "utf8" },
  );
  assert.equal(sample.status, 0);
  writeFileSync(file, sample.stdout);
  const result = run("compare", file, "--check", "--format", "json");
  assert.equal(result.status, 3, result.stderr);
  assert.equal(JSON.parse(result.stdout).candidate.costMicros, null);
});
test("inspect uses the final cumulative snapshot and omits identity", () => {
  const result = run(
    "inspect",
    fileURLToPath(new URL("../../examples/rollout.ndjson", import.meta.url)),
  );
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /demo-only/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.tokens.totalTokens, 250);
  assert.equal(report.tokens.freshInputTokens, 80);
});
test("a cheaper equally accepted candidate qualifies for review", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pt-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "study.json");
  const data = JSON.parse(
    readFileSync(new URL("../../examples/demo.json", import.meta.url), "utf8"),
  );
  data.tasks = data.tasks.slice(0, 5);
  for (const pair of data.tasks) {
    pair.baseline.attempts[0].reviewSeconds = 12;
    pair.candidate.attempts[0].reviewSeconds = 12;
  }
  writeFileSync(file, JSON.stringify(data));
  const result = run("compare", file, "--format", "json", "--check");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).verdict, "review");
});

test("offline command examples run through the CLI", () => {
  for (const command of ["route", "budget", "reconcile"]) {
    const result = run(command, "examples/" + command + ".json");
    assert.equal(result.status, 0, result.stderr);
    assert.ok(JSON.parse(result.stdout));
    assert.equal(run(command, "examples/demo.json").status, 2);
  }
  assert.equal(run("benchmark", "examples/live.json").status, 2);
});

test("non-synthetic studies need a common provider basis for review", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pt-basis-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "study.json");
  const data = JSON.parse(readFileSync("examples/demo.json", "utf8"));
  data.synthetic = false;
  data.tasks = data.tasks.slice(0, 1);
  for (const side of ["baseline", "candidate"])
    data.tasks[0][side].attempts[0].reviewSeconds = 3;
  for (const [basis, status] of [
    [undefined, 3],
    ["estimate", 3],
    ["provider", 0],
    ["quota", 2],
  ]) {
    data.costBasis = basis;
    writeFileSync(file, JSON.stringify(data));
    assert.equal(run("compare", file, "--check").status, status);
  }
});

test("inspect defaults to Node and rejects ambiguous engine options", () => {
  const path = fileURLToPath(
    new URL("../../examples/rollout.ndjson", import.meta.url),
  );
  const explicit = run("inspect", path, "--engine", "node");
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.equal(explicit.stdout, run("inspect", path).stdout);
  for (const args of [
    ["inspect", path, "--engine", "other"],
    ["inspect", path, "--engine", "node", "--engine", "rust"],
    ["demo", "--engine", "rust"],
    ["analyze", path, "--engine", "node"],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
  }
});

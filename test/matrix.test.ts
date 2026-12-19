import { test } from "node:test";
import assert from "node:assert/strict";
import { execute } from "../src/execute.js";
import { matrix } from "../src/matrix.js";
import { tasks } from "../src/grade.js";
import {
  mkdirSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { validate } from "../src/validate.js";
import { compare } from "../src/compare.js";

function workspace(t: { after: (f: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "pt-suite-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, "out");
}
const profile = {
  command: process.execPath,
  args: ["-e", 'console.log("334")'],
};
const codex = (answer: string) =>
  JSON.stringify({
    type: "item.completed",
    item: { type: "agent_message", text: answer },
  }) +
  "\n" +
  JSON.stringify({
    type: "turn.completed",
    usage: { input_tokens: 10, output_tokens: 1 },
  });
test("rotating order, inline model, repeated model comparison, no duplicate baseline calls", (t) => {
  const dir = workspace(t);
  const log: string[] = [];
  const result = matrix("codex=a,codex=b,custom", dir, 15, profile, (inv) => {
    const model =
      inv.command === "codex" ? inv.args[inv.args.indexOf("-m") + 1] : "custom";
    log.push(model);
    const task = tasks.find((task) => inv.stdin?.includes(task.prompt))!;
    return model === "custom" ? task.expected : codex(task.expected);
  });
  assert.deepEqual(log.slice(0, 6), ["a", "b", "custom", "b", "custom", "a"]);
  assert.deepEqual(
    result.agents.map((a) => a.accepted),
    [5, 5, 5],
  );
  const report = compare(
    validate(JSON.parse(readFileSync(join(dir, "custom-3.json"), "utf8"))),
  );
  assert.equal(report.verdict, "inconclusive");
  assert.equal(report.baseline.tokens, 55);
  assert.equal(report.candidate.tokens, null);
  assert.throws(() => matrix("codex,custom", dir, 10, profile));
});
test("malformed provider stops once without exposing stdout or blocking peers", (t) => {
  const dir = workspace(t);
  const r = matrix("codex,custom", dir, 10, profile, (inv) =>
    inv.command === "codex" ? "SECRET" : "334",
  );
  assert.equal(r.calls, 6);
  assert.equal(r.agents[0].incomplete, 5);
  assert.equal(r.agents[1].accepted, 1);
  const events = readFileSync(join(dir, "events.jsonl"), "utf8");
  assert.doesNotMatch(events, /SECRET|334/);
  assert.equal(events.trim().split("\n").length, 12);
});
test("preflight rejects unsafe inputs before any dispatch", (t) => {
  const dir = workspace(t);
  for (const spec of [
    "codex,codex",
    "codex,constructor",
    "codex,custom",
    "codex,codex=-flag",
    "codex,codex=a;b",
    "codex,codex=b,custom",
  ])
    assert.throws(() => matrix(spec, dir, 10));
  assert.ok(!existsSync(dir));
});
test("real subprocess, isolated working directory and failure exit", (t) => {
  const dir = workspace(t);
  const path = dir + ".json";
  writeFileSync(path, JSON.stringify(profile));
  const r = spawnSync(
    process.execPath,
    [
      "dist/src/cli.js",
      "benchmark",
      "--agents",
      "custom,codex",
      "--max-calls",
      "10",
      "--live",
      "--out",
      dir,
      "--custom",
      path,
    ],
    { encoding: "utf8", env: { ...process.env, PATH: dir + "-empty" } },
  );
  assert.equal(r.status, 3, r.stderr);
  assert.equal(JSON.parse(r.stdout).agents[0].accepted, 1);
  assert.equal(JSON.parse(r.stdout).agents[1].error, "execution");
});
test("standalone CLI invocation failures retain exactly one pending and one incomplete entry per arm", (t) => {
  const dir = workspace(t);
  const r = matrix("codex,grok", dir, 10, undefined, () => {
    throw Error("Private failure");
  });
  assert.equal(r.calls, 2);
  const journal = readFileSync(join(dir, "events.jsonl"), "utf8");
  assert.doesNotMatch(journal, /Private/);
  assert.deepEqual(
    journal
      .trim()
      .split("\n")
      .map((row) => JSON.parse(row).state),
    ["pending", "incomplete", "pending", "incomplete"],
  );
});

const allAdapters =
  "grok,codex,claude,gemini,opencode,qwen,copilot,cursor,aider=sample,ollama=sample,custom";
const outputs: Record<string, string> = {
  codex: codex("334"),
  grok: JSON.stringify({ text: "334", stopReason: "end_turn" }),
  claude: JSON.stringify({ result: "334" }),
  gemini: JSON.stringify({ response: "334" }),
  opencode: "334",
  qwen: JSON.stringify([{ type: "result", subtype: "success", result: "334" }]),
  agent: "334",
  copilot: "334",
  aider: "334",
  ollama: "334",
};

// Test the actual argv and stdin round trip without relying on shebangs or
// launching a real provider. Works with just Node, even in a path with spaces.
test("all eleven adapters forward prompts to portable fixture subprocesses", (t) => {
  const dir = workspace(t);
  const fixture = dir + " fixture.cjs";
  writeFileSync(
    fixture,
    [
      "const [command, ...args] = process.argv.slice(2)",
      'const input = require("node:fs").readFileSync(0, "utf8")',
      "const prompts = " +
        JSON.stringify(tasks.map((t) => "Use no tools. " + t.prompt)),
      "const found = [input, ...args].filter(arg => prompts.includes(arg))",
      "if (found.length !== 1) process.exit(2)",
      "const replies = " + JSON.stringify({ ...outputs, custom: "334" }),
      "process.stdout.write(replies[command])",
    ].join("\n"),
  );
  const external = { command: process.execPath, args: [fixture, "custom"] };
  const result = matrix(allAdapters, dir, 55, external, (call) => {
    if (call.command === process.execPath) return execute(call);
    if (!Object.hasOwn(outputs, call.command))
      throw Error("Unexpected fixture command");
    return execute({
      command: process.execPath,
      args: [fixture, call.command, ...call.args],
      stdin: call.stdin,
    });
  });
  assert.equal(result.calls, 55);
  for (const agent of result.agents) {
    assert.deepEqual(
      [agent.accepted, agent.failed, agent.incomplete],
      [1, 4, 0],
    );
  }
  const analysis = JSON.parse(readFileSync(join(dir, "analysis.json"), "utf8"));
  assert.equal(analysis.pairs.length, 10);
});

// Native CI also verifies executable lookup with a real .exe on Windows.
// Keep the default Node-only installation free of compiler requirements.
const rustFixture = process.env.PATCHTALLY_TEST_RUST_FIXTURE === "1";
test(
  "all eleven adapters through real subprocesses on a fixture-only PATH",
  {
    skip:
      !rustFixture &&
      (process.platform === "win32" || process.execPath.includes(" ")),
  },
  (t) => {
    const dir = workspace(t);
    const bin = dir + "-bin";
    mkdirSync(bin);
    const extension = process.platform === "win32" ? ".exe" : "";
    const executable = join(bin, "fixture" + extension);
    if (rustFixture) {
      const build = spawnSync(
        "rustc",
        ["--edition=2021", "test/fixtures/adapter.rs", "-o", executable],
        { encoding: "utf8", shell: false },
      );
      assert.equal(build.status, 0, build.stderr || build.error?.message);
    }
    for (const [name, answer] of Object.entries(outputs)) {
      if (rustFixture) {
        copyFileSync(executable, join(bin, name + extension));
        writeFileSync(join(bin, name + ".txt"), answer);
        continue;
      }
      writeFileSync(
        join(bin, name),
        "#!" +
          process.execPath +
          "\nprocess.stdin.resume();console.log(" +
          JSON.stringify(answer) +
          ")\n",
        { mode: 0o700 },
      );
    }
    const file = dir + ".json";
    writeFileSync(file, JSON.stringify(profile));
    const run = spawnSync(
      process.execPath,
      [
        "dist/src/cli.js",
        "benchmark",
        "--agents",
        allAdapters,
        "--max-calls",
        "55",
        "--live",
        "--out",
        dir,
        "--custom",
        file,
      ],
      {
        encoding: "utf8",
        env: {
          PATH: bin,
          TEMP: tmpdir(),
          TMP: tmpdir(),
          SystemRoot: process.env.SystemRoot,
        },
      },
    );
    assert.equal(run.status, 0, run.stderr + run.stdout);
    const result = JSON.parse(run.stdout);
    assert.equal(result.calls, 55);
    assert.equal(result.agents.length, 11);
    for (const a of result.agents) {
      assert.equal(a.accepted, 1);
      assert.equal(a.failed, 4);
      assert.equal(a.incomplete, 0);
    }
    assert.ok(existsSync(join(dir, "index.html")));
  },
);

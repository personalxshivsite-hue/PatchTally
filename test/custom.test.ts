import assert from "node:assert/strict";
import test from "node:test";
import { custom } from "../src/custom.js";

test("builds a direct invocation with fixed args and prompt only on stdin", () => {
  const profile = {
    command: "/opt/agent/bin/answerer",
    args: ["--mode", "final"],
  };
  const provider = custom(profile);
  const call = provider.build("private prompt", "ignored-model");

  assert.deepEqual(call, {
    command: "/opt/agent/bin/answerer",
    args: ["--mode", "final"],
    stdin: "private prompt",
  });
  assert.notStrictEqual(call.args, profile.args);
  call.args.push("changed");
  assert.deepEqual(provider.build("next prompt").args, ["--mode", "final"]);
});

test("returns one trimmed plain-text answer with unknown token count", () => {
  const provider = custom({ command: "/usr/local/bin/agent", args: [] });
  assert.deepEqual(provider.parse("  final answer\n"), {
    answer: "final answer",
    tokens: null,
  });
  assert.throws(() => provider.parse(" \n "), /plain-text answer/);
  assert.throws(
    () => provider.parse(42 as unknown as string),
    /plain-text answer/,
  );
});

test("requires an absolute normalized executable path and rejects shells", () => {
  for (const command of [
    "agent",
    "./agent",
    "/opt/../bin/agent",
    "/opt/agent/",
    "/bin/sh",
    "/usr/bin/bash",
    "/opt/script.sh",
    "/tools/cmd.exe",
  ]) {
    assert.throws(
      () => custom({ command, args: [] }),
      /absolute|normalized|shell/,
    );
  }

  assert.deepEqual(
    custom({ command: "C:\\Tools\\answerer.exe", args: [] }).build("x").command,
    "C:\\Tools\\answerer.exe",
  );
  assert.deepEqual(
    custom({ command: "\\\\server\\share\\answerer.exe", args: [] }).build("x")
      .command,
    "\\\\server\\share\\answerer.exe",
  );
});

test("requires exact plain profile keys and fixed string arguments", () => {
  assert.throws(
    () => custom({ command: "/opt/agent", args: [], shell: true }),
    /exactly command and args/,
  );
  assert.throws(() => custom({ command: "relative", args: [] }), /absolute/);
  assert.throws(
    () => custom({ command: "/opt/agent", args: ["--ok", 1] }),
    /must be a string/,
  );
  assert.throws(
    () => custom({ command: "/opt/agent", args: ["bad\0arg"] }),
    /without NUL/,
  );
  assert.throws(
    () => custom({ command: "/opt/agent", args: new Array(1) }),
    /dense/,
  );

  const accessor = Object.defineProperty({}, "command", {
    enumerable: true,
    get: () => "/opt/agent",
  });
  Object.defineProperty(accessor, "args", { enumerable: true, value: [] });
  assert.throws(() => custom(accessor), /data property/);
});

test("enforces profile size limits and rejects shell-shaped paths", () => {
  assert.throws(
    () => custom({ command: `/x/${"a".repeat(4_096)}`, args: [] }),
    /absolute executable path/,
  );
  assert.throws(
    () => custom({ command: "/opt/agent", args: Array(129).fill("x") }),
    /at most 128/,
  );
  assert.throws(
    () => custom({ command: "/opt/agent", args: ["x".repeat(8_193)] }),
    /up to 8192/,
  );
});

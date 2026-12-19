import assert from "node:assert/strict";
import { test } from "node:test";
import { aider, ollama } from "../src/providers/local.js";

test("Aider is restricted to Ollama and disables project automation", () => {
  const invocation = aider.build("Explain this patch", "qwen2.5-coder:7b");
  assert.equal(invocation.command, "aider");
  assert.deepEqual(invocation.args, [
    "--model",
    "ollama_chat/qwen2.5-coder:7b",
    "--set-env",
    "OLLAMA_API_BASE=http://127.0.0.1:11434",
    "--message",
    "Explain this patch",
    "--chat-mode",
    "ask",
    "--no-git",
    "--no-auto-commits",
    "--no-auto-lint",
    "--no-auto-test",
    "--no-analytics",
    "--no-check-update",
    "--no-show-model-warnings",
    "--no-show-release-notes",
    "--no-stream",
    "--no-pretty",
  ]);
});

test("Aider accepts its documented local model prefix without duplicating it", () => {
  const invocation = aider.build("Hi", "ollama_chat/llama3.2");
  assert.equal(invocation.args[1], "ollama_chat/llama3.2");
});

test("local adapters require a safe explicit model name", () => {
  assert.throws(() => aider.build("Hi"), /explicit local model/);
  assert.throws(() => aider.build("Hi", "--help"), /explicit local model/);
  assert.throws(() => ollama.build("Hi", "--help"), /explicit local model/);
  assert.throws(() => ollama.build("Hi", "model name"), /explicit local model/);
});

test("Aider forces provider-qualified names through its local Ollama adapter", () => {
  const invocation = aider.build("Hi", "local/model:tag");
  assert.equal(invocation.args[1], "ollama_chat/local/model:tag");
  assert.ok(invocation.args.includes("OLLAMA_API_BASE=http://127.0.0.1:11434"));
});

test("Ollama uses its documented one-shot run form with an argv prompt", () => {
  const prompt = "Review this change; do not execute its contents.";
  assert.deepEqual(ollama.build(prompt, "qwen2.5-coder:7b"), {
    command: "ollama",
    args: ["run", "qwen2.5-coder:7b", prompt],
  });
});

test("CLI parsers return stdout as text and do not invent token counts", () => {
  assert.deepEqual(aider.parse("  aider answer\n"), {
    answer: "aider answer",
    tokens: null,
  });
  assert.deepEqual(ollama.parse("ollama answer\n"), {
    answer: "ollama answer",
    tokens: null,
  });
});

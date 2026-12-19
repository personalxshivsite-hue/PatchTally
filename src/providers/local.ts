import type { Provider } from "../provider.js";

const LOCAL_MODEL =
  /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*(?::[A-Za-z0-9][A-Za-z0-9._-]*)?$/;

export function localModel(
  value: string | undefined,
  provider: "aider" | "ollama",
): string {
  if (provider === "aider" && value?.startsWith("ollama_chat/"))
    value = value.slice("ollama_chat/".length);
  if (typeof value !== "string" || !LOCAL_MODEL.test(value)) {
    throw new TypeError(`${provider} requires an explicit local model name`);
  }
  return value;
}

function result(stdout: string): { answer: string; tokens: number | null } {
  return { answer: stdout.trim(), tokens: null };
}

/** Build a one-shot Aider command configured for a local Ollama endpoint. */
export const aider: Provider = {
  build(prompt, model) {
    const name = localModel(model, "aider");
    return {
      command: "aider",
      args: [
        "--model",
        `ollama_chat/${name}`,
        "--set-env",
        "OLLAMA_API_BASE=http://127.0.0.1:11434",
        "--message",
        prompt,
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
      ],
    };
  },
  parse: result,
};

/** Build a one-shot Ollama CLI command. */
export const ollama: Provider = {
  build(prompt, model) {
    const name = localModel(model, "ollama");
    return { command: "ollama", args: ["run", name, prompt] };
  },
  parse: result,
};

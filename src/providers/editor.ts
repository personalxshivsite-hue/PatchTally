import type { Invocation, Provider } from "../provider.js";

const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,126}$/;

function selectedModel(model?: string): string[] {
  if (model === undefined) return [];
  if (typeof model !== "string" || !MODEL_PATTERN.test(model)) {
    throw new TypeError("model must be a plain CLI model name");
  }
  return ["--model", model];
}

function textResult(stdout: string): { answer: string; tokens: null } {
  return { answer: stdout.trim(), tokens: null };
}

/** Build a non-interactive GitHub Copilot CLI call without permission bypasses. */
export const copilot: Provider = {
  build(prompt: string, model?: string): Invocation {
    return {
      command: "copilot",
      args: ["--prompt", prompt, "--silent", ...selectedModel(model)],
    };
  },
  parse: textResult,
};

/** Build a non-interactive Cursor Agent CLI call with its normal safeguards. */
export const cursor: Provider = {
  build(prompt: string, model?: string): Invocation {
    return {
      command: "agent",
      args: ["-p", prompt, ...selectedModel(model)],
    };
  },
  parse: textResult,
};

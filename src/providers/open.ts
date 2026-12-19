import type { Provider } from "../provider.js";

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,126}$/;

function validatePrompt(prompt: string): void {
  if (
    typeof prompt !== "string" ||
    prompt.length === 0 ||
    prompt.includes("\0")
  ) {
    throw new TypeError("prompt must be a nonempty string without NUL bytes");
  }
}

function validateModel(model: string | undefined): void {
  if (
    model !== undefined &&
    (typeof model !== "string" || !MODEL_ID.test(model))
  ) {
    throw new TypeError("model must be a plain provider model identifier");
  }
}

function totalTokens(usage: unknown): number | null {
  if (typeof usage !== "object" || usage === null || Array.isArray(usage)) {
    return null;
  }
  const record = usage as Record<string, unknown>;
  const total = record.total_tokens;
  if (Number.isSafeInteger(total) && (total as number) >= 0) {
    return total as number;
  }
  const input = record.input_tokens;
  const output = record.output_tokens;
  if (
    Number.isSafeInteger(input) &&
    (input as number) >= 0 &&
    Number.isSafeInteger(output) &&
    (output as number) >= 0 &&
    Number.isSafeInteger((input as number) + (output as number))
  ) {
    return (input as number) + (output as number);
  }
  return null;
}

export const opencode: Provider = {
  build(prompt, model) {
    validatePrompt(prompt);
    validateModel(model);
    return {
      command: "opencode",
      args: ["run", ...(model ? ["--model", model] : []), prompt],
    };
  },
  parse(stdout) {
    if (typeof stdout !== "string")
      throw new TypeError("stdout must be a string");
    const answer = stdout.trim();
    if (!answer) throw new Error("OpenCode returned no answer");
    // The documented default `run` format prints the reply as text. It does
    // not promise a stable token-usage schema, so do not infer token counts.
    return { answer, tokens: null };
  },
};

export const qwen: Provider = {
  build(prompt, model) {
    validatePrompt(prompt);
    validateModel(model);
    return {
      command: "qwen",
      args: ["--output-format", "json", ...(model ? ["--model", model] : [])],
      stdin: prompt,
    };
  },
  parse(stdout) {
    if (typeof stdout !== "string")
      throw new TypeError("stdout must be a string");
    let messages: unknown;
    try {
      messages = JSON.parse(stdout);
    } catch {
      throw new Error("Qwen Code returned invalid JSON output");
    }
    if (!Array.isArray(messages)) {
      throw new Error("Qwen Code output must be a JSON message array");
    }
    const results = messages.filter(
      (message): message is Record<string, unknown> =>
        typeof message === "object" &&
        message !== null &&
        !Array.isArray(message) &&
        (message as Record<string, unknown>).type === "result",
    );
    if (results.length !== 1) {
      throw new Error(
        "Qwen Code output must contain exactly one terminal result",
      );
    }
    const result = results[0];
    if (
      result.subtype !== "success" ||
      result.is_error === true ||
      (result.terminal_reason !== undefined &&
        result.terminal_reason !== "completed") ||
      typeof result.result !== "string" ||
      !result.result.trim()
    ) {
      throw new Error("Qwen Code did not complete with a usable answer");
    }
    return {
      answer: result.result.trim(),
      tokens: totalTokens(result.usage),
    };
  },
};

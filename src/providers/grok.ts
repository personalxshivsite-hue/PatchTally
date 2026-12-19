import type { Provider } from "../provider.js";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function tokenCount(result: JsonObject): number | null {
  if (result.usage_is_incomplete === true || !isObject(result.usage))
    return null;
  const usage = result.usage;

  if (Object.hasOwn(usage, "total_tokens")) {
    const total = safeCount(usage.total_tokens);
    if (total === null) return null;

    const inputKeys = [
      "input_tokens",
      "cache_read_input_tokens",
      "cache_creation_input_tokens",
      "output_tokens",
    ] as const;
    const allPresent = inputKeys.every((key) => Object.hasOwn(usage, key));
    if (allPresent) {
      const parts = inputKeys.map((key) => safeCount(usage[key]));
      if (parts.some((part) => part === null)) return null;
      const sum = parts.reduce<number>((value, part) => value + part!, 0);
      if (!Number.isSafeInteger(sum) || sum !== total) return null;
    }
    return total;
  }

  const inputKeys = [
    "input_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
    "output_tokens",
  ] as const;
  const parts = inputKeys.map((key) => safeCount(usage[key]));
  if (parts.some((part) => part === null)) return null;
  const sum = parts.reduce<number>((value, part) => value + part!, 0);
  return Number.isSafeInteger(sum) ? sum : null;
}

function parse(text: string): { answer: string; tokens: number | null } {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new Error("Grok CLI did not return JSON");
  }

  if (
    !isObject(value) ||
    value.type === "error" ||
    typeof value.text !== "string" ||
    (value.stopReason !== "end_turn" && value.stopReason !== "refusal")
  ) {
    throw new Error("Grok CLI did not complete a turn");
  }

  return { answer: value.text, tokens: tokenCount(value) };
}

/** Official Grok Build CLI adapter. Parsing is local; build only returns argv. */
export const grok: Provider = {
  build(prompt: string, model?: string) {
    return {
      command: "grok",
      args: [
        ...(model ? ["-m", model] : []),
        "-p",
        prompt,
        "--output-format",
        "json",
        "--no-auto-update",
        "--no-subagents",
        "--tools",
        "read_file,grep,list_dir",
      ],
    };
  },
  parse,
};

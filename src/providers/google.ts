import type { Provider } from "../provider.js";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseObject(stdout: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(stdout);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function safeCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function addCounts(values: unknown[]): number | null {
  let sum = 0;
  for (const value of values) {
    const count = safeCount(value);
    if (count === undefined) return null;
    sum += count;
    if (!Number.isSafeInteger(sum)) return null;
  }
  return sum;
}

function optionalCount(usage: JsonObject, key: string): number | null {
  if (!(key in usage)) return 0;
  return safeCount(usage[key]) ?? null;
}

function claudeTokens(root: JsonObject): number | null {
  const usage = isObject(root.usage) ? root.usage : undefined;
  if (usage) {
    const input = safeCount(usage.input_tokens);
    const output = safeCount(usage.output_tokens);
    const cacheCreation = optionalCount(usage, "cache_creation_input_tokens");
    const cacheRead = optionalCount(usage, "cache_read_input_tokens");
    if (
      input === undefined ||
      output === undefined ||
      cacheCreation === null ||
      cacheRead === null
    ) {
      return null;
    }
    return addCounts([input, output, cacheCreation, cacheRead]);
  }

  // Newer Claude Code summaries can expose usage per model when tools or
  // subagents ran. Use this only when the top-level usage object is absent.
  if (!isObject(root.modelUsage)) return null;
  const models = Object.values(root.modelUsage);
  if (models.length === 0) return null;
  const totals: number[] = [];
  for (const model of models) {
    if (!isObject(model)) return null;
    const input = safeCount(model.inputTokens);
    const output = safeCount(model.outputTokens);
    const cacheCreation = optionalCount(model, "cacheCreationInputTokens");
    const cacheRead = optionalCount(model, "cacheReadInputTokens");
    if (
      input === undefined ||
      output === undefined ||
      cacheCreation === null ||
      cacheRead === null
    ) {
      return null;
    }
    const total = addCounts([input, output, cacheCreation, cacheRead]);
    if (total === null) return null;
    totals.push(total);
  }
  return addCounts(totals);
}

function geminiTokens(root: JsonObject): number | null {
  if (!isObject(root.stats)) return null;
  const stats = root.stats;
  if (isObject(stats.models)) {
    const models = Object.values(stats.models);
    if (models.length === 0) return null;
    const totals: number[] = [];
    for (const model of models) {
      if (!isObject(model)) return null;
      const tokenStats = isObject(model.tokens) ? model.tokens : undefined;
      const apiStats = isObject(model.api) ? model.api : undefined;
      const total = safeCount(tokenStats?.total ?? apiStats?.totalTokens);
      if (total === undefined) return null;
      totals.push(total);
    }
    return addCounts(totals);
  }
  return (
    safeCount(isObject(stats.tokens) ? stats.tokens.total : undefined) ?? null
  );
}

export const claude: Provider = {
  build(prompt: string, model?: string) {
    return {
      command: "claude",
      args: [
        "--print",
        "--output-format",
        "json",
        "--tools",
        "",
        "--no-session-persistence",
        ...(model ? ["--model", model] : []),
        prompt,
      ],
    };
  },

  parse(stdout: string) {
    const root = parseObject(stdout);
    const answer =
      root && root.is_error !== true && typeof root.result === "string"
        ? root.result
        : "";
    return { answer, tokens: root ? claudeTokens(root) : null };
  },
};

export const gemini: Provider = {
  build(prompt: string, model?: string) {
    return {
      command: "gemini",
      args: [
        "--prompt",
        prompt,
        "--output-format",
        "json",
        "--approval-mode",
        "plan",
        ...(model ? ["--model", model] : []),
      ],
    };
  },

  parse(stdout: string) {
    const root = parseObject(stdout);
    const answer =
      root && root.error === undefined && typeof root.response === "string"
        ? root.response
        : "";
    return { answer, tokens: root ? geminiTokens(root) : null };
  },
};

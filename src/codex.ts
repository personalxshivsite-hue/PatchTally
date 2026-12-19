import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

/**
 * Read-only, privacy-preserving accounting for a single Codex rollout JSONL.
 * The returned value intentionally contains no source text, paths, prompts,
 * session identifiers, model names, or tool arguments.
 */

export interface CodexTokenTotals {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  freshInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  totalTokens: number | null;
}

export type CodexInspectionIssue =
  | "ambiguous_last_usage"
  | "decreasing_counters"
  | "incomplete_usage"
  | "invalid_counters"
  | "malformed_json"
  | "missing_session_id"
  | "mixed_sessions"
  | "mixed_usage_modes"
  | "no_usage";

export type CodexUsageSource =
  "cumulative_snapshot" | "last_usage_reports" | "none" | "unknown";

export interface CodexInspection {
  format: "codex-rollout-jsonl";
  /** Number of nonblank input lines. */
  lines: number;
  /** Number of lines parsed as JSON objects. */
  records: number;
  malformedLines: number;
  tokenCountEvents: number;
  /** 0, 1, or 2 (where 2 means two or more distinct IDs). */
  sessionCount: 0 | 1 | 2;
  source: CodexUsageSource;
  complete: boolean;
  issues: CodexInspectionIssue[];
  tokens: CodexTokenTotals;
}

type CounterName =
  | "inputTokens"
  | "cachedInputTokens"
  | "outputTokens"
  | "reasoningOutputTokens"
  | "totalTokens";

type PartialUsage = Partial<Record<CounterName, number>>;
type JsonObject = Record<string, unknown>;

const counterNames: readonly CounterName[] = [
  "inputTokens",
  "cachedInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
  "totalTokens",
];

const usageKeys: Readonly<Record<CounterName, string>> = {
  inputTokens: "input_tokens",
  cachedInputTokens: "cached_input_tokens",
  outputTokens: "output_tokens",
  reasoningOutputTokens: "reasoning_output_tokens",
  totalTokens: "total_tokens",
};

const issueOrder: readonly CodexInspectionIssue[] = [
  "ambiguous_last_usage",
  "decreasing_counters",
  "incomplete_usage",
  "invalid_counters",
  "malformed_json",
  "missing_session_id",
  "mixed_sessions",
  "mixed_usage_modes",
  "no_usage",
];

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

function safeCounter(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function readUsage(value: unknown): {
  usage: PartialUsage | undefined;
  invalid: boolean;
} {
  if (!isObject(value)) return { usage: undefined, invalid: false };

  const usage: PartialUsage = {};
  let sawCounter = false;
  let invalid = false;

  for (const counter of counterNames) {
    const key = usageKeys[counter];
    if (!(key in value)) continue;
    sawCounter = true;
    const count = safeCounter(value[key]);
    if (count === undefined) invalid = true;
    else usage[counter] = count;
  }

  if (!sawCounter) return { usage: undefined, invalid };
  if (
    usage.inputTokens !== undefined &&
    usage.cachedInputTokens !== undefined &&
    usage.cachedInputTokens > usage.inputTokens
  ) {
    invalid = true;
  }
  if (
    usage.outputTokens !== undefined &&
    usage.reasoningOutputTokens !== undefined &&
    usage.reasoningOutputTokens > usage.outputTokens
  ) {
    invalid = true;
  }

  if (
    usage.totalTokens !== undefined &&
    usage.inputTokens !== undefined &&
    usage.outputTokens !== undefined &&
    usage.totalTokens !== usage.inputTokens + usage.outputTokens
  ) {
    invalid = true;
  }
  return { usage, invalid };
}

function tokenCountPayload(record: JsonObject): JsonObject | undefined {
  if (record.type === "event_msg" && isObject(record.payload)) {
    return record.payload.type === "token_count" ? record.payload : undefined;
  }
  // Accept the compact form used by a few export wrappers as well.
  if (record.type === "token_count") {
    return isObject(record.payload) ? record.payload : record;
  }
  return undefined;
}

function getTurnId(
  record: JsonObject,
  payload: JsonObject,
): string | undefined {
  const info = isObject(payload.info) ? payload.info : undefined;
  const turn = isObject(payload.turn) ? payload.turn : undefined;
  return (
    nonEmptyString(payload.turn_id) ??
    (info ? nonEmptyString(info.turn_id) : undefined) ??
    (turn ? nonEmptyString(turn.id) : undefined) ??
    nonEmptyString(record.turn_id)
  );
}

function publicTotals(usage: PartialUsage): CodexTokenTotals {
  const inputTokens = usage.inputTokens ?? null;
  const cachedInputTokens = usage.cachedInputTokens ?? null;
  const outputTokens = usage.outputTokens ?? null;
  const reasoningOutputTokens = usage.reasoningOutputTokens ?? null;
  const totalTokens =
    usage.totalTokens ??
    (inputTokens !== null && outputTokens !== null
      ? inputTokens + outputTokens
      : null);

  return {
    inputTokens,
    cachedInputTokens,
    freshInputTokens:
      inputTokens !== null && cachedInputTokens !== null
        ? inputTokens - cachedInputTokens
        : null,
    outputTokens,
    reasoningOutputTokens,
    totalTokens: Number.isSafeInteger(totalTokens) ? totalTokens : null,
  };
}

const maxLineBytes = 8 * 1024 * 1024;
const maxTurnBytes = 8 * 1024 * 1024;
const maxTurnIds = 100_000;

// A short string sliced from parsed JSON can otherwise retain a whole line.
// Copy UTF-16 code units exactly, including escaped unpaired surrogates.
function copyId(id: string): string {
  return Buffer.from(id, "utf16le").toString("utf16le");
}

function accumulator() {
  const issues = new Set<CodexInspectionIssue>();
  let firstSession: string | undefined;
  let sessionCount: 0 | 1 | 2 = 0;
  const previous: PartialUsage = {};
  let latest: PartialUsage | undefined;
  let snapshotCount = 0;
  let deltaCount = 0;
  let sum: PartialUsage = {};
  const turnIds = new Set<string>();
  let turnBytes = 0;
  let overLimit = false;
  let lines = 0;
  let records = 0;
  let malformedLines = 0;
  let tokenCountEvents = 0;

  function addSession(id: string | undefined) {
    if (!id || sessionCount === 2) return;
    if (sessionCount === 0) {
      firstSession = copyId(id);
      sessionCount = 1;
    } else if (id !== firstSession) {
      sessionCount = 2;
      firstSession = undefined;
    }
  }

  function addDelta(usage: PartialUsage, id: string | undefined) {
    if (overLimit) return;
    if (id && !turnIds.has(id)) {
      turnBytes += Buffer.byteLength(id);
      if (turnIds.size === maxTurnIds || turnBytes > maxTurnBytes) {
        // A later snapshot makes turn IDs irrelevant. Defer failure until EOF.
        overLimit = true;
        turnIds.clear();
        return;
      }
      turnIds.add(copyId(id));
    }
    if (deltaCount === 1) {
      sum = usage;
      return;
    }
    // Only counters present and safe across every report can be summed.
    for (const counter of counterNames) {
      const before = sum[counter];
      const next = usage[counter];
      if (
        before === undefined ||
        next === undefined ||
        !Number.isSafeInteger(before + next)
      ) {
        delete sum[counter];
      } else {
        sum[counter] = before + next;
      }
    }
  }

  function accept(rawLine: string) {
    if (rawLine.trim().length === 0) return;
    lines += 1;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine) as unknown;
    } catch {
      malformedLines += 1;
      return;
    }
    if (!isObject(parsed)) {
      malformedLines += 1;
      return;
    }
    records += 1;

    addSession(nonEmptyString(parsed.session_id));
    if (isObject(parsed.payload)) {
      if (parsed.type === "session_meta") {
        addSession(nonEmptyString(parsed.payload.id));
      }
      addSession(nonEmptyString(parsed.payload.session_id));
    }

    const tokenPayload = tokenCountPayload(parsed);
    if (!tokenPayload) return;
    tokenCountEvents += 1;

    const info = isObject(tokenPayload.info) ? tokenPayload.info : tokenPayload;
    const totalResult = readUsage(info.total_token_usage);
    const lastResult = readUsage(info.last_token_usage);
    if (totalResult.invalid || lastResult.invalid)
      issues.add("invalid_counters");

    if (totalResult.usage) {
      if (!latest) turnIds.clear();
      latest = totalResult.usage;
      snapshotCount++;
      for (const counter of counterNames) {
        const before = previous[counter];
        const after = latest[counter];
        if (after === undefined) continue;
        if (before !== undefined && after < before) {
          issues.add("decreasing_counters");
        }
        previous[counter] = after;
      }
    }
    if (lastResult.usage) {
      deltaCount++;
      if (!latest) addDelta(lastResult.usage, getTurnId(parsed, tokenPayload));
    } else if (!totalResult.usage) {
      issues.add("incomplete_usage");
    }
  }

  function finish(): CodexInspection {
    if (malformedLines > 0) issues.add("malformed_json");
    if (sessionCount === 0) issues.add("missing_session_id");
    if (sessionCount === 2) issues.add("mixed_sessions");
    if (tokenCountEvents === 0) issues.add("no_usage");

    let source: CodexUsageSource = "none";
    let usage: PartialUsage = {};
    if (latest) {
      source = "cumulative_snapshot";
      usage = latest;
      if (deltaCount && snapshotCount !== tokenCountEvents) {
        issues.add("mixed_usage_modes");
      }
    } else if (deltaCount) {
      if (overLimit) throw Error("Turn ID limit exceeded");
      source = "last_usage_reports";
      issues.add("incomplete_usage");
      if (deltaCount > 1 && turnIds.size !== deltaCount) {
        issues.add("ambiguous_last_usage");
      } else {
        usage = sum;
      }
    }

    const fatalIssues = new Set<CodexInspectionIssue>([
      "ambiguous_last_usage",
      "decreasing_counters",
      "invalid_counters",
      "malformed_json",
      "missing_session_id",
      "mixed_sessions",
      "mixed_usage_modes",
    ]);
    const fatal = [...issues].some((issue) => fatalIssues.has(issue));
    if (fatal) {
      source = source === "none" ? "none" : "unknown";
      usage = {};
    }

    const totals = publicTotals(usage);
    const hasAllTokenFields =
      totals.inputTokens !== null &&
      totals.cachedInputTokens !== null &&
      totals.outputTokens !== null &&
      totals.reasoningOutputTokens !== null &&
      totals.totalTokens !== null;
    if (source !== "none" && !hasAllTokenFields) issues.add("incomplete_usage");

    const complete =
      !fatal &&
      tokenCountEvents > 0 &&
      hasAllTokenFields &&
      !issues.has("incomplete_usage") &&
      !issues.has("no_usage");

    return {
      format: "codex-rollout-jsonl",
      lines,
      records,
      malformedLines,
      tokenCountEvents,
      sessionCount,
      source,
      complete,
      issues: issueOrder.filter((issue) => issues.has(issue)),
      tokens: totals,
    };
  }

  return { accept, finish };
}

/** Inspect one in-memory rollout without creating an array of lines. */
export function inspect(text: string): CodexInspection {
  const state = accumulator();
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf("\n", start);
    state.accept(text.slice(start, end === -1 ? text.length : end));
    if (end === -1) break;
    start = end + 1;
  }
  return state.finish();
}

/** Read one regular file, bounding each physical line before UTF-8 decoding. */
export function inspectFile(path: string): CodexInspection {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile()) throw Error("Expected a regular file");
    const state = accumulator();
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let pending: Buffer | undefined;
    let length = 0;
    let bytes = 0n;
    // Strip a BOM only at the beginning of the file, never on later lines.
    let decoder = new TextDecoder("utf-8", { fatal: true });
    const subsequent = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    });
    while (true) {
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (!count) break;
      bytes += BigInt(count);
      if (bytes > before.size) throw Error("Input changed during read");
      const data = chunk.subarray(0, count);
      let start = 0;
      while (start < count) {
        const lf = data.indexOf(10, start);
        const end = lf < 0 ? count : lf;
        if (length + end - start > maxLineBytes) {
          throw Error("Input line exceeds 8 MiB");
        }
        if (length || lf < 0) {
          pending ??= Buffer.allocUnsafe(maxLineBytes);
          length += data.copy(pending, length, start, end);
          if (lf < 0) break;
        }
        const line = length
          ? pending!.subarray(0, length)
          : data.subarray(start, end);
        state.accept(decoder.decode(line));
        decoder = subsequent;
        length = 0;
        start = lf + 1;
      }
    }
    if (length) state.accept(decoder.decode(pending!.subarray(0, length)));
    const after = fstatSync(fd, { bigint: true });
    if (
      bytes !== before.size ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs
    ) {
      throw Error("Input changed during read");
    }
    return state.finish();
  } finally {
    closeSync(fd);
  }
}

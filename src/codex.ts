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

function sumDeltas(usages: PartialUsage[]): PartialUsage {
  const result: PartialUsage = {};
  for (const counter of counterNames) {
    if (usages.every((usage) => usage[counter] !== undefined)) {
      const total = usages.reduce((sum, usage) => sum + usage[counter]!, 0);
      if (Number.isSafeInteger(total)) result[counter] = total;
    }
  }
  return result;
}

/**
 * Inspect one Codex rollout JSONL string without retaining or returning its
 * contents. Cumulative snapshots are authoritative; last-token deltas are
 * combined only when their turn IDs make each record independently identifiable.
 * Last-usage reports are always marked incomplete because they are not session
 * totals.
 */
export function inspect(text: string): CodexInspection {
  const issues = new Set<CodexInspectionIssue>();
  const sessionIds = new Set<string>();
  const snapshots: PartialUsage[] = [];
  const deltas: Array<{ usage: PartialUsage; turnId?: string }> = [];
  let lines = 0;
  let records = 0;
  let malformedLines = 0;
  let tokenCountEvents = 0;
  let hasSnapshotMode = false;
  let hasDeltaMode = false;
  let missingUsageEvent = false;
  let invalidCounters = false;

  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.trim().length === 0) continue;
    lines += 1;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine) as unknown;
    } catch {
      malformedLines += 1;
      continue;
    }
    if (!isObject(parsed)) {
      malformedLines += 1;
      continue;
    }
    records += 1;

    if (typeof parsed.session_id === "string") {
      const id = nonEmptyString(parsed.session_id);
      if (id) sessionIds.add(id);
    }
    const payload = isObject(parsed.payload) ? parsed.payload : undefined;
    if (parsed.type === "session_meta" && payload) {
      const id =
        nonEmptyString(payload.id) ?? nonEmptyString(payload.session_id);
      if (id) sessionIds.add(id);
    }
    if (payload) {
      const id = nonEmptyString(payload.session_id);
      if (id) sessionIds.add(id);
    }

    const tokenPayload = tokenCountPayload(parsed);
    if (!tokenPayload) continue;
    tokenCountEvents += 1;

    const info = isObject(tokenPayload.info) ? tokenPayload.info : tokenPayload;
    const totalResult = readUsage(info.total_token_usage);
    const lastResult = readUsage(info.last_token_usage);
    invalidCounters ||= totalResult.invalid || lastResult.invalid;

    if (totalResult.usage) {
      hasSnapshotMode = true;
      snapshots.push(totalResult.usage);
    }
    if (lastResult.usage) {
      hasDeltaMode = true;
      deltas.push({
        usage: lastResult.usage,
        turnId: getTurnId(parsed, tokenPayload),
      });
    }
    if (!totalResult.usage && !lastResult.usage) missingUsageEvent = true;
  }

  if (malformedLines > 0) issues.add("malformed_json");
  if (sessionIds.size === 0) issues.add("missing_session_id");
  if (sessionIds.size > 1) issues.add("mixed_sessions");
  if (tokenCountEvents === 0) issues.add("no_usage");
  if (missingUsageEvent) issues.add("incomplete_usage");
  // `last_token_usage` describes a latest model request, not a cumulative
  // session/turn total. Keep identifiable observations, but never call them
  // complete session accounting without cumulative snapshots.
  if (hasDeltaMode && !hasSnapshotMode) issues.add("incomplete_usage");
  if (invalidCounters) issues.add("invalid_counters");
  if (
    hasSnapshotMode &&
    hasDeltaMode &&
    snapshots.length !== tokenCountEvents
  ) {
    issues.add("mixed_usage_modes");
  }

  let source: CodexUsageSource = "none";
  let usage: PartialUsage = {};
  let decreasingCounters = false;

  if (hasSnapshotMode && snapshots.length > 0) {
    source = "cumulative_snapshot";
    for (let index = 1; index < snapshots.length; index += 1) {
      const previous = snapshots[index - 1]!;
      const current = snapshots[index]!;
      for (const counter of counterNames) {
        const before = previous[counter];
        const after = current[counter];
        if (before !== undefined && after !== undefined && after < before) {
          decreasingCounters = true;
        }
      }
    }
    usage = snapshots[snapshots.length - 1]!;
  } else if (hasDeltaMode && deltas.length > 0) {
    source = "last_usage_reports";
    if (deltas.length === 1) {
      usage = deltas[0]!.usage;
    } else {
      const turnIds = deltas.map((delta) => delta.turnId);
      const allDistinctTurnIds =
        turnIds.every((id): id is string => id !== undefined) &&
        new Set(turnIds).size === turnIds.length;
      if (allDistinctTurnIds) {
        usage = sumDeltas(deltas.map((delta) => delta.usage));
      } else {
        issues.add("ambiguous_last_usage");
      }
    }
  }

  if (decreasingCounters) issues.add("decreasing_counters");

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
    sessionCount: sessionIds.size === 0 ? 0 : sessionIds.size === 1 ? 1 : 2,
    source,
    complete,
    issues: issueOrder.filter((issue) => issues.has(issue)),
    tokens: totals,
  };
}

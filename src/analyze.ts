import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Analysis, Observation } from "./analysis-types.js";
import { tasks } from "./grade.js";
import { lineup } from "./matrix-plan.js";
import { summarize } from "./metrics.js";
import { read } from "./read.js";
import type { Run } from "./types.js";
import { MAX_TOKENS } from "./validate.js";

// Only files created by the matrix writer are evidence. Never execute a
// provider or evaluate an existing report, even for a saved custom request.
function artifact(dir: string, name: string) {
  try {
    return read(join(dir, name), true);
  } catch {
    throw Error("Missing, changed, or unreadable matrix artifact " + name);
  }
}

function parse(text: string, name: string): Record<string, unknown> {
  try {
    const obj = JSON.parse(text);
    // Matrix artifacts use ASCII identifiers and integer counters. Matching
    // the writer's JSON encoding also catches duplicate keys and lossy numbers.
    if (
      obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      JSON.stringify(obj) === text.replace(/[ \t\r\n]/g, "")
    )
      return obj;
  } catch {
    // JSON syntax diagnostics may contain parts of the input file.
  }
  throw Error("Invalid matrix data in " + name);
}

function match(actual: unknown, expected: unknown, name: string) {
  if (!isDeepStrictEqual(actual, expected))
    throw Error("Inconsistent matrix data in " + name);
}

function plan(dir: string) {
  const value = parse(artifact(dir, "plan.json"), "plan.json");
  if (!Array.isArray(value.agents)) throw Error("Invalid matrix plan");
  const entries = lineup(
    value.agents.map((a) => a?.requested),
    value.maxCalls,
  );
  const agents = entries.map(({ label, requested }) => ({ label, requested }));
  match(value, { maxCalls: tasks.length * agents.length, agents }, "plan.json");
  return entries;
}

function bounded(value: unknown, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= max
  );
}

// Only these v1 adapters parse structured usage. Text-only CLIs cannot
// supply reliable token counts, even when two modified files agree.
const metered = new Set(["grok", "codex", "claude", "gemini", "qwen"]);

function terminal(
  line: string,
  provider: string,
  key: { call: number; agent: string; task: string },
) {
  const name = "events.jsonl at call " + key.call;
  const event = parse(line, name);
  const { elapsedMs, error } = event;
  if (error !== null && error !== "execution" && error !== "response")
    throw Error("Invalid error category in " + name);
  const run = event.run as Run | undefined;
  const status = run?.status;
  const tokens = run?.attempts?.[0]?.tokens;
  if (
    !bounded(elapsedMs, Math.floor(Number.MAX_SAFE_INTEGER / tasks.length)) ||
    (tokens !== null &&
      (!metered.has(provider) || !bounded(tokens, MAX_TOKENS))) ||
    (status !== "accepted" && status !== "failed" && status !== "incomplete") ||
    (status === "incomplete"
      ? error === null || tokens !== null
      : error !== null)
  )
    throw Error("Invalid outcome in " + name);
  const expected: Run = {
    status,
    attempts: [{ costMicros: null, reviewSeconds: null, tokens }],
  };
  match(
    event,
    {
      ...key,
      state: error ? "incomplete" : "finished",
      error,
      elapsedMs,
      run: expected,
    },
    name,
  );
  const observation: Observation = { status, elapsedMs, tokens };
  return { observation, run: expected, error };
}

export function analyze(dir: string): Analysis {
  const entries = plan(dir);
  const agents = entries.map(({ label, requested }) => ({ label, requested }));
  const lines = artifact(dir, "events.jsonl").split(
    /\r?\n/,
    2 * tasks.length * agents.length + 2,
  );
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > 2 * tasks.length * agents.length)
    throw Error("Unexpected extra events");
  const runs = agents.map(() =>
    tasks.map((): Run => ({ status: "incomplete", attempts: [] })),
  );
  const results = agents.map(() =>
    tasks.map((): Observation => ({
      status: "incomplete",
      elapsedMs: null,
      tokens: null,
    })),
  );
  const errors = agents.map((): string | null => null);
  let calls = 0;
  // Replay the rotating dispatch order. A stopped provider skips all later
  // tasks. Its one actual failed invocation still has exactly one attempt.
  for (const [i, task] of tasks.entries()) {
    for (let j = 0; j < agents.length; j++) {
      const index = (i + j) % agents.length;
      if (errors[index]) continue;
      const key = { call: ++calls, agent: agents[index].label, task: task.id };
      const offset = (calls - 1) * 2;
      if (!lines[offset + 1])
        throw Error("Missing or unresolved call " + calls + " in events.jsonl");
      const source = "events.jsonl at call " + calls;
      match(parse(lines[offset], source), { ...key, state: "pending" }, source);
      const end = terminal(lines[offset + 1], entries[index].key, key);
      runs[index][i] = end.run;
      results[index][i] = end.observation;
      errors[index] = end.error;
    }
  }
  if (lines.length !== calls * 2) throw Error("Unexpected extra events");
  const analysis = summarize(
    tasks.map((t) => t.id),
    agents.map((agent, i) => ({ ...agent, results: results[i] })),
    calls,
  );
  const summary = parse(artifact(dir, "summary.json"), "summary.json");
  match(
    summary,
    {
      calls,
      assigned: analysis.assigned,
      agents: analysis.agents.map(({ accepted, failed, incomplete }, i) => ({
        ...agents[i],
        accepted,
        failed,
        incomplete,
        error: errors[i],
      })),
    },
    "summary.json",
  );
  for (let i = 1; i < agents.length; i++) {
    const name = agents[i].label + ".json";
    match(
      parse(artifact(dir, name), name),
      {
        version: 1,
        synthetic: false,
        commit: "js-trace-v1",
        evaluator: "trimmed-exact-v1",
        environment: "isolated-cwd",
        baseline: agents[0].label,
        candidate: agents[i].label,
        tasks: tasks.map(({ id }, j) => ({
          id,
          baseline: runs[0][j],
          candidate: runs[i][j],
        })),
      },
      name,
    );
  }
  return analysis;
}

export function analysisText(a: Analysis): string {
  const time = (ms: number | null) =>
    ms === null ? "unknown" : (ms / 1000).toFixed(3) + " s";
  const pct = (n: number | null) =>
    n === null ? "unknown" : (n > 0 ? "+" : "") + n.toFixed(2) + "%";
  const lines = [
    "PatchTally / " +
      (a.synthetic ? "SYNTHETIC / " : "") +
      a.suite +
      " / " +
      a.calls +
      " of " +
      a.assigned +
      " calls made",
    "First agent is the baseline. Names reflect requests.",
  ];
  for (const x of a.agents) {
    lines.push(
      "",
      x.label +
        " · " +
        x.requested +
        " · " +
        x.accepted +
        "/" +
        a.tasks.length +
        " passed · " +
        x.failed +
        " failed · " +
        x.incomplete +
        " incomplete",
      "  Total " +
        time(x.totalMs) +
        " · median " +
        time(x.medianMs) +
        " · mean " +
        time(x.meanMs) +
        " · tokens " +
        (x.tokens ?? "unknown"),
    );
  }
  for (const p of a.pairs) {
    lines.push(
      "",
      p.candidate +
        " vs " +
        a.agents[0].label +
        " · " +
        p.gains +
        " gains · " +
        p.regressions +
        " regressions",
      "  Elapsed " +
        pct(p.elapsedChangePct) +
        " · tokens " +
        pct(p.tokenChangePct),
      "  " +
        p.timedPairs +
        " timed pairs · " +
        p.faster +
        " faster · " +
        p.slower +
        " slower · " +
        p.tied +
        " tied",
    );
    if (p.largestEffect)
      lines.push(
        "  Excluding the largest time gap (" +
          p.largestEffect.task +
          ") · elapsed " +
          pct(p.largestEffect.withoutTaskChangePct),
      );
  }
  return [
    ...lines,
    "",
    "Small JavaScript trace suite only. Cost and review time are unknown.",
  ].join("\n");
}

// Offline illustration. Both agents pass four questions, but one previously
// passing task regresses and another improves. Values are entirely invented.
export function analysisDemo(): Analysis {
  const example = (
    label: string,
    ms: number[],
    failed: number,
    tokens: number[],
  ) => ({
    label,
    requested: label === "example-1" ? "Example baseline" : "Example candidate",
    results: ms.map((elapsedMs, i): Observation => ({
      status: i === failed ? "failed" : "accepted",
      elapsedMs,
      tokens: tokens[i],
    })),
  });
  const agents = [
    example(
      "example-1",
      [4300, 8400, 5120, 2610, 3970],
      2,
      [730, 905, 795, 602, 818],
    ),
    example(
      "example-2",
      [3400, 3800, 4710, 3060, 3270],
      4,
      [689, 728, 809, 649, 725],
    ),
  ];
  return {
    ...summarize(
      tasks.map((t) => t.id),
      agents,
      tasks.length * agents.length,
    ),
    synthetic: true,
  };
}

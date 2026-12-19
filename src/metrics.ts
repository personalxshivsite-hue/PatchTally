import type {
  AgentSummary,
  Analysis,
  Observation,
  PairAnalysis,
} from "./analysis-types.js";

type Agent = { label: string; requested: string; results: Observation[] };

function total(
  results: Observation[],
  field: "elapsedMs" | "tokens",
): number | null {
  let sum = 0;
  for (const result of results) {
    const value = result[field];
    if (result.status === "incomplete" || value === null) return null;
    sum += value;
  }
  return sum;
}

function summarizeAgent(agent: Agent): AgentSummary {
  const { results } = agent;
  const totalMs = total(results, "elapsedMs");
  let medianMs = null;
  if (totalMs !== null && results.length) {
    const sorted = results.map((r) => r.elapsedMs!).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    medianMs =
      sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return {
    ...agent,
    accepted: results.filter((r) => r.status === "accepted").length,
    failed: results.filter((r) => r.status === "failed").length,
    incomplete: results.filter((r) => r.status === "incomplete").length,
    totalMs,
    meanMs:
      totalMs === null || !results.length ? null : totalMs / results.length,
    medianMs,
    tokens: total(results, "tokens"),
  };
}

function change(base: number | null, candidate: number | null): number | null {
  if (base === null || base === 0 || candidate === null) return null;
  return ((candidate - base) / base) * 100;
}

function compareAgents(
  tasks: string[],
  base: AgentSummary,
  candidate: AgentSummary,
): PairAnalysis {
  let gains = 0,
    regressions = 0,
    faster = 0,
    slower = 0,
    tied = 0;
  let largestEffect: PairAnalysis["largestEffect"] = null;
  for (const [i, task] of tasks.entries()) {
    const a = base.results[i];
    const b = candidate.results[i];
    if (a.status === "incomplete" || b.status === "incomplete") continue;
    if (a.status === "failed" && b.status === "accepted") gains++;
    if (a.status === "accepted" && b.status === "failed") regressions++;

    if (a.elapsedMs === null || b.elapsedMs === null) continue;
    const deltaMs = b.elapsedMs - a.elapsedMs;
    if (deltaMs < 0) faster++;
    else if (deltaMs > 0) slower++;
    else tied++;

    // Keep the first task in assignment order on equal absolute differences.
    if (
      base.totalMs !== null &&
      candidate.totalMs !== null &&
      (!largestEffect || Math.abs(deltaMs) > Math.abs(largestEffect.deltaMs))
    ) {
      largestEffect = {
        task,
        deltaMs,
        withoutTaskChangePct: change(
          base.totalMs - a.elapsedMs,
          candidate.totalMs - b.elapsedMs,
        ),
      };
    }
  }
  return {
    candidate: candidate.label,
    gains,
    regressions,
    faster,
    slower,
    tied,
    timedPairs: faster + slower + tied,
    elapsedChangePct: change(base.totalMs, candidate.totalMs),
    tokenChangePct: change(base.tokens, candidate.tokens),
    largestEffect,
  };
}

export function summarize(
  tasks: string[],
  agents: Agent[],
  calls: number,
): Analysis {
  const summaries = agents.map(summarizeAgent);
  return {
    version: 1,
    suite: "js-trace-v1",
    assigned: tasks.length * agents.length,
    calls,
    tasks,
    agents: summaries,
    pairs: summaries
      .slice(1)
      .map((candidate) => compareAgents(tasks, summaries[0], candidate)),
  };
}

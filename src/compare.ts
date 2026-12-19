import type { Attempt, Metrics, Report, Run, Study } from "./types.js";

function total(
  attempts: Attempt[],
  field: "costMicros" | "reviewSeconds" | "tokens",
): number | null {
  if (attempts.length === 0) return null;

  let sum = 0;
  for (const attempt of attempts) {
    const value = attempt[field];
    if (value === null || !Number.isFinite(value) || value < 0) return null;
    if (field !== "reviewSeconds" && !Number.isSafeInteger(value)) return null;
    sum += value;
    if (!Number.isFinite(sum) || sum > Number.MAX_SAFE_INTEGER) return null;
    if (field !== "reviewSeconds" && !Number.isSafeInteger(sum)) return null;
  }
  return sum;
}

function metrics(runs: Run[]): Metrics {
  const attempts = runs.flatMap((run) => run.attempts);
  const accepted = runs.filter((run) => run.status === "accepted").length;
  const hasRunWithoutAttempts = runs.some((run) => run.attempts.length === 0);
  const aggregate = (field: "costMicros" | "reviewSeconds" | "tokens") =>
    hasRunWithoutAttempts ? null : total(attempts, field);
  const costMicros = aggregate("costMicros");
  return {
    accepted,
    critical: runs.filter((run) => run.status === "critical").length,
    incomplete: runs.filter((run) => run.status === "incomplete").length,
    attempts: attempts.length,
    costMicros,
    reviewSeconds: aggregate("reviewSeconds"),
    tokens: aggregate("tokens"),
    costPerAcceptedMicros:
      costMicros === null || accepted === 0 ? null : costMicros / accepted,
  };
}

export function compare(study: Study): Report {
  const baseline = metrics(study.tasks.map((task) => task.baseline));
  const candidate = metrics(study.tasks.map((task) => task.candidate));
  const regressions = study.tasks.filter(
    (task) =>
      task.baseline.status === "accepted" && task.candidate.status === "failed",
  ).length;
  const gains = study.tasks.filter(
    (task) =>
      task.baseline.status !== "accepted" &&
      task.baseline.status !== "incomplete" &&
      task.candidate.status === "accepted",
  ).length;

  const reasons: string[] = [];
  let verdict: Report["verdict"];

  if (candidate.critical > 0 || regressions > 0) {
    verdict = "reject";
    if (candidate.critical > 0)
      reasons.push(
        `${candidate.critical} candidate run(s) had critical findings`,
      );
    if (regressions > 0)
      reasons.push(
        `${regressions} baseline-accepted task(s) failed with the candidate`,
      );
  } else {
    const hasIncomplete = baseline.incomplete > 0 || candidate.incomplete > 0;
    const hasMissingCostOrReview =
      baseline.costMicros === null ||
      candidate.costMicros === null ||
      baseline.reviewSeconds === null ||
      candidate.reviewSeconds === null;
    const hasNoTasks = study.tasks.length === 0;

    if (hasIncomplete || hasMissingCostOrReview || hasNoTasks) {
      verdict = "inconclusive";
      if (hasIncomplete) reasons.push("one or more runs are incomplete");
      if (hasMissingCostOrReview)
        reasons.push(
          "cost or review-time measurements are missing or overflowed",
        );
      if (hasNoTasks) reasons.push("the study contains no paired tasks");
    } else {
      const qualityDidNotDrop = candidate.accepted >= baseline.accepted;
      const reviewTimeDidNotRise =
        candidate.reviewSeconds! <= baseline.reviewSeconds!;
      const costImproved = candidate.costMicros! < baseline.costMicros!;

      if (
        candidate.accepted > 0 &&
        qualityDidNotDrop &&
        reviewTimeDidNotRise &&
        costImproved
      ) {
        verdict = "review";
        reasons.push(
          "candidate costs less with no accepted-task or review-time loss; inspect the paired evidence",
        );
      } else {
        verdict = "inconclusive";
        if (!qualityDidNotDrop)
          reasons.push("candidate accepted fewer tasks than baseline");
        if (candidate.accepted === 0)
          reasons.push("candidate accepted no tasks");
        if (!reviewTimeDidNotRise)
          reasons.push("candidate required more review time than baseline");
        if (!costImproved)
          reasons.push("candidate did not reduce aggregate measured cost");
      }
    }
  }

  if (
    !study.synthetic &&
    verdict === "review" &&
    study.costBasis !== "provider"
  ) {
    verdict = "inconclusive";
    reasons.push("review requires provider charges on both sides");
  }
  return { study, baseline, candidate, regressions, gains, verdict, reasons };
}

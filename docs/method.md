# Comparison method

PatchTally compares paired task runs from the same study. Each task has one baseline and one candidate outcome, and each outcome may contain multiple attempts. All attempt measurements are summed; the report also counts accepted, critical, incomplete, and total attempts.

An aggregate measurement is `null` when a run has no attempts, any attempt is missing that measurement, a value is negative or invalid for its unit (cost and tokens must be safe integers), or summing the values exceeds JavaScript's safe numeric range. Cost and review-time totals must be present for both sides before the result can be considered for review. Tokens are reported when measurable but do not decide the verdict.

The verdict is deliberately conservative:

- **reject** if any candidate run is critical or a task accepted by baseline fails with the candidate.
- **inconclusive** if either side has an incomplete run, required cost/review data is missing, there are no paired tasks, candidate acceptance drops, candidate review time rises, or aggregate cost does not fall.
- **review** only when aggregate candidate cost is lower, candidate accepted-task count is no lower, no paired accepted task regresses, and candidate review time is no higher. This is a prompt for human review, not a claim that the candidate is universally better.

`gains` counts candidate-accepted tasks that baseline failed or marked critical; incomplete baseline tasks are excluded because their outcome is unknown. `regressions` counts baseline-accepted tasks that the candidate explicitly failed; critical findings are handled separately as reject conditions. Incomplete results remain inconclusive rather than being treated as definite failures. A candidate with zero accepted tasks cannot receive a review verdict, even if it costs less.

The report sums every attempt, including retries. It does not discard expensive failed attempts or calculate savings from only a cheapest/best run. `costPerAcceptedMicros` is the aggregate cost divided by accepted tasks, and is `null` when cost is unavailable or no task was accepted. A benchmark should preserve the study's task set, evaluator, environment, commit, and strategy descriptions so reviewers can interpret these measurements.

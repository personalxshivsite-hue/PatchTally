import type { Metrics, Pair, Report, Run } from "./types.js";

/** Render a self-contained, privacy-conscious comparison report. */
export function html(report: Report): string {
  const { baseline, candidate, study } = report;
  const taskCount = study.tasks.length;
  const verdict = verdictCopy(report.verdict);
  const costChange = compareCost(baseline.costMicros, candidate.costMicros);

  const accountingRows: Array<{
    label: string;
    before: string;
    after: string;
    note?: string;
  }> = [
    {
      label: "Accepted outcomes",
      before: count(baseline.accepted),
      after: count(candidate.accepted),
    },
    {
      label: "Critical outcomes",
      before: count(baseline.critical),
      after: count(candidate.critical),
    },
    {
      label: "Incomplete outcomes",
      before: count(baseline.incomplete),
      after: count(candidate.incomplete),
    },
    {
      label: "Attempts",
      before: count(baseline.attempts),
      after: count(candidate.attempts),
    },
    {
      label: "Total cost",
      before: money(baseline.costMicros),
      after: money(candidate.costMicros),
      note: "USD, from recorded micro-units",
    },
    {
      label: "Cost per accepted outcome",
      before: money(baseline.costPerAcceptedMicros),
      after: money(candidate.costPerAcceptedMicros),
      note: "USD",
    },
    {
      label: "Review time",
      before: duration(baseline.reviewSeconds),
      after: duration(candidate.reviewSeconds),
    },
    {
      label: "Token use",
      before: count(baseline.tokens),
      after: count(candidate.tokens),
    },
  ];

  const rows = accountingRows
    .map(
      (row) => `
    <div class="ledger-row" role="row">
      <div class="ledger-label" role="cell">${escapeHtml(row.label)}${row.note ? `<span>${escapeHtml(row.note)}</span>` : ""}</div>
      <div class="ledger-value" role="cell">${escapeHtml(row.before)}</div>
      <div class="ledger-value candidate-value" role="cell">${escapeHtml(row.after)}</div>
    </div>`,
    )
    .join("");

  const pairs = study.tasks
    .map((pair, index) => renderPair(pair, index))
    .join("");
  const pairList =
    taskCount === 0
      ? '<div class="empty-state">No paired outcomes are available in this report.</div>'
      : `<div class="pair-list">${pairs}</div>`;

  const outcomeSummary =
    report.verdict === "reject"
      ? "The candidate has a blocking regression signal."
      : report.verdict === "inconclusive"
        ? "The available evidence does not settle the comparison."
        : "The candidate is ready for a human review.";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="description" content="A private, paired outcome and cost report from PatchTally.">
  <title>PatchTally — comparison report</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #20201e;
      --muted: #706f69;
      --line: #e6e4dd;
      --paper: #fbfaf7;
      --card: #fff;
      --green: #14765f;
      --green-wash: #e9f5ef;
      --red: #a33e37;
      --red-wash: #fbefed;
      --gold: #8e671d;
      --gold-wash: #faf3df;
      --accent: #d8f06d;
      --shadow: 0 16px 50px rgb(39 37 29 / 7%);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--paper);
      color: var(--ink);
      font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .shell { max-width: 1080px; margin: 0 auto; padding: 28px 28px 64px; }
    .masthead { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 28px; }
    .brand { display: flex; align-items: center; gap: 11px; font-size: 14px; font-weight: 760; letter-spacing: -.03em; }
    .brand-mark { display: grid; width: 30px; height: 30px; place-items: center; border-radius: 9px; background: var(--ink); color: var(--accent); font-size: 17px; font-weight: 850; }
    .private-tag, .synthetic-tag { border: 1px solid var(--line); border-radius: 999px; padding: 6px 10px; color: var(--muted); background: rgb(255 255 255 / 64%); font-size: 11px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; }
    .hero { position: relative; overflow: hidden; border: 1px solid #282925; border-radius: 24px; padding: clamp(26px, 5vw, 54px); background: #252723; color: #faf9f4; box-shadow: var(--shadow); }
    .hero::after { position: absolute; top: -105px; right: -65px; width: 340px; height: 340px; border: 1px solid rgb(216 240 109 / 24%); border-radius: 50%; content: ""; box-shadow: 0 0 0 40px rgb(216 240 109 / 3%), 0 0 0 82px rgb(216 240 109 / 3%); pointer-events: none; }
    .hero-top { position: relative; z-index: 1; display: flex; align-items: flex-start; justify-content: space-between; gap: 26px; }
    .eyebrow { margin: 0 0 14px; color: var(--accent); font-size: 11px; font-weight: 760; letter-spacing: .16em; text-transform: uppercase; }
    h1 { max-width: 620px; margin: 0; font-size: clamp(31px, 5vw, 54px); line-height: 1.02; letter-spacing: -.055em; }
    .hero-copy { max-width: 560px; margin: 15px 0 0; color: #c8c8bf; font-size: 15px; }
    .verdict { flex: 0 0 auto; display: flex; align-items: center; gap: 9px; border: 1px solid rgb(255 255 255 / 15%); border-radius: 999px; padding: 9px 13px; background: rgb(255 255 255 / 6%); color: #f7f5ec; font-size: 12px; font-weight: 690; }
    .verdict-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 12px rgb(216 240 109 / 55%); }
    .hero-foot { position: relative; z-index: 1; display: flex; align-items: center; gap: 10px; margin-top: 31px; color: #b9bab0; font-size: 12px; }
    .hero-foot .synthetic-tag { padding: 4px 8px; border-color: rgb(255 255 255 / 18%); background: transparent; color: #e0dfd5; font-size: 10px; }
    .overview { display: grid; grid-template-columns: 1.15fr .8fr .8fr 1.3fr; gap: 14px; margin: 16px 0 46px; }
    .stat { min-height: 119px; border: 1px solid var(--line); border-radius: 17px; padding: 20px; background: var(--card); }
    .stat.primary { border-color: #d8e2ad; background: #f4f8e8; }
    .stat-label { color: var(--muted); font-size: 12px; font-weight: 620; }
    .stat-value { overflow-wrap:anywhere; margin-top: 10px; font-size: clamp(27px, 4vw, 38px); font-weight: 760; line-height: 1; letter-spacing: -.05em; font-variant-numeric: tabular-nums; }
    .denominator { color: #75776c; font-size: .48em; font-weight: 600; }
    .stat-detail { margin-top: 8px; color: var(--muted); font-size: 12px; }
    .cost-stat { border-color: #d8e2ad; background: #f4f8e8; }
    .cost-stat.increase { border-color: #e6c8c3; background: #fcf3f1; }
    .cost-stat.increase .stat-value { color: var(--red); }
    .cost-stat.saving .stat-value { color: var(--green); }
    .cost-stat.same .stat-value, .cost-stat.unknown .stat-value { font-size: clamp(22px, 3.2vw, 31px); }
    .section-head { display: flex; align-items: end; justify-content: space-between; gap: 18px; margin: 0 0 16px; }
    .section-kicker { margin: 0 0 5px; color: var(--muted); font-size: 10px; font-weight: 760; letter-spacing: .14em; text-transform: uppercase; }
    h2 { margin: 0; font-size: 24px; letter-spacing: -.04em; }
    .section-note { color: var(--muted); font-size: 12px; }
    .ledger { overflow: hidden; border: 1px solid var(--line); border-radius: 17px; background: var(--card); }
    .ledger-head, .ledger-row { display: grid; grid-template-columns: minmax(170px, 1.6fr) 1fr 1fr; align-items: center; gap: 20px; padding: 13px 20px; }
    .ledger-head { border-bottom: 1px solid var(--line); background: #f5f4f0; color: var(--muted); font-size: 10px; font-weight: 750; letter-spacing: .11em; text-transform: uppercase; }
    .ledger-row { min-height: 54px; border-bottom: 1px solid #f0efeb; font-size: 13px; }
    .ledger-row:last-child { border-bottom: 0; }
    .ledger-label { font-weight: 620; }
    .ledger-label span { display: block; margin-top: 2px; color: var(--muted); font-size: 10px; font-weight: 450; }
    .ledger-value { overflow-wrap:anywhere; min-width:0; color: #5d5c56; font-variant-numeric: tabular-nums; }
    .candidate-value { color: var(--ink); font-weight: 700; }
    .paired { margin-top: 46px; }
    .pair-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; }
    .pair-card { min-width: 0; border: 1px solid var(--line); border-radius: 15px; padding: 16px 18px; background: var(--card); }
    .pair-title { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 14px; color: var(--muted); font-size: 11px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; }
    .pair-change { color: var(--ink); letter-spacing: 0; text-transform: none; }
    .pair-values { display: grid; grid-template-columns: 1fr 24px 1fr; align-items: center; gap: 9px; }
    .pair-spend { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; margin-top: 15px; border-top: 1px solid #efeee9; padding-top: 12px; }
    .spend-side { min-width: 0; }
    .spend-heading { display: flex; justify-content: space-between; gap: 5px; color: var(--muted); font-size: 10px; }
    .spend-heading span { text-align: right; }
    .spend-value { display: block; overflow-wrap: anywhere; margin-top: 4px; font-size: 13px; font-weight: 740; font-variant-numeric: tabular-nums; }
    .spend-detail { display: block; margin-top: 2px; color: var(--muted); font-size: 10px; }
    .spend-partial .spend-value, .spend-unknown .spend-value { color: var(--gold); }
    .spend-empty .spend-value { color: var(--muted); }
    .outcome { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
    .outcome-name { overflow: hidden; color: var(--muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
    .status { border-radius: 999px; padding: 4px 8px; font-size: 10px; font-weight: 730; text-transform: capitalize; white-space: nowrap; }
    .status-accepted { background: var(--green-wash); color: var(--green); }
    .status-failed, .status-critical { background: var(--red-wash); color: var(--red); }
    .status-incomplete { background: var(--gold-wash); color: var(--gold); }
    .arrow { color: #aaa9a2; text-align: center; }
    .empty-state { border: 1px dashed #d4d2c9; border-radius: 15px; padding: 28px; color: var(--muted); text-align: center; }
    .decision { display: grid; grid-template-columns: auto 1fr; gap: 15px; align-items: start; margin-top: 34px; border-top: 1px solid var(--line); padding-top: 22px; }
    .decision-mark { display: grid; width: 34px; height: 34px; place-items: center; border-radius: 11px; background: #eeede8; color: #53534e; font-size: 15px; font-weight: 800; }
    .decision h2 { font-size: 16px; letter-spacing: -.02em; }
    .decision p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
    footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-top: 42px; color: #8a8982; font-size: 11px; }
    @media (max-width: 700px) {
      .shell { padding: 18px 15px 42px; }
      .masthead { margin-bottom: 17px; }
      .hero { border-radius: 19px; }
      .hero-top { display: block; }
      .verdict { display: inline-flex; margin-top: 19px; }
      .overview { grid-template-columns: 1fr 1fr; gap: 9px; margin-bottom: 36px; }
      .stat { min-height: 98px; padding: 15px; }
      .stat.primary { grid-column: 1 / -1; }
      .ledger-head, .ledger-row { grid-template-columns: minmax(120px, 1.4fr) .8fr .8fr; gap: 9px; padding-right: 12px; padding-left: 12px; }
      .ledger-head { font-size: 9px; }
      .ledger-row { font-size: 11px; }
      .ledger-label span { font-size: 9px; }
      .section-head { align-items: start; flex-direction: column; gap: 5px; }
      .pair-list { grid-template-columns: 1fr; }
      .pair-values { grid-template-columns: 1fr 18px 1fr; gap: 5px; }
      .pair-spend { gap: 7px; }
    }
    @media (max-width: 390px) {
      .pair-spend { grid-template-columns: 1fr; }
      .spend-side + .spend-side { border-top: 1px dashed var(--line); padding-top: 8px; }
    }
    @media print {
      body { background: #fff; }
      .shell { max-width: none; padding: 0; }
      .hero, .stat, .ledger, .pair-card { box-shadow: none; break-inside: avoid; }
      .hero { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <main class="shell">
    <header class="masthead">
      <div class="brand"><span class="brand-mark" aria-hidden="true">P</span><span>PatchTally</span></div>
      <div class="private-tag">Private view · identifiers omitted</div>
    </header>

    <section class="hero" aria-labelledby="report-title">
      <div class="hero-top">
        <div>
          <p class="eyebrow">Paired evaluation report</p>
          <h1 id="report-title">${baseline.accepted} → ${candidate.accepted} accepted</h1>
          <p class="hero-copy">Cost per accepted fix went from ${money(baseline.costPerAcceptedMicros)} to ${money(candidate.costPerAcceptedMicros)}. A dash indicates missing evidence or no accepted fixes.</p>
        </div>
        <div class="verdict"><span class="verdict-dot" aria-hidden="true"></span>${escapeHtml(verdict)}</div>
      </div>
      <div class="hero-foot">${taskCount} paired ${taskCount === 1 ? "task" : "tasks"} <span aria-hidden="true">·</span> <span class="synthetic-tag">${study.synthetic ? "Synthetic data" : study.costBasis === "provider" ? "Reported charges" : study.costBasis === "estimate" ? "Estimates" : "Unverified basis"}</span></div>
    </section>

    <section class="overview" aria-label="Outcome summary">
      <article class="stat primary">
        <div class="stat-label">Candidate accepted</div>
        <div class="stat-value">${count(candidate.accepted)}<span class="denominator"> / ${count(taskCount)}</span></div>
        <div class="stat-detail">Accepted paired outcomes</div>
      </article>
      <article class="stat">
        <div class="stat-label">Improvements</div>
        <div class="stat-value">${count(report.gains)}</div>
        <div class="stat-detail">Reported task gains</div>
      </article>
      <article class="stat">
        <div class="stat-label">Regressions</div>
        <div class="stat-value">${count(report.regressions)}</div>
        <div class="stat-detail">Reported task regressions</div>
      </article>
      <article class="stat cost-stat ${costChange.kind}">
        <div class="stat-label">Total cost change</div>
        <div class="stat-value">${escapeHtml(costChange.value)}</div>
        <div class="stat-detail">${escapeHtml(costChange.detail)}</div>
      </article>
    </section>

    <section aria-labelledby="accounting-title">
      <div class="section-head">
        <div><p class="section-kicker">Resource accounting</p><h2 id="accounting-title">Totals across attempts</h2></div>
        <div class="section-note">Baseline and candidate totals · retries included</div>
      </div>
      <div class="ledger" role="table" aria-label="Baseline and candidate accounting">
        <div class="ledger-head" role="row"><div role="columnheader">Measure</div><div role="columnheader">Baseline</div><div role="columnheader">Candidate</div></div>
        ${rows}
      </div>
    </section>

    <section class="paired" aria-labelledby="paired-title">
      <div class="section-head">
        <div><p class="section-kicker">Task by task</p><h2 id="paired-title">Outcomes, paired.</h2></div>
        <div class="section-note">Per-side spend sums every attempt, including retries</div>
      </div>
      ${pairList}
    </section>

    <section class="decision" aria-label="Decision summary">
      <div class="decision-mark" aria-hidden="true">✓</div>
      <div><h2>Decision snapshot</h2><p>${escapeHtml(outcomeSummary)} Free-text notes and source identifiers are omitted from this privacy-conscious export.</p></div>
    </section>
    <footer><span>PatchTally · paired evaluation</span><span>Self-contained report · no scripts · no external assets</span></footer>
  </main>
</body>
</html>`;
}

function renderPair(pair: Pair, index: number): string {
  const before = pair.baseline.status;
  const after = pair.candidate.status;
  const change =
    before === after
      ? "Unchanged"
      : `${statusName(before)} → ${statusName(after)}`;
  return `<article class="pair-card">
    <div class="pair-title"><span>Pair ${String(index + 1).padStart(2, "0")}</span><span class="pair-change">${escapeHtml(change)}</span></div>
    <div class="pair-values">
      ${renderStatus("Baseline", pair.baseline)}
      <span class="arrow" aria-hidden="true">→</span>
      ${renderStatus("Candidate", pair.candidate)}
    </div>
    <div class="pair-spend" aria-label="Task cost across attempts">
      ${renderTaskSpend("Baseline", pair.baseline)}
      ${renderTaskSpend("Candidate", pair.candidate)}
    </div>
  </article>`;
}

function renderTaskSpend(label: string, run: Run): string {
  const spend = taskSpend(run);
  const attemptLabel = `${run.attempts.length} ${run.attempts.length === 1 ? "attempt" : "attempts"}`;
  return `<div class="spend-side spend-${spend.kind}">
    <div class="spend-heading"><strong>${label}</strong><span>${attemptLabel}</span></div>
    <strong class="spend-value">${escapeHtml(spend.value)}</strong>
    <span class="spend-detail">${escapeHtml(spend.detail)}</span>
  </div>`;
}

function taskSpend(run: Run): {
  value: string;
  detail: string;
  kind: "known" | "partial" | "unknown" | "empty";
} {
  if (run.attempts.length === 0) {
    return { value: "No attempts", detail: "No spend recorded", kind: "empty" };
  }
  const knownCosts = run.attempts
    .map((attempt) => attempt.costMicros)
    .filter(
      (value): value is number => value !== null && Number.isFinite(value),
    );
  if (!Number.isSafeInteger(knownCosts.reduce((sum, n) => sum + n, 0))) {
    return {
      value: "Unavailable",
      detail: "Cost exceeds numeric precision",
      kind: "unknown",
    };
  }
  if (knownCosts.length === run.attempts.length) {
    return {
      value: money(knownCosts.reduce((total, value) => total + value, 0)),
      detail: `${run.attempts.length} ${run.attempts.length === 1 ? "attempt" : "attempts"} · retries included`,
      kind: "known",
    };
  }
  if (knownCosts.length === 0) {
    return {
      value: "Unknown",
      detail: `No cost recorded for ${run.attempts.length} ${run.attempts.length === 1 ? "attempt" : "attempts"}`,
      kind: "unknown",
    };
  }
  return {
    value: `Partial · ${money(knownCosts.reduce((total, value) => total + value, 0))}`,
    detail: `Known for ${knownCosts.length} of ${run.attempts.length} attempts`,
    kind: "partial",
  };
}

function compareCost(
  baselineMicros: number | null,
  candidateMicros: number | null,
): {
  value: string;
  detail: string;
  kind: "saving" | "increase" | "same" | "unknown";
} {
  if (
    baselineMicros === null ||
    candidateMicros === null ||
    !Number.isFinite(baselineMicros) ||
    !Number.isFinite(candidateMicros)
  ) {
    return {
      value: "Unavailable",
      detail: "Missing totals · no change inferred",
      kind: "unknown",
    };
  }
  const delta = candidateMicros - baselineMicros;
  const totals = `${money(baselineMicros)} baseline → ${money(candidateMicros)} candidate`;
  if (delta === 0)
    return { value: "$0.00", detail: `Same spend · ${totals}`, kind: "same" };
  if (delta < 0) {
    return {
      value: `−${money(-delta)}`,
      detail: `Candidate cost less · ${totals}`,
      kind: "saving",
    };
  }
  return {
    value: `+${money(delta)}`,
    detail: `Candidate cost more · ${totals}`,
    kind: "increase",
  };
}

function renderStatus(label: string, run: Run): string {
  const value = run.status;
  return `<div class="outcome"><span class="outcome-name">${label}</span><span class="status status-${value}">${escapeHtml(statusName(value))}</span></div>`;
}

function statusName(status: Run["status"]): string {
  return status === "critical"
    ? "Critical"
    : status[0].toUpperCase() + status.slice(1);
}

function verdictCopy(verdict: Report["verdict"]): string {
  switch (verdict) {
    case "reject":
      return "Reject candidate";
    case "inconclusive":
      return "Inconclusive";
    case "review":
      return "Human review";
  }
}

function count(value: number | null): string {
  return value === null || !Number.isFinite(value)
    ? "—"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
        value,
      );
}

function money(micros: number | null): string {
  if (micros === null || !Number.isFinite(micros)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(micros / 1_000_000);
}

function duration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  let remaining = Math.max(0, Math.round(seconds));
  const hours = Math.floor(remaining / 3600);
  remaining -= hours * 3600;
  const minutes = Math.floor(remaining / 60);
  const secs = remaining - minutes * 60;
  if (hours > 0)
    return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  if (minutes > 0) return `${minutes}m ${String(secs).padStart(2, "0")}s`;
  return `${secs}s`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return character;
    }
  });
}

import type { Analysis, AgentSummary, PairAnalysis } from "./analysis-types.js";

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const count = (n: number | null) => (n === null ? "Unknown" : number.format(n));
const time = (ms: number | null) =>
  ms === null ? "Unknown" : count(ms / 1000) + " s";

function change(n: number | null) {
  if (n === null) return "Unknown";
  if (!n) return "0%";
  return (
    (n < 0 ? "−" : "+") +
    (Math.abs(n) < 0.05 ? "&lt;0.1" : Math.abs(n).toFixed(1)) +
    "%"
  );
}

function finding(base: AgentSummary, agent: AgentSummary, p: PairAnalysis) {
  if (agent.incomplete || base.incomplete)
    return "Incomplete run. Compare the recorded observations below.";
  const score =
    agent.accepted === base.accepted
      ? "Equal pass counts"
      : agent.accepted > base.accepted
        ? "More tasks passed"
        : "Fewer tasks passed";
  if (p.regressions)
    return (
      score +
      ", " +
      p.regressions +
      " regression" +
      (p.regressions === 1 ? "" : "s") +
      "."
    );
  const diff = p.elapsedChangePct;
  if (diff === null) return score + ". Time change unknown.";
  if (!diff) return score + ", equal total time.";
  return (
    score +
    ", <em>" +
    change(Math.abs(diff)).slice(1) +
    (diff < 0 ? " less" : " more") +
    " time</em>."
  );
}

function sensitivity(p: PairAnalysis) {
  const effect = p.largestEffect;
  if (!effect) return "Unknown. No largest time gap was reported.";
  return `Largest absolute time gap on <b>${escape(effect.task)}</b>
    (${effect.deltaMs > 0 ? "+" : ""}${time(effect.deltaMs)}).
    Without this task, total time change is <b>${change(effect.withoutTaskChangePct)}</b>.`;
}

function observation(agent: AgentSummary, i: number, max: number) {
  const { status, elapsedMs, tokens } = agent.results[i];
  const width = elapsedMs && max ? (100 * elapsedMs) / max : 0;
  const verdict = {
    accepted: "Passed",
    failed: "Failed",
    incomplete: "Incomplete",
  }[status];
  return `<div class="row"><b>${escape(agent.label)}</b>
    <span class="track" aria-hidden="true"><i style="width:${width}%"></i></span>
    <span>${time(elapsedMs)}</span><span class="${status}">${verdict}</span>
    <span>${count(tokens)}<span class="unit"> tokens</span></span></div>`;
}

function comparison(
  a: Analysis,
  agent: AgentSummary,
  p: PairAnalysis,
  index: number,
) {
  const base = a.agents[0];
  const max = Math.max(
    ...[base, agent].flatMap((x) => x.results.map((r) => r.elapsedMs ?? 0)),
  );
  return `<section id="pair-${index}">
    <div class="eyebrow">Paired tasks / ${String(index).padStart(2, "0")}</div>
    <h2>${escape(agent.requested)} <small>vs</small> ${escape(base.requested)}</h2>
    ${a.pairs.length > 1 ? `<h3>${finding(base, agent, p)}</h3>` : ""}
    <div class="stats">
    <div>Correctness<b>${p.gains} gain${p.gains === 1 ? "" : "s"} · ${p.regressions} regression${p.regressions === 1 ? "" : "s"}</b></div>
    <div>Observed time<b>${change(p.elapsedChangePct)}</b></div>
    <div>Reported tokens<b>${change(p.tokenChangePct)}</b></div>
    <div>Cost<b>Unknown</b></div></div>
    <p>${p.timedPairs ? `${escape(agent.label)} was faster on ${p.faster} of ${p.timedPairs} timed tasks, slower on ${p.slower} and tied on ${p.tied}.` : "No tasks have timing data for both agents."}</p>
    <aside><strong>Sensitivity</strong> ${sensitivity(p)}</aside>
    <figure><figcaption class="row"><span>Agent</span><span>Elapsed · 0 to ${max ? time(max) : "—"}</span><span>Time</span><span>Result</span><span>Tokens</span></figcaption>
    ${a.tasks
      .map(
        (task, i) => `<div class="task"><h4>${escape(task)}</h4>
      ${observation(base, i, max)}${observation(agent, i, max)}</div>`,
      )
      .join("")}
    </figure>
    ${a.pairs.length > 1 ? '<a href="#summary">Back to summary ↑</a>' : ""}
  </section>`;
}

export function analysisHtml(a: Analysis): string {
  const [base, ...others] = a.agents;
  const pairs = others.map((agent) =>
    a.pairs.find((p) => p.candidate === agent.label)!,
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PatchTally | Paired results</title><style>${css}</style></head>
<body><main>
<header><strong>PatchTally</strong><span>JavaScript trace · ${escape(a.suite)}</span></header>
<div class="lead"><div class="eyebrow">${a.synthetic ? "Synthetic example · " : ""}${a.tasks.length} tasks · ${a.agents.length} agents · ${a.calls} calls / ${a.assigned} assigned</div>
<h1>${others.length === 1 ? finding(base, others[0], pairs[0]) : others.length + " comparisons against one baseline"}</h1>
<p>${others.length === 1 ? escape(others[0].requested) + " compared with " : "Baseline · "}${escape(base.requested)}</p></div>
<section id="summary"><h2>Run summary</h2>
<table><thead><tr><th>Requested agent</th><th>Passed</th><th>Failed</th><th>Incomplete</th><th>Total time</th><th>Mean</th><th>Median</th><th>Tokens</th></tr></thead>
<tbody>${a.agents
    .map(
      (
        x,
        i,
      ) => `<tr><th scope="row">${i ? `<a href="#pair-${i}">${escape(x.requested)} ↓</a>` : escape(x.requested)}
<small>${escape(x.label)}${i ? "" : " · Baseline"}</small></th>
${[
  x.accepted + " / " + a.tasks.length,
  x.failed,
  x.incomplete,
  time(x.totalMs),
  time(x.meanMs),
  time(x.medianMs),
  count(x.tokens),
]
  .map(
    (value, j) =>
      `<td data-label="${["Passed", "Failed", "Incomplete", "Total time", "Mean", "Median", "Tokens"][j]}">${value}</td>`,
  )
  .join("")}</tr>`,
    )
    .join("")}</tbody></table>
<p>Each task runs at most once per agent. Passes require an exact answer after trimming outer whitespace. Incomplete tasks may include skipped calls.</p></section>
${others.map((agent, i) => comparison(a, agent, pairs[i], i + 1)).join("")}
<footer>${a.synthetic ? "Synthetic example. All times, results and token counts are illustrative.<br>" : ""}Changes compare candidate totals with baseline totals. Unknown means data is missing or a percentage cannot be calculated. Elapsed time includes local and network overhead. Token accounting can vary by provider. Cost and review time are unknown.<br>
Agent names reflect requests. This small trace suite measures neither repository editing nor general model quality.</footer>
</main></body></html>`;
}

const css = `
*{box-sizing:border-box}
body{margin:0;background:#f7f7ef;color:#212e29;font:15px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
main{max-width:1080px;margin:auto;padding:0 4% 40px}
header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;padding:22px 0;font-size:13px}
header strong{font-size:22px;letter-spacing:-1px}
header strong:before{content:"";display:inline-block;width:17px;height:17px;margin-right:10px;background:repeating-linear-gradient(90deg,#146650 0 3px,transparent 3px 5px);transform:skew(-15deg)}
.lead,section{padding:clamp(18px,3vw,34px);border-radius:15px}
.lead{background:#192e28;color:#fff}
.eyebrow,figcaption,thead{font-size:12px;font-weight:650;color:#53675e}
.eyebrow{text-transform:uppercase;letter-spacing:.11em}
.lead .eyebrow,em{color:#d7ef81;font-style:normal}
h1,h2,h3,h4,figure,p{margin:0}
h1,h2{line-height:1.12;letter-spacing:-.04em}
h1{font-size:clamp(31px,4vw,48px);margin:14px 0 10px}
h2{font-size:clamp(23px,3vw,30px);margin:6px 0 20px}
h3{margin-bottom:14px}h3 em,a,.accepted{color:#11684f}
a{text-underline-offset:4px}
section{background:white;border:1px solid #dcdfd5;margin-top:18px}
table{border-collapse:collapse;width:100%;font-size:14px}
td,th{text-align:right;padding:11px 5px;border-bottom:1px solid #e3e6df}
th:first-child{text-align:left;max-width:200px}
small,p,footer,.incomplete{color:#55635d}
small{font-weight:400;letter-spacing:0}
th small{display:block;font-size:13px}
p,footer,aside{font-size:14px;margin-top:16px}
.lead p{color:#eef3ee;font-size:17px;margin:0}
.stats{display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:12px;font-size:13px}
.stats b{display:block;font-size:17px}
aside{padding:14px;background:#edf5ed;border-left:3px solid #26745e;margin-bottom:22px}
aside strong{margin-right:9px}
.row{display:grid;grid-template-columns:16% 1fr 15% 15% 16%;text-align:right;align-items:center;font-size:14px;gap:6px;margin:5px 0}
.row>:first-child,.row>:nth-child(2){text-align:left}
.task{padding:10px 0;border-top:1px solid #dfe5df;break-inside:avoid}
.track{height:11px;background:#eff1eb;border-radius:2px}
i{display:block;height:100%;background:#76837d;border-radius:2px}
.row:last-child i{background:#147259}
.failed{color:#a54225}
.unit{display:none}
@media screen and (max-width:850px){
table,tbody,th{display:block}thead,figcaption.row{display:none}
tr{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:15px}
th:first-child{grid-column:1/-1;max-width:none}
td{text-align:left;border:0;padding:0}
td:before{content:attr(data-label);display:block;font-size:12px;color:#55635d}
.stats{grid-template-columns:1fr 1fr}
.row{grid-template-columns:1fr 1fr 1fr;gap:3px;font-size:13px;margin:10px 0}
.track{grid-row:2;grid-column:1/-1}
.row>:last-child{grid-row:3;grid-column:1/-1;font-size:12px}
.unit{display:inline}
}
@media print{
body{background:white;font-size:9pt;line-height:1.25;print-color-adjust:exact}
header{padding:6px 0}
header strong{font-size:16px}
.lead p{font-size:10pt}
p,footer,aside{margin-top:7px}
aside{margin-bottom:6px;padding:7px}
.row{margin:3px 0}
th small,.eyebrow{font-size:8pt}
tr{break-inside:avoid}
main{max-width:none;padding:0}
.lead,section{padding:10px;margin:0;border:none}
h1{font-size:19pt;margin:6px 0}h2{font-size:14pt;margin:4px 0 7px}
td,th,.task{padding:4px 2px}
table,.row,p,aside,footer,.stats b{font-size:9pt}
section+section+section{break-before:page}
a{color:inherit;text-decoration:none}
.track i{border-top:8px solid #76837d}
.row:last-child i{border-color:#147259}
}`;

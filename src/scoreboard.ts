interface Score {
  label: string;
  requested: string;
  accepted: number;
  failed: number;
  incomplete: number;
  error: string | null;
}
export function scoreboard(scores: Score[], count: number) {
  const escape = (text: string) =>
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>PatchTally | Agent comparison</title>
<style>
*{box-sizing:border-box}body{background:#f9f8f4;color:#242721;font:16px/1.55 system-ui,sans-serif;margin:0}main{max-width:920px;margin:auto;padding:4vw 20px}header{background:#242721;color:white;border-radius:20px;padding:clamp(20px,5vw,46px)}strong{color:#d8f06d;font-size:14px}h1{letter-spacing:-.045em;font-size:clamp(28px,5vw,46px);line-height:1.05;margin:18px 0 10px}p{margin:0;font-size:14px}header p{color:#dedfd7}section{margin:14px 0;padding:22px;background:white;border:1px solid #dedfd7;border-radius:14px;break-inside:avoid}h2{font-size:19px;overflow-wrap:anywhere;margin:0}nav,aside{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px}aside,footer{color:#52564d;font-size:14px}.bar{display:flex;border-radius:6px;overflow:hidden;height:12px;margin:18px 0 12px}a{color:#126650;text-underline-offset:3px}footer{margin-top:24px}
</style></head><body><main><header><strong>PatchTally / JavaScript trace suite</strong><h1>${scores.length} agents · ${count} questions</h1><p>Exact answers after trimming outer whitespace. First entry is the baseline. Model names reflect requests.</p></header>
<p style="margin:18px 0"><a href="analysis.html">Explore paired timings and tokens →</a></p>
${scores.map((s, i) => `<section><nav><h2>${escape(s.requested)}</h2><b>${s.accepted} / ${count} passed</b></nav><div class="bar" aria-hidden="true">${[s.accepted, s.failed, s.incomplete].map((n, j) => `<span style="flex:${n};background:${["#16715b", "#be4f38", "#d8d8cf"][j]}"></span>`).join("")}</div><aside><span>${s.accepted} passed · ${s.failed} failed · ${s.incomplete} incomplete${s.error ? " · " + escape(s.error) + " error" : ""}</span>${i ? `<a href="${escape(s.label)}.html">Compare with baseline →</a>` : "Baseline"}</aside></section>`).join("")}
<footer>Incomplete includes skipped questions after a provider error. This small diagnostic does not measure repository editing, billing or general model quality.</footer></main></body></html>`;
}

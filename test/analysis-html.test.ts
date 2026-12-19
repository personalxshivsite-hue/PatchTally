import assert from "node:assert/strict";
import test from "node:test";
import { analysisHtml } from "../src/analysis-html.js";
import type { Analysis, AgentSummary } from "../src/analysis-types.js";

function fixture(): Analysis {
  const baseline: AgentSummary = {
    label: "baseline",
    requested: "base",
    accepted: 1,
    failed: 0,
    incomplete: 0,
    totalMs: 1000,
    meanMs: 1000,
    medianMs: 1000,
    tokens: 0,
    results: [{ status: "accepted", elapsedMs: 1000, tokens: 0 }],
  };
  return {
    version: 1,
    suite: "js-trace-v1",
    tasks: ["task"],
    calls: 2,
    assigned: 2,
    agents: [
      baseline,
      {
        ...baseline,
        label: "other",
        requested: "candidate",
        totalMs: 750,
        meanMs: 750,
        medianMs: 750,
        tokens: null,
        results: [{ status: "accepted", elapsedMs: 750, tokens: null }],
      },
    ],
    pairs: [
      {
        candidate: "other",
        gains: 0,
        regressions: 0,
        faster: 1,
        slower: 0,
        tied: 0,
        timedPairs: 1,
        elapsedChangePct: -25,
        tokenChangePct: null,
        largestEffect: {
          task: "task",
          deltaMs: -250,
          withoutTaskChangePct: null,
        },
      },
    ],
  };
}

test("paired bars share a scale and separate time from tokens and cost", () => {
  const html = analysisHtml(fixture());
  assert.match(html, /25\.0% less time/);
  assert.match(html, /width:100%/);
  assert.match(html, /width:75%/);
  assert.match(html, /0\.75 s/);
  assert.match(html, /Reported tokens<b>Unknown/);
  assert.match(html, /Cost<b>Unknown/);
  assert.match(html, /Without this task, total time change is <b>Unknown/);
});

test("incomplete observations preserve unknowns and suppress headline claims", () => {
  const a = fixture();
  Object.assign(a.agents[1], {
    accepted: 0,
    incomplete: 1,
    totalMs: null,
    meanMs: null,
    medianMs: null,
    results: [{ status: "incomplete", elapsedMs: null, tokens: null }],
  });
  Object.assign(a.pairs[0], {
    timedPairs: 0,
    faster: 0,
    elapsedChangePct: null,
    largestEffect: null,
  });
  const html = analysisHtml(a);
  assert.match(html, /Incomplete run/);
  assert.match(html, /Observed time<b>Unknown/);
  assert.match(html, /No largest time gap/);
  assert.doesNotMatch(html, /NaN|Infinity|null|undefined|less time|more time/);
});

test("render only public fields and escape markup in names, tasks and sensitivity", () => {
  const a = fixture();
  const injected = '</style><script>alert("x")</script>&';
  a.agents[1].requested = a.agents[1].label = a.pairs[0].candidate = injected;
  a.tasks[0] = a.pairs[0].largestEffect!.task = injected;
  Object.assign(a.agents[0].results[0], {
    response: "PRIVATE",
    prompt: "PRIVATE",
  });
  Object.assign(a.agents[0], { error: "PRIVATE" });
  const html = analysisHtml(a);
  assert.doesNotMatch(html, /PRIVATE|<script|<link| src=/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)/);
  assert.match(html, /default-src 'none'/);
});

test("each candidate links to the right comparison even if pairs are reordered", () => {
  const a = fixture();
  a.calls = a.assigned = 3;
  a.agents.push({ ...a.agents[0], label: "third", requested: "third-agent" });
  a.pairs.unshift({
    ...a.pairs[0],
    candidate: "third",
    faster: 0,
    tied: 1,
    elapsedChangePct: 0,
    largestEffect: { task: "task", deltaMs: 0, withoutTaskChangePct: null },
  });
  const html = analysisHtml(a);
  assert.match(html, /href="#pair-2">third-agent/);
  assert.match(
    html,
    /id="pair-1".*25\.0% less time.*id="pair-2".*equal total time/s,
  );
});

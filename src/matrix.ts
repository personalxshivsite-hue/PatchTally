import { scoreboard } from "./scoreboard.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execute, journal } from "./execute.js";
import { grade, tasks } from "./grade.js";
import { MAX_TOKENS, validate } from "./validate.js";
import { compare } from "./compare.js";
import { html } from "./html.js";
import type { Invocation } from "./provider.js";
import type { Run } from "./types.js";
import { custom } from "./custom.js";
import { providers, lineup } from "./matrix-plan.js";
import { analyze } from "./analyze.js";
import { analysisHtml } from "./analysis-html.js";
export { providers };

export function matrix(
  spec: string,
  dir: string,
  maxCalls: number,
  external?: unknown,
  invoke: (call: Invocation) => string = execute,
) {
  const entries = lineup(spec.split(","), maxCalls).map(
    ({ key, model, label, requested }) => {
      const adapter = key === "custom" ? custom(external) : providers[key];
      const calls = tasks.map((t) =>
        adapter.build("Use no tools. " + t.prompt, model),
      );
      return {
        label,
        requested,
        adapter,
        calls,
        runs: tasks.map((): Run => ({ status: "incomplete", attempts: [] })),
        error: null as string | null,
      };
    },
  );
  if (external !== undefined && !entries.some((e) => e.requested === "custom"))
    throw Error("Unused custom profile");
  mkdirSync(dir, { mode: 0o700 });
  const save = (path: string, value: unknown) =>
    writeFileSync(
      join(dir, path),
      typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  const meta = entries.map((e) => ({ label: e.label, requested: e.requested }));
  save("plan.json", { maxCalls, agents: meta });
  const log = journal(join(dir, "events.jsonl"));
  let calls = 0;
  try {
    for (const [i, t] of tasks.entries()) {
      for (let j = 0; j < entries.length; j++) {
        const e = entries[(i + j) % entries.length];
        if (e.error) continue;
        const key = { call: ++calls, agent: e.label, task: t.id };
        log.record({ ...key, state: "pending" });
        const start = performance.now();
        let phase = "execution";
        try {
          const raw = invoke(e.calls[i]);
          phase = "response";
          const { answer, tokens } = e.adapter.parse(raw);
          if (typeof answer !== "string" || !answer.trim()) throw Error();
          e.runs[i] = {
            status: grade(t.id, answer.trim()) ? "accepted" : "failed",
            attempts: [
              {
                tokens:
                  tokens !== null &&
                  Number.isSafeInteger(tokens) &&
                  tokens >= 0 &&
                  tokens <= MAX_TOKENS
                    ? tokens
                    : null,
                costMicros: null,
                reviewSeconds: null,
              },
            ],
          };
        } catch {
          e.error = phase;
          e.runs[i].attempts.push({
            tokens: null,
            costMicros: null,
            reviewSeconds: null,
          });
        }
        log.record({
          ...key,
          state: e.error ? "incomplete" : "finished",
          error: e.error,
          elapsedMs: Math.round(performance.now() - start),
          run: e.runs[i],
        });
      }
    }
  } finally {
    log.close();
  }
  const [base, ...others] = entries;
  for (const e of others) {
    const study = validate({
      version: 1,
      synthetic: false,
      commit: "js-trace-v1",
      environment: "isolated-cwd",
      evaluator: "trimmed-exact-v1",
      baseline: base.label,
      candidate: e.label,
      tasks: tasks.map((t, i) => ({
        id: t.id,
        baseline: base.runs[i],
        candidate: e.runs[i],
      })),
    });
    save(e.label + ".json", study);
    save(e.label + ".html", html(compare(study)));
  }
  const result = {
    calls,
    assigned: maxCalls,
    agents: entries.map((e, i) => ({
      ...meta[i],
      accepted: e.runs.filter((r) => r.status === "accepted").length,
      failed: e.runs.filter((r) => r.status === "failed").length,
      incomplete: e.runs.filter((r) => r.status === "incomplete").length,
      error: e.error,
    })),
  };
  save("summary.json", result);
  const analysis = analyze(dir);
  save("analysis.json", analysis);
  save("analysis.html", analysisHtml(analysis));
  save("index.html", scoreboard(result.agents, tasks.length));
  return result;
}

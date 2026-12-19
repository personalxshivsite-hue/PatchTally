import { scoreboard } from "./scoreboard.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execute, journal } from "./execute.js";
import { grade, tasks } from "./grade.js";
import { validate } from "./validate.js";
import { compare } from "./compare.js";
import { html } from "./html.js";
import type { Provider, Invocation } from "./provider.js";
import type { Run } from "./types.js";
import { codexCall, parseCodex } from "./live.js";
import { grok } from "./providers/grok.js";
import { claude, gemini } from "./providers/google.js";
import { opencode, qwen } from "./providers/open.js";
import { copilot, cursor } from "./providers/editor.js";
import { aider, ollama } from "./providers/local.js";
import { custom } from "./custom.js";

export const providers: Record<string, Provider> = {
  codex: { build: codexCall, parse: parseCodex },
  grok,
  claude,
  gemini,
  opencode,
  qwen,
  copilot,
  cursor,
  aider,
  ollama,
};
export function matrix(
  spec: string,
  dir: string,
  maxCalls: number,
  external?: unknown,
  invoke: (call: Invocation) => string = execute,
) {
  const seen = new Set<string>();
  const entries = spec.split(",").map((name, i) => {
    const [key, model, ...rest] = name.split("=");
    if (
      !key ||
      rest.length ||
      seen.has(name) ||
      (model !== undefined &&
        !/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,126}$/.test(model))
    )
      throw Error("Invalid or duplicate agent or model");
    seen.add(name);
    if (key === "custom" && model !== undefined)
      throw Error("Set the custom model in its argument list");
    const adapter =
      key === "custom"
        ? custom(external)
        : Object.hasOwn(providers, key)
          ? providers[key]
          : null;
    if (!adapter) throw Error("Unknown agent. See --help");
    const calls = tasks.map((t) =>
      adapter.build("Use no tools. " + t.prompt, model),
    );
    return {
      label: key + "-" + (i + 1),
      name,
      adapter,
      calls,
      runs: tasks.map((): Run => ({ status: "incomplete", attempts: [] })),
      error: null as string | null,
    };
  });
  if (external !== undefined && !seen.has("custom"))
    throw Error("Unused custom profile");
  if (
    entries.length < 2 ||
    entries.length > 12 ||
    maxCalls !== entries.length * tasks.length
  )
    throw Error(
      "Select 2–12 agents and explicitly authorize exactly " +
        entries.length * tasks.length +
        " calls",
    );
  mkdirSync(dir, { mode: 0o700 });
  const save = (path: string, value: unknown) =>
    writeFileSync(
      join(dir, path),
      typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  const meta = entries.map((e) => ({ label: e.label, requested: e.name }));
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
                  tokens !== null && Number.isSafeInteger(tokens) && tokens >= 0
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
  save("index.html", scoreboard(result.agents, tasks.length));
  return result;
}

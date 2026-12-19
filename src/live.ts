import { execute, journal } from "./execute.js";
import { openSync, closeSync, writeFileSync, fsyncSync } from "node:fs";

import { tasks, grade } from "./grade.js";
import { route } from "./route.js";
import type { Study, Run } from "./types.js";

type Policy = ReturnType<typeof route>;
type Dispatch = (policy: Policy, prompt: string) => string;
export function parseCodex(text: string) {
  const events = text
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const last = events.at(-1);
  const messages = events.filter(
    (e) => e.type === "item.completed" && e.item?.type === "agent_message",
  );
  if (
    last?.type !== "turn.completed" ||
    events.some((e) => ["turn.failed", "error"].includes(e.type)) ||
    events.filter((e) => e.type === "turn.completed").length !== 1 ||
    typeof messages.at(-1)?.item.text !== "string"
  )
    throw Error("Missing terminal result");
  const a = last.usage?.input_tokens,
    b = last.usage?.output_tokens;
  const tokens =
    Number.isSafeInteger(a) &&
    a >= 0 &&
    Number.isSafeInteger(b) &&
    b >= 0 &&
    Number.isSafeInteger(a + b)
      ? a + b
      : null;
  return { answer: messages.at(-1).item.text as string, tokens };
}
export function decode(text: string, id: string): Run {
  const { answer, tokens } = parseCodex(text);
  return {
    status: grade(id, answer) ? "accepted" : "failed",
    attempts: [{ tokens, costMicros: null, reviewSeconds: null }],
  };
}

export function codexCall(prompt: string, model?: string, effort?: string) {
  return {
    command: "codex",
    args: [
      "exec",
      "--json",
      "--ignore-user-config",
      "--ephemeral",
      "--skip-git-repo-check",
      "--disable",
      "multi_agent",
      "--sandbox",
      "read-only",
      ...(model ? ["-m", model] : []),
      ...(effort ? ["-c", 'model_reasoning_effort="' + effort + '"'] : []),
      "-",
    ],
    stdin: prompt,
  };
}
function codex(policy: Policy, prompt: string) {
  return execute(
    codexCall("Use no tools. " + prompt, policy.model, policy.effort),
  );
}

export function benchmark(
  config: unknown,
  output: string,
  dispatch: Dispatch = codex,
) {
  if (
    !config ||
    typeof config !== "object" ||
    Object.keys(config).sort().join(",") !== "baseline,candidate,maxCalls"
  )
    throw Error("Expected baseline, candidate and maxCalls");
  const { baseline, candidate, maxCalls } = config as Record<string, unknown>;
  const policies = { baseline: route(baseline), candidate: route(candidate) };
  const label = (p: Policy) => p.model + "-" + p.effort;
  if (label(policies.baseline) === label(policies.candidate))
    throw Error("Choose distinct policies");
  if (maxCalls !== tasks.length * 2)
    throw Error(
      "Explicitly authorize exactly " + tasks.length * 2 + " CLI calls",
    );
  const empty = (): Run => ({ status: "incomplete", attempts: [] });
  const study: Study = {
    version: 1,
    synthetic: false,
    commit: "js-trace-v1",
    environment: "codex-exec-ephemeral",
    evaluator: "exact-v1",
    baseline: label(policies.baseline),
    candidate: label(policies.candidate),
    tasks: tasks.map((t) => ({
      id: t.id,
      baseline: empty(),
      candidate: empty(),
    })),
  };
  const fd = openSync(output, "wx", 0o600);
  let log: ReturnType<typeof journal> | undefined;
  let calls = 0,
    failed = false;
  try {
    log = journal(output + ".events.jsonl");
    outer: for (const [i, t] of tasks.entries()) {
      const order: ("baseline" | "candidate")[] = ["baseline", "candidate"];
      if (i % 2) order.reverse();
      for (const arm of order) {
        if (calls >= maxCalls) throw Error("Dispatch limit exceeded");
        calls++;
        const key = { call: calls, arm, task: t.id };
        log.record({ ...key, state: "pending" });
        try {
          study.tasks[i][arm] = decode(dispatch(policies[arm], t.prompt), t.id);
        } catch {
          study.tasks[i][arm].attempts.push({
            costMicros: null,
            tokens: null,
            reviewSeconds: null,
          });
          log.record({ ...key, state: "incomplete" });
          failed = true;
          break outer;
        }
        log.record({ ...key, state: "finished", run: study.tasks[i][arm] });
      }
    }
    writeFileSync(fd, JSON.stringify(study, null, 2) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
    log?.close();
  }
  return { calls, failed };
}

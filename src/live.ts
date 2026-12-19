import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tasks, grade } from "./grade.js";
import { route } from "./route.js";
import type { Study, Run } from "./types.js";

type Policy = ReturnType<typeof route>;
type Dispatch = (policy: Policy, prompt: string) => string;
export function decode(text: string, id: string): Run {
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
  return {
    status: grade(id, messages.at(-1).item.text) ? "accepted" : "failed",
    attempts: [{ tokens, costMicros: null, reviewSeconds: null }],
  };
}

function codex(policy: Policy, prompt: string) {
  const cwd = mkdtempSync(join(tmpdir(), "patchtally-"));
  try {
    const result = spawnSync(
      "codex",
      [
        "exec",
        "--json",
        "--ignore-user-config",
        "--ephemeral",
        "--skip-git-repo-check",
        "--disable",
        "multi_agent",
        "--sandbox",
        "read-only",
        "-m",
        policy.model,
        "-c",
        'model_reasoning_effort="' + policy.effort + '"',
        "-",
      ],
      {
        cwd,
        input: "Use no tools. " + prompt,
        encoding: "utf8",
        timeout: 90000,
        killSignal: "SIGKILL",
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    if (result.status !== 0 || result.error) throw Error("Codex unavailable");
    return result.stdout;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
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
  let calls = 0,
    failed = false;
  try {
    outer: for (const [i, t] of tasks.entries()) {
      const order: ("baseline" | "candidate")[] = ["baseline", "candidate"];
      if (i % 2) order.reverse();
      for (const arm of order) {
        if (calls >= maxCalls) throw Error("Dispatch limit exceeded");
        calls++;
        try {
          study.tasks[i][arm] = decode(dispatch(policies[arm], t.prompt), t.id);
        } catch {
          study.tasks[i][arm].attempts.push({
            costMicros: null,
            tokens: null,
            reviewSeconds: null,
          });
          failed = true;
          break outer;
        }
      }
    }
    writeFileSync(fd, JSON.stringify(study, null, 2) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return { calls, failed };
}

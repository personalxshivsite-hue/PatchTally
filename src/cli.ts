#!/usr/bin/env node
import {
  openSync,
  constants,
  closeSync,
  readSync,
  fstatSync,
  writeFileSync,
} from "node:fs";
import { validate } from "./validate.js";
import { compare } from "./compare.js";
import { html } from "./html.js";
import { inspect } from "./codex.js";
import type { Report, Metrics } from "./types.js";

import { budget } from "./budget.js";
import { route } from "./route.js";
import { reconcile } from "./reconcile.js";
import { benchmark } from "./live.js";

function json(path: string) {
  const raw = read(path);
  try {
    return JSON.parse(raw);
  } catch {
    throw Error("Invalid JSON");
  }
}

import { matrix, providers } from "./matrix.js";
const help = `PatchTally • Compare coding-agent outcomes

  patchtally demo [options]
  patchtally compare STUDY.json [options]
  patchtally inspect SESSION.jsonl [--out FILE]
  patchtally route|reconcile|budget INPUT.json [--out FILE]
  patchtally benchmark PLAN.json --live --out NEW.json
  patchtally ledger init|status|reserve|settle DATABASE [ID] [MICROS]
  patchtally benchmark --agents A,B[,C] --max-calls N --live --out NEW_DIR [--custom PROFILE.json]
  Agents: ${Object.keys(providers).join(",")},custom. Use agent=model to pin a model.
  patchtally doctor

  --format text|json|markdown|html    Comparison output (default text)
  --out FILE                         Create a new file without overwriting
  --check                            Exit 1 for rejection, 3 for inconclusive

Inspect reads one Codex rollout and prints JSON. Reports omit study identifiers.
Cost inputs are USD micro-units. Review is a manual decision, never deployment.`;

function read(path: string | URL) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024)
      throw Error("Expected a regular file up to 64 MiB");
    const buf = Buffer.alloc(stat.size + 1);
    let pos = 0;
    while (pos < buf.length) {
      const n = readSync(fd, buf, pos, buf.length - pos, null);
      if (!n) break;
      pos += n;
    }
    if (pos !== stat.size) throw Error("Input changed during read");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      buf.subarray(0, pos),
    );
  } finally {
    closeSync(fd);
  }
}

function summary(r: Report, markdown: boolean) {
  const header =
    "PatchTally / " +
    r.verdict.toUpperCase() +
    (r.study.synthetic
      ? " / SYNTHETIC"
      : " / " + (r.study.costBasis ?? "unverified basis"));
  const metrics: [string, keyof Metrics][] = [
    ["Accepted", "accepted"],
    ["Critical", "critical"],
    ["Incomplete", "incomplete"],
    ["Attempts", "attempts"],
    ["Cost (USD)", "costMicros"],
    ["Per accepted (USD)", "costPerAcceptedMicros"],
    ["Review (seconds)", "reviewSeconds"],
    ["Tokens", "tokens"],
  ];
  const lines = [
    (markdown ? "## " : "") + header,
    "",
    r.study.tasks.length +
      " paired tasks · " +
      r.regressions +
      " regressions · " +
      r.gains +
      " gains",
    "",
    "| Measure                   |       Baseline |      Candidate |",
    "|:--------------------------|---------------:|---------------:|",
  ];
  for (const [label, key] of metrics) {
    const cell = (m: Metrics) =>
      (m[key] === null
        ? "unknown"
        : key.endsWith("Micros")
          ? (m[key] / 1e6).toFixed(6)
          : String(m[key])
      ).padStart(14);
    lines.push(
      "| " +
        label.padEnd(25) +
        " | " +
        cell(r.baseline) +
        " | " +
        cell(r.candidate) +
        " |",
    );
  }
  return [
    ...lines,
    "",
    ...r.reasons.map((reason) => "- " + reason),
    "",
    "Descriptive comparison only. Verify the evidence before rollout.",
  ].join("\n");
}

async function main(args: string[]) {
  const cmd = args.shift();
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(help);
    return;
  }
  if (cmd === "ledger") {
    const { ledger } = await import("./ledger.js");
    const state = ledger(args);
    console.log(JSON.stringify(state));
    if (state.frozen || (args[0] === "reserve" && !state.permit))
      process.exitCode = 1;
    return;
  }
  if (cmd === "doctor" && !args.length) {
    validate(
      JSON.parse(read(new URL("../../examples/demo.json", import.meta.url))),
    );
    console.log("Node " + process.version + " · demo validated · offline mode");
    return;
  }
  if (cmd === "benchmark" && args[0] === "--agents") {
    if (
      (args.length !== 7 && args.length !== 9) ||
      args[2] !== "--max-calls" ||
      args[4] !== "--live" ||
      args[5] !== "--out" ||
      (args.length === 9 && args[7] !== "--custom")
    )
      throw Error(
        "Expected --agents A,B --max-calls N --live --out NEW_DIR [--custom PROFILE.json]",
      );
    const result = matrix(
      args[1],
      args[6],
      Number(args[3]),
      args.length === 9 ? json(args[8]) : undefined,
    );
    console.log(JSON.stringify(result, null, 2));
    if (result.agents.some((a) => a.incomplete)) process.exitCode = 3;
    return;
  }
  if (cmd === "benchmark") {
    if (args.length !== 4 || args[1] !== "--live" || args[2] !== "--out")
      throw Error(
        "Expected PLAN.json --live --out NEW.json. Uses Codex account quota.",
      );
    const result = benchmark(json(args[0]), args[3]);
    console.log(JSON.stringify(result));
    if (result.failed) {
      console.error(
        "Codex turn failed. Check login, model availability and CLI version. Incomplete study retained.",
      );
      process.exitCode = 3;
    }
    return;
  }
  if (
    !["demo", "compare", "inspect", "route", "budget", "reconcile"].includes(
      cmd,
    )
  )
    throw Error("Unknown command. See --help");
  const input =
    cmd === "demo"
      ? new URL("../../examples/demo.json", import.meta.url)
      : args.shift();
  if (!input || String(input).startsWith("--"))
    throw Error("Missing input file");
  const opts = new Map<string, string>();
  while (args.length) {
    const k = args.shift()!;
    if (!["--format", "--out", "--check"].includes(k) || opts.has(k))
      throw Error("Unknown or duplicate option");
    const v = k === "--check" ? "true" : args.shift();
    if (!v || v.startsWith("--")) throw Error("Missing option value");
    opts.set(k, v);
  }
  let output: string;
  if (cmd === "route" || cmd === "budget" || cmd === "reconcile") {
    if (opts.has("--format") || opts.has("--check"))
      throw Error("Only --out is supported");
    const result = { route, budget, reconcile }[cmd](json(String(input)));
    output = JSON.stringify(result, null, 2);
  } else if (cmd === "inspect") {
    if (opts.has("--format") || opts.has("--check"))
      throw Error("Inspect only supports --out");
    output = JSON.stringify(inspect(read(input)), null, 2);
  } else {
    const fmt = opts.get("--format") ?? "text";
    if (!["text", "markdown", "json", "html"].includes(fmt))
      throw Error("Unsupported output format");
    const raw = read(input);
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw Error("Invalid JSON");
    }
    const study = validate(data);
    const report = compare({
      ...study,
      commit: "hidden",
      evaluator: "hidden",
      environment: "hidden",
      baseline: "baseline",
      candidate: "candidate",
      tasks: study.tasks.map((t, i) => ({ ...t, id: "task-" + (i + 1) })),
    });
    output =
      fmt === "html"
        ? html(report)
        : fmt === "json"
          ? JSON.stringify(report, null, 2)
          : summary(report, fmt === "markdown");
    if (opts.has("--check"))
      process.exitCode = { reject: 1, inconclusive: 3, review: 0 }[
        report.verdict
      ];
  }
  const out = opts.get("--out");
  if (out) writeFileSync(out, output + "\n", { mode: 0o600, flag: "wx" });
  else console.log(output);
}
try {
  await main(process.argv.slice(2));
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  console.error(
    "PatchTally:",
    code ?? (e instanceof Error ? e.message : "Invalid input"),
  );
  process.exitCode = 2;
}

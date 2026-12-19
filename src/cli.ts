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

const help = `PatchTally • Compare coding-agent outcomes

  patchtally demo [options]
  patchtally compare STUDY.json [options]
  patchtally inspect SESSION.jsonl [--out FILE]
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
    (r.study.synthetic ? " / SYNTHETIC" : "");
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

function main(args: string[]) {
  const cmd = args.shift();
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(help);
    return;
  }
  if (cmd === "doctor" && !args.length) {
    validate(
      JSON.parse(read(new URL("../../examples/demo.json", import.meta.url))),
    );
    console.log("Node " + process.version + " · demo validated · offline mode");
    return;
  }
  if (!["demo", "compare", "inspect"].includes(cmd))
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
  if (cmd === "inspect") {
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
  main(process.argv.slice(2));
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  console.error(
    "PatchTally:",
    code ?? (e instanceof Error ? e.message : "Invalid input"),
  );
  process.exitCode = 2;
}

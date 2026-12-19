# Running multiple coding CLIs

The multi-agent benchmark runs five fixed JavaScript tracing questions on each selected CLI, one process at a time. It rotates the starting provider across questions and reuses the first provider's observations for every pair. Use these results to compare exact answers to small programming questions. For repository changes and grading, see [editing trials](edit.md).

## Choose a lineup

Install and authenticate the desired CLIs independently. Use a disposable environment with a trusted PATH. Each live run may spend account quota or money. Only select providers you intend to use.

```sh
patchtally benchmark --agents grok,codex --max-calls 10 --live --out trial
patchtally benchmark --agents claude,gemini,opencode --max-calls 15 --live --out trial-two
```

Use a new output directory each time. Select 2–12 distinct entries. For a single pass, set the limit to 5 times the number of entries. Use `provider=model` for explicit model selection where supported. Model identifiers are written to the local output. Never supply secrets. The same provider can appear with different model names. A requested model is not independent proof of the model used.

| CLI identifier | Adapter notes |
| --- | --- |
| codex | [Codex](live.md) |
| grok | [Grok](grok.md) |
| claude, gemini | [Claude Code and Gemini](google.md) |
| opencode, qwen | [OpenCode and Qwen Code](open.md) |
| copilot, cursor | [GitHub Copilot and Cursor](editor.md) |
| aider, ollama | [Aider and Ollama](local.md) |
| custom | [User-managed executable](custom.md) |

For a custom executable, put `custom` in the lineup and append `--custom /absolute/path/to/profile.json`. Only use profiles you authored or reviewed. They authorize local code execution with your permissions. Do not run untrusted plans in CI.

## Repeat the questions

To repeat a matrix, include both `--seed` and `--repeats`. Set `--max-calls` to exactly 5 × entries × rounds, up to 10,000. This example authorizes up to 30 live calls.

```sh
patchtally benchmark --agents grok,codex --seed 42 --repeats 3 --max-calls 30 --live --out repeated-trial
```

The seed controls the schedule. Provider responses may still vary. Inspect `index.html`, `summary.json` and individual trials in `results.json`. Retain `plan.json` and `events.jsonl` for audit. Repeating a question does not increase the number of distinct tasks. The `analyze` command below reads the single-pass layout only.

## Read the single-pass output

Open `index.html` to inspect the summary and individual comparisons. New runs also include `analysis.html` with paired task timings and `analysis.json` with the underlying observations. Each candidate has a paired JSON study and HTML report. The comparison pages identify both sides by position. The local plan and summary retain requested model names. Costs and review time remain unknown until supplied independently. Use the [billing guide](billing.md) to check signed evidence separately.

- `plan.json` records the requested lineup.
- `events.jsonl` records a pending entry before each invocation, then a result and elapsed time. Pending alone means the external outcome is unknown. Never automatically retry an unresolved call.
- `summary.json` counts passes, wrong answers and incomplete assignments. Exit 3 indicates missing results. A completed comparison can exit 0 even when answers are wrong. Exit 2 indicates a command or input error.

An execution or decoding error stops that provider's remaining tasks, while others continue. Check login and installed CLI versions separately. A plain text adapter cannot reliably distinguish a successful command printing diagnostic text from a wrong answer.

## Isolation and limits

PatchTally passes fixed prompts through an argument or stdin without invoking a shell. It uses a fresh temporary working directory and requests no tool use. A temporary directory does not isolate credentials, networking, global settings, plugins or external side effects. CLIs inherit the process environment and may contact remote services or store history. Use trusted binaries and separate low-privilege accounts. Native Windows command wrappers may require WSL.

The runner limits top-level process starts. Each direct child has a 90-second timeout and a 4 MiB stdout limit. The runner discards stderr. Descendants, remote retries and billing are outside that boundary. This mode cannot promise a dollar cap. Token fields vary by provider and are diagnostic only. Validate each adapter against your installed version before relying on its output.

## Analyze a saved run offline

From the repository root, point `analyze` at a directory created by `benchmark --agents`. The commands below make no provider calls and need no login. They also work with the original six-file, two-agent layout from 0.1.0-rc.3.

```powershell
patchtally analyze .\trial
patchtally analyze .\trial --format html --out trial-analysis.html
patchtally analyze .\trial --format json
```

The reader uses `plan.json`, `events.jsonl`, `summary.json` and each candidate's paired study JSON. It reconstructs the rotating order, matches pending and terminal events, and reconciles attempts and outcomes with the studies and summary. It never runs a stored command, loads a custom profile, or uses existing HTML or cached analysis files as evidence. An unresolved call or mismatch exits 2 without writing a report. Preserve the original evidence and investigate the journal before considering another paid run.

Use original machine-generated files. Each must be a regular UTF-8 file up to 1 MiB, with no symlink at the filename. An initial BOM, CRLF, and JSON indentation are supported. The reader expects the writer's identifiers, integer formatting, and string escaping. It rejects duplicate keys, rounded numeric encodings and unrecognized fields. The checks establish internal consistency only. A coordinated rewrite of the evidence, an incorrect timer or an inaccurate provider counter can still pass.

### Interpreting the report

- **Time** includes CLI startup, provider and network delays, parsing, grading and cleanup. It sums per-call time. Total run wall time can include additional journal and reporting work.
- **Percent change** uses 100 × (candidate − baseline) / baseline. A negative value means lower. Missing data and a zero denominator produce an unknown percentage.
- **Paired counts** use tasks completed by both agents. A gain is a failed task that passed, and a regression is a passed task that failed. Timing comparisons include completed wrong answers.
- **Sensitivity** removes the task with the largest absolute time gap from both totals, choosing the first such task on ties. This is a diagnostic. The headline always includes that task.
- **Incomplete work** suppresses the affected agent's totals and time statistics. A missing token count suppresses only the token total when all tasks finished. Measured zeroes are preserved. A coherent run with a stopped provider can still be analyzed successfully.
- **Scope** is one observation per assigned question at most. Token semantics vary by adapter. Time and token differences alone cannot establish savings or general coding quality. Requested names may differ from resolved model identities.

The full JSON and HTML retain requested agent names. Review both before sharing. For an invented example with a gain and a regression, run `patchtally analyze --demo`.

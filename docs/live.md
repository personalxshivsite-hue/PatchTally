# Live Codex smoke benchmark

Install a compatible Codex CLI on PATH and sign in. Use a trusted isolated machine with no sensitive worktrees, secrets or connectors. Review [the five fixed prompts](../native/src/providers.rs) and [the plan](../examples/live.json). Each invocation may consume account quota or incur charges. The trace questions measure exact JavaScript answers. See [editing trials](edit.md) for patch evaluation.

```sh
patchtally benchmark examples/live.json --live --out trial.json
patchtally compare trial.json --format html --out trial.html
```

The runner resolves both policies using the [local router](route.md). It requires distinct model and effort combinations and a call allowance equal to twice the number of questions. Each task receives both policies, alternating order across consecutive pairs. Each invocation starts a fresh temporary working directory with ephemeral, read-only Codex, user config ignored and multi-agent disabled. The model is instructed to avoid tools. Read-only mode is not a complete security boundary.

A single run attempts at most ten sequential CLI invocations with a 90-second process timeout per invocation. Internal provider retries, tokens, invoice cost and other account activity are outside this limit. No automatic retry or resume. A failed turn, timeout or missing terminal result stops further dispatch and leaves incomplete assignments in the study. Exit 3 indicates interrupted evaluation. A process crash can leave an empty study. Review the adjacent .events.jsonl journal for pending and finished calls. Inspect account activity before restarting with a new filename.

A response must match the fixed answer exactly. Tokens come from the terminal turn's input plus output where available. Policy labels describe what was requested. Provider charges and human review time remain unknown. Check [billing evidence](billing.md) separately. No prompts or answers are written to the study. The model provider and CLI may independently retain data. The suite is small, public and unblinded. Never infer general model superiority from it.

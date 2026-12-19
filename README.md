# PatchTally

**Did the extra agents earn their keep?** Compare coding workflows on matched tasks. Count failures and retries, find regressions hidden by equal scores, and see where time and tokens went.

PatchTally runs locally. The TypeScript CLI uses Node.js for agent adapters, paired reports and a SQLite budget ledger. An optional Rust executable streams large Codex logs.

[Quick start](#quick-start) · [Saved runs](#analyze-a-saved-run) · [Rust measurements](docs/performance.md) · [Study format](docs/format.md) · [Decision rules](docs/method.md) · [Codex accounting](docs/codex.md) · [CI guide](docs/ci.md) · [Contribute](CONTRIBUTING.md)

![PatchTally offline report comparing ten synthetic fixes](docs/report.png)

## Quick start

Use Node.js 22.13+ or 24 and npm from the repository root. The offline demo needs no login, paid quota or Rust installation.

```sh
npm ci --ignore-scripts
npm test
npm run demo
node dist/src/cli.js demo --format html --out report.html
```

Open `report.html` locally. The file is self-contained. Use a new filename each time.

### The five missing failures

The [synthetic demo](examples/demo.json) uses ten matched tasks. Look only at the five both policies solved and the candidate looks 80% cheaper. Include every assignment and the result reverses.

| Measure | Baseline | Candidate |
| --- | ---: | ---: |
| Accepted | 9/10 | 5/10 |
| Total illustrative cost | $100 | $110 |
| Cost per accepted fix | $11.11 | $22.00 |

The candidate costs **98% more per accepted fix**. Four previously passing tasks failed. PatchTally rejects this candidate even if you change its cost to zero.

## Compare Grok, Codex and other CLIs

[Multi-agent guide](docs/agents.md) · [Custom CLI profiles](docs/custom.md)

After installing and signing in to the two CLIs, run this opt-in smoke benchmark. It consumes account usage and can incur charges. Use a trusted, isolated environment. The five built-in JavaScript questions run once per agent.

```sh
node dist/src/cli.js benchmark --agents grok,codex --max-calls 10 --live --out reports-trial
```

Open `reports-trial/index.html` to see passes, errors and links to each paired report. Use a fresh directory for every run.

Available adapters cover Grok Build, Codex, Claude Code, Gemini CLI, OpenCode, Qwen Code, GitHub Copilot CLI, Cursor Agent, Aider with Ollama, Ollama and a custom executable. These integrations are experimental. Automated tests use local fixtures and subprocess doubles. Installed versions, model availability, login and provider-specific billing require local validation.

## Analyze a saved run

Run `analyze` on a directory saved by `benchmark --agents`. It checks the plan, event order, summary and paired studies, then shows individual outcomes, medians, token counts and how the largest timing gap affected the result. No agents are launched. New runs also save `analysis.html` and `analysis.json` automatically.

```sh
node dist/src/cli.js analyze reports-trial
node dist/src/cli.js analyze reports-trial --format html --out trial-analysis.html
```

For an offline example, try `node dist/src/cli.js analyze --demo --format html --out analysis-demo.html`. Both illustrative agents pass four questions, yet the candidate fails one the baseline passed. [Read how the checks work](docs/agents.md#analyze-a-saved-run-offline).

![Synthetic paired report highlighting a regression despite equal pass counts](docs/analysis.png)

## Compare your own workflows

1. Choose a fixed set of tasks before running either configuration. Keep the commit, environment, independent checks and review standard identical. Change one factor, such as the maximum number of workers.
2. Run both configurations in isolated environments using your existing runner. Rotate execution order. Keep the evaluator outside the agent's writable area.
3. Copy the [example study](examples/demo.json) and replace all sample values following the [format](docs/format.md). Record every attempt, including retries and timeouts. Set missing measures to `null`. Use one consistent cost basis across both arms. Keep measured review seconds separate from cash costs.
4. Review the paired evidence, including individual regressions. Keep the original study privately for traceability. Report task numbers follow input order.

```sh
node dist/src/cli.js compare study.json
node dist/src/cli.js compare study.json --format markdown --out review.md
node dist/src/cli.js compare study.json --format json --check
```

With `--check`, exit 0 means eligible for human review, 1 means reject, and 3 means inconclusive. Invalid input or I/O errors exit 2. Without the flag, a successfully generated report exits 0 regardless of the verdict. Never use the verdict alone to automate rollout.

Try the [executable benchmark](docs/benchmark.md) for a local example with actual behavior checks.

## Inspect a Codex rollout

```sh
node dist/src/cli.js inspect examples/rollout.ndjson
```

Replace the synthetic example path with a Codex rollout JSONL file. This separate diagnostic reads one selected local file. It cannot establish complete parent and child billing, attribute a subscription quota or decide whether a patch passed. See [supported records](docs/codex.md). Both inspectors stream regular UTF-8 files above 64 MiB and limit each physical line to 8 MiB.

With Rust and Cargo installed, you can opt into the native engine. The CLI defaults to Node and never downloads binaries at runtime.

```sh
npm run build:native
node dist/src/cli.js inspect examples/rollout.ndjson --engine rust
```

On a synthetic 1.03 GiB Linux test, median inspection took 8.97 s with streaming Node and 6.25 s with standalone Rust. See [raw results, limitations and reproduction](docs/performance.md) and [Windows instructions](docs/codex.md#build-the-optional-rust-engine).

## Run and audit an experiment

See the [six-agent pilot](research/luna-pilot/README.md) for the actual submissions, independent checks and limitations.

| Command | Scope |
| --- | --- |
| [benchmark](docs/live.md) | Opt-in live Codex trials with fixed grading and a CLI call limit |
| [route](docs/route.md) | Resolve a declared task class to an allowed model and reasoning effort |
| [reconcile](docs/reconcile.md) | Match supplied provider charges with local estimates by request ID |
| [budget and ledger](docs/budget.md) | Plan a batch or reserve bounded work atomically in SQLite |

Try the offline examples first. Budget output contains the supplied item IDs.

```sh
node dist/src/cli.js route examples/route.json
node dist/src/cli.js reconcile examples/reconcile.json
node dist/src/cli.js budget examples/budget.json
```

## Trust boundaries

Offline commands analyze supplied records. The explicit live benchmark starts the selected executables. PatchTally cannot verify the origin of a study. Its deterministic decisions describe the observed sample. They cannot establish statistical equivalence or predict future model performance.

The compare command masks study identifiers. Matrix summaries and analysis reports retain requested agent names, numeric measurements and outcomes. Review exports before sharing. Keep private studies outside your checkout. See [security guidance](SECURITY.md).

## Development

```sh
npm run build
npm test
npm pack
```

Use `npm run test:native` in a checkout with Rust installed to run the Rust tests and compare both inspectors across shared fixtures.

The package provides the `patchtally` executable when installed. Run `patchtally --help` for options. The CLI is the supported interface.

Licensed under [Apache 2.0](LICENSE).

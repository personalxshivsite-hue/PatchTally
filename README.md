# PatchTally

[![CI](https://github.com/personalxshivsite-hue/PatchTally/actions/workflows/ci.yml/badge.svg)](https://github.com/personalxshivsite-hue/PatchTally/actions/workflows/ci.yml)

**Which edits actually survive the tests?** Run paired coding experiments on a pinned Git commit. See exactly which tasks improved, which regressed, and which charges can be matched to a signed statement.

[Editing trials](docs/edit.md) · [Billing verification](docs/billing.md) · [CLI adapters](docs/agents.md) · [Study format](docs/format.md) · [Decision rules](docs/method.md) · [CI](docs/ci.md)

PatchTally is a native Rust CLI. One executable handles scheduling, patch collection, report generation, token accounting, billing checks and the SQLite budget ledger. Offline reports run locally without a login. Live modes require trusted executables and can spend quota.

![Synthetic paired report showing a regression hidden by equal pass counts](docs/analysis.png)

## Quick start

Download a matching artifact from a successful [main branch build](https://github.com/personalxshivsite-hue/PatchTally/actions/workflows/ci.yml?query=branch%3Amain) or build from a trusted checkout. CI artifacts expire after 14 days and are unsigned. Source builds need stable Rust, Cargo and platform C build tools for bundled SQLite. On Windows use the MSVC toolchain, Visual Studio C++ build tools and a Windows SDK.

```powershell
cargo build --release --locked
$p = ".\target\release\patchtally.exe"
& $p doctor
& $p analyze --demo --format html --out analysis-demo.html
Start-Process .\analysis-demo.html
```

On Linux and macOS use `./target/release/patchtally`. The examples below assume `patchtally` is on PATH. Each output path must be new.

**Upgrading from 0.2.** The npm launcher has been retired. Invoke `patchtally` directly in place of `node dist/src/cli.js`. Saved single-pass run directories still work. Rust is now the only inspector. The [last Node checkout](https://github.com/personalxshivsite-hue/PatchTally/tree/73517cb) preserves the former application, tests and research scripts.

```sh
patchtally analyze reports-trial --format html --out trial-analysis.html
patchtally inspect examples/rollout.ndjson
patchtally demo --format markdown
```

## Run a repository benchmark without a model account

The [repair lab](native/examples/repair_lab.rs) creates a disposable Git repository from PatchTally's token math and injects two defects. Two deterministic editors attempt repairs over four randomized rounds. The runner first confirms that each check fails on the pinned commit. It then grades allowed changes in fresh copies and saves patches, a journal, JSON and an offline dashboard.

From the checkout, with Git and Rust installed, run the following PowerShell commands after the build above.

```powershell
cargo run --locked --example repair_lab -- prepare repair-lab
& $p edit repair-lab/plan.json --max-calls 16 --live --out repair-results
& $p audit-edit repair-lab/plan.json repair-results
Start-Process .\repair-results\index.html
```

The partial editor should pass 4/8 assignments and the reference editor 8/8. These are scripted controls. The `--live` switch authorizes real local processes. This supplied plan invokes no provider. [See the 400-edit runner check](research/repair-lab/README.md).

### Bring your own repository and editors

Create a [trusted edit plan](docs/edit.md) with the full commit ID, absolute executable paths, prompts, allowed paths and independent test commands. Use a disposable, access-controlled machine. **The runner is not a security sandbox.** It can execute generated code. Review all commands, isolate credentials and enforce CPU, disk and network limits externally.

```sh
patchtally edit plan.json --max-calls 40 --live --out trial-01
patchtally audit-edit plan.json trial-01
```

Every round shuffles task order. For each task, agent order rotates from a seeded permutation, balancing positions over complete blocks. The same seed, ordered plan and version reproduce the schedule. Repetition measures variability on those tasks. Report the number of distinct tasks alongside the number of assignments.

### Check provider charges

`verify-billing` verifies an Ed25519 signature against an independently trusted public key and matches request IDs, account, provider, currency, input and output tokens, and integer micro-unit amounts. Use the [signed synthetic example](docs/billing.md) to check the workflow. A provider must supply compatible signed evidence for a real verification. Keep unsigned exports on the `reconcile` path. A successful signature check cannot prove that both logs cover every billable event.

```sh
patchtally verify-billing calls.json statement.json --signature signature.hex --key trusted-key.hex
patchtally reconcile examples/reconcile.json
```

## Other workflows

| Command | What it measures or checks |
| --- | --- |
| [benchmark --agents](docs/agents.md) | Five fixed JavaScript tracing questions per agent. Supports single passes and repeated randomized trials. |
| [analyze](docs/agents.md) | Cross-check a saved single-pass journal, plan and paired studies. Show timings, tokens and sensitivity to the largest timing gap. |
| [compare](docs/format.md) | Evaluate your own paired study, including failed attempts, review effort and regressions. |
| [inspect](docs/codex.md) | Stream one local Codex rollout and report cumulative token counts. |
| [budget and ledger](docs/budget.md) | Plan a batch or reserve and settle bounded costs atomically. |
| [route](docs/route.md) | Resolve a declared task class against an explicit model policy. |

The trace adapters cover Grok, Codex, Claude Code, Gemini CLI, OpenCode, Qwen Code, GitHub Copilot, Cursor, Aider, Ollama and a [custom executable](docs/custom.md). Their tests use offline protocol fixtures. Repository editing uses a separate explicit editor command contract. Requested model names can differ from resolved identities.

## Interpreting results

`compare --check` exits 0 for human review, 1 for rejection, 3 for inconclusive evidence and 2 for invalid input. A study's declared cost basis is supplied metadata. Use the separate billing verifier before trusting provider attribution. For live benchmarks, exit 3 signals incomplete assignments. A completed run can contain failed tasks. For signed billing, exit 3 indicates a mismatch and exit 2 invalid input or signature.

`compare` masks study identifiers. Local benchmark outputs can include model names, identifiers, patches and private code. Keep original runs private and review exports before sharing. See [security guidance](SECURITY.md).

## Development

```sh
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
cargo build --release --locked
```

[Contribute](CONTRIBUTING.md) · [Historical pilot](research/luna-pilot/README.md) · [Inspector measurements](docs/performance.md) · [Apache 2.0](LICENSE)

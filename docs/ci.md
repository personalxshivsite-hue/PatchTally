# Reviewing a workflow change in CI

Build the CLI from a trusted checkout. Generate the study in a separate job controlled by the evaluator. Download its artifact into a dedicated directory. A pull request author who controls the study, grader or workflow can manufacture a passing result.

For a Linux job with the built CLI, add these steps after downloading the study.

```yaml
- name: Evaluate paired tasks
  shell: bash
  run: |
    ./target/release/patchtally compare evidence/study.json --format markdown --check >> "$GITHUB_STEP_SUMMARY"
```

The summary remains available if the command returns a rejection or an inconclusive result. With `--check`, exit 0 indicates review, 1 rejection, 3 inconclusive evidence and 2 a command or input error. A synthetic study can also receive a review verdict. Require a separate check on artifact provenance and exclude synthetic inputs before any real decision.

Keep workflow permissions read-only. Avoid copying raw rollout logs to CI. Review the aggregate metrics for sensitivity before making them visible to repository readers.

## Test the CLI offline

Run the same checks from the workspace root on Ubuntu and Windows. Use stable Rust with Clippy and rustfmt, plus the platform C build tools for bundled SQLite.

```sh
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
cargo build --release --locked
```

The adapter tests use local stand-ins for provider executables. The ledger test starts independent processes against a shared SQLite file. These checks need no provider credentials. Live service compatibility and [billing](billing.md) require separate evidence. Never run untrusted [edit plans](edit.md) or custom profiles in a privileged job.

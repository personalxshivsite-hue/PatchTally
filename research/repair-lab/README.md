# Native editing runner check

This is a synthetic control experiment on Linux x86-64 using Rust 1.100.1. It exercises the Git reader, real file edits, isolated copies, patch generation, Rust compilation and evidence checks. No external provider was used. [Recorded summary](summary.json)

The [lab](../../native/examples/repair_lab.rs) builds a small Git repository from [the production counter functions](../../native/src/counts.rs) with two intentional regressions. One excludes the largest safe integer and the other silently saturates invalid cache counts. Compile-time assertions in a separate file are checked before and after every repair task. Only `counts.rs` may change.

| Scripted editor | Passed | Failed | Incomplete |
| --- | ---: | ---: | ---: |
| Partial | 100 | 100 | 0 |
| Reference | 200 | 0 | 0 |

The run used seed 41836 and 100 rounds, with 200 complete pairs over **two distinct tasks**. All 400 patch hashes matched the saved bytes. The partial editor intentionally leaves the cache defect in place. The observed gains are expected by construction and say nothing about model performance. Times include editor startup and exclude grading.

To reproduce, follow the [repair lab instructions](../../README.md#run-a-repository-benchmark-without-a-model-account). After preparing the lab, set `seed` to `41836` and `repeats` to `100` in the generated `plan.json`. Run the following commands with the built CLI on PATH and a new output path.

```sh
patchtally edit repair-lab/plan.json --max-calls 400 --live --out trial-stress
patchtally audit-edit repair-lab/plan.json trial-stress
```

The summary should reproduce the outcomes. Timings depend on the host. The lab uses fixed Git author metadata and a SHA-1 repository to make the source commit reproducible. Generated plans contain local paths and are kept outside the published evidence.

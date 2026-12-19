# Reviewing a workflow change in CI

Build the CLI from a trusted checkout. Generate the study in a separate job controlled by the evaluator. Download its artifact into a dedicated directory. A pull request author who controls the study, grader or workflow can manufacture a passing result.

For a Linux job with the built CLI, add these steps after downloading the study.

```yaml
- name: Evaluate paired tasks
  shell: bash
  run: |
    node dist/src/cli.js compare evidence/study.json --format markdown --check >> "$GITHUB_STEP_SUMMARY"
```

The summary remains available if the command returns a rejection or an inconclusive result. Treat exit 0 as ready for review. A synthetic study can also produce this status. Require a separate check on artifact provenance and exclude synthetic inputs before any real decision.

Keep workflow permissions read-only. Avoid copying raw rollout logs to CI. Review the aggregate metrics for sensitivity before making them visible to repository readers.

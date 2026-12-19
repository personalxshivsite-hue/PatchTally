# Contributing to PatchTally

Thanks for helping improve PatchTally. Small, reproducible contributions are easiest to review.

## Before opening a pull request

1. Check existing issues and pull requests for related work.
2. For larger changes, open an issue first to agree on the input format and expected behavior.
3. Keep each pull request focused. Describe the user-visible change, its evidence, and any compatibility or privacy effects.

## Development

Use a supported Node.js release (22 or 24) and npm:

```sh
npm ci
npm run build
npm test
npm pack
node dist/src/cli.js demo --format json
```

The demo smoke command should emit valid JSON. Do not commit generated package archives, `node_modules`, or build output unless a maintainer asks for them.

## Changes to reports and study data

PatchTally compares paired baseline and candidate runs. Keep reported values traceable to their source, preserve explicit `null` values for unavailable measurements, and avoid inventing precision. A lower cost or token count is not by itself evidence of an improvement: changes to verdicts or metrics should account for acceptance, critical failures, and incomplete runs.

Add or update tests and fixtures for behavior changes. Use synthetic data where possible. If a real example is necessary, remove source code, prompts, credentials, user names, machine paths, and other identifying data before sharing it.

## Pull request checklist

- [ ] The change is focused and its behavior is documented.
- [ ] Tests or fixtures cover the change.
- [ ] `npm run build`, `npm test`, `npm pack`, and the demo smoke command succeed.
- [ ] No secrets, private source, or unnecessary personal data are included.
- [ ] Any schema or CLI compatibility change is called out in the pull request description.

## Review

Maintainers may ask for a smaller change, a reproducible example, or clarification of how a reported value is derived. Changes to study schemas, verdict rules, and exported metrics need particular care because they can affect comparisons across versions.

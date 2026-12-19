# Run paired repository edits

Use this mode on an isolated machine with a trusted local Git repository,
reviewed editor commands and an independent test harness. Editors can write
files and tests may execute the resulting code. **Temporary copies and a
cleared environment provide no sandbox.** Commands inherit the runner's OS
permissions and can reach files outside the copy, start other processes,
use the network or spend money. Keep secrets and valuable worktrees off the
machine. For model-generated code, enforce isolation and resource limits
outside PatchTally before running any tests.

## Prepare a plan

Save a JSON file like the following. Replace the example paths and commit
with local values. Use the full lowercase commit ID from `git rev-parse HEAD`.
Keep the test harness outside the repository and pin its dependencies
separately. The first agent is the comparison baseline.

```json
{
  "version": 1,
  "repo": "/srv/bench/parser",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "seed": 42,
  "repeats": 2,
  "timeoutSecs": 60,
  "agents": [
    {"id": "a", "command": ["/srv/tools/edit-a"]},
    {"id": "b", "command": ["/srv/tools/edit-b", "--offline"]}
  ],
  "tasks": [
    {
      "id": "negative-delay",
      "prompt": "Fix negative delays in src/delay.py. Edit only that file.",
      "files": ["src/delay.py"],
      "test": ["/srv/checks/delay", "--negative"]
    }
  ]
}
```

Run the plan with the Rust CLI and Git installed. Use a new directory
whose parent already exists.

```sh
patchtally edit plan.json --max-calls 4 --live --out trial-01
```

- Set the call allowance to at least **tasks × agents × repeats**. All three
  counts must be positive and there must be at least two agents. The run
  permits at most 10,000 editor invocations. Timeouts and errors count and
  the schedule continues. Internal requests, retries and charges are
  outside this limit. There is no automatic retry or resume.
- Use unique [identifiers](format.md) within each list and an unsigned
  64-bit seed. Each round shuffles tasks. Each task rotates a shuffled
  agent order, reshuffling after a full rotation. Preserve the plan, Git
  objects, tool versions and external tests to reproduce the setup.
- Supply executable paths as absolute paths with separate arguments.
  PatchTally invokes them directly. Use a native executable on Windows.
  Launchers must arrange their own tool configuration. On Unix the path
  is `/usr/local/bin:/usr/bin:/bin`. On Windows the runner retains
  `SystemRoot` and sets the path to its System32 directory.
- Each editor receives the exact UTF-8 prompt on stdin (1–65,536 bytes,
  no appended newline), `PATCHTALLY_TRIAL_ID` and zero-based
  `PATCHTALLY_ROUND`. It edits its current directory and must exit 0.
  Finish all subprocesses and remove scratch files before returning.
  Commands have a 1–3,600 second timeout each and a 4 MiB stdout limit.
  Stderr is discarded.

## What passes

Before calling any editor, the runner executes every task's test against
a separate fresh copy of the original commit. **Each test must exit 1**
to demonstrate an unmet assertion. Wrap test tools so setup and execution
errors use a different nonzero code. An exit code alone cannot prove the
cause of a failure.

The source consists of raw committed blobs. Local edits, untracked files,
Git metadata, checkout filters and LFS downloads are excluded. Only
regular files are supported. Symlinks, submodules and special files are
rejected. Keep each file at most 3 MiB and each tree at most 64 MiB.
Git's tree listing and each binary diff must fit within 4 MiB.
Use relative UTF-8 paths with forward slashes, at most 1,024 bytes and
64 components. Avoid control characters, colons, backslashes, empty
components, trailing dots or spaces and `.git` components.

The runner compares file contents and, on Unix, the executable bit.
Every added, deleted or changed path must appear literally in `files`.
A rename needs both paths. Empty directories and timestamps are ignored.
A valid nonempty patch is evaluated by writing the checked files into
another clean directory and invoking the external test there with empty
stdin. Tests should validate behavior independently of any writable
in-repo tests or configuration.

| Status | Meaning |
| --- | --- |
| accepted | A permitted patch passed the test with exit 0 |
| failed | No edit, forbidden path, unsupported tree or test exit 1 |
| incomplete | Editor error, missing patch evidence or test infrastructure error |

The CLI returns 3 if any assignment is incomplete. A completed run can
include failed tests and still return 0.

## Review evidence

- `index.html` and `summary.json` present results by agent. Repeated runs
  share the same tasks. Interpret these measurements within this suite.
- `results.json` lists each assignment in dispatch order. Elapsed time
  covers the editor invocation only. The plan hash is SHA-256 of the
  parsed plan serialized to compact JSON by the runner.
- `patches/trial-000001.patch` and subsequent diffs contain source code
  and may expose sensitive data. Compare the raw file's SHA-256 against
  the trial's `patchSha256`. Inspect patches before applying them.
- `journal.jsonl` records the plan hash, baseline checks and synced
  start and finish events. After an interruption, check for started
  trials without a finish event and reconcile activity before rerunning.

## Optional usage receipts

For one USD account with one provider request per editor invocation, add
`"billing": {"provider":"example","account":"team-1"}` to the plan.
Each editor should print only one JSON object to stdout, for example

```json
{"requestId":"request-1","inputTokens":80,"outputTokens":10,"estimatedCostMicros":120}
```

Use null for unknown values. The journal records usage and `calls.json`
contains one row for each invocation in result order, including failures.
Missing or invalid receipts become all-null rows. Without billing enabled,
stdout is discarded and no calls file is produced. Estimates remain
separate from `costMicros`, which stays null. See [billing](billing.md)
for independent verification and the limits of one receipt per trial.

## Audit a saved run offline

```sh
patchtally audit-edit plan.json trial-01
```

Use the original plan and an intact run directory. The command prints a
recomputed summary on success. It needs no repository, Git installation,
editor or test harness. It does not execute commands from the plan.

The audit checks the plan hash, call allowance, baseline failures, seeded
assignment order, start and finish events, trial statuses, elapsed times,
usage records and patch hashes. It compares the reconstructed results
and summary to their saved JSON files. It rejects unexpected patches,
missing evidence, inconsistent billing files and incomplete journals.
An individual trial marked `incomplete` can still have a valid journal.

Keep the run directory unchanged during audit. Use regular files and
directories. The limits are 16 MiB for the journal, 4 KiB per event,
8 MiB each for results and summary, and 4 MiB each for the calls file
and each patch. The HTML report is excluded. A successful audit
establishes internal consistency only. It cannot detect a coordinated
rewrite of all evidence, prove that commands ran, establish that a patch
passes tests or authenticate provider charges.

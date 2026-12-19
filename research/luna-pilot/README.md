# Does asking for self-tests improve these three functions?

Six live Codex subagents configured with GPT-6 Luna at xhigh each wrote one module from the same [specification](spec). Three were asked to submit directly (a1–a3). Three were instructed to run at least two edge cases per function and repair errors before submission (b1–b3). The independent [grader](grade.mjs) was written before assigning the tasks. Agents were instructed to read only the spec within the pilot directory. The workspace was shared, so this relied on instruction compliance.

| Function | Checks per implementation | Direct passes | Self-test passes |
| --- | ---: | ---: | ---: |
| Interval merge | 4 | 3/3 | 3/3 |
| Retry delay | 7 | 3/3 | 3/3 |
| UTF-8 chunks | 4 | 3/3 | 3/3 |

All 90 assertions passed. Each repeated task is paired by run index for reporting. Nine rows represent three distinct tasks with three repetitions each. The three outputs in a module share agent context. The six agents had different development histories, allocation was not randomized, and agent-internal test execution was not independently audited.

**Decision is inconclusive.** There was no observed behavioral difference on these checks. Token totals, final charges and human review seconds were unavailable. Each function row records the submitted solution once, not a separate model invocation. This pilot cannot establish savings, quality equivalence or a preferred reasoning setting.

Replay the supplied implementations with Node 22.13+ from the repository root. This grades existing code locally without making model requests.

```sh
node --permission --allow-fs-read=research/luna-pilot research/luna-pilot/replay.mjs > replay.json
node dist/src/cli.js compare replay.json
```

The separate live trace runner needs a signed-in Codex CLI. Its authentication failure was excluded from this independent subagent experiment. No standalone CLI model comparison was completed.

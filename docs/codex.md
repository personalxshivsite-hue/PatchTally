# Codex rollout accounting

`src/codex.ts` exports `inspect(text: string)`, a read-only inspector for one
Codex rollout JSONL. It returns aggregate counters, record counts, fixed issue
codes, and a completeness flag. It does not retain or return prompts, tool
arguments, file paths, model names, session IDs, or raw records.

```ts
import { inspect } from "../src/codex.js";

const report = inspect(rolloutJsonl);
```

## Accounting rules

- A rollout must identify exactly one session, using `session_meta.payload.id`
  or an explicit `session_id`. Missing or mixed IDs make token totals unknown.
  The inspector accepts one rollout at a time; separate parent and child
  session exports must not be concatenated and summed as if they were one
  session.
- For `event_msg` records with `payload.type === "token_count"`, the latest
  `total_token_usage` is the authoritative cumulative session snapshot. Earlier
  snapshots are checked for decreasing counters and are never added together.
- `last_token_usage` is only the latest reported model request. If it is the
  only usage available, the inspector can expose observed counts when reports
  are unambiguous, but always marks the result incomplete. Multiple last-usage
  reports are combined only when each has a distinct explicit turn ID; without
  that identity, the usage is unknown.
- Cached input is a subset of input, and reasoning output is a subset of
  output. They are reported separately and are not added a second time.
  `freshInputTokens` is input minus cached input when both are present.
  `totalTokens` uses the provider-reported total when available; otherwise it
  is derived as input plus output. A missing component stays `null`, never zero.
- Invalid counters, decreasing cumulative counters, mixed usage modes, malformed
  lines, and missing usage are surfaced through fixed issue codes. Unsafe or
  ambiguous session totals are returned as `null`; they are not clamped or
  guessed.

The result includes `lines`, `records`, `malformedLines`, `tokenCountEvents`, a
capped `sessionCount` (`2` means two or more), `source`, `complete`, `issues`,
and a `tokens` object. All counters must be nonnegative safe integers. `source`
is `cumulative_snapshot`, `last_usage_reports`, `none`, or `unknown`.

This inspector is local and read-only. It does not open files, invoke Codex,
perform network access, infer costs from model names, or claim to reconcile
separate child-session logs. Parent/child exports with separate session IDs
must be analyzed separately until a trustworthy relationship and attribution
contract is available.

When input, output and total are all present, this adapter requires total to equal input plus output. A mismatch invalidates the counters.

The completeness flag concerns the fields in the supplied stream. A file cut off after a valid snapshot may still be missing later work. Check session termination separately before using a total for decisions.

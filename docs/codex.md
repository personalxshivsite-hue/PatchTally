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

The in-memory helper accepts a string. File inspection opens only the selected rollout. Neither mode will invoke Codex,
perform network access, infer costs from model names, or claim to reconcile
separate child-session logs. Parent/child exports with separate session IDs
must be analyzed separately until a trustworthy relationship and attribution
contract is available.

When input, output and total are all present, this adapter requires total to equal input plus output. A mismatch invalidates the counters.

The completeness flag concerns the fields in the supplied stream. A file cut off after a valid snapshot may still be missing later work. Check session termination separately before using a total for decisions.

## Streaming file inspection

Run `node dist/src/cli.js inspect examples/rollout.ndjson` after the normal build. The default Node path reads a regular UTF-8 file in chunks. The optional Rust engine uses the same accounting contract. Both process one line at a time, including a final line without a newline, and accept an initial UTF-8 BOM. They check the input size and modification metadata around the read. Use a finished, stable file because concurrent writes can invalidate the result.

There is no 64 MiB whole-file limit for `inspect`. A physical line can use up to 8 MiB before LF, including CR or BOM bytes. Last-usage-only accounting retains up to 100,000 distinct turn IDs with a combined UTF-8 length of 8 MiB. A later cumulative snapshot supersedes the need for that ID set. These are input limits. Parsed objects, strings, and the runtime also need memory.

Invalid UTF-8, excessive line length or an exceeded ID budget exit 2. A malformed JSON record produces an incomplete diagnostic and suppresses ambiguous token totals. Rust's JSON decoder treats unpaired surrogate escapes and nesting beyond its recursion limit as malformed. The Node decoder can accept these inputs. Use the same engine across a study and investigate unexpected incomplete reports. The engines agree on the supported fixtures in `scripts/check-native.mjs`.

### Build the optional Rust engine

Use a trusted source checkout and a stable Rust toolchain with Cargo. On Windows the MSVC target also needs the Microsoft C++ build tools and Windows SDK. Cargo may download locked dependencies during the first build. Inspection itself is offline.

```sh
npm run build
npm run build:native
node dist/src/cli.js inspect examples/rollout.ndjson --engine rust
npm run test:native
```

The Node CLI looks only in `native/target/release` relative to its own installation. It reports a missing binary and never switches engines silently. Rebuild after updating the source. npm installation does not compile or download an executable.

For the lowest runtime overhead, invoke the release binary directly. It needs no Node process. In PowerShell from the checkout, use the following commands.

```powershell
.\native\target\release\patchtally-native.exe --version
.\native\target\release\patchtally-native.exe inspect .\examples\rollout.ndjson
```

Linux uses `./native/target/release/patchtally-native inspect examples/rollout.ndjson`. On successful pushes to main, the CI workflow is configured to retain per-platform executables for 14 days under the workflow run's artifacts. Only use an artifact built from the trusted commit you intend to run. For the Node wrapper, extract the matching executable to `native/target/release` in that checkout. Linux downloads may need `chmod +x`. These are CI builds, without a release signature.

See [measurements and reproduction instructions](performance.md) for timing, memory and measurement limitations.

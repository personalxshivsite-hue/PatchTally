# Codex rollout accounting

`patchtally inspect examples/rollout.ndjson` reads one Codex rollout and emits aggregate counters, record counts, fixed issue codes and a completeness flag. The report excludes prompts, tool arguments, file paths, model names, session IDs and raw records.

## Accounting rules

- A rollout must identify exactly one session, using `session_meta.payload.id`
  or an explicit `session_id`. Missing or mixed IDs make token totals unknown.
  The inspector accepts one rollout at a time. Separate parent and child
  session exports must not be concatenated and summed as if they were one
  session.
- For `event_msg` records with `payload.type === "token_count"`, the latest
  `total_token_usage` is the authoritative cumulative session snapshot. Earlier
  snapshots are checked for decreasing counters and are never added together.
- `last_token_usage` is only the latest reported model request. If it is the
  only usage available, the inspector can expose observed counts when reports
  are unambiguous, but always marks the result incomplete. Multiple last-usage
  reports are combined only when each has a distinct explicit turn ID. Without
  that identity, the usage is unknown.
- Cached input is a subset of input, and reasoning output is a subset of
  output. They are reported separately and are not added a second time.
  `freshInputTokens` is input minus cached input when both are present.
  `totalTokens` uses the provider-reported total when available. Otherwise it
  is derived as input plus output. A missing component stays `null`, never zero.
- Invalid counters, decreasing cumulative counters, mixed usage modes, malformed
  lines, and missing usage are surfaced through fixed issue codes. Unsafe or
  ambiguous session totals are returned as `null`.

The result includes `lines`, `records`, `malformedLines`, `tokenCountEvents`, a
capped `sessionCount` (`2` means two or more), `source`, `complete`, `issues`,
and a `tokens` object. All counters must be nonnegative safe integers. `source`
is `cumulative_snapshot`, `last_usage_reports`, `none`, or `unknown`.

Inspection reads the selected file offline. It never invokes Codex or infers costs from model names. Parent/child exports with separate session IDs
must be analyzed separately until a trustworthy relationship and attribution
contract is available.

When input, output and total are all present, this adapter requires total to equal input plus output. A mismatch invalidates the counters.

The completeness flag concerns the fields in the supplied stream. A file cut off after a valid snapshot may still be missing later work. Check session termination separately before using a total for decisions.

## Streaming file inspection

The native inspector reads a regular UTF-8 file line by line. It accepts an initial UTF-8 BOM and a final line without a newline. It checks file size and modification metadata around the read. Use a finished, stable file because concurrent writes can invalidate the result.

There is no 64 MiB whole-file limit for `inspect`. A physical line can use up to 8 MiB before LF, including CR or BOM bytes. Last-usage-only accounting retains up to 100,000 distinct turn IDs with a combined UTF-8 length of 8 MiB. A later cumulative snapshot supersedes the need for that ID set. These are input limits. Parsed objects, strings, and the runtime also need memory.

Invalid UTF-8, excessive line length or an exceeded ID budget exit 2. A malformed JSON record produces an incomplete diagnostic and suppresses ambiguous token totals. Rust's JSON decoder treats unpaired surrogate escapes and nesting beyond its recursion limit as malformed. Investigate unexpected incomplete reports before relying on them.

## Build and inspect

From the repository root, build with stable Rust, Cargo and a C compiler. The Windows MSVC target needs Microsoft C++ build tools and the Windows SDK. The first build may download locked dependencies.

```sh
cargo build --release --locked
./target/release/patchtally inspect examples/rollout.ndjson
```

In PowerShell, use the Windows executable.

```powershell
.\target\release\patchtally.exe inspect .\examples\rollout.ndjson
```

Existing commands can keep `--engine rust`. Rust is the only engine. Use `--out NEW_FILE` to save JSON.

See [measurements and reproduction instructions](performance.md) for timing, memory and measurement limitations.

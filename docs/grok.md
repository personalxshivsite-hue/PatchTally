# Grok Build CLI provider

Choose `grok` in the [benchmark lineup](agents.md). PatchTally invokes the Grok Build CLI in headless mode and parses its single JSON result locally.

The invocation uses the documented `-p` prompt flag, optional `-m` model flag,
and `--output-format json`. It disables CLI auto-update checks and subagents,
and sets the documented `--tools` allowlist to the read-only `read_file`,
`grep`, and `list_dir` tools. The runner checks process exit status and applies a 90-second timeout.

Parsing requires a JSON object with string `text` and terminal
`stopReason: "end_turn"` or `"refusal"`. Errors, truncated turns, malformed
output, and missing text produce an incomplete result without echoing stdout. Token
accounting prefers `usage.total_tokens`. When absent, it derives a total only
if all four documented fields are valid: uncached `input_tokens`,
`cache_read_input_tokens`, `cache_creation_input_tokens`, and `output_tokens`.
If `usage_is_incomplete` is true, token count is unknown. `reasoning_tokens` is
not added separately because the CLI's total includes output tokens.

## Official references

- [Grok Build repository and installation](https://github.com/xai-org/grok-build/blob/main/README.md)
- [Headless mode, flags, JSON format, and usage fields](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/14-headless-mode.md)

The [offline tests](ci.md) use synthetic responses and a stand-in executable without contacting xAI.

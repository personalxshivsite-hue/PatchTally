# Claude Code and Gemini CLI adapters

Choose `claude` or `gemini` in the [benchmark lineup](agents.md). PatchTally passes each prompt and model name as a separate process argument.

## Claude Code

The adapter uses Claude Code's print mode and JSON output, passes an optional
model with `--model`, and disables tools with `--tools ""`. It also requests
`--no-session-persistence` so the one-shot benchmark does not save a local
session. The parser reads the JSON `result` and totals nonnegative safe-integer
input, output, cache-creation, and cache-read usage when available. Missing or
invalid token counts remain `null`. The adapter does not estimate cost.

See [Claude Code CLI reference](https://docs.anthropic.com/en/docs/claude-code/cli-reference).

## Gemini CLI

The adapter uses headless `--prompt` mode and JSON output, passes an optional
model with `--model`, and selects `--approval-mode plan`. Gemini Plan Mode
restricts the CLI to its documented read-only planning tools. The benchmark
prompt also asks the model not to use tools. The parser reads `response` and
sums per-model `stats.models[*].tokens.total` values, with the API total as a
fallback. Token totals stay `null` if the JSON is absent, malformed, incomplete,
or unsafe. It does not estimate cost.

### Official references

- [Gemini CLI headless mode](https://geminicli.com/docs/cli/headless/)
- [Gemini CLI Plan Mode](https://geminicli.com/docs/cli/plan-mode/)
- [Gemini CLI sandboxing](https://geminicli.com/docs/cli/sandbox/)

The Gemini documentation confirms `-p`/`--prompt` activates headless mode,
`--output-format json` returns a response and usage statistics, and
`--approval-mode=plan` selects Plan Mode. The Claude reference documents the
one-shot print, model, output-format, tool, and session-persistence flags used
here. The benchmark requires explicit `--live` authorization and a call limit.

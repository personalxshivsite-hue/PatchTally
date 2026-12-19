# Claude Code and Gemini CLI adapters

`src/providers/google.ts` exports `claude` and `gemini`, each implementing the
small `Provider` interface. `build()` returns an argument vector rather than a
shell command string, so prompts and model names are passed as single argv
values. These adapters prepare invocations; they do not start a CLI or make a
provider request.

## Claude Code

The adapter uses Claude Code's print mode and JSON output, passes an optional
model with `--model`, and disables tools with `--tools ""`. It also requests
`--no-session-persistence` so the one-shot benchmark does not save a local
session. The parser reads the JSON `result` and totals nonnegative safe-integer
input, output, cache-creation, and cache-read usage when available. Missing or
invalid token counts remain `null`; it does not estimate cost.

Official reference: [Claude Code CLI reference](https://docs.anthropic.com/en/docs/claude-code/cli-reference).

## Gemini CLI

The adapter uses headless `--prompt` mode and JSON output, passes an optional
model with `--model`, and selects `--approval-mode plan`. Gemini Plan Mode
restricts the CLI to its documented read-only planning tools; the benchmark
prompt also asks the model not to use tools. The parser reads `response` and
sums per-model `stats.models[*].tokens.total` values, with the API total as a
fallback. Token totals stay `null` if the JSON is absent, malformed, incomplete,
or unsafe. It does not estimate cost.

Official references:

- [Gemini CLI headless mode](https://geminicli.com/docs/cli/headless/)
- [Gemini CLI Plan Mode](https://geminicli.com/docs/cli/plan-mode/)
- [Gemini CLI sandboxing](https://geminicli.com/docs/cli/sandbox/)

The Gemini documentation confirms `-p`/`--prompt` activates headless mode,
`--output-format json` returns a response and usage statistics, and
`--approval-mode=plan` selects Plan Mode. The Claude reference documents the
one-shot print, model, output-format, tool, and session-persistence flags used
here. No adapter makes a live provider call; the surrounding benchmark runner
must handle timeout, process exit, and user authorization before dispatch.

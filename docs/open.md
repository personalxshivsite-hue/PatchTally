# OpenCode and Qwen Code adapters

Choose `opencode` or `qwen` in the [benchmark lineup](agents.md). Use `opencode=provider/model` or `qwen=model` to request a specific model.

## OpenCode

OpenCode's official CLI guide documents `opencode run <message>`, the
`--model <provider/model>` option, and newline-delimited JSON as an optional
output format. This adapter uses the documented default text reply so its
answer parser does not depend on an undocumented JSON event schema. Token
usage is `null` because the default reply format does not provide a stable
token-usage field.

For example, `opencode=openai/gpt-5` runs `opencode run --model openai/gpt-5 PROMPT`.

The prompt is passed as one argument, never through a shell. Process arguments
can be visible to local process-inspection tools, so keep prompts free of
secrets. The adapter deliberately omits `--auto`, session continuation, server
selection, and file-attachment flags.

## Qwen Code

Qwen Code's official headless-mode documentation supports prompts through
stdin, JSON output with `--output-format json`, and model selection with
`--model`/`-m`. This adapter passes the prompt on stdin and requests JSON. It
uses the terminal `result` message for the answer and reads a reported total
token count only when the JSON provides safe nonnegative counters. Missing or
ambiguous usage remains `null`.

For example, `qwen=qwen3-coder-plus` runs `qwen --output-format json --model qwen3-coder-plus` and reads the question from stdin.

Both builders accept only conservative model identifiers (letters, digits,
dot, underscore, colon, slash, and hyphen) and reject NUL bytes. They do not add
auto-approval or YOLO flags. Check installation, authentication, environment and permission policy before any live benchmark.

## Documentation sources

- [OpenCode CLI commands](https://opencode.ai/docs/cli/commands/), including
  `run`, `--model`, and `--format json`.
- [OpenCode CLI guide source](https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/cli/commands.mdx).
- [Qwen Code headless mode](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/),
  including stdin prompts and JSON output.
- [Qwen Code headless guide source](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/headless.md),
  including `--model` / `-m`.

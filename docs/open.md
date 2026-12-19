# OpenCode and Qwen Code adapters

`src/providers/open.ts` exports `opencode` and `qwen`, both implementing the
`Provider` interface. They build an argument vector for the existing executor;
they do not spawn a process themselves.

## OpenCode

OpenCode's official CLI guide documents `opencode run <message>`, the
`--model <provider/model>` option, and newline-delimited JSON as an optional
output format. This adapter uses the documented default text reply so its
answer parser does not depend on an undocumented JSON event schema. Token
usage is `null` because the default reply format does not provide a stable
token-usage field.

```ts
opencode.build("Explain the change", "openai/gpt-5");
// { command: "opencode", args: ["run", "--model", "openai/gpt-5", "Explain the change"] }
```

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

```ts
qwen.build("Explain the change", "qwen3-coder-plus");
// { command: "qwen", args: ["--output-format", "json", "--model", "qwen3-coder-plus"], stdin: "Explain the change" }
```

Both builders accept only conservative model identifiers (letters, digits,
dot, underscore, colon, slash, and hyphen) and reject NUL bytes. They do not add
auto-approval or YOLO flags. The adapter only constructs a command; the caller
is responsible for the CLI installation, authentication, environment, and
permission policy. No live provider call is made by these modules.

## Documentation sources

- [OpenCode CLI commands](https://opencode.ai/docs/cli/commands/), including
  `run`, `--model`, and `--format json`.
- [OpenCode CLI guide source](https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/cli/commands.mdx).
- [Qwen Code headless mode](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/),
  including stdin prompts and JSON output.
- [Qwen Code headless guide source](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/headless.md),
  including `--model` / `-m`.

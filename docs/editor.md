# GitHub Copilot and Cursor CLI adapters

`src/providers/editor.ts` exports `copilot` and `cursor` implementations of
the local `Provider` interface. Each `build(prompt, model?)` returns a command
and argument array; it never starts a process. The shared executor invokes the
array with `shell: false` from a temporary working directory.

## GitHub Copilot CLI

The adapter uses the documented non-interactive `--prompt` option, `--silent`
to suppress progress while keeping the final text on stdout, and the optional
`--model` selector. It leaves Copilot's permission policy at its normal CLI
defaults; it does not set `--allow-all-tools`, `--allow-all-paths`, or any
approval bypass. Output is treated as plain text and token usage is `null`.

Reference: [GitHub Copilot CLI command reference](https://docs.github.com/en/copilot/reference/cli-command-reference).

## Cursor Agent CLI

The adapter uses `agent -p PROMPT` for print mode and adds `--model MODEL` only
when supplied. It does not use `--force`, `--trust`, or another flag that
skips the CLI's normal permission checks. Output is treated as plain text and
token usage is `null`.

References: [Cursor CLI](https://cursor.com/cli) and its [headless CLI guide](https://cursor.com/docs/cli/headless).
At implementation time the headless-guide URL redirected to a Grok Build
documentation page, so the `agent -p` / `--model` flags could not be confirmed
against a currently accessible Cursor-specific reference. Verify these flags
against the installed Cursor CLI before using this adapter in a live run.

## Limits

These adapters only construct invocations. They do not guarantee that a CLI
will remain read-only, prevent provider-side tool use, or measure native
billing. A prompt asking the agent not to use tools is not a technical
permission boundary. Do not grant broad CLI permissions for a benchmark; use
the normal approval defaults and inspect the output before relying on it.

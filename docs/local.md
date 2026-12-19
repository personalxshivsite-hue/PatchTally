# Local Aider and Ollama adapters

`src/providers/local.ts` exports `aider` and `ollama` implementations of the
`Provider` interface. They build argument arrays for the installed CLIs; they
do not invoke a process, make a network request, or discover installed models.
Pass an explicit model name so a run cannot silently select a changing default.

## Aider

The Aider adapter accepts a local Ollama model name such as
`qwen2.5-coder:7b` (or `ollama_chat/qwen2.5-coder:7b`) and builds a one-shot
`aider --message` invocation using Aider's recommended `ollama_chat/` model
provider. It sets `OLLAMA_API_BASE` to `http://127.0.0.1:11434`, disables git
integration, auto-commits, auto-linting, auto-testing, analytics, update checks,
model warnings, release notes, streaming, and pretty terminal output. It uses
Aider's documented `ask` chat mode, intended for discussion rather than edits.
The caller still controls the working directory. Run Aider from an empty
temporary directory and do not provide project files for read-only tasks.

The Aider CLI options reference checked for this adapter does not document a
`--quiet` flag. `--message`, `--chat-mode ask`, `--no-stream`, `--no-pretty`,
and disabled warnings keep stdout as simple as the CLI supports, but the
adapter cannot promise that every Aider version emits no startup or status
text. Its parser returns trimmed stdout verbatim, so callers should validate
the answer format they need.

Official references:

- [Aider CLI options](https://aider.chat/docs/config/options.html)
- [Aider with Ollama](https://aider.chat/docs/llms/ollama.html)

## Ollama

The Ollama adapter builds the documented one-shot form `ollama run MODEL
PROMPT`. The model is passed separately from the prompt in the argument array,
so neither is interpreted by a shell. Ollama is local by default, but its CLI
can use an endpoint configured through `OLLAMA_HOST`. The adapter cannot change
the caller's process environment through the current `Provider` interface; clear
that variable or set it to a loopback endpoint when local-only execution is
required.

The parsers return trimmed stdout and `tokens: null`. Neither CLI's ordinary
stdout is a stable, machine-readable source of token counts; Aider and Ollama
may report usage or timing on stderr or in version-specific formats. PatchTally
does not infer token counts from those messages.

Official reference: [Ollama CLI](https://docs.ollama.com/cli).

## Boundaries

These adapters only describe commands. A caller that executes them should use
an isolated working directory, enforce its own timeout and output-size limits,
and treat model output as untrusted text. The provider name `ollama` does not
prove that a local Ollama daemon is running or that an endpoint is loopback;
check the active environment before execution.

# Local Aider and Ollama adapters

Choose `aider` or `ollama` in the [benchmark lineup](agents.md). Both require an explicit local model. For example, the following command authorizes ten live calls. Check endpoint settings before running it.

```sh
patchtally benchmark --agents aider=qwen2.5-coder:7b,ollama=qwen2.5-coder:7b --max-calls 10 --live --out local-trial
```

## Aider

The Aider adapter accepts a local Ollama model name such as
`qwen2.5-coder:7b` (or `ollama_chat/qwen2.5-coder:7b`) and builds a one-shot
`aider --message` invocation using Aider's recommended `ollama_chat/` model
provider. It sets `OLLAMA_API_BASE` to `http://127.0.0.1:11434`, disables git
integration, auto-commits, auto-linting, auto-testing, analytics, update checks,
model warnings, release notes, streaming, and pretty terminal output. It uses
Aider's documented `ask` chat mode, for discussion.
PatchTally runs each question in a fresh temporary directory.

The Aider CLI options reference checked for this adapter does not document a
`--quiet` flag. `--message`, `--chat-mode ask`, `--no-stream`, `--no-pretty`,
and disabled warnings keep stdout as simple as the CLI supports, but the
adapter cannot promise that every Aider version emits no startup or status
text. Its parser returns trimmed stdout verbatim, so callers should validate
the answer format they need.

### Official references

- [Aider CLI options](https://aider.chat/docs/config/options.html)
- [Aider with Ollama](https://aider.chat/docs/llms/ollama.html)

## Ollama

The Ollama adapter builds the documented one-shot form `ollama run MODEL
PROMPT`. The model is passed separately from the prompt in the argument array,
so neither is interpreted by a shell. Ollama is local by default, but its CLI
can use an endpoint configured through `OLLAMA_HOST`. Clear that variable or set it to a loopback endpoint when local-only execution is
required.

The parsers return trimmed stdout and `tokens: null`. Neither CLI's ordinary
stdout is a stable, machine-readable source of token counts. Aider and Ollama
may report usage or timing on stderr or in version-specific formats. PatchTally
does not infer token counts from those messages.

See [Ollama CLI](https://docs.ollama.com/cli).

## Boundaries

Check the active environment and daemon location before execution. Treat output as untrusted text. The temporary working directory, process timeout and output limits cannot prevent network access.

# Running multiple coding CLIs

The multi-agent benchmark runs five fixed JavaScript tracing questions on each selected CLI, one process at a time. It rotates the starting provider across questions and reuses the first provider's observations for every pair. This measures exact answers to small programming questions. It does not measure code editing in a private repository.

## Choose a lineup

Install and authenticate the desired CLIs independently. Use a disposable Linux or macOS environment with a trusted PATH. Each live run may spend account quota or money. Only select providers you intend to use.

```sh
node dist/src/cli.js benchmark --agents grok,codex --max-calls 10 --live --out trial
node dist/src/cli.js benchmark --agents claude,gemini,opencode --max-calls 15 --live --out trial-two
```

Use a new output directory each time. Select 2–12 distinct entries. Set the limit to 5 times the number of entries. Use `provider=model` for explicit model selection where supported. Model identifiers are written to the local output. Never supply secrets. The same provider can appear with different model names. A requested model is not independent proof of the model used.

| CLI identifier | Adapter notes |
| --- | --- |
| codex | [Codex](live.md) |
| grok | [Grok](grok.md) |
| claude, gemini | [Claude Code and Gemini](google.md) |
| opencode, qwen | [OpenCode and Qwen Code](open.md) |
| copilot, cursor | [GitHub Copilot and Cursor](editor.md) |
| aider, ollama | [Aider and Ollama](local.md) |
| custom | [User-managed executable](custom.md) |

For a custom executable, put `custom` in the lineup and append `--custom /absolute/path/to/profile.json`. Only use profiles you authored or reviewed. They authorize local code execution with your permissions. Do not run untrusted plans in CI.

## Read the output

Open `index.html` to inspect the summary and individual comparisons. Each candidate has a paired JSON study and HTML report. The comparison pages identify both sides by position. The local plan and summary retain requested model names. Costs and review time remain unknown until supplied independently. No cost winner is declared.

- `plan.json` records the requested lineup.
- `events.jsonl` records a pending entry before each invocation, then a result and elapsed time. Pending alone means the external outcome is unknown. Never automatically retry an unresolved call.
- `summary.json` counts passes, wrong answers and incomplete assignments. Exit 3 indicates missing results. A completed comparison can exit 0 even when answers are wrong. Exit 2 indicates a command or input error.

An execution or decoding error stops that provider's remaining tasks, while others continue. Check login and installed CLI versions separately. A plain text adapter cannot reliably distinguish a successful command printing diagnostic text from a wrong answer.

## Isolation and limits

PatchTally passes fixed prompts through an argument or stdin without invoking a shell. It uses a fresh temporary working directory and requests no tool use. A temporary directory does not isolate credentials, networking, global settings, plugins or external side effects. CLIs inherit the process environment and may contact remote services or store history. Use trusted binaries and separate low-privilege accounts. Native Windows command wrappers may require WSL.

The runner limits top-level process starts. Each direct child has a 90-second timeout and a 4 MiB output limit per stream. Descendants, remote retries and billing are outside that boundary. This mode cannot promise a dollar cap. Token fields vary by provider and are diagnostic only. Validate each adapter against your installed version before relying on its output.

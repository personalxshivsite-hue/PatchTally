# Custom provider adapter

Include `custom` in the [benchmark lineup](agents.md) and pass `--custom PROFILE.json`. A profile contains exactly two fields.

```json
{
  "command": "/opt/agent/bin/answerer",
  "args": ["--mode", "final", "--stdin"]
}
```

`command` must be an absolute executable path. POSIX absolute paths, Windows drive paths, and UNC paths are accepted. Paths with `.` or `..` segments, NULs, trailing separators, shell interpreters, and shell script extensions are rejected. `args` is a fixed array of at most 128 strings (each at most 8,192 characters). The command path is limited to 4,096 characters. There are no prompt placeholders or argument interpolation.

For each question PatchTally launches the executable directly with the fixed arguments. It passes the prompt on standard input. Select a model in `args` if needed. The CLI rejects `custom=model`.

Print one final plain-text answer to stdout. Send progress and diagnostics to stderr, which the runner discards. PatchTally trims surrounding whitespace, grades the entire remaining text and leaves tokens unknown. Empty output is rejected.

Only configure a command and fixed arguments you trust. The adapter validates structure and path form but does not check that the executable exists, inspect its permissions, or constrain what the program itself can do.

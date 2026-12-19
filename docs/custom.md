# Custom provider adapter

`custom(profile)` creates a `Provider` using a direct executable invocation. The profile has exactly two fields:

```json
{
  "command": "/opt/agent/bin/answerer",
  "args": ["--mode", "final", "--stdin"]
}
```

`command` must be an absolute executable path. POSIX absolute paths, Windows drive paths, and UNC paths are accepted. Paths with `.` or `..` segments, NULs, trailing separators, shell interpreters, and shell script extensions are rejected. `args` is a fixed array of at most 128 strings (each at most 8,192 characters). The command path is limited to 4,096 characters. There are no prompt placeholders or argument interpolation.

For each call, `build(prompt)` returns the same command and fixed arguments with the prompt placed only in `stdin`. The model argument supplied by generic provider callers is ignored because this profile has a fixed invocation. PatchTally's executor uses direct process execution with shell mode disabled; it does not build or execute a shell command string.

The adapter expects the child process to print only one final plain-text answer to stdout. Send progress and diagnostics to stderr. `parse(stdout)` trims surrounding whitespace, returns the whole remaining stdout as `answer`, and reports tokens as `null`; it does not parse JSON or infer token counts. Empty output is rejected.

Only configure a command and fixed arguments you trust. The adapter validates structure and path form but does not check that the executable exists, inspect its permissions, or constrain what the program itself can do.

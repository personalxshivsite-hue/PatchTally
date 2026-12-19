//! Provider protocols only. Building and decoding never start a process.
use serde_json::Value;
use std::{collections::HashSet, process::Command};

pub fn tasks() -> Vec<(&'static str, &'static str, &'static str)> {
    vec![
        (
            "js-default-nullish",
            r#"Trace this JavaScript exactly:

function f(x = 3) { return x ?? 4; }
const a = f();
const b = f(undefined);
const c = f(null);
console.log(`${a}${b}${c}`);

Output the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation."#,
            "334",
        ),
        (
            "js-map-parseint",
            r#"Trace this JavaScript exactly:

console.log(['10', '2', '1'].map(parseInt).join(','));

Output the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation."#,
            "10,NaN,1",
        ),
        (
            "js-sparse-map",
            r#"Trace this JavaScript exactly:

const a = [,,2];
const b = a.map((v, i) => i + v);
console.log(`${b.length}|${0 in b}|${b[2]}`);

Output the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation."#,
            "3|false|4",
        ),
        (
            "js-short-circuit-increments",
            r#"Trace this JavaScript exactly:

let x = 0;
const a = x++ || ++x;
const b = x++ && ++x;
console.log(`${a}|${b}|${x}`);

Output the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation."#,
            "2|4|4",
        ),
        (
            "js-microtask-order",
            r#"Assume standard JavaScript Promise and queueMicrotask semantics in Node.js. Trace this program:

const log = [];
Promise.resolve().then(() => log.push('p'));
queueMicrotask(() => log.push('q'));
log.push('s');
setTimeout(() => console.log(log.join('')), 0);

Output the exact console output as one ASCII token with no whitespace. Give no quotes, markdown, or explanation."#,
            "spq",
        ),
    ]
}

fn valid_id(s: &str, punctuation: &str) -> bool {
    s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || punctuation.contains(c))
}

fn request(name: &str) -> Result<(&str, Option<&str>), String> {
    let (key, model) = name
        .split_once('=')
        .map_or((name, None), |(k, m)| (k, Some(m)));
    if model.is_some_and(|m| m.len() > 127 || !valid_id(m, "_.:/-")) {
        return Err("Invalid agent or model".into());
    }
    match key {
        "aider" | "ollama" => {
            let mut local = model.unwrap_or_default();
            if key == "aider" {
                local = local.strip_prefix("ollama_chat/").unwrap_or(local);
            }
            let (path, tag) = local.split_once(':').unwrap_or((local, "latest"));
            if !path.split('/').all(|s| valid_id(s, "._-")) || !valid_id(tag, "._-") {
                return Err(format!("{key} requires an explicit local model name"));
            }
            Ok((key, Some(local)))
        }
        "custom" if model.is_some() => Err("Set the custom model in its argument list".into()),
        "custom" | "codex" | "grok" | "claude" | "gemini" | "opencode" | "qwen" | "copilot"
        | "cursor" => Ok((key, model)),
        _ => Err("Unknown agent. See --help".into()),
    }
}

pub fn lineup(names: &[String]) -> Result<Vec<String>, String> {
    if !(2..=12).contains(&names.len()) {
        return Err(format!(
            "Select 2–12 agents and explicitly authorize exactly {} calls",
            names.len() * tasks().len()
        ));
    }
    let mut seen = HashSet::new();
    names
        .iter()
        .enumerate()
        .map(|(i, name)| {
            if !seen.insert(name) {
                return Err("Invalid or duplicate agent or model".into());
            }
            let (key, _) = request(name)?;
            Ok(format!("{key}-{}", i + 1))
        })
        .collect()
}

fn custom_command(profile: Option<&Value>) -> Result<Command, String> {
    let profile = profile
        .and_then(Value::as_object)
        .ok_or("custom profile must be a plain object")?;
    if profile.len() != 2 || !profile.contains_key("command") || !profile.contains_key("args") {
        return Err("custom profile must contain exactly command and args".into());
    }
    let command = profile["command"]
        .as_str()
        .filter(|s| (2..=4096).contains(&s.encode_utf16().count()) && !s.contains('\0'))
        .ok_or(
            "custom profile.command must be an absolute executable path up to 4096 characters",
        )?;
    // Accept the same absolute path syntaxes on every host.
    let segments: Vec<_> = if let Some(path) = command.strip_prefix('/') {
        path.split('/').collect()
    } else if let Some(path) = command.strip_prefix(r"\\") {
        let parts: Vec<_> = path.split(['/', '\\']).collect();
        if parts.len() < 3 {
            return Err(
                "custom profile.command must name an executable in an absolute path".into(),
            );
        }
        parts
    } else if matches!(
        command.as_bytes(),
        [b'a'..=b'z' | b'A'..=b'Z', b':', b'/' | b'\\', ..]
    ) {
        command[3..].split(['/', '\\']).collect()
    } else {
        return Err("custom profile.command must be an absolute executable path".into());
    };
    if segments.iter().any(|s| matches!(*s, "" | "." | "..")) {
        return Err("custom profile.command must be a normalized executable path".into());
    }
    let exe = segments.last().unwrap().to_ascii_lowercase();
    if matches!(
        exe.as_str(),
        "sh" | "bash"
            | "dash"
            | "zsh"
            | "fish"
            | "ksh"
            | "mksh"
            | "csh"
            | "tcsh"
            | "ash"
            | "cmd"
            | "cmd.exe"
            | "powershell"
            | "powershell.exe"
            | "pwsh"
            | "pwsh.exe"
    ) || [".sh", ".bash", ".bat", ".cmd", ".ps1"]
        .iter()
        .any(|s| exe.ends_with(s))
    {
        return Err("custom profile.command cannot invoke a shell".into());
    }
    let args = profile["args"]
        .as_array()
        .ok_or("custom profile.args must be a plain array of fixed strings")?;
    if args.len() > 128 {
        return Err("custom profile.args may contain at most 128 arguments".into());
    }
    let mut cmd = Command::new(command);
    for (i, arg) in args.iter().enumerate() {
        let arg = arg
            .as_str()
            .filter(|s| s.encode_utf16().count() <= 8192 && !s.contains('\0'))
            .ok_or_else(|| {
                format!(
                    "custom profile.args[{i}] must be a string up to 8192 characters without NUL"
                )
            })?;
        cmd.arg(arg);
    }
    Ok(cmd)
}

pub fn build(
    name: &str,
    prompt: &str,
    custom: Option<&Value>,
    effort: Option<&str>,
) -> Result<(Command, Vec<u8>), String> {
    let (key, model) = request(name)?;
    if key == "custom" {
        return Ok((custom_command(custom)?, prompt.as_bytes().to_vec()));
    }
    if matches!(key, "qwen" | "opencode") && (prompt.is_empty() || prompt.contains('\0')) {
        return Err("prompt must be a nonempty string without NUL bytes".into());
    }
    let mut cmd = Command::new(if key == "cursor" { "agent" } else { key });
    let selected = |cmd: &mut Command, flag: &str| {
        if let Some(m) = model {
            cmd.args([flag, m]);
        }
    };
    match key {
        "codex" => {
            cmd.args([
                "exec",
                "--json",
                "--ignore-user-config",
                "--ephemeral",
                "--skip-git-repo-check",
                "--disable",
                "multi_agent",
                "--sandbox",
                "read-only",
            ]);
            selected(&mut cmd, "-m");
            if let Some(level) = effort {
                if !matches!(level, "high" | "xhigh") {
                    return Err("effort is not allowlisted".into());
                }
                cmd.arg("-c")
                    .arg(format!("model_reasoning_effort=\"{level}\""));
            }
            cmd.arg("-");
            return Ok((cmd, prompt.as_bytes().to_vec()));
        }
        "grok" => {
            selected(&mut cmd, "-m");
            cmd.args([
                "-p",
                prompt,
                "--output-format",
                "json",
                "--no-auto-update",
                "--no-subagents",
                "--tools",
                "read_file,grep,list_dir",
            ]);
        }
        "claude" => {
            cmd.args([
                "--print",
                "--output-format",
                "json",
                "--tools",
                "",
                "--no-session-persistence",
            ]);
            selected(&mut cmd, "--model");
            cmd.arg(prompt);
        }
        "gemini" => {
            cmd.args([
                "--prompt",
                prompt,
                "--output-format",
                "json",
                "--approval-mode",
                "plan",
            ]);
            selected(&mut cmd, "--model");
        }
        "opencode" => {
            cmd.arg("run");
            selected(&mut cmd, "--model");
            cmd.arg(prompt);
        }
        "qwen" => {
            cmd.args(["--output-format", "json"]);
            selected(&mut cmd, "--model");
            return Ok((cmd, prompt.as_bytes().to_vec()));
        }
        "copilot" => {
            cmd.args(["--prompt", prompt, "--silent"]);
            selected(&mut cmd, "--model");
        }
        "cursor" => {
            cmd.args(["-p", prompt]);
            selected(&mut cmd, "--model");
        }
        "aider" => {
            cmd.arg("--model")
                .arg(format!("ollama_chat/{}", model.unwrap()));
            cmd.args([
                "--set-env",
                "OLLAMA_API_BASE=http://127.0.0.1:11434",
                "--message",
                prompt,
                "--chat-mode",
                "ask",
                "--no-git",
                "--no-auto-commits",
                "--no-auto-lint",
                "--no-auto-test",
                "--no-analytics",
                "--no-check-update",
                "--no-show-model-warnings",
                "--no-show-release-notes",
                "--no-stream",
                "--no-pretty",
            ]);
        }
        "ollama" => {
            cmd.args(["run", model.unwrap(), prompt]);
        }
        _ => unreachable!("validated provider"),
    }
    Ok((cmd, Vec::new()))
}

// Match Number.isSafeInteger, including JSON numbers written as 3.0 or 3e0.
const MAX_SAFE: u64 = (1 << 53) - 1;

fn count(value: &Value) -> Option<u64> {
    let n = value.as_f64()?;
    (n.fract() == 0. && (0.0..=MAX_SAFE as f64).contains(&n)).then_some(n as u64)
}

fn sum(mut counts: impl Iterator<Item = Option<u64>>) -> Option<u64> {
    counts.try_fold(0, |total, n| {
        let next = total + n?;
        (next <= MAX_SAFE).then_some(next)
    })
}

fn io_tokens(usage: &Value) -> Option<u64> {
    sum(["input_tokens", "output_tokens"]
        .iter()
        .map(|key| count(&usage[*key])))
}

const BUCKETS: [&str; 4] = [
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
];

fn grok_tokens(root: &Value) -> Option<u64> {
    if root["usage_is_incomplete"] == true {
        return None;
    }
    let usage = &root["usage"];
    if let Some(total) = usage.get("total_tokens") {
        let total = count(total)?;
        if BUCKETS.iter().all(|k| usage.get(*k).is_some())
            && sum(BUCKETS.iter().map(|k| count(&usage[*k])))? != total
        {
            return None;
        }
        return Some(total);
    }
    sum(BUCKETS.iter().map(|k| count(&usage[*k])))
}

fn model_totals(models: &Value, tokens: fn(&Value) -> Option<u64>) -> Option<u64> {
    let models = models.as_object()?;
    if models.is_empty() {
        return None;
    }
    sum(models.values().map(tokens))
}

fn claude_tokens(root: &Value) -> Option<u64> {
    fn buckets(usage: &Value, keys: [&str; 4]) -> Option<u64> {
        // Only the two cache fields can be omitted.
        sum(keys.iter().enumerate().map(|(i, k)| match usage.get(*k) {
            Some(v) => count(v),
            None if i >= 2 => Some(0),
            None => None,
        }))
    }
    if root["usage"].is_object() {
        buckets(&root["usage"], BUCKETS)
    } else {
        model_totals(&root["modelUsage"], |model| {
            buckets(
                model,
                [
                    "inputTokens",
                    "outputTokens",
                    "cacheCreationInputTokens",
                    "cacheReadInputTokens",
                ],
            )
        })
    }
}

fn gemini_tokens(stats: &Value) -> Option<u64> {
    if !stats["models"].is_object() {
        return count(&stats["tokens"]["total"]);
    }
    model_totals(&stats["models"], |model| {
        let total = &model["tokens"]["total"];
        if total.is_null() {
            count(&model["api"]["totalTokens"])
        } else {
            count(total)
        }
    })
}

type Reply = Result<(String, Option<u64>), String>;

// ECMAScript trim includes BOM and excludes NEXT LINE.
pub fn trim(s: &str) -> &str {
    s.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

fn parse_codex(raw: &str) -> Reply {
    let mut answer = None;
    let mut events = trim(raw).lines().peekable();
    while let Some(line) = events.next() {
        let event: Value = serde_json::from_str(line).map_err(|_| "Invalid Codex JSON event")?;
        match event["type"].as_str() {
            Some("item.completed") if event["item"]["type"] == "agent_message" => {
                answer = event["item"]["text"].as_str().map(str::to_owned);
            }
            Some("turn.completed") if events.peek().is_none() => {
                return Ok((
                    answer.ok_or("Missing terminal result")?,
                    io_tokens(&event["usage"]),
                ));
            }
            Some("error" | "turn.failed" | "turn.completed") => break,
            _ if event.is_null() => break,
            _ => {}
        }
    }
    Err("Missing terminal result".into())
}

fn parse_qwen(raw: &str) -> Reply {
    let messages: Value =
        serde_json::from_str(raw).map_err(|_| "Qwen Code returned invalid JSON output")?;
    let mut results = messages
        .as_array()
        .ok_or("Qwen Code output must be a JSON message array")?
        .iter()
        .filter(|m| m["type"] == "result");
    let (Some(result), None) = (results.next(), results.next()) else {
        return Err("Qwen Code output must contain exactly one terminal result".into());
    };
    let answer = trim(result["result"].as_str().unwrap_or_default());
    if result["subtype"] != "success"
        || result["is_error"] == true
        || result
            .get("terminal_reason")
            .is_some_and(|v| v != "completed")
        || answer.is_empty()
    {
        return Err("Qwen Code did not complete with a usable answer".into());
    }
    let usage = &result["usage"];
    Ok((
        answer.into(),
        count(&usage["total_tokens"]).or_else(|| io_tokens(usage)),
    ))
}

pub fn parse(name: &str, raw: &str) -> Reply {
    match request(name)?.0 {
        "codex" => parse_codex(raw),
        "qwen" => parse_qwen(raw),
        "grok" => {
            let root: Value =
                serde_json::from_str(raw).map_err(|_| "Grok CLI did not return JSON")?;
            if root["type"] == "error"
                || !matches!(root["stopReason"].as_str(), Some("end_turn" | "refusal"))
            {
                return Err("Grok CLI did not complete a turn".into());
            }
            let answer = root["text"]
                .as_str()
                .ok_or("Grok CLI did not complete a turn")?;
            Ok((answer.into(), grok_tokens(&root)))
        }
        "claude" => {
            let root: Value = serde_json::from_str(raw).unwrap_or_default();
            let answer = root["result"]
                .as_str()
                .filter(|_| root["is_error"] != true)
                .unwrap_or_default();
            Ok((answer.into(), claude_tokens(&root)))
        }
        "gemini" => {
            let root: Value = serde_json::from_str(raw).unwrap_or_default();
            let answer = root["response"]
                .as_str()
                .filter(|_| root.get("error").is_none())
                .unwrap_or_default();
            Ok((answer.into(), gemini_tokens(&root["stats"])))
        }
        "custom" if trim(raw).is_empty() => {
            Err("custom provider stdout must contain one plain-text answer".into())
        }
        "opencode" if trim(raw).is_empty() => Err("OpenCode returned no answer".into()),
        _ => Ok((trim(raw).into(), None)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn task_order_and_exact_answers() {
        let cases = tasks();
        assert_eq!(
            cases
                .iter()
                .map(|(id, _, expected)| (*id, *expected))
                .collect::<Vec<_>>(),
            [
                ("js-default-nullish", "334"),
                ("js-map-parseint", "10,NaN,1"),
                ("js-sparse-map", "3|false|4"),
                ("js-short-circuit-increments", "2|4|4"),
                ("js-microtask-order", "spq")
            ]
        );
        assert!(cases.iter().all(|(_, p, _)| !p.starts_with("Use no tools.")
            && p.ends_with("Give no quotes, markdown, or explanation.")));
    }

    #[test]
    fn validates_lineup_and_preserves_positions() {
        let names = [
            "grok=one",
            "grok=two",
            "aider=ollama_chat/org/m:3b",
            "custom",
        ]
        .map(String::from);
        assert_eq!(
            lineup(&names).unwrap(),
            ["grok-1", "grok-2", "aider-3", "custom-4"]
        );
        assert!(lineup(&names[..1]).is_err());
        let many: Vec<_> = (0..13).map(|i| format!("codex=m{i}")).collect();
        assert!(lineup(&many).is_err());
        assert!(lineup(&many[..12]).is_ok());
        for bad in [
            "codex",
            "custom=m",
            "constructor",
            "grok=a=m",
            "cursor=",
            "copilot=--help",
            "qwen=x y",
            "aider",
            "ollama",
            "aider=ollama_chat/",
            "ollama=a/../b",
            "ollama=a//b",
            "ollama=a:b:c",
            "ollama=a:",
            "ollama=a:b/c",
        ] {
            assert!(lineup(&["codex".into(), bad.into()]).is_err(), "{bad}");
        }
        assert!(request(&format!("cursor={}", "a".repeat(127))).is_ok());
        assert!(request(&format!("cursor={}", "a".repeat(128))).is_err());
    }

    #[test]
    fn fixed_argv_and_prompt_channel() {
        let check = |name: &str, program: &str, argv: &[&str], stdin: &str| {
            let (cmd, input) = build(name, "prompt $x", None, None).unwrap();
            assert_eq!(cmd.get_program(), program);
            assert_eq!(cmd.get_args().collect::<Vec<_>>(), argv, "{name}");
            assert_eq!(input, stdin.as_bytes());
        };
        check(
            "codex=org/m:3b",
            "codex",
            &[
                "exec",
                "--json",
                "--ignore-user-config",
                "--ephemeral",
                "--skip-git-repo-check",
                "--disable",
                "multi_agent",
                "--sandbox",
                "read-only",
                "-m",
                "org/m:3b",
                "-",
            ],
            "prompt $x",
        );
        check(
            "grok=org/m:3b",
            "grok",
            &[
                "-m",
                "org/m:3b",
                "-p",
                "prompt $x",
                "--output-format",
                "json",
                "--no-auto-update",
                "--no-subagents",
                "--tools",
                "read_file,grep,list_dir",
            ],
            "",
        );
        check(
            "claude=org/m:3b",
            "claude",
            &[
                "--print",
                "--output-format",
                "json",
                "--tools",
                "",
                "--no-session-persistence",
                "--model",
                "org/m:3b",
                "prompt $x",
            ],
            "",
        );
        check(
            "gemini=org/m:3b",
            "gemini",
            &[
                "--prompt",
                "prompt $x",
                "--output-format",
                "json",
                "--approval-mode",
                "plan",
                "--model",
                "org/m:3b",
            ],
            "",
        );
        check(
            "opencode=org/m:3b",
            "opencode",
            &["run", "--model", "org/m:3b", "prompt $x"],
            "",
        );
        check(
            "qwen=org/m:3b",
            "qwen",
            &["--output-format", "json", "--model", "org/m:3b"],
            "prompt $x",
        );
        check(
            "copilot=org/m:3b",
            "copilot",
            &["--prompt", "prompt $x", "--silent", "--model", "org/m:3b"],
            "",
        );
        check(
            "cursor=org/m:3b",
            "agent",
            &["-p", "prompt $x", "--model", "org/m:3b"],
            "",
        );
        check(
            "aider=org/m:3b",
            "aider",
            &[
                "--model",
                "ollama_chat/org/m:3b",
                "--set-env",
                "OLLAMA_API_BASE=http://127.0.0.1:11434",
                "--message",
                "prompt $x",
                "--chat-mode",
                "ask",
                "--no-git",
                "--no-auto-commits",
                "--no-auto-lint",
                "--no-auto-test",
                "--no-analytics",
                "--no-check-update",
                "--no-show-model-warnings",
                "--no-show-release-notes",
                "--no-stream",
                "--no-pretty",
            ],
            "",
        );
        check(
            "ollama=org/m:3b",
            "ollama",
            &["run", "org/m:3b", "prompt $x"],
            "",
        );
        check("cursor", "agent", &["-p", "prompt $x"], "");
        check("qwen", "qwen", &["--output-format", "json"], "prompt $x");
        let (cmd, _) = build("codex=m", "p", None, Some("high")).unwrap();
        assert!(cmd.get_args().collect::<Vec<_>>().ends_with(&[
            "-c".as_ref(),
            "model_reasoning_effort=\"high\"".as_ref(),
            "-".as_ref()
        ]));
        let (cmd, _) = build("aider=ollama_chat/m", "p", None, None).unwrap();
        assert_eq!(cmd.get_args().nth(1).unwrap(), "ollama_chat/m");
        for key in ["qwen", "opencode"] {
            for prompt in ["", "x\0"] {
                assert!(build(key, prompt, None, None).is_err());
            }
        }
    }

    #[test]
    fn direct_custom_profiles_require_normalized_executables_and_fixed_strings() {
        for command in [
            "/opt/bin/answer",
            r"C:\Tools\answer.exe",
            r"\\server\share\answer.exe",
        ] {
            let profile = json!({"command":command,"args":["--flag","$prompt"]});
            let (cmd, input) = build("custom", "answer me", Some(&profile), None).unwrap();
            assert_eq!(cmd.get_program(), command);
            assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["--flag", "$prompt"]);
            assert_eq!(input, b"answer me");
        }
        for command in [
            "agent",
            "./agent",
            "/bin/../a",
            "/bin/./a",
            "/a//b",
            "/bin/",
            "/bin/sh",
            "/bin/BASH",
            "/bin/a.PS1",
            r"C:\cmd.exe",
            r"\\server\share",
            "/x\0",
        ] {
            assert!(
                custom_command(Some(&json!({"command":command,"args":[]}))).is_err(),
                "{command}"
            );
        }
        assert!(custom_command(None).is_err());
        for bad in [
            json!({"command":"/a","args":[],"shell":true}),
            json!({"command":format!("/{}","x".repeat(4096)),"args":[]}),
            json!({"command":"/a","args":[1]}),
            json!({"command":"/a","args":["arg\0"]}),
            json!({"command":"/a","args":vec!["a";129]}),
            json!({"command":"/a","args":["🙂".repeat(4097)]}),
        ] {
            assert!(custom_command(Some(&bad)).is_err());
        }
    }

    #[test]
    fn plain_text_never_infers_usage() {
        for name in [
            "custom", "opencode", "aider=m", "ollama=m", "copilot", "cursor",
        ] {
            assert_eq!(
                parse(name, "\u{feff}  answer\r\n").unwrap(),
                ("answer".into(), None)
            );
            assert_eq!(parse(name, r#"{"tokens":42}"#).unwrap().1, None);
        }
        for name in ["custom", "opencode"] {
            assert!(parse(name, " \n").is_err());
        }
    }

    #[test]
    fn codex_requires_one_terminal_turn_and_last_message_preserves_whitespace() {
        let msg = r#"{"type":"item.completed","item":{"type":"agent_message","text":" 334 "}}"#;
        let end = r#"{"type":"turn.completed","usage":{"input_tokens":4,"output_tokens":6,"cached_input_tokens":2}}"#;
        let good = format!("{}\r\n{msg}\r\n{end}\n", msg.replace("334", "old"));
        assert_eq!(parse("codex", &good).unwrap(), (" 334 ".into(), Some(10)));
        for bad in [
            end.into(),
            msg.into(),
            format!("{{\"type\":\"error\"}}\n{good}"),
            format!("{{\"type\":\"turn.failed\"}}\n{good}"),
            format!("{good}{end}"),
            format!("{good}{msg}"),
            format!("{msg}\n\n{end}"),
            format!("bad\n{good}"),
        ] {
            assert!(parse("codex", &bad).is_err());
        }
    }

    #[test]
    fn grok_cross_checks_all_buckets() {
        let mut root = json!({"text":"ok","stopReason":"refusal","usage":{"input_tokens":1,"output_tokens":2,"cache_read_input_tokens":3,"cache_creation_input_tokens":4}});
        let reply = |v: &Value| parse("grok", &v.to_string()).unwrap();
        assert_eq!(reply(&root), ("ok".into(), Some(10)));
        root["usage"]["total_tokens"] = json!(9);
        assert_eq!(reply(&root).1, None);
        root["usage"] = json!({"total_tokens":9});
        assert_eq!(reply(&root).1, Some(9));
        root["usage_is_incomplete"] = json!(true);
        assert_eq!(reply(&root).1, None);
        for bad in [
            "bad",
            "{}",
            r#"{"text":"yes","stopReason":"max_tokens"}"#,
            r#"{"type":"error","text":"yes","stopReason":"end_turn"}"#,
        ] {
            assert!(parse("grok", bad).is_err());
        }
    }

    #[test]
    fn qwen_requires_one_completed_success_and_prefers_explicit_total() {
        let mut result = json!({"type":"result","subtype":"success","result":" ok ","usage":{"total_tokens":11,"input_tokens":1,"output_tokens":2}});
        let decode = |v: Value| parse("qwen", &v.to_string());
        assert_eq!(
            decode(json!([null, result])).unwrap(),
            ("ok".into(), Some(11))
        );
        assert!(decode(json!([result, result])).is_err());
        assert!(decode(result.clone()).is_err());
        result["usage"]["total_tokens"] = json!(-1);
        assert_eq!(decode(json!([result])).unwrap().1, Some(3));
        for (key, value) in [
            ("terminal_reason", json!("cancelled")),
            ("subtype", json!("error")),
            ("is_error", json!(true)),
            ("result", json!(" ")),
        ] {
            let mut bad = result.clone();
            bad[key] = value;
            assert!(decode(json!([bad])).is_err());
        }
    }

    #[test]
    fn claude_and_gemini_preserve_answers_and_reject_partial_counts() {
        for name in ["claude", "gemini"] {
            assert_eq!(parse(name, "not-json").unwrap(), (String::new(), None));
        }
        let claude = |v: Value| parse("claude", &v.to_string()).unwrap();
        let gemini = |v: Value| parse("gemini", &v.to_string()).unwrap();
        assert_eq!(
            claude(
                json!({"result":" ok ","modelUsage":{"a":{"inputTokens":2,"outputTokens":5,"cacheReadInputTokens":1},"b":{"inputTokens":0,"outputTokens":2}}})
            ),
            (" ok ".into(), Some(10))
        );
        assert_eq!(
            claude(
                json!({"is_error":true,"result":"bad","usage":{"input_tokens":4,"output_tokens":2,"cache_creation_input_tokens":3}})
            ),
            (String::new(), Some(9))
        );
        assert_eq!(
            claude(
                json!({"usage":{"input_tokens":1,"output_tokens":2,"cache_read_input_tokens":null}})
            )
            .1,
            None
        );
        assert_eq!(
            gemini(
                json!({"response":"ok","stats":{"models":{"a":{"tokens":{"total":12}},"b":{"api":{"totalTokens":7}}}}})
            ),
            ("ok".into(), Some(19))
        );
        assert_eq!(
            gemini(json!({"response":"bad","error":null,"stats":{"tokens":{"total":3}}})),
            (String::new(), Some(3))
        );
        assert_eq!(
            gemini(json!({"stats":{"models":{"a":{"tokens":{"total":12}},"b":{}}}})).1,
            None
        );
        for bad in [
            json!(-1),
            json!(0.5),
            json!("3"),
            json!(MAX_SAFE + 1),
            Value::Null,
        ] {
            assert_eq!(count(&bad), None);
        }
        assert_eq!(count(&json!(3.0)), Some(3));
        assert_eq!(
            io_tokens(&json!({"input_tokens":MAX_SAFE,"output_tokens":1})),
            None
        );
    }
}

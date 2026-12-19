#![forbid(unsafe_code)]
mod analysis;
mod billing;
mod compare;
mod counts;
mod edit;
mod inspect;
mod io_util;
mod policy;
mod process;
mod providers;
mod trace;
mod trials;

use io_util::{input, json, pretty, read, read_artifact, save};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::OpenOptions,
    io::{self, BufReader, Read, Write},
    path::Path,
    process::ExitCode,
};

const HELP: &str = r#"PatchTally • Paired coding-agent benchmarks
  patchtally demo [--format text|json|markdown|html] [--check]
  patchtally compare STUDY.json [--format text|json|markdown|html] [--check]
  patchtally inspect SESSION.jsonl
  patchtally analyze RUN_DIR|--demo [--format text|json|html]
  patchtally route|budget|reconcile INPUT.json
  patchtally ledger init|status|reserve|settle DATABASE [ID] [MICROS]
  patchtally audit-edit PLAN.json RUN_DIR
  patchtally verify-billing CALLS.json STATEMENT.json --signature SIG.hex --key PUBLIC.hex
  patchtally doctor
  Offline reports accept --out NEW_FILE. Missing data stays unknown.

Trusted commands only • May consume money or quota
  patchtally edit PLAN.json --max-calls N --live --out NEW_DIR
  patchtally benchmark --agents A,B --max-calls N --live --out NEW_DIR
      [--custom PROFILE.json] [--seed N --repeats N]
  patchtally benchmark CODEX_PLAN.json --live --out NEW_STUDY.json
  Agents: codex,grok,claude,gemini,opencode,qwen,copilot,cursor,aider,ollama,custom.
  Use agent=model to request a model. Local editor plans use explicit executables."#;

fn rollout(path: &str) -> Result<Value, &'static str> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NONBLOCK);
    }
    let file = opts.open(path).map_err(|_| "could not open input")?;
    let metadata = || file.metadata().map_err(|_| "stat failed");
    let before = metadata()?;
    if !before.is_file() {
        return Err("expected regular file");
    }
    let mut input = (&file).take(before.len().saturating_add(1));
    let result = inspect::inspect(BufReader::with_capacity(128 * 1024, &mut input))?;
    if input.limit() != 1 {
        return Err("input changed during read");
    }
    let after = metadata()?;
    if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
        return Err("input changed during read");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.ctime() != after.ctime() || before.ctime_nsec() != after.ctime_nsec() {
            return Err("input changed during read");
        }
    }
    Ok(result)
}

type Args<'a> = HashMap<&'a str, &'a str>;
fn options<'a>(args: &'a [String], allowed: &[&str]) -> Result<Args<'a>, String> {
    let mut it = args.iter().map(String::as_str);
    let mut opts = Args::new();
    while let Some(key) = it.next() {
        if !allowed.contains(&key) || opts.contains_key(key) {
            return Err("Unknown or duplicate option".into());
        }
        let value = if matches!(key, "--check" | "--live") {
            "true"
        } else {
            it.next()
                .filter(|v| !v.is_empty() && !v.starts_with("--"))
                .ok_or("Missing option value")?
        };
        opts.insert(key, value);
    }
    Ok(opts)
}
fn needed<'a>(o: &Args<'a>, key: &str) -> Result<&'a str, String> {
    o.get(key)
        .copied()
        .ok_or_else(|| format!("Required option {key}"))
}
fn number(o: &Args, key: &str) -> Result<usize, String> {
    needed(o, key)?
        .parse()
        .map_err(|_| format!("Invalid value for {key}"))
}
fn emit(body: &str, out: Option<&&str>, code: u8) -> Result<u8, String> {
    if let Some(path) = out {
        save(Path::new(path), body)?
    } else {
        writeln!(io::stdout().lock(), "{body}").map_err(|_| "Output failed")?
    }
    Ok(code)
}
fn live(cmd: &str, args: &[String]) -> Result<u8, String> {
    let matrix = cmd == "benchmark" && args.first().is_some_and(|v| v == "--agents");
    let (file, args) = if matrix {
        ("", args)
    } else {
        let (f, rest) = args
            .split_first()
            .filter(|(v, _)| !v.starts_with("--"))
            .ok_or("Missing plan")?;
        (f.as_str(), rest)
    };
    let allowed: &[&str] = if matrix {
        &[
            "--agents",
            "--live",
            "--out",
            "--max-calls",
            "--custom",
            "--repeats",
            "--seed",
        ]
    } else if cmd == "edit" {
        &["--live", "--out", "--max-calls"]
    } else {
        &["--live", "--out"]
    };
    let o = options(args, allowed)?;
    needed(&o, "--live")?;
    let out = Path::new(needed(&o, "--out")?);
    let s = if matrix {
        let repeat = if o.contains_key("--repeats") || o.contains_key("--seed") {
            Some((
                number(&o, "--repeats")?,
                needed(&o, "--seed")?.parse().map_err(|_| "Invalid seed")?,
            ))
        } else {
            None
        };
        let custom = o.get("--custom").map(|path| input(path)).transpose()?;
        trace::matrix(
            needed(&o, "--agents")?,
            out,
            number(&o, "--max-calls")?,
            custom.as_ref(),
            repeat,
        )?
    } else if cmd == "edit" {
        let data = edit::run(&input(file)?, out, number(&o, "--max-calls")?)?;
        trials::finish(out, &data)?
    } else {
        trace::codex(&input(file)?, out)?
    };
    let incomplete = s["failed"] == true
        || s["agents"].as_array().is_some_and(|rows| {
            rows.iter()
                .any(|r| r["incomplete"].as_u64().unwrap_or(0) > 0)
        });
    emit(&pretty(&s), None, if incomplete { 3 } else { 0 })
}
fn load_hex(path: &str) -> Result<String, String> {
    String::from_utf8(read(Path::new(path), 512, false)?).map_err(|_| "Invalid hex file".into())
}
fn cli(args: &[String]) -> Result<u8, String> {
    let Some((cmd, args)) = args.split_first() else {
        return emit(HELP, None, 0);
    };
    let cmd = cmd.as_str();
    match cmd {
        "--help" | "-h" if args.is_empty() => return emit(HELP, None, 0),
        "--version" | "-V" if args.is_empty() => {
            return emit(concat!("patchtally ", env!("CARGO_PKG_VERSION")), None, 0)
        }
        "doctor" if args.is_empty() => {
            compare::compare(&json(include_bytes!("../../examples/demo.json"))?, true)?;
            return emit("Native Rust · demo validated · offline mode", None, 0);
        }
        "ledger" => {
            let state = policy::ledger(args)?;
            let deny = state["frozen"] == true
                || (args.first().is_some_and(|v| v == "reserve") && state["permit"] != true);
            return emit(&state.to_string(), None, u8::from(deny));
        }
        "edit" | "benchmark" => return live(cmd, args),
        _ => (),
    }
    let (count, allowed): (usize, &[&str]) = match cmd {
        "demo" | "compare" => (
            usize::from(cmd != "demo"),
            &["--out", "--check", "--format"],
        ),
        "analyze" => (1, &["--out", "--format"]),
        "audit-edit" => (2, &["--out"]),
        "verify-billing" => (2, &["--out", "--key", "--signature"]),
        "inspect" => (1, &["--out", "--engine"]),
        "budget" | "route" | "reconcile" => (1, &["--out"]),
        _ => return Err("Unknown command. See --help".into()),
    };
    if args.len() < count
        || args[..count]
            .iter()
            .any(|arg| arg.starts_with("--") && !(cmd == "analyze" && arg == "--demo"))
    {
        return Err("Missing input".into());
    }
    let file = args.first().map_or("", String::as_str);
    let o = options(&args[count..], allowed)?;
    let format = o.get("--format").copied().unwrap_or("text");
    let mut code = 0;
    let body = match cmd {
        "demo" | "compare" => {
            let study = if cmd == "demo" {
                json(include_bytes!("../../examples/demo.json"))?
            } else {
                input(file)?
            };
            let r = compare::compare(&study, true)?;
            if o.contains_key("--check") {
                code = match r["verdict"].as_str() {
                    Some("reject") => 1,
                    Some("review") => 0,
                    _ => 3,
                }
            }
            compare::render(&r, format)?
        }
        "inspect" => {
            if o.get("--engine").is_some_and(|e| *e != "rust") {
                return Err("Only Rust is supported in this native build".into());
            }
            pretty(&rollout(file)?)
        }
        "analyze" => {
            let report = if file == "--demo" {
                analysis::demo()
            } else {
                analysis::analyze(Path::new(file))?
            };
            analysis::render(&report, format)?
        }
        "audit-edit" => pretty(&edit::audit(&input(file)?, Path::new(&args[1]))?),
        "verify-billing" => {
            let value = billing::verify(
                &input(file)?,
                &read(Path::new(&args[1]), 64 * 1024 * 1024, false)?,
                &load_hex(needed(&o, "--signature")?)?,
                &load_hex(needed(&o, "--key")?)?,
            )?;
            if value["verified"] != true {
                code = 3
            }
            pretty(&value)
        }
        "budget" => pretty(&policy::budget(&input(file)?)?),
        "route" => pretty(&policy::route(&input(file)?)?),
        "reconcile" => pretty(&billing::reconcile(&input(file)?)?),
        _ => unreachable!(),
    };
    emit(&body, o.get("--out"), code)
}
fn main() -> ExitCode {
    let args = std::env::args_os()
        .skip(1)
        .map(|s| {
            s.into_string()
                .map_err(|_| "Expected Unicode arguments".to_owned())
        })
        .collect::<Result<Vec<_>, _>>();
    match args.and_then(|a| cli(&a)) {
        Ok(c) => ExitCode::from(c),
        Err(msg) => {
            eprintln!("PatchTally: {msg}");
            ExitCode::from(2)
        }
    }
}

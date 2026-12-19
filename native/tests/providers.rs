//! Exercise real argv, pipes and executable lookup, without live providers.
use serde_json::{json, Value};
use std::{collections::HashSet, env, fs, path::Path, process::Command};

const AGENTS: &str =
    "grok,codex,claude,gemini,opencode,qwen,copilot,cursor,aider=sample,ollama=sample,custom";

// A standalone binary works on Windows, including paths with spaces. Each
// protocol returns the first task's answer for all five tasks.
const FIXTURE: &str = r##"
use std::{env, io::{self, Read}};
fn main() {
    let exe = env::current_exe().unwrap();
    let name = exe.file_stem().unwrap().to_str().unwrap();
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let args: Vec<_> = env::args().skip(1).collect();
    let mut prompts = args.iter().chain([&input]).filter(|s| s.starts_with("Use no tools. "));
    let prompt = prompts.next().unwrap();
    assert!(prompts.next().is_none());
    assert!(prompt.contains("console.log("));
    assert!(prompt.ends_with("Give no quotes, markdown, or explanation."));
    assert_eq!(!input.is_empty(), matches!(name, "codex" | "qwen" | "custom"));
    if name == "custom" { assert_eq!(args, ["fixed argument"]); }
    println!("{}", match name {
        "grok" => r#"{"text":"334","stopReason":"end_turn"}"#,
        "codex" => r#"{"type":"item.completed","item":{"type":"agent_message","text":"334"}}
{"type":"turn.completed","usage":{"input_tokens":6,"output_tokens":1}}"#,
        "claude" => r#"{"result":"334"}"#,
        "gemini" => r#"{"response":"334"}"#,
        "qwen" => r#"[{"type":"result","subtype":"success","result":"334"}]"#,
        "opencode" | "copilot" | "agent" | "aider" | "ollama" | "custom" => "334",
        _ => panic!("unexpected command"),
    });
}
"##;

fn executable(bin: &Path, name: &str) -> std::path::PathBuf {
    bin.join(format!("{name}{}", env::consts::EXE_SUFFIX))
}

fn install_fixtures(bin: &Path) {
    let source = bin.join("adapter.rs");
    let fixture = executable(bin, "fixture");
    fs::write(&source, FIXTURE).unwrap();
    let status = Command::new(env::var_os("RUSTC").unwrap_or_else(|| "rustc".into()))
        .arg("--edition=2021")
        .arg(source)
        .arg("-o")
        .arg(&fixture)
        .status()
        .unwrap();
    assert!(status.success());
    for name in AGENTS.split(',').map(|s| s.split('=').next().unwrap()) {
        let program = if name == "cursor" { "agent" } else { name };
        fs::copy(&fixture, executable(bin, program)).unwrap();
    }
    let profile = json!({"command":executable(bin,"custom"),"args":["fixed argument"]});
    fs::write(bin.join("profile.json"), profile.to_string()).unwrap();
}

fn benchmark(bin: &Path, out: &Path, options: &[&str]) -> Value {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_patchtally"));
    cmd.current_dir(bin).env_clear().env("PATH", bin);
    for key in ["TMPDIR", "TMP", "TEMP", "SystemRoot"] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    let output = cmd
        .args(["benchmark", "--agents", AGENTS, "--live", "--out"])
        .arg(out)
        .arg("--custom")
        .arg(bin.join("profile.json"))
        .args(options)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn all_eleven_providers_on_fixture_only_path() {
    let dir = tempfile::Builder::new()
        .prefix("provider fixtures ")
        .tempdir()
        .unwrap();
    let bin = dir.path();
    install_fixtures(bin);
    let out = bin.join("single");
    let result = benchmark(bin, &out, &["--max-calls", "55"]);
    assert_eq!(result["calls"], 55);
    let agents = result["agents"].as_array().unwrap();
    assert_eq!(agents.len(), 11);
    for agent in agents {
        assert_eq!(agent["accepted"], 1);
        assert_eq!(agent["failed"], 4);
        assert_eq!(agent["incomplete"], 0);
    }
    assert!(out.join("index.html").is_file());
    let analysis: Value =
        serde_json::from_slice(&fs::read(out.join("analysis.json")).unwrap()).unwrap();
    assert_eq!(analysis["pairs"].as_array().unwrap().len(), 10);

    let out = bin.join("repeated");
    benchmark(
        bin,
        &out,
        &["--repeats", "2", "--seed", "13", "--max-calls", "110"],
    );
    let data: Value = serde_json::from_slice(&fs::read(out.join("results.json")).unwrap()).unwrap();
    assert_eq!(data["seed"], 13);
    assert_eq!(data["repeats"], 2);
    let rows = data["trials"].as_array().unwrap();
    assert_eq!(rows.len(), 110);
    let mut seen = HashSet::new();
    for row in rows {
        let round = row["round"].as_u64().unwrap();
        let task = row["task"].as_str().unwrap();
        let agent = row["agent"].as_str().unwrap();
        assert!(round < 2 && seen.insert((round, task, agent)));
        assert_eq!(
            row["status"],
            if task == "js-default-nullish" {
                "accepted"
            } else {
                "failed"
            }
        );
    }
    assert_eq!(
        rows.iter().filter(|r| r["status"] == "accepted").count(),
        22
    );
}

#[test]
fn provider_error_stops_only_its_own_matrix_assignments() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path();
    install_fixtures(bin);
    // Replace the Grok stub with one which emits an incompatible response.
    // The normal fixture selects responses by file name, so use a real
    // executable compiled solely to emit a bad response.
    let source = bin.join("bad.rs");
    fs::write(&source, r#"fn main(){println!("invalid-fixture-output");}"#).unwrap();
    assert!(Command::new("rustc")
        .arg(&source)
        .arg("-o")
        .arg(executable(bin, "grok"))
        .status()
        .unwrap()
        .success());
    for repeated in [false, true] {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_patchtally"));
        let out = bin.join(if repeated { "many" } else { "one" });
        cmd.current_dir(bin)
            .env("PATH", bin)
            .args(["benchmark", "--agents", "grok,codex", "--live", "--out"])
            .arg(&out);
        if repeated {
            cmd.args(["--max-calls", "20", "--seed", "9", "--repeats", "2"]);
        } else {
            cmd.args(["--max-calls", "10"]);
        }
        let result = cmd.output().unwrap();
        assert_eq!(result.status.code(), Some(3), "{result:?}");
        let report: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(
            report["agents"][0]["incomplete"],
            if repeated { 10 } else { 5 }
        );
        assert_eq!(report["agents"][1]["incomplete"], 0);
        let journal = fs::read_to_string(out.join("events.jsonl")).unwrap();
        assert_eq!(journal.lines().count(), if repeated { 22 } else { 12 });
        assert!(!journal.contains("invalid-fixture-output"));
    }
}

#[test]
fn codex_policy_plan_retains_paired_studies_and_enforces_its_cap() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path();
    install_fixtures(bin);
    let mut config: Value = serde_json::from_str(include_str!("../../examples/live.json")).unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_patchtally"));
    cmd.current_dir(bin).env("PATH", bin).args([
        "benchmark",
        "plan.json",
        "--live",
        "--out",
        "study.json",
    ]);
    for count in [9, 11, 10] {
        config["maxCalls"] = json!(count);
        fs::write(bin.join("plan.json"), config.to_string()).unwrap();
        let result = cmd.output().unwrap();
        if count != 10 {
            assert_eq!(result.status.code(), Some(2));
            assert!(!bin.join("study.json").exists());
        } else {
            assert!(result.status.success(), "{result:?}");
            let study: Value =
                serde_json::from_slice(&fs::read(bin.join("study.json")).unwrap()).unwrap();
            assert_eq!(study["tasks"].as_array().unwrap().len(), 5);
            assert_eq!(study["tasks"][0]["baseline"]["status"], "accepted");
            assert_eq!(study["tasks"][1]["candidate"]["status"], "failed");
            assert_eq!(
                fs::read_to_string(bin.join("study.json.events.jsonl"))
                    .unwrap()
                    .lines()
                    .count(),
                20
            );
            assert!(!cmd.output().unwrap().status.success());
        }
    }
}

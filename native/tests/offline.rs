//! Exercise the installed CLI contract in an empty directory, without a provider
//! executable on PATH. Inputs are public v1 examples or synthetic test data.
use serde_json::{json, Value};
use std::{fs, process::Command};
use tempfile::TempDir;

const STUDY: &str = include_str!("../../examples/demo.json");
const ROLLOUT: &str = include_str!("../../examples/rollout.ndjson");
const MARKER: &str = "SyntheticSecretMarker";

struct Cli(TempDir);

impl Cli {
    fn new() -> Self {
        Self(tempfile::tempdir().unwrap())
    }

    fn write(&self, name: &str, bytes: impl AsRef<[u8]>) {
        fs::write(self.0.path().join(name), bytes).unwrap();
    }

    fn run(&self, args: &[&str], code: i32) -> String {
        let output = Command::new(env!("CARGO_BIN_EXE_patchtally"))
            .args(args)
            .current_dir(self.0.path())
            .env("PATH", "")
            .output()
            .unwrap();
        let stdout = String::from_utf8(output.stdout).unwrap();
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(!stdout.contains(MARKER) && !stderr.contains(MARKER));
        assert_eq!(output.status.code(), Some(code), "{args:?}: {stderr}");
        if code == 2 {
            assert!(stdout.is_empty() && !stderr.trim().is_empty(), "{args:?}");
        } else {
            assert!(stderr.is_empty(), "{args:?}: {stderr}");
        }
        stdout
    }

    fn report(&self, args: &[&str], code: i32) -> Value {
        serde_json::from_str(&self.run(args, code)).unwrap()
    }
}

#[test]
fn commands_and_options_are_unambiguous() {
    let cli = Cli::new();
    assert_eq!(cli.run(&[], 0), cli.run(&["--help"], 0));
    assert!(cli
        .run(&["--version"], 0)
        .contains(env!("CARGO_PKG_VERSION")));
    assert!(cli.run(&["doctor"], 0).contains("offline"));
    cli.write("rollout", ROLLOUT);
    for args in [
        &["compare"][..],
        &["demo", "--format", "xml"],
        &["demo", "--out"],
        &["demo", "--out", "--check"],
        &["demo", "--check", "--check"],
        &["demo", "--engine", "rust"],
        &["demo", "--format", "json", "--format", "text"],
        &["inspect", "--check"],
        &["inspect", "rollout", "--engine", "node"],
        &["inspect", "rollout", "--engine", "rust", "--engine", "rust"],
        &["analyze"],
        &["analyze", "--demo", "--live"],
        &["analyze", "--demo", "--format", "markdown"],
        &["analyze", "--demo", "extra"],
        &[
            "benchmark",
            "--agents",
            "codex,grok",
            "--max-calls",
            "10",
            "--out",
            "run",
        ],
        &["doctor", MARKER],
        &[MARKER],
    ] {
        cli.run(args, 2);
    }
    assert!(!cli.0.path().join("run").exists());
}

#[test]
fn archived_study_and_embedded_demo_report_identical_all_assigned_costs() {
    let cli = Cli::new();
    cli.write(
        "v1 study.json",
        format!("\u{feff}{}", STUDY.replace('\n', "\r\n")),
    );
    let report = cli.report(&["demo", "--format", "json", "--check"], 1);
    assert_eq!(
        report,
        cli.report(&["compare", "v1 study.json", "--format", "json"], 0)
    );
    assert_eq!(report["verdict"], "reject");
    assert_eq!(report["regressions"], 4);
    assert_eq!(report["baseline"]["accepted"], 9);
    assert_eq!(report["candidate"]["attempts"], 10);
    assert_eq!(report["candidate"]["costPerAcceptedMicros"], 22_000_000);
    let analysis = cli.report(&["analyze", "--demo", "--format", "json"], 0);
    assert_eq!(analysis["synthetic"], true);
    assert_eq!(analysis["pairs"][0]["gains"], 1);
    assert_eq!(analysis["pairs"][0]["regressions"], 1);
}

#[test]
fn check_separates_review_rejection_unknown_and_invalid_data() {
    let cli = Cli::new();
    let mut study: Value = serde_json::from_str(STUDY).unwrap();
    study["synthetic"] = json!(false);
    study["tasks"].as_array_mut().unwrap().truncate(1);
    for side in ["baseline", "candidate"] {
        study["tasks"][0][side]["attempts"][0]["reviewSeconds"] = json!(12);
    }
    let check = |study: &Value, code, verdict: &str| {
        cli.write("study", study.to_string());
        let r = cli.report(&["compare", "study", "--format", "json", "--check"], code);
        assert_eq!(r["verdict"], verdict);
        r
    };
    check(&study, 3, "inconclusive");
    study["costBasis"] = json!("estimate");
    check(&study, 3, "inconclusive");
    study["costBasis"] = json!("provider");
    check(&study, 0, "review");
    let mut retry = study.clone();
    let attempt = retry["tasks"][0]["candidate"]["attempts"][0].clone();
    retry["tasks"][0]["candidate"]["attempts"]
        .as_array_mut()
        .unwrap()
        .push(attempt);
    let r = check(&retry, 3, "inconclusive");
    assert_eq!(r["candidate"]["reviewSeconds"], 24);
    assert_eq!(r["candidate"]["costMicros"], 4_000_000);
    study["tasks"][0]["candidate"]["attempts"][0]["costMicros"] = Value::Null;
    assert_eq!(
        check(&study, 3, "inconclusive")["candidate"]["costMicros"],
        Value::Null
    );
    study["tasks"][0]["candidate"]["status"] = json!("failed");
    check(&study, 1, "reject");
    study["costBasis"] = json!("quota");
    cli.write("study", study.to_string());
    cli.run(&["compare", "study", "--check"], 2);
}

#[test]
fn redacts_identifiers_and_never_overwrites_an_output_or_input() {
    let cli = Cli::new();
    let mut study: Value = serde_json::from_str(STUDY).unwrap();
    study["tasks"][0]["id"] = json!(MARKER);
    study["commit"] = json!(MARKER);
    study["baseline"] = json!(MARKER);
    let raw = study.to_string();
    cli.write("study", &raw);
    for format in ["text", "markdown", "html", "json"] {
        let stdout = cli.run(&["compare", "study", "--format", format], 0);
        assert!(stdout.len() > 50);
        assert!(cli
            .run(
                &["compare", "study", "--format", format, "--out", format, "--check"],
                1
            )
            .is_empty());
        cli.run(&["demo", "--out", format], 2);
        assert_eq!(
            fs::read_to_string(cli.0.path().join(format)).unwrap(),
            stdout
        );
    }
    cli.run(&["compare", "study", "--out", "study"], 2);
    assert_eq!(fs::read_to_string(cli.0.path().join("study")).unwrap(), raw);
    for invalid in [
        format!("{{{MARKER}"),
        raw.replacen('{', r#"{"version":1,"#, 1),
    ] {
        cli.write("study", invalid);
        cli.run(&["compare", "study", "--out", "bad"], 2);
        assert!(!cli.0.path().join("bad").exists());
    }
}

#[test]
fn shipped_offline_examples_retain_their_v1_semantics() {
    let cli = Cli::new();
    cli.write("route", include_bytes!("../../examples/route.json"));
    cli.write("budget", include_bytes!("../../examples/budget.json"));
    cli.write("reconcile", include_bytes!("../../examples/reconcile.json"));
    assert_eq!(
        cli.report(&["route", "route"], 0),
        json!({"model":"gpt-6-sol","effort":"high"})
    );
    let budget = cli.report(&["budget", "budget"], 0);
    assert_eq!(budget["remainingMicros"], 25_000_000);
    assert_eq!(budget["held"][1]["reason"], "missing_upper_bound");
    let charges = cli.report(&["reconcile", "reconcile"], 0);
    assert_eq!(charges["providerDuplicates"], 1);
    assert_eq!(charges["comparableDifferenceMicros"], 50);
    cli.write("study", STUDY);
    for cmd in ["budget", "route", "reconcile"] {
        cli.run(&[cmd, "study"], 2);
    }
}

#[test]
fn inspect_keeps_only_the_final_snapshot_across_a_split_utf8_character() {
    let cli = Cli::new();
    cli.write("rollout", ROLLOUT);
    let report = cli.report(&["inspect", "rollout"], 0);
    assert_eq!(
        report,
        cli.report(&["inspect", "rollout", "--engine", "rust"], 0)
    );
    assert_eq!(report["complete"], true);
    assert_eq!(report["source"], "cumulative_snapshot");
    assert_eq!(report["tokens"]["totalTokens"], 250);
    assert_eq!(report["tokens"]["freshInputTokens"], 80);
    assert!(!report.to_string().contains("demo-only"));
    // Put the leading byte of a four-byte scalar at the last byte of a read.
    let prefix = "\u{feff}{\"type\":\"session_meta\",\"payload\":{\"id\":\"";
    let mut input = prefix.to_owned();
    input.push_str(&"x".repeat(128 * 1024 - prefix.len() - 1));
    input.push('🌱');
    input.push_str(MARKER);
    input.push_str("\"}}\r\n");
    input.push_str(&ROLLOUT.lines().skip(1).collect::<Vec<_>>().join("\r\n"));
    cli.write("rollout", input);
    assert_eq!(cli.report(&["inspect", "rollout"], 0), report);
}

#[test]
fn inspect_withholds_all_counts_on_conflicting_rollout_evidence() {
    let cli = Cli::new();
    let session = json!({"type":"session_meta","payload":{"id":MARKER,"cwd":MARKER}});
    let snapshot = |totals: Value| json!({"type":"token_count","total_token_usage":totals});
    let first = snapshot(json!({"input_tokens":10,"output_tokens":2}));
    let partial = snapshot(json!({"output_tokens":3}));
    let lower = snapshot(json!({"input_tokens":9,"output_tokens":4}));
    let invalid = snapshot(json!({"input_tokens":10,"cached_input_tokens":11}));
    let other = json!({"type":"session_meta","payload":{"id":"different"}});
    for (issue, rollout) in [
        ("missing_session_id", first.to_string()),
        ("mixed_sessions", format!("{session}\n{first}\n{other}")),
        (
            "decreasing_counters",
            format!("{session}\n{first}\n{partial}\n{lower}"),
        ),
        ("invalid_counters", format!("{session}\n{invalid}")),
        ("malformed_json", format!("{session}\n{first}\n{{{MARKER}")),
    ] {
        cli.write("rollout", rollout);
        let r = cli.report(&["inspect", "rollout"], 0);
        assert_eq!(r["complete"], false);
        assert_eq!(r["source"], "unknown");
        assert!(r["issues"].as_array().unwrap().contains(&json!(issue)));
        assert!(r["tokens"]
            .as_object()
            .unwrap()
            .values()
            .all(Value::is_null));
    }
}

#[test]
fn last_usage_requires_distinct_turns_and_remains_incomplete() {
    let cli = Cli::new();
    let delta = |id: &str| {
        json!({"type":"token_count","session_id":MARKER,"turn_id":id,
        "last_token_usage":{"input_tokens":100,"cached_input_tokens":20,"output_tokens":15,"reasoning_output_tokens":5}})
    };
    let inspect = |second: &str| {
        cli.write("rollout", format!("{}\n{}", delta("one"), delta(second)));
        cli.report(&["inspect", "rollout"], 0)
    };
    let summed = inspect("two");
    assert_eq!(summed["source"], "last_usage_reports");
    assert_eq!(summed["complete"], false);
    assert_eq!(summed["tokens"]["totalTokens"], 230);
    assert_eq!(summed["tokens"]["freshInputTokens"], 160);
    let ambiguous = inspect("one");
    assert_eq!(ambiguous["source"], "unknown");
    assert_eq!(ambiguous["tokens"]["totalTokens"], Value::Null);
    assert!(ambiguous["issues"]
        .as_array()
        .unwrap()
        .contains(&json!("ambiguous_last_usage")));
}

#[test]
fn inspect_rejects_bad_files_before_creating_output() {
    let cli = Cli::new();
    cli.write("invalid utf8", [b'{', b'}', b'\n', 0xc3]);
    let mut line = vec![b' '; 8 * 1024 * 1024 - 2];
    line.extend_from_slice(b"{}\n");
    cli.write("limit", &line);
    assert_eq!(cli.report(&["inspect", "limit"], 0)["records"], 1);
    // The LF terminator doesn't count against the line limit. The CR does.
    line.pop();
    line.extend_from_slice(b"\r\n");
    cli.write("over limit", line);
    for input in ["invalid utf8", "over limit", ".", MARKER] {
        cli.run(&["inspect", input, "--out", "report"], 2);
        assert!(!cli.0.path().join("report").exists());
    }
}

#[cfg(unix)]
#[test]
fn out_never_follows_a_dangling_symlink() {
    let cli = Cli::new();
    let dir = cli.0.path();
    std::os::unix::fs::symlink("target", dir.join("report")).unwrap();
    cli.run(&["analyze", "--demo", "--out", "report"], 2);
    assert!(dir.join("report").is_symlink());
    assert!(!dir.join("target").exists());
}

#[test]
fn signed_statement_requires_both_scope_and_exact_charges() {
    let cli = Cli::new();
    let dir =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/billing-synthetic");
    let run = |local: &Value| {
        cli.write("calls.json", local.to_string());
        let result = Command::new(env!("CARGO_BIN_EXE_patchtally"))
            .current_dir(cli.0.path())
            .args(["verify-billing", "calls.json"])
            .arg(dir.join("statement.json"))
            .arg("--signature")
            .arg(dir.join("signature.hex"))
            .arg("--key")
            .arg(dir.join("key.hex"))
            .output()
            .unwrap();
        (
            result.status.code().unwrap(),
            serde_json::from_slice::<Value>(&result.stdout).unwrap(),
        )
    };
    let original: Value =
        serde_json::from_slice(&fs::read(dir.join("calls.json")).unwrap()).unwrap();
    let (code, report) = run(&original);
    assert_eq!(code, 0);
    assert_eq!(report["verified"], true);
    let mut wrong = original.clone();
    wrong["calls"][0]["estimatedCostMicros"] = json!(0);
    let mut partial = original.clone();
    partial["calls"].as_array_mut().unwrap().pop();
    let mut account = original.clone();
    account["account"] = json!("wrong-account");
    let mut duplicate = original.clone();
    duplicate["calls"][1] = original["calls"][0].clone();
    for local in [wrong, partial, account, duplicate] {
        let (code, report) = run(&local);
        assert_eq!(code, 3);
        assert_eq!(report["signatureValid"], true);
        assert_eq!(report["verified"], false);
    }
}

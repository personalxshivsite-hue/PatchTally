//! Synthetic CLI exercise only. No network, real agent, or provider credentials.
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

const CLI: &str = env!("CARGO_BIN_EXE_patchtally");

fn success(cmd: &mut Command) -> Vec<u8> {
    let output = cmd.output().unwrap();
    assert!(output.status.success(), "{cmd:?}: {output:?}");
    output.stdout
}

fn read(path: PathBuf) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn git(repo: &Path, args: &[&str]) -> String {
    let mut cmd = Command::new("git");
    // A developer's signing rules, templates and index must not affect the fixture.
    for (key, _) in env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(key);
        }
    }
    cmd.current_dir(repo)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", repo.join("absent.config"))
        .args([
            "-c",
            "user.name=Synthetic",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(args);
    String::from_utf8(success(&mut cmd)).unwrap().trim().into()
}

fn plan(root: &Path) -> Value {
    let editor = root.join(format!("synthetic editor{}", env::consts::EXE_SUFFIX));
    let rustc = env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
    success(
        Command::new(&rustc)
            .args(["--edition=2021", "tests/fixtures/synthetic_editor.rs", "-o"])
            .arg(&editor),
    );
    // The grader runs with a clean environment, so resolve the actual compiler
    // instead of relying on a rustup proxy and the user's home directory.
    let sysroot =
        String::from_utf8(success(Command::new(&rustc).args(["--print", "sysroot"]))).unwrap();
    let compiler = Path::new(sysroot.trim())
        .join("bin")
        .join(format!("rustc{}", env::consts::EXE_SUFFIX));
    let repo = root.join("synthetic repo");
    fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q"]);
    fs::write(
        repo.join("checks.rs"),
        r#"
mod sum;
mod product;
#[cfg(check_sum)]
const _: () = assert!(sum::eval(3, 5) == 8 && sum::eval(0, 7) == 7);
#[cfg(check_product)]
const _: () = assert!(product::eval(3, 5) == 15 && product::eval(0, 7) == 0);
"#,
    )
    .unwrap();
    let mut tasks = Vec::new();
    for task in ["sum", "product"] {
        let file = format!("{task}.rs");
        fs::write(
            repo.join(&file),
            "pub const fn eval(a: i32, b: i32) -> i32 { 0 }\n",
        )
        .unwrap();
        tasks.push(json!({"id":task,"prompt":task,"files":[file],
            "test":[compiler,"--crate-type=lib","--emit=metadata","--cfg",format!("check_{task}"),"checks.rs"]}));
    }
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-qm", "synthetic fixture"]);
    let commit = git(&repo, &["rev-parse", "HEAD"]);
    fs::write(repo.join("sum.rs"), "uncommitted").unwrap();
    json!({"version":1,"repo":repo,"commit":commit,"seed":71,"repeats":2,"timeoutSecs":30,
        "billing":{"provider":"synthetic","account":"test"},
        "agents":[{"id":"baseline","command":[editor,"baseline"]},{"id":"candidate","command":[editor,"candidate"]}],
        "tasks":tasks})
}

fn verify_synthetic_billing(out: &Path) {
    let usage = read(out.join("calls.json"));
    let calls = usage["calls"].as_array().unwrap();
    assert_eq!(calls.len(), 8);
    let mut charges = Vec::new();
    for (i, call) in calls.iter().enumerate() {
        let id = format!("synthetic-trial-{:06}", i + 1);
        assert_eq!(
            call,
            &json!({"requestId":id,"inputTokens":11,"outputTokens":3,"estimatedCostMicros":17})
        );
        charges.push(json!({"requestId":id,"inputTokens":11,"outputTokens":3,"costMicros":17}));
    }
    charges.reverse(); // Matching must use request IDs, independent of file order.
    let statement=serde_json::to_vec_pretty(&json!({"version":1,"provider":"synthetic","account":"test","currency":"USD","calls":charges})).unwrap();
    let test_key = SigningKey::from_bytes(&[42; 32]);
    let signature = test_key.sign(&statement);
    fs::write(out.join("statement.json"), &statement).unwrap();
    fs::write(out.join("signature.hex"), hex::encode(signature.to_bytes())).unwrap();
    fs::write(
        out.join("key.hex"),
        hex::encode(test_key.verifying_key().to_bytes()),
    )
    .unwrap();
    let mut cmd = Command::new(CLI);
    cmd.current_dir(out).args([
        "verify-billing",
        "calls.json",
        "statement.json",
        "--signature",
        "signature.hex",
        "--key",
        "key.hex",
    ]);
    let report: Value = serde_json::from_slice(&success(&mut cmd)).unwrap();
    assert_eq!(report["verified"], true);
    assert_eq!(report["reconciliation"]["commonIds"], 8);
    assert_eq!(report["reconciliation"]["providerTotalMicros"], 136);
    let mut changed = statement;
    changed.push(b'\n');
    fs::write(out.join("statement.json"), changed).unwrap();
    assert!(!cmd.output().unwrap().status.success());
}

#[test]
fn synthetic_editing_trials_and_signed_billing() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let plan = plan(root);
    fs::write(root.join("plan.json"), plan.to_string()).unwrap();
    let out = root.join("evidence");
    let edit = |limit: &str| {
        let mut cmd = Command::new(CLI);
        cmd.current_dir(root).args([
            "edit",
            "plan.json",
            "--max-calls",
            limit,
            "--live",
            "--out",
            "evidence",
        ]);
        cmd
    };
    assert!(!edit("7").output().unwrap().status.success());
    assert!(!out.exists());
    success(&mut edit("8"));
    assert_eq!(
        fs::read_to_string(root.join("synthetic repo/sum.rs")).unwrap(),
        "uncommitted"
    );
    let results = read(out.join("results.json"));
    assert_eq!(results["commit"], plan["commit"]);
    let rows = results["trials"].as_array().unwrap();
    assert_eq!(rows.len(), 8);
    let mut seen = std::collections::HashSet::new();
    for (i, row) in rows.iter().enumerate() {
        let id = format!("trial-{:06}", i + 1);
        assert_eq!(row["id"], id);
        let task = row["task"].as_str().unwrap();
        let agent = row["agent"].as_str().unwrap();
        let round = row["round"].as_u64().unwrap();
        assert!(seen.insert((task, agent, round)));
        let passed = match (task, agent, round) {
            ("sum", "baseline", 0 | 1)
            | ("product", "candidate", 0 | 1)
            | ("sum", "candidate", 1) => true,
            ("sum", "candidate", 0) | ("product", "baseline", 0 | 1) => false,
            _ => panic!("unexpected trial {row}"),
        };
        assert_eq!(row["reason"], if passed { "passed" } else { "test-failed" });
        assert_eq!(row["status"], if passed { "accepted" } else { "failed" });
        assert_eq!(row["tokens"], 14);
        assert_eq!(row["estimatedCostMicros"], 17);
        assert!(row["costMicros"].is_null());
        let patch = fs::read_to_string(out.join(format!("patches/{id}.patch"))).unwrap();
        assert_eq!(
            row["patchSha256"],
            hex::encode(Sha256::digest(patch.as_bytes()))
        );
        assert!(patch.contains(&format!("+++ b/{task}.rs")));
        assert!(patch.contains("+pub const fn eval"));
    }
    let summary = read(out.join("summary.json"));
    assert_eq!(summary["assigned"], 8);
    assert_eq!(summary["distinctTasks"], 2);
    assert_eq!(summary["agents"][0]["acceptedByRound"], json!([1, 1]));
    let candidate = &summary["agents"][1];
    assert_eq!(candidate["acceptedByRound"], json!([1, 2]));
    assert_eq!(candidate["vsBaseline"]["completePairs"], 4);
    assert_eq!(candidate["vsBaseline"]["gains"], 2);
    assert_eq!(candidate["vsBaseline"]["regressions"], 1);
    verify_synthetic_billing(&out);
    let mut audit = Command::new(CLI);
    audit
        .current_dir(root)
        .args(["audit-edit", "plan.json", "evidence"]);
    let audited: Value = serde_json::from_slice(&success(&mut audit)).unwrap();
    assert_eq!(audited, read(out.join("summary.json")));
    let first_patch = fs::read_dir(out.join("patches"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(first_patch, "tampered").unwrap();
    let invalid = audit.output().unwrap();
    assert_eq!(invalid.status.code(), Some(2));
    assert!(invalid.stdout.is_empty());
}

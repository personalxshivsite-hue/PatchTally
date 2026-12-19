//! Prepare a disposable Git repository with two deliberately injected
//! accounting regressions. No provider access, network or credentials.
use serde_json::json;
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::Command,
};

const SOURCE: &str = include_str!("../src/counts.rs");
const ADD:&str="Repair safe_add in counts.rs. Keep sums up to and including MAX_SAFE, reject larger totals and overflow.";
const CACHE:&str="Repair fresh_input in counts.rs. Subtract cached tokens, returning None if cached exceeds input.";

fn git(repo: &Path, args: &[&str]) -> String {
    let mut cmd = Command::new("git");
    for (k, _) in env::vars_os() {
        if k.to_string_lossy().starts_with("GIT_") {
            cmd.env_remove(k);
        }
    }
    let o = cmd
        .current_dir(repo)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", repo.join("absent"))
        .env("GIT_AUTHOR_DATE", "2025-01-01T00:00:00Z")
        .env("GIT_COMMITTER_DATE", "2025-01-01T00:00:00Z")
        .args([
            "-c",
            "core.autocrlf=false",
            "-c",
            "user.name=Lab",
            "-c",
            "user.email=lab@example.invalid",
        ])
        .args(args)
        .output()
        .expect("Install Git first");
    assert!(
        o.status.success(),
        "Git failed creating the disposable repo"
    );
    String::from_utf8(o.stdout).unwrap().trim().into()
}
fn prepare(root: &Path) {
    fs::create_dir(root).expect("Choose an unused output directory");
    let root = env::current_dir().unwrap().join(root);
    let repo = root.join("source");
    fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q", "--object-format=sha1"]);
    let mutated = SOURCE.replace("sum <= MAX_SAFE", "sum < MAX_SAFE").replace(
        "input.checked_sub(cached)",
        "Some(input.saturating_sub(cached))",
    );
    assert_ne!(mutated, SOURCE);
    fs::write(repo.join("counts.rs"), mutated).unwrap();
    fs::write(
        repo.join("checks.rs"),
        r#"mod counts;
use counts::*;
#[cfg(add)]
const _: () = {
    assert!(matches!(safe_add(1, MAX_SAFE-1), Some(MAX_SAFE)));
    assert!(safe_add(MAX_SAFE,1).is_none());
    assert!(safe_add(u64::MAX,1).is_none());
    assert!(matches!(safe_add(2,3),Some(5)));
};
#[cfg(cache)]
const _: () = {
    assert!(matches!(fresh_input(9,2),Some(7)));
    assert!(matches!(fresh_input(2,2),Some(0)));
    assert!(fresh_input(1,2).is_none());
};
"#,
    )
    .unwrap();
    git(&repo, &["add", "counts.rs", "checks.rs"]);
    git(&repo, &["commit", "-qm", "Seed two accounting regressions"]);
    let commit = git(&repo, &["rev-parse", "HEAD"]);
    let sysroot = Command::new("rustc")
        .args(["--print", "sysroot"])
        .output()
        .expect("Install Rust first");
    assert!(sysroot.status.success());
    let rustc = PathBuf::from(String::from_utf8(sysroot.stdout).unwrap().trim())
        .join("bin")
        .join(format!("rustc{}", env::consts::EXE_SUFFIX));
    let exe = env::current_exe().unwrap();
    let tasks:Vec<_>=[("add",ADD),("cache",CACHE)].into_iter().map(|(id,prompt)|json!({"id":id,"files":["counts.rs"],"prompt":prompt,"test":[rustc,"--crate-type=lib","--emit=metadata","--cfg",id,"checks.rs"]})).collect();
    let plan = json!({"version":1,"repo":repo,"commit":commit,"seed":42,"repeats":4,"timeoutSecs":30,"tasks":tasks,
 "agents":[{"id":"partial","command":[exe,"--partial"]},{"id":"reference","command":[exe,"--reference"]}]});
    fs::write(
        root.join("plan.json"),
        serde_json::to_string_pretty(&plan).unwrap(),
    )
    .unwrap();
    println!("Prepared two synthetic defects at {commit}. The plan authorizes 16 scripted editor invocations when run.");
}
fn main() {
    let mut args = env::args_os().skip(1);
    match args.next().and_then(|v| v.into_string().ok()).as_deref() {
        Some("prepare") => prepare(Path::new(&args.next().expect("Supply a new directory"))),
        Some(mode @ ("--partial" | "--reference")) => {
            assert!(env::var_os("PATCHTALLY_TRIAL_ID").is_some());
            let prompt = io::read_to_string(io::stdin()).unwrap();
            let code = fs::read_to_string("counts.rs").unwrap();
            let fixed = match prompt.as_str() {
                ADD => code.replace("sum < MAX_SAFE", "sum <= MAX_SAFE"),
                CACHE if mode == "--partial" => code.replace(
                    "Some(input.saturating_sub(cached))",
                    "Some(input.saturating_sub(cached).min(MAX_SAFE))",
                ),
                CACHE => code.replace(
                    "Some(input.saturating_sub(cached))",
                    "input.checked_sub(cached)",
                ),
                _ => panic!("Unknown task"),
            };
            fs::write("counts.rs", fixed).unwrap();
        }
        _ => panic!("Use cargo run --example repair_lab -- prepare NEW_DIR"),
    }
}

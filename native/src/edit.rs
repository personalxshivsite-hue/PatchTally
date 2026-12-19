//! Local trusted-command editing trials. A copy boundary, never a sandbox.
use crate::{process, trials};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;
use tempfile::TempDir;
mod audit;
pub use audit::audit;

type Result<T> = std::result::Result<T, String>;
const FILE_LIMIT: usize = 3 * 1024 * 1024;
const TREE_LIMIT: usize = 64 * 1024 * 1024;
const INVALID: &str = "invalid editing plan";
const IO: &str = "editing filesystem operation failed";
const TREE: &str = "unsupported or oversized source tree";
const GIT: &str = "cannot read pinned local Git commit";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Plan {
    version: u8,
    repo: PathBuf,
    commit: String,
    seed: u64,
    repeats: usize,
    timeout_secs: u64,
    agents: Vec<Agent>,
    tasks: Vec<Task>,
    billing: Option<Billing>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Task {
    id: String,
    prompt: String,
    files: Vec<String>,
    test: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Agent {
    id: String,
    command: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Billing {
    provider: String,
    account: String,
}

fn identifier(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        })
}
fn relative(name: &str) -> bool {
    name.len() <= 1024
        && name.split('/').count() <= 64
        && name.split('/').all(|p| {
            !p.is_empty()
                && !p.ends_with(['.', ' '])
                && !p.eq_ignore_ascii_case(".git")
                && !p.chars().any(|c| c.is_control() || matches!(c, ':' | '\\'))
        })
}
// Offline audits can inspect a plan created on another operating system.
fn absolute(path: &Path, live: bool) -> bool {
    let Some(s) = path.to_str() else { return false };
    if s.contains('\0') {
        return false;
    }
    if live {
        return path.is_absolute();
    }
    s.starts_with('/')
        || s.starts_with(r"\\")
        || matches!(s.as_bytes(),[drive,b':',b'/'|b'\\',..] if drive.is_ascii_alphabetic())
}

fn command_ok(argv: &[String], live: bool) -> bool {
    argv.first()
        .is_some_and(|exe| absolute(Path::new(exe), live) && (!live || Path::new(exe).is_file()))
        && argv.iter().all(|a| !a.contains('\0'))
}
impl Plan {
    fn validate(&self, max_calls: usize, live: bool) -> Result<()> {
        let mut ids = HashSet::new();
        let count = self
            .agents
            .len()
            .saturating_mul(self.tasks.len())
            .saturating_mul(self.repeats);
        if self.version != 1
            || !(1..=max_calls.min(10_000)).contains(&count)
            || self.agents.len() < 2
            || !absolute(&self.repo, live)
            || (live && !self.repo.is_dir())
            || !matches!(self.commit.len(), 40 | 64)
            || !self
                .commit
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            || !(1..=3600).contains(&self.timeout_secs)
            || self
                .billing
                .as_ref()
                .is_some_and(|b| !identifier(&b.provider) || !identifier(&b.account))
            || self
                .agents
                .iter()
                .any(|a| !identifier(&a.id) || !ids.insert(&a.id) || !command_ok(&a.command, live))
        {
            return Err(INVALID.into());
        }
        ids.clear();
        for t in &self.tasks {
            let mut names = HashSet::new();
            if !identifier(&t.id)
                || !ids.insert(&t.id)
                || !command_ok(&t.test, live)
                || t.prompt.trim().is_empty()
                || t.prompt.len() > 65536
                || t.files.is_empty()
                || t.files.iter().any(|p| !relative(p) || !names.insert(p))
            {
                return Err(INVALID.into());
            }
        }
        Ok(())
    }
}

fn clean(exe: impl AsRef<std::ffi::OsStr>, dir: &Path) -> Command {
    let mut c = Command::new(exe);
    c.current_dir(dir).env_clear();
    #[cfg(unix)]
    c.env("PATH", "/usr/local/bin:/usr/bin:/bin");
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        c.env("TEMP", dir)
            .env("TMP", dir)
            .env("SystemRoot", &root)
            .env("PATH", Path::new(&root).join("System32"));
    }
    c
}

fn git(dir: &Path, args: &[&str], input: &[u8], expected: i32) -> Result<Vec<u8>> {
    // Resolve Git before clearing PATH. Avoid searching the benchmark tree.
    let exe = std::env::split_paths(&std::env::var_os("PATH").ok_or(GIT)?)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(if cfg!(windows) { "git.exe" } else { "git" }))
        .find(|path| path.is_file())
        .ok_or(GIT)?;
    let mut cmd = clean(exe, dir);
    cmd.env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(args);
    let (code, data) = process::run(&mut cmd, input, 60).map_err(|_| GIT)?;
    if code != expected {
        return Err(GIT.into());
    }
    Ok(data)
}

#[derive(PartialEq)]
struct Blob {
    bytes: Vec<u8>,
    executable: bool,
}
type Tree = BTreeMap<String, Blob>;

struct Entry<'a> {
    name: &'a str,
    oid: &'a str,
    size: usize,
    executable: bool,
}

// Read raw blobs, bypassing checkout filters, attributes and the user's index.
fn batch(repo: &Path, entries: &[Entry], tree: &mut Tree) -> Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    let input: String = entries.iter().map(|e| format!("{}\n", e.oid)).collect();
    let output = git(repo, &["cat-file", "--batch"], input.as_bytes(), 0)?;
    let mut rest = output.as_slice();
    for e in entries {
        let header = format!("{} blob {}\n", e.oid, e.size);
        rest = rest.strip_prefix(header.as_bytes()).ok_or(GIT)?;
        let (bytes, tail) = rest.split_at_checked(e.size).ok_or(GIT)?;
        rest = tail.strip_prefix(b"\n").ok_or(GIT)?;
        tree.insert(
            e.name.into(),
            Blob {
                bytes: bytes.to_vec(),
                executable: e.executable,
            },
        );
    }
    if !rest.is_empty() {
        return Err(GIT.into());
    }
    Ok(())
}
fn source(p: &Plan) -> Result<Tree> {
    let dir = &p.repo;
    let commit = &p.commit;
    let resolved = git(
        dir,
        &["rev-parse", "--verify", &format!("{commit}^{{commit}}")],
        &[],
        0,
    )?;
    if resolved != format!("{commit}\n").as_bytes() {
        return Err(GIT.into());
    }
    let data = git(dir, &["ls-tree", "-rlz", "--full-tree", commit], &[], 0)?;
    let listing = std::str::from_utf8(&data).map_err(|_| TREE)?;
    let mut tree = Tree::new();
    let mut entries = Vec::new();
    let (mut total, mut chunk) = (0, 0);
    for row in listing.split_terminator('\0') {
        let (meta, name) = row.split_once('\t').ok_or(TREE)?;
        let fields: Vec<_> = meta.split_ascii_whitespace().collect();
        let [mode, "blob", oid, size] = fields.as_slice() else {
            return Err(TREE.into());
        };
        let size: usize = size.parse().map_err(|_| TREE)?;
        if !matches!(*mode, "100644" | "100755")
            || !relative(name)
            || size > FILE_LIMIT
            || total + size > TREE_LIMIT
        {
            return Err(TREE.into());
        }
        if chunk + size + 100 > FILE_LIMIT {
            batch(dir, &entries, &mut tree)?;
            entries.clear();
            chunk = 0;
        }
        total += size;
        chunk += size + 100;
        entries.push(Entry {
            name,
            oid,
            size,
            executable: cfg!(unix) && *mode == "100755",
        });
    }
    batch(dir, &entries, &mut tree)?;
    Ok(tree)
}

fn put(dir: &Path, name: &str, blob: &Blob) -> Result<()> {
    let path = dir.join(name);
    fs::create_dir_all(path.parent().ok_or(IO)?).map_err(|_| IO)?;
    let mut file = File::create_new(path).map_err(|_| IO)?;
    file.write_all(&blob.bytes).map_err(|_| IO)?;
    #[cfg(unix)]
    if blob.executable {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o755))
            .map_err(|_| IO)?;
    }
    Ok(())
}
fn fresh(tree: &Tree) -> Result<TempDir> {
    let dir = tempfile::tempdir().map_err(|_| IO)?;
    for (name, blob) in tree {
        put(dir.path(), name, blob)?;
    }
    Ok(dir)
}
fn scan(dir: &Path, prefix: &str, tree: &mut Tree, total: &mut usize) -> Result<()> {
    for entry in fs::read_dir(dir).map_err(|_| IO)? {
        let entry = entry.map_err(|_| IO)?;
        let name = format!("{prefix}{}", entry.file_name().to_str().ok_or(TREE)?);
        let meta = fs::symlink_metadata(entry.path()).map_err(|_| IO)?;
        if !relative(&name) || tree.len() >= 65536 {
            return Err(TREE.into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(TREE.into());
            }
        }
        if meta.is_dir() {
            scan(&entry.path(), &format!("{name}/"), tree, total)?;
        } else {
            if !meta.is_file() || meta.len() > FILE_LIMIT as u64 {
                return Err(TREE.into());
            }
            let mut bytes = Vec::new();
            File::open(entry.path())
                .map_err(|_| IO)?
                .take(FILE_LIMIT as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| IO)?;
            *total += bytes.len();
            if bytes.len() > FILE_LIMIT || *total > TREE_LIMIT {
                return Err(TREE.into());
            }
            #[cfg(unix)]
            let executable = {
                use std::os::unix::fs::PermissionsExt;
                meta.permissions().mode() & 0o100 != 0
            };
            #[cfg(not(unix))]
            let executable = false;
            tree.insert(name, Blob { bytes, executable });
        }
    }
    Ok(())
}

fn patch(base: &Tree, edited: &Tree, task: &Task) -> Result<Vec<u8>> {
    let allowed: HashSet<_> = task.files.iter().collect();
    let mut changes = BTreeMap::new();
    for name in base.keys().chain(edited.keys()) {
        if base.get(name) != edited.get(name) {
            if !allowed.contains(name) {
                return Err("outside-allowlist".into());
            }
            changes.insert(name, ());
        }
    }
    if changes.is_empty() {
        return Err("no-change".into());
    }
    let tmp = tempfile::tempdir().map_err(|_| IO)?;
    for (label, tree) in [("a", base), ("b", edited)] {
        let dir = tmp.path().join(label);
        fs::create_dir(&dir).map_err(|_| IO)?;
        for name in changes.keys() {
            if let Some(blob) = tree.get(*name) {
                put(&dir, name, blob)?;
            }
        }
    }
    let bytes = git(
        tmp.path(),
        &[
            "-c",
            "core.autocrlf=false",
            "diff",
            "--no-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--binary",
            "--no-prefix",
            "--",
            "a",
            "b",
        ],
        &[],
        1,
    )
    .map_err(|_| "patch-error")?;
    if bytes.is_empty() {
        return Err("patch-error".into());
    }
    Ok(bytes)
}

fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut f = File::create_new(path).map_err(|_| IO)?;
    f.write_all(bytes)
        .and_then(|_| f.sync_all())
        .map_err(|_| IO.into())
}
fn log(file: &mut File, event: Value) -> Result<()> {
    writeln!(file, "{event}")
        .and_then(|_| file.sync_data())
        .map_err(|_| IO.into())
}
fn test(tree: &Tree, task: &Task, timeout: u64) -> Result<i32> {
    let dir = fresh(tree)?;
    let mut cmd = clean(&task.test[0], dir.path());
    cmd.args(&task.test[1..]);
    process::run(&mut cmd, &[], timeout).map(|(code, _)| code)
}

fn receipt(data: &[u8]) -> Option<Value> {
    let v = crate::json(data).ok()?;
    let fields = v.as_object()?;
    let id = fields.get("requestId")?;
    if fields.len() != 4 || !(id.is_null() || id.as_str().is_some_and(identifier)) {
        return None;
    }
    for (field, max) in [
        ("inputTokens", 9_007_199_254_740_991u64),
        ("outputTokens", 9_007_199_254_740_991),
        ("estimatedCostMicros", 1_000_000_000_000_000),
    ] {
        let n = fields.get(field)?;
        if !n.is_null() && !n.as_u64().is_some_and(|k| k <= max) {
            return None;
        }
    }
    Some(v)
}

fn evaluate(
    base: &Tree,
    dir: &Path,
    task: &Task,
    timeout: u64,
    path: &Path,
    result: &mut Value,
) -> Result<&'static str> {
    if !fs::symlink_metadata(dir).is_ok_and(|meta| meta.is_dir()) {
        return Ok("unsupported-tree");
    }
    let mut edited = Tree::new();
    if let Err(e) = scan(dir, "", &mut edited, &mut 0) {
        return if e == TREE {
            Ok("unsupported-tree")
        } else {
            Err(e)
        };
    }
    let bytes = match patch(base, &edited, task) {
        Ok(bytes) => bytes,
        Err(e) => {
            return match e.as_str() {
                "outside-allowlist" => Ok("outside-allowlist"),
                "no-change" => Ok("no-change"),
                "patch-error" => Ok("patch-error"),
                _ => Err(e),
            }
        }
    };
    save(path, &bytes)?;
    result["patchSha256"] = json!(hex::encode(Sha256::digest(&bytes)));
    // Rebuild from validated bytes. Empty directories and scratch metadata
    // stay in the editor copy.
    Ok(match test(&edited, task, timeout) {
        Ok(0) => "passed",
        Ok(1) => "test-failed",
        _ => "test-error",
    })
}

fn add_usage(row: &mut Value, call: &Value) {
    row["estimatedCostMicros"] = call["estimatedCostMicros"].clone();
    if let (Some(input), Some(output)) =
        (call["inputTokens"].as_u64(), call["outputTokens"].as_u64())
    {
        if input + output <= 9_007_199_254_740_991 {
            row["tokens"] = json!(input + output)
        }
    }
}
fn results_for(p: &Plan, plan_hash: &str, rows: &[Value]) -> Value {
    json!({"version":1,"planSha256":plan_hash,"commit":p.commit,"seed":p.seed,"repeats":p.repeats,
        "agents":p.agents.iter().map(|a|&a.id).collect::<Vec<_>>(),
        "tasks":p.tasks.iter().map(|t|&t.id).collect::<Vec<_>>(),"trials":rows})
}

// Return the only valid status and whether a saved diff is required.
fn outcome(reason: &str) -> Result<(&'static str, bool)> {
    Ok(match reason {
        "passed" => ("accepted", true),
        "test-failed" => ("failed", true),
        "test-error" => ("incomplete", true),
        "no-change" | "outside-allowlist" | "unsupported-tree" => ("failed", false),
        "editor-error" | "patch-error" => ("incomplete", false),
        _ => return Err("invalid trial reason".into()),
    })
}

pub fn run(plan: &Value, out: &Path, max_calls: usize) -> Result<Value> {
    let p: Plan = serde_json::from_value(plan.clone()).map_err(|_| INVALID)?;
    p.validate(max_calls, true)?;
    let base = source(&p)?;
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(out)
        .map_err(|_| "expected a new output directory")?;
    let patches = out.join("patches");
    fs::create_dir(&patches).map_err(|_| IO)?;
    let mut journal = File::create_new(out.join("journal.jsonl")).map_err(|_| IO)?;
    let plan_hash = hex::encode(Sha256::digest(plan.to_string().as_bytes()));
    log(
        &mut journal,
        json!({"event":"plan","planSha256":plan_hash,"commit":p.commit,"maxCalls":max_calls}),
    )?;
    for task in &p.tasks {
        let code = test(&base, task, p.timeout_secs).ok();
        log(
            &mut journal,
            json!({"event":"baseline","task":task.id,"exitCode":code}),
        )?;
        if code != Some(1) {
            return Err("every baseline test must fail with exit code 1 before dispatch".into());
        }
    }
    let mut calls = Vec::new();
    let mut rows = Vec::new();
    let order = trials::schedule(p.tasks.len(), p.agents.len(), p.repeats, p.seed);
    for (i, (round, t, a)) in order.into_iter().enumerate() {
        let id = format!("trial-{:06}", i + 1);
        let task = &p.tasks[t];
        let agent = &p.agents[a];
        let dir = fresh(&base)?;
        let mut cmd = clean(&agent.command[0], dir.path());
        cmd.args(&agent.command[1..])
            .env("PATCHTALLY_TRIAL_ID", &id)
            .env("PATCHTALLY_ROUND", round.to_string());
        log(
            &mut journal,
            json!({"event":"started","id":id,"round":round,"task":task.id,"agent":agent.id}),
        )?;
        let start = Instant::now();
        let execution = process::run(&mut cmd, task.prompt.as_bytes(), p.timeout_secs);
        let elapsed = start.elapsed().as_millis();
        let mut row = json!({"id":id,"round":round,"task":task.id,"agent":agent.id,"elapsedMs":elapsed,
          "costMicros":null,"estimatedCostMicros":null,"tokens":null,"patchSha256":null});
        if p.billing.is_some() {
            let call=execution.as_ref().ok().and_then(|(_,bytes)|receipt(bytes)).unwrap_or_else(||json!({
                "requestId":null,"inputTokens":null,"outputTokens":null,"estimatedCostMicros":null
            }));
            add_usage(&mut row, &call);
            log(&mut journal, json!({"event":"usage","id":id,"call":call}))?;
            calls.push(call);
        }
        let reason = match execution {
            Ok((0, _)) => evaluate(
                &base,
                dir.path(),
                task,
                p.timeout_secs,
                &patches.join(format!("{id}.patch")),
                &mut row,
            )?,
            _ => "editor-error",
        };
        row["reason"] = json!(reason);
        row["status"] = json!(outcome(reason)?.0);
        log(&mut journal, json!({"event":"finished","trial":row}))?;
        rows.push(row);
    }
    if let Some(b) = &p.billing {
        let usage = json!({"version":1,"provider":b.provider,"account":b.account,"currency":"USD","calls":calls});
        save(&out.join("calls.json"), usage.to_string().as_bytes())?;
    }
    let results = results_for(&p, &plan_hash, &rows);
    save(&out.join("results.json"), results.to_string().as_bytes())?;
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_noncanonical_paths_and_invalid_usage() {
        for name in [
            "",
            "/abs",
            "../edit",
            "./file",
            "foo//bar",
            "foo/.GiT/config",
            "foo\\bar",
            "C:/path",
            "foo/..",
            "x\n",
        ] {
            assert!(!relative(name), "{name}");
        }
        assert!(relative("src/sub dir/é.rs"));
        for bad in [
            json!({"requestId":"a"}),
            json!({"requestId":"a..b","inputTokens":1,"outputTokens":2,"estimatedCostMicros":0}),
            json!({"requestId":"a","inputTokens":-1,"outputTokens":2,"estimatedCostMicros":0}),
        ] {
            assert!(receipt(bad.to_string().as_bytes()).is_none());
        }
    }

    #[test]
    fn binary_patch_roundtrips_with_git() {
        let blob = |bytes: &[u8]| Blob {
            bytes: bytes.to_vec(),
            executable: false,
        };
        let base = Tree::from([
            ("subdir/del.txt".into(), blob(b"delete this")),
            ("data.bin".into(), blob(b"a\0b")),
        ]);
        let edited = Tree::from([
            ("subdir/new file.txt".into(), blob(b"new")),
            ("data.bin".into(), blob(b"a\0c")),
        ]);
        let task = Task {
            id: "fixture".into(),
            prompt: "edit".into(),
            files: vec![
                "subdir/del.txt".into(),
                "subdir/new file.txt".into(),
                "data.bin".into(),
            ],
            test: vec![],
        };
        let patch = patch(&base, &edited, &task).unwrap();
        let tmp = fresh(&base).unwrap();
        git(
            tmp.path(),
            &["-c", "core.autocrlf=false", "apply", "-"],
            &patch,
            0,
        )
        .unwrap();
        let mut actual = Tree::new();
        scan(tmp.path(), "", &mut actual, &mut 0).unwrap();
        assert!(actual == edited);
    }

    #[cfg(unix)]
    fn fixture() -> (TempDir, Value) {
        let repo = tempfile::tempdir().unwrap();
        let dir = repo.path();
        git(dir, &["init", "-q"], &[], 0).unwrap();
        fs::write(dir.join("answer"), "original").unwrap();
        git(dir, &["add", "answer"], &[], 0).unwrap();
        git(
            dir,
            &[
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "user.name=Test",
                "commit",
                "-qm",
                "fixture",
            ],
            &[],
            0,
        )
        .unwrap();
        let commit = String::from_utf8(git(dir, &["rev-parse", "HEAD"], &[], 0).unwrap()).unwrap();
        fs::write(dir.join("answer"), "dirty").unwrap();
        let plan = json!({
            "version":1,"repo":dir,"commit":commit.trim(),"seed":42,"repeats":2,"timeoutSecs":5,
            "billing":{"provider":"example","account":"a"},
            "tasks":[{"id":"fix","prompt":"fixed","files":["answer"],"test":["/bin/sh","-c",
                r#"test ! -e leftover && test "$(cat answer)" = fixed"#]}],
            "agents":[
                {"id":"ok","command":["/bin/sh","-c",r#"test "$(cat answer)" = original && test ! -e .git && test -z "$HOME" || exit 9
                    mkdir leftover && cat >answer || exit 9
                    printf '{"requestId":"%s","inputTokens":2,"outputTokens":3,"estimatedCostMicros":7}' "$PATCHTALLY_TRIAL_ID""#]},
                {"id":"extra","command":["/bin/sh","-c","cat >answer; echo evil >extra"]},
                {"id":"noop","command":["/bin/sh","-c","exit 0"]},
                {"id":"failed","command":["/bin/sh","-c","exit 1"]},
                {"id":"link","command":["/bin/sh","-c","ln -s answer extra"]},
                {"id":"wrong","command":["/bin/sh","-c","echo wrong >answer"]}
            ]
        });
        (repo, plan)
    }
    #[cfg(unix)]
    #[test]

    fn offline_audit_checks_each_artifact() {
        let (repo, mut plan) = fixture();
        let tmp = tempfile::tempdir().unwrap();
        let out = tmp.path().join("run");
        let results = run(&plan, &out, 12).unwrap();
        let summary = trials::finish(&out, &results).unwrap();
        drop(repo);
        assert_eq!(audit(&plan, &out).unwrap(), summary);
        let patch = fs::read_dir(out.join("patches"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let original = fs::read(&patch).unwrap();
        let mut changed = original.clone();
        changed.extend_from_slice(b"changed");
        fs::write(&patch, changed).unwrap();
        assert!(audit(&plan, &out).is_err());
        fs::write(&patch, original).unwrap();

        for (file, key) in [
            ("results.json", "trials"),
            ("calls.json", "calls"),
            ("summary.json", "agents"),
        ] {
            let path = out.join(file);
            let original = fs::read(&path).unwrap();
            let mut value = crate::json(&original).unwrap();
            value[key][0]["unexpected"] = json!(true);
            fs::write(&path, value.to_string()).unwrap();
            assert!(audit(&plan, &out).is_err(), "{file}");
            fs::write(&path, original).unwrap();
        }
        let log = out.join("journal.jsonl");
        let original = fs::read_to_string(&log).unwrap();
        fs::write(&log, original.replacen("started", "finished", 1)).unwrap();
        assert!(audit(&plan, &out).is_err());
        fs::write(&log, original).unwrap();
        assert_eq!(audit(&plan, &out).unwrap(), summary);
        plan["tasks"][0]["prompt"] = json!("different");
        assert!(audit(&plan, &out).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn audit_rejects_unexpected_usage_and_symlinks() {
        use std::os::unix::fs::symlink;
        let (repo, mut plan) = fixture();
        plan.as_object_mut().unwrap().remove("billing");
        let out = repo.path().join("run");
        let results = run(&plan, &out, 12).unwrap();
        let summary = trials::finish(&out, &results).unwrap();
        assert_eq!(audit(&plan, &out).unwrap(), summary);
        fs::rename(out.join("patches"), out.join("original")).unwrap();
        symlink("original", out.join("patches")).unwrap();
        assert!(audit(&plan, &out).is_err());
        fs::rename(out.join("patches"), out.join("symlink")).unwrap();
        fs::rename(out.join("original"), out.join("patches")).unwrap();
        fs::write(out.join("calls.json"), "{}").unwrap();
        assert!(audit(&plan, &out).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn pinned_and_isolated_trials() {
        let (repo, plan) = fixture();
        let out = repo.path().join("results");
        let result = run(&plan, &out, 12).unwrap();
        let rows = result["trials"].as_array().unwrap();
        assert_eq!(rows.len(), 12);
        assert_eq!(
            fs::read_to_string(repo.path().join("answer")).unwrap(),
            "dirty"
        );
        for row in rows {
            let reason = match row["agent"].as_str().unwrap() {
                "ok" => {
                    assert_eq!(row["status"], "accepted");
                    assert_eq!(row["tokens"], 5);
                    assert_eq!(row["estimatedCostMicros"], 7);
                    assert!(row["costMicros"].is_null());
                    let path = out.join(format!("patches/{}.patch", row["id"].as_str().unwrap()));
                    let data = fs::read(path).unwrap();
                    assert_eq!(row["patchSha256"], hex::encode(Sha256::digest(&data)));
                    assert!(String::from_utf8(data).unwrap().contains("+fixed"));
                    "passed"
                }
                "extra" => "outside-allowlist",
                "link" => "unsupported-tree",
                "noop" => "no-change",
                "failed" => "editor-error",
                "wrong" => "test-failed",
                _ => panic!(),
            };
            assert_eq!(row["reason"], reason);
        }
        let usage = crate::json(&fs::read(out.join("calls.json")).unwrap()).unwrap();
        let calls = usage["calls"].as_array().unwrap();
        assert_eq!(calls.len(), 12);
        assert_eq!(
            calls.iter().filter(|c| c["requestId"].is_null()).count(),
            10
        );
        assert_eq!(
            fs::read_to_string(out.join("journal.jsonl"))
                .unwrap()
                .lines()
                .count(),
            38
        );
        assert!(run(&plan, &out, 12).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn validate_before_invocation() {
        let (repo, mut plan) = fixture();
        let out = repo.path().join("results");
        assert!(run(&plan, &out, 11).is_err());
        plan["tasks"][0]["files"] = json!(["../escape"]);
        assert!(run(&plan, &out, 12).is_err());
        assert!(!out.exists());
        plan["tasks"][0]["files"] = json!(["answer"]);
        plan["tasks"][0]["test"] = json!(["/bin/sh", "-c", "exit 0"]);
        assert!(run(&plan, &out, 12).unwrap_err().contains("baseline"));
        assert!(!fs::read_to_string(out.join("journal.jsonl"))
            .unwrap()
            .contains("started"));
    }
}

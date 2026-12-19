use serde_json::Value;
use std::process::{Command, Stdio};

#[test]
fn simultaneous_processes_share_the_cap_and_single_use_permits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("shared ledger.db");
    let ledger = |op: &str| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_patchtally"));
        command.args(["ledger", op]).arg(&path);
        command
    };

    let init = ledger("init").arg("100").output().unwrap();
    assert!(init.status.success(), "{init:?}");

    // Start all writers before collecting any output. Each gets a fresh connection.
    let writers: Vec<_> = (0..12)
        .map(|id| {
            ledger("reserve")
                .arg(id.to_string())
                .arg("15")
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap()
        })
        .collect();
    let mut permitted = Vec::new();
    for (id, child) in writers.into_iter().enumerate() {
        let result = child.wait_with_output().unwrap();
        let state: Value = serde_json::from_slice(&result.stdout)
            .unwrap_or_else(|err| panic!("{err}: {result:?}"));
        let permit = state["permit"].as_bool().unwrap();
        assert_eq!(result.status.code(), Some(if permit { 0 } else { 1 }));
        if permit {
            permitted.push(id.to_string());
        }
    }
    assert_eq!(permitted.len(), 6);
    // Ten micros remain, so replay would fit if the ledger forgot the ID.
    let replay = ledger("reserve")
        .args([&permitted[0], "1"])
        .output()
        .unwrap();
    assert_eq!(replay.status.code(), Some(1));
    assert_eq!(
        serde_json::from_slice::<Value>(&replay.stdout).unwrap()["permit"],
        false
    );
    let status = ledger("status").output().unwrap();
    assert!(status.status.success(), "{status:?}");
    assert_eq!(
        serde_json::from_slice::<Value>(&status.stdout).unwrap()["pendingMicros"],
        "90"
    );
}

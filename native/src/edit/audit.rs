//! Reconstruct the result from ordered journal events and patch bytes.
//! All file names come from this module or the regenerated schedule.
use super::*;
use crate::io_util::read;

const MIB: u64 = 1024 * 1024;
const MISMATCH: &str = "editing journal does not match the plan or evidence";

fn directory(path: &Path) -> Result<()> {
    let meta = path.symlink_metadata().map_err(|_| IO)?;
    if !meta.is_dir() {
        return Err("expected regular evidence directory".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("unexpected directory reparse point".into());
        }
    }
    Ok(())
}

fn check(actual: &Value, expected: Value) -> Result<()> {
    if *actual == expected {
        Ok(())
    } else {
        Err(MISMATCH.into())
    }
}

pub fn audit(plan: &Value, dir: &Path) -> Result<Value> {
    let p: Plan = serde_json::from_value(plan.clone()).map_err(|_| INVALID)?;
    directory(dir)?;
    let patches = dir.join("patches");
    directory(&patches)?;
    let raw = read(&dir.join("journal.jsonl"), 16 * MIB, true)?;
    let text = std::str::from_utf8(&raw).map_err(|_| MISMATCH)?;
    if !text.ends_with('\n') {
        return Err(MISMATCH.into());
    }
    let mut lines = text.lines();
    let mut event = || -> Result<Value> {
        let line = lines.next().ok_or(MISMATCH)?;
        if line.len() > 4096 {
            return Err(MISMATCH.into());
        }
        crate::json(line.as_bytes())
    };
    let hash = hex::encode(Sha256::digest(plan.to_string().as_bytes()));
    let header = event()?;
    let cap =
        usize::try_from(header["maxCalls"].as_u64().ok_or(MISMATCH)?).map_err(|_| MISMATCH)?;
    p.validate(cap, false)?;
    check(
        &header,
        json!({"event":"plan","planSha256":hash,"commit":p.commit,"maxCalls":cap}),
    )?;
    for t in &p.tasks {
        check(
            &event()?,
            json!({"event":"baseline","task":t.id,"exitCode":1}),
        )?;
    }

    let mut expected_patches = HashSet::new();
    let mut rows = vec![];
    let mut calls = vec![];
    let order = trials::schedule(p.tasks.len(), p.agents.len(), p.repeats, p.seed);
    for (i, (round, t, a)) in order.into_iter().enumerate() {
        let id = format!("trial-{:06}", i + 1);
        let task = &p.tasks[t].id;
        let agent = &p.agents[a].id;
        check(
            &event()?,
            json!({"event":"started","id":id,"round":round,"task":task,"agent":agent}),
        )?;
        let mut row = json!({"id":id,"round":round,"task":task,"agent":agent,
           "costMicros":null,"estimatedCostMicros":null,"tokens":null,"patchSha256":null});
        if p.billing.is_some() {
            let usage = event()?;
            let call = receipt(usage["call"].to_string().as_bytes()).ok_or(MISMATCH)?;
            check(&usage, json!({"event":"usage","id":id,"call":call}))?;
            add_usage(&mut row, &call);
            calls.push(call);
        }
        let finished = event()?;
        let trial = &finished["trial"];
        let elapsed = trial["elapsedMs"]
            .as_u64()
            .filter(|&ms| ms <= 9_007_199_254_740_991 / 10_000)
            .ok_or(MISMATCH)?;
        let reason = trial["reason"].as_str().ok_or(MISMATCH)?;
        let (status, has_patch) = outcome(reason)?;
        row["elapsedMs"] = json!(elapsed);
        row["status"] = json!(status);
        row["reason"] = json!(reason);
        if has_patch {
            let name = format!("{id}.patch");
            let diff = read(&patches.join(&name), 4 * MIB, true)?;
            if !diff.starts_with(b"diff --git ") {
                return Err("invalid patch evidence".into());
            }
            row["patchSha256"] = json!(hex::encode(Sha256::digest(&diff)));
            expected_patches.insert(name);
        }
        check(&finished, json!({"event":"finished","trial":row}))?;
        rows.push(row);
    }
    if lines.next().is_some() {
        return Err(MISMATCH.into());
    }
    for entry in fs::read_dir(patches).map_err(|_| IO)? {
        let name = entry.map_err(|_| IO)?.file_name();
        if !expected_patches.remove(name.to_str().ok_or(MISMATCH)?) {
            return Err("unexpected patch artifact".into());
        }
    }
    if !expected_patches.is_empty() {
        return Err("missing patch evidence".into());
    }
    let load = |name: &str, limit: u64| crate::json(&read(&dir.join(name), limit * MIB, true)?);
    if let Some(b) = &p.billing {
        check(
            &load("calls.json", 4)?,
            json!({"version":1,"provider":b.provider,"account":b.account,"currency":"USD","calls":calls}),
        )?;
    } else if !matches!(dir.join("calls.json").symlink_metadata(),Err(e) if e.kind()==std::io::ErrorKind::NotFound)
    {
        return Err("unexpected billing artifact".into());
    }
    let data = results_for(&p, &hash, &rows);
    if load("results.json", 8)? != data {
        return Err("results disagree with editing journal".into());
    }
    let summary = trials::summary(&data)?;
    if load("summary.json", 8)? != summary {
        return Err("summary disagrees with editing results".into());
    }
    Ok(summary)
}

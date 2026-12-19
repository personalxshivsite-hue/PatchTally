//! One random task permutation per round. Within each task, rotate an
//! independently shuffled agent order through a full block before reshuffling.
use crate::io_util::{pretty, save};
use rand::{seq::SliceRandom, SeedableRng};
use rand_chacha::ChaCha8Rng;
use serde_json::{json, Value};
use std::{collections::HashMap, fmt::Write, path::Path};

pub fn schedule(
    tasks: usize,
    agents: usize,
    repeats: usize,
    seed: u64,
) -> Vec<(usize, usize, usize)> {
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut order: Vec<_> = (0..tasks).collect();
    let mut arms = vec![(0..agents).collect::<Vec<_>>(); tasks];
    let mut out = Vec::with_capacity(tasks * agents * repeats);
    for round in 0..repeats {
        order.shuffle(&mut rng);
        for &task in &order {
            if round % agents == 0 {
                arms[task].shuffle(&mut rng);
            }
            for pos in 0..agents {
                out.push((round, task, arms[task][(pos + round) % agents]));
            }
        }
    }
    out
}
fn percentile(mut times: Vec<u64>, p: usize) -> Option<u64> {
    if times.is_empty() {
        return None;
    }
    times.sort_unstable();
    Some(times[(p * times.len()).div_ceil(100) - 1])
}
pub fn summary(data: &Value) -> Result<Value, String> {
    let agents = data["agents"].as_array().ok_or("Missing trial agents")?;
    let tasks = data["tasks"].as_array().ok_or("Missing trial tasks")?;
    let repeats = data["repeats"].as_u64().ok_or("Missing repeats")? as usize;
    let seed = data["seed"].as_u64().ok_or("Missing seed")?;
    let rows = data["trials"].as_array().ok_or("Missing trials")?;
    if agents.len() < 2
        || tasks.is_empty()
        || repeats == 0
        || rows.len() > 10000
        || agents
            .len()
            .checked_mul(tasks.len())
            .and_then(|n| n.checked_mul(repeats))
            != Some(rows.len())
    {
        return Err("Wrong assignment count".into());
    }
    let mut by_key = HashMap::new();
    for (row, (r, t, a)) in rows
        .iter()
        .zip(schedule(tasks.len(), agents.len(), repeats, seed))
    {
        if row["round"] != r
            || row["task"] != tasks[t]
            || row["agent"] != agents[a]
            || !matches!(
                row["status"].as_str(),
                Some("accepted" | "failed" | "incomplete")
            )
        {
            return Err("Invalid trial outcome or schedule".into());
        }
        by_key.insert((r, t, a), row);
    }
    let mut stats = Vec::new();
    for (a, id) in agents.iter().enumerate() {
        let (
            mut accepted,
            mut failed,
            mut incomplete,
            mut gains,
            mut regressions,
            mut paired,
            mut faster,
            mut timed,
        ) = (0, 0, 0, 0, 0, 0, 0, 0);
        let mut ms = vec![];
        let mut rounds = vec![];
        for r in 0..repeats {
            let before = accepted;
            for t in 0..tasks.len() {
                let row = by_key[&(r, t, a)];
                let b = by_key[&(r, t, 0)];
                if row["status"] == "incomplete" {
                    incomplete += 1;
                    continue;
                }
                if row["status"] == "accepted" {
                    accepted += 1
                } else {
                    failed += 1
                }
                if let Some(time) = row["elapsedMs"].as_u64() {
                    ms.push(time)
                }
                if b["status"] == "incomplete" {
                    continue;
                }
                paired += 1;
                gains += i32::from(row["status"] == "accepted" && b["status"] == "failed");
                regressions += i32::from(row["status"] == "failed" && b["status"] == "accepted");
                if let (Some(x), Some(y)) = (row["elapsedMs"].as_u64(), b["elapsedMs"].as_u64()) {
                    timed += 1;
                    faster += i32::from(x < y)
                }
            }
            rounds.push(accepted - before);
        }
        let complete = ms.len() == tasks.len() * repeats;
        let pair=(a!=0).then(||json!({"completePairs":paired,"gains":gains,"regressions":regressions,"timedPairs":timed,"faster":faster}));
        stats.push(json!({"agent":id,"assigned":tasks.len()*repeats,"accepted":accepted,"failed":failed,"incomplete":incomplete,"acceptedByRound":rounds,
    "totalElapsedMs":complete.then(||ms.iter().try_fold(0_u64, |n,x|n.checked_add(*x))),"p50Ms":if complete{percentile(ms.clone(),50)}else{None},"p95Ms":if complete{percentile(ms,95)}else{None},"vsBaseline":pair}));
    }
    Ok(
        json!({"version":1,"schedule":"chacha8-rotating-v1","seed":seed,"repeats":repeats,"distinctTasks":tasks.len(),"assigned":rows.len(),"commit":data["commit"],"agents":stats}),
    )
}
pub fn finish(out: &Path, data: &Value) -> Result<Value, String> {
    let s = summary(data)?;
    save(&out.join("summary.json"), &pretty(&s))?;
    let mut page = String::from(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><title>PatchTally | Repeated trials</title><style>body{background:#f7f7ef;color:#19342c;font:16px/1.55 system-ui;margin:auto;max-width:1050px;padding:4vw}header{background:#17342d;color:white;padding:28px;border-radius:18px}b{color:#d9ef87}h1{line-height:1.12;letter-spacing:-.04em}div{overflow:auto;margin:20px 0}table{border-collapse:collapse;width:100%;background:white;text-align:right}th,td{padding:12px;border-bottom:1px solid #deded5}th:first-child{text-align:left}p{max-width:79ch}tr:first-child th{white-space:nowrap}details{border-top:1px solid #ccd9cd;padding:10px 0}summary{cursor:pointer;font-weight:650}td,th{overflow-wrap:anywhere}code{overflow-wrap:anywhere}</style></head><body><header><b>PatchTally / Paired trials</b>"#,
    );
    // Only generated labels and validated ASCII task and agent IDs appear here.
    write!(
        page,
        "<h1>{} tasks × {} rounds</h1>{} assignments · Seed {} · Randomized order</header>",
        s["distinctTasks"], s["repeats"], s["assigned"], s["seed"]
    )
    .unwrap();
    page.push_str("<div><table><thead><tr><th>Agent</th><th>Passed</th><th>Failed</th><th>Incomplete</th><th>p50 ms</th><th>p95 ms</th><th>Gains</th><th>Regressions</th></tr></thead><tbody>");
    for x in s["agents"].as_array().unwrap() {
        let name = x["agent"]
            .as_str()
            .unwrap_or("")
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        write!(page, "<tr><th>{name}</th>").unwrap();
        for cell in [
            &x["accepted"],
            &x["failed"],
            &x["incomplete"],
            &x["p50Ms"],
            &x["p95Ms"],
            &x["vsBaseline"]["gains"],
            &x["vsBaseline"]["regressions"],
        ] {
            write!(
                page,
                "<td>{}</td>",
                if cell.is_null() {
                    "—".into()
                } else {
                    cell.to_string()
                }
            )
            .unwrap();
        }
        page.push_str("</tr>");
    }
    page.push_str("</tbody></table></div><p>First agent is the baseline. Gains and regressions count completed pairs on the same task in the same round. Percentiles use the nearest rank and require every assignment to finish.</p><p>Repeated observations share tasks. Treat them as paired measurements. Provider charges require separate reconciliation.</p>");
    page.push_str("<h2>Individual assignments</h2><p>Rows follow actual dispatch order. Times include process startup. An editor's elapsed time excludes the independent grading step.</p>");
    for (i, round) in data["trials"]
        .as_array()
        .unwrap()
        .chunks(
            s["distinctTasks"].as_u64().unwrap() as usize * s["agents"].as_array().unwrap().len(),
        )
        .enumerate()
    {
        write!(page,"<details{}><summary>Round {}</summary><div><table><thead><tr><th>Task</th><th>Agent</th><th>Outcome</th><th>Reason</th><th>Time (ms)</th><th>Tokens</th></tr></thead><tbody>",if i==0 {" open"}else{""},i+1).unwrap();
        for row in round {
            page.push_str("<tr>");
            for key in ["task", "agent", "status", "reason", "elapsedMs", "tokens"] {
                let raw = match &row[key] {
                    Value::Null => "—".to_string(),
                    Value::String(text) => text.clone(),
                    v => v.to_string(),
                };
                let tag = if key == "task" { "th" } else { "td" };
                write!(
                    page,
                    "<{tag}>{}</{tag}>",
                    raw.replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;")
                )
                .unwrap();
            }
            page.push_str("</tr>");
        }
        page.push_str("</tbody></table></div></details>");
    }
    page.push_str("</body></html>");
    save(&out.join("index.html"), &page)?;
    Ok(s)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deterministic_balanced() {
        for n in 2..=12 {
            let rows = schedule(9, n, 3 * n, 42);
            assert_eq!(rows, schedule(9, n, 3 * n, 42));
            assert_ne!(rows, schedule(9, n, 3 * n, 99));
            for block in rows.chunks(9 * n * n) {
                let mut counts = vec![vec![vec![0; n]; n]; 9];
                for (i, &(_, t, a)) in block.iter().enumerate() {
                    counts[t][a][i % n] += 1
                }
                assert!(counts.into_iter().flatten().flatten().all(|x| x == 1));
            }
        }
    }
}

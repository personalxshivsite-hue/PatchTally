//! Offline audit of a rotating matrix journal and its redundant study files.
//! Never load profiles, execute providers or trust previously rendered reports.
use crate::providers::{lineup, tasks};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fmt::Write;
use std::path::Path;

const SUITE: &str = "js-trace-v1";
const MAX_TOKENS: i64 = 1_000_000_000_000;
const MAX_SAFE: i64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Accepted,
    Failed,
    Incomplete,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Observation {
    status: Status,
    elapsed_ms: Option<i64>,
    tokens: Option<i64>,
}

impl Observation {
    // A stopped agent retains a single failed invocation. Subsequent skips
    // have no attempt and no measured elapsed time.
    fn run(&self) -> Value {
        let attempts = self
            .elapsed_ms
            .map(|_| json!({"costMicros":null,"reviewSeconds":null,"tokens":self.tokens}))
            .into_iter()
            .collect::<Vec<_>>();
        json!({"status":self.status, "attempts":attempts})
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Agent {
    label: String,
    requested: String,
    results: Vec<Observation>,
    accepted: usize,
    failed: usize,
    incomplete: usize,
    total_ms: Option<i64>,
    mean_ms: Option<f64>,
    median_ms: Option<f64>,
    tokens: Option<i64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Effect {
    task: String,
    delta_ms: i64,
    without_task_change_pct: Option<f64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pair {
    candidate: String,
    gains: usize,
    regressions: usize,
    faster: usize,
    slower: usize,
    tied: usize,
    timed_pairs: usize,
    elapsed_change_pct: Option<f64>,
    token_change_pct: Option<f64>,
    largest_effect: Option<Effect>,
}

#[derive(Serialize, Deserialize)]
struct Analysis {
    version: u8,
    suite: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    synthetic: bool,
    assigned: usize,
    calls: usize,
    tasks: Vec<String>,
    agents: Vec<Agent>,
    pairs: Vec<Pair>,
}

fn agent(label: String, requested: String, results: Vec<Observation>) -> Agent {
    let count = |status| results.iter().filter(|r| r.status == status).count();
    let incomplete = count(Status::Incomplete);
    let total = |field: fn(&Observation) -> Option<i64>| -> Option<i64> {
        if incomplete > 0 {
            return None;
        }
        results.iter().map(field).sum()
    };
    let total_ms = total(|r| r.elapsed_ms);
    let median_ms = total_ms.filter(|_| !results.is_empty()).map(|_| {
        let mut times: Vec<_> = results.iter().filter_map(|r| r.elapsed_ms).collect();
        times.sort_unstable();
        let n = times.len();
        (times[(n - 1) / 2] + times[n / 2]) as f64 / 2.
    });
    Agent {
        label,
        requested,
        accepted: count(Status::Accepted),
        failed: count(Status::Failed),
        incomplete,
        total_ms,
        mean_ms: total_ms
            .filter(|_| !results.is_empty())
            .map(|t| t as f64 / results.len() as f64),
        median_ms,
        tokens: total(|r| r.tokens),
        results,
    }
}

fn change(base: Option<i64>, candidate: Option<i64>) -> Option<f64> {
    let base = base.filter(|&x| x != 0)?;
    Some((candidate? - base) as f64 / base as f64 * 100.)
}

fn compare(tasks: &[String], base: &Agent, other: &Agent) -> Pair {
    let mut p = Pair {
        candidate: other.label.clone(),
        gains: 0,
        regressions: 0,
        faster: 0,
        slower: 0,
        tied: 0,
        timed_pairs: 0,
        elapsed_change_pct: change(base.total_ms, other.total_ms),
        token_change_pct: change(base.tokens, other.tokens),
        largest_effect: None,
    };
    for ((a, b), task) in base.results.iter().zip(&other.results).zip(tasks) {
        use Status::*;
        match (a.status, b.status) {
            (Incomplete, _) | (_, Incomplete) => continue,
            (Failed, Accepted) => p.gains += 1,
            (Accepted, Failed) => p.regressions += 1,
            _ => {}
        }
        let (Some(x), Some(y)) = (a.elapsed_ms, b.elapsed_ms) else {
            continue;
        };
        let delta_ms = y - x;
        p.timed_pairs += 1;
        match delta_ms.cmp(&0) {
            std::cmp::Ordering::Less => p.faster += 1,
            std::cmp::Ordering::Greater => p.slower += 1,
            std::cmp::Ordering::Equal => p.tied += 1,
        }
        if let (Some(s), Some(t)) = (base.total_ms, other.total_ms) {
            // Keep the first assigned task on equal absolute gaps.
            if p.largest_effect
                .as_ref()
                .is_none_or(|e| delta_ms.abs() > e.delta_ms.abs())
            {
                p.largest_effect = Some(Effect {
                    task: task.clone(),
                    delta_ms,
                    without_task_change_pct: change(Some(s - x), Some(t - y)),
                });
            }
        }
    }
    p
}

fn task_ids() -> Vec<String> {
    tasks().into_iter().map(|(id, _, _)| id.into()).collect()
}

fn summarize(tasks: Vec<String>, agents: Vec<Agent>, calls: usize, synthetic: bool) -> Value {
    let pairs = agents
        .iter()
        .skip(1)
        .map(|x| compare(&tasks, &agents[0], x))
        .collect();
    json!(Analysis {
        version: 1,
        suite: SUITE.into(),
        synthetic,
        assigned: tasks.len() * agents.len(),
        calls,
        tasks,
        agents,
        pairs
    })
}

pub fn demo() -> Value {
    fn example(label: &str, name: &str, times: [i64; 5], failed: usize, tokens: [i64; 5]) -> Agent {
        let results = times
            .into_iter()
            .enumerate()
            .map(|(i, t)| Observation {
                status: if i == failed {
                    Status::Failed
                } else {
                    Status::Accepted
                },
                elapsed_ms: Some(t),
                tokens: Some(tokens[i]),
            })
            .collect();
        agent(label.into(), name.into(), results)
    }
    let agents = vec![
        example(
            "example-1",
            "Example baseline",
            [4300, 8400, 5120, 2610, 3970],
            2,
            [730, 905, 795, 602, 818],
        ),
        example(
            "example-2",
            "Example candidate",
            [3400, 3800, 4710, 3060, 3270],
            4,
            [689, 728, 809, 649, 725],
        ),
    ];
    summarize(task_ids(), agents, 10, true)
}

fn artifact(dir: &Path, name: &str) -> Result<String, String> {
    let bytes = crate::read_artifact(&dir.join(name))
        .map_err(|_| format!("Missing, changed, or unreadable matrix artifact {name}"))?;
    let text = String::from_utf8(bytes).map_err(|_| format!("Invalid matrix data in {name}"))?;
    Ok(text.strip_prefix('\u{feff}').unwrap_or(&text).to_owned())
}

fn parse(text: &str, name: &str) -> Result<Value, String> {
    // All strings written to matrix evidence are literal ASCII identifiers.
    // Escaped spellings are not emitted by the writer.
    if text.is_ascii() && !text.contains('\\') {
        if let Ok(value) = crate::json(text.as_bytes()) {
            if value.is_object() {
                return Ok(value);
            }
        }
    }
    Err(format!("Invalid matrix data in {name}"))
}

fn check(actual: Value, expected: Value, name: &str) -> Result<(), String> {
    if actual == expected {
        Ok(())
    } else {
        Err(format!("Inconsistent matrix data in {name}"))
    }
}

fn terminal(
    event: &Value,
    provider: &str,
    max_ms: i64,
) -> Option<(Observation, Option<&'static str>)> {
    let elapsed_ms = event["elapsedMs"]
        .as_i64()
        .filter(|t| (0..=max_ms).contains(t))?;
    let tokens = &event["run"]["attempts"][0]["tokens"];
    let tokens = if tokens.is_null() {
        None
    } else {
        if !matches!(provider, "grok" | "codex" | "claude" | "gemini" | "qwen") {
            return None;
        }
        Some(tokens.as_i64().filter(|n| (0..=MAX_TOKENS).contains(n))?)
    };
    let (status, error) = match (event["run"]["status"].as_str()?, &event["error"]) {
        ("accepted", Value::Null) => (Status::Accepted, None),
        ("failed", Value::Null) => (Status::Failed, None),
        ("incomplete", e) if tokens.is_none() && e == "execution" => {
            (Status::Incomplete, Some("execution"))
        }
        ("incomplete", e) if tokens.is_none() && e == "response" => {
            (Status::Incomplete, Some("response"))
        }
        _ => return None,
    };
    Some((
        Observation {
            status,
            elapsed_ms: Some(elapsed_ms),
            tokens,
        },
        error,
    ))
}

pub fn analyze(dir: &Path) -> Result<Value, String> {
    let file = |name: &str| parse(&artifact(dir, name)?, name);
    let plan = file("plan.json")?;
    let names = plan["agents"]
        .as_array()
        .filter(|a| (2..=12).contains(&a.len()))
        .ok_or("Invalid matrix plan")?
        .iter()
        .map(|a| a["requested"].as_str().map(String::from))
        .collect::<Option<Vec<_>>>()
        .ok_or("Invalid matrix plan")?;
    let labels = lineup(&names).map_err(|_| "Invalid matrix plan")?;
    let ids = task_ids();
    let n = labels.len();
    let assigned = n * ids.len();
    let meta: Vec<_> = labels
        .iter()
        .zip(&names)
        .map(|(label, requested)| json!({ "label":label,"requested":requested}))
        .collect();
    check(
        plan,
        json!({"maxCalls":assigned,"agents":meta}),
        "plan.json",
    )?;

    let journal = artifact(dir, "events.jsonl")?;
    let mut lines = journal.lines();
    let mut errors = vec![None; n];
    let mut results = vec![
        vec![
            Observation {
                status: Status::Incomplete,
                elapsed_ms: None,
                tokens: None
            };
            ids.len()
        ];
        n
    ];
    let mut calls = 0;
    for (i, task) in ids.iter().enumerate() {
        for j in 0..n {
            let k = (i + j) % n;
            if errors[k].is_some() {
                continue;
            }
            calls += 1;
            let name = format!("events.jsonl at call {calls}");
            let (Some(start), Some(end)) = (lines.next(), lines.next()) else {
                return Err(format!(
                    "Missing or unresolved call {calls} in events.jsonl"
                ));
            };
            let label = &labels[k];
            check(
                parse(start, &name)?,
                json!({"call":calls,"agent":label,"task":task,"state":"pending"}),
                &name,
            )?;
            let event = parse(end, &name)?;
            let provider = names[k].split('=').next().unwrap_or_default();
            let (obs, error) = terminal(&event, provider, MAX_SAFE / ids.len() as i64)
                .ok_or_else(|| format!("Invalid outcome in {name}"))?;
            let state = if error.is_some() {
                "incomplete"
            } else {
                "finished"
            };
            check(
                event,
                json!({"call":calls,"agent":label,"task":task,"state":state,"error":error,"elapsedMs":obs.elapsed_ms,"run":obs.run()}),
                &name,
            )?;
            results[k][i] = obs;
            errors[k] = error;
        }
    }
    if lines.next().is_some() {
        return Err("Unexpected extra events".into());
    }

    let agents: Vec<_> = labels
        .into_iter()
        .zip(names)
        .zip(results)
        .map(|((label, name), obs)| agent(label, name, obs))
        .collect();
    let counts: Vec<_> = agents
        .iter()
        .zip(errors)
        .map(|(a, error)| {
            json!({"label":a.label,"requested":a.requested,
        "accepted":a.accepted,"failed":a.failed,"incomplete":a.incomplete,"error":error})
        })
        .collect();
    check(
        file("summary.json")?,
        json!({"calls":calls,"assigned":assigned,"agents":counts}),
        "summary.json",
    )?;
    let base = &agents[0];
    for candidate in &agents[1..] {
        let name = format!("{}.json", candidate.label);
        let rows: Vec<_> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                json!({
                    "id":id,
                    "baseline":base.results[i].run(),
                    "candidate":candidate.results[i].run()
                })
            })
            .collect();
        check(
            file(&name)?,
            json!({"version":1,"synthetic":false,"commit":SUITE,"evaluator":"trimmed-exact-v1","environment":"isolated-cwd",
            "baseline":base.label,"candidate":candidate.label,"tasks":rows}),
            &name,
        )?;
    }
    Ok(summarize(ids, agents, calls, false))
}

pub fn render(a: &Value, format: &str) -> Result<String, String> {
    let report: Analysis = serde_json::from_value(a.clone()).map_err(|_| "Invalid analysis")?;
    if report.agents.len() < 2
        || report.pairs.len() + 1 != report.agents.len()
        || report
            .agents
            .iter()
            .any(|x| x.results.len() != report.tasks.len())
    {
        return Err("Invalid analysis".into());
    }
    match format {
        "text" => Ok(text(&report)),
        "html" => html(&report),
        "json" => {
            serde_json::to_string_pretty(&report).map_err(|_| "Could not serialize analysis".into())
        }
        _ => Err("Invalid analysis format".into()),
    }
}

fn text(a: &Analysis) -> String {
    let time =
        |ms: Option<f64>| ms.map_or_else(|| "unknown".into(), |n| format!("{:.3} s", n / 1000.));
    let pct = |n: Option<f64>| {
        n.map_or_else(
            || "unknown".into(),
            |n| format!("{}{n:.2}%", if n > 0. { "+" } else { "" }),
        )
    };
    let mut out = format!(
"PatchTally / {}{} / {} of {} calls made\nFirst agent is the baseline. Names reflect requests.\n",
if a.synthetic { "SYNTHETIC / " } else { "" },
a.suite, a.calls, a.assigned,
);
    for x in &a.agents {
        writeln!(
            out,
            "\n{} · {} · {}/{} passed · {} failed · {} incomplete",
            x.label,
            x.requested,
            x.accepted,
            a.tasks.len(),
            x.failed,
            x.incomplete
        )
        .unwrap();
        writeln!(
            out,
            "  Total {} · median {} · mean {} · tokens {}",
            time(x.total_ms.map(|n| n as f64)),
            time(x.median_ms),
            time(x.mean_ms),
            x.tokens.map_or_else(|| "unknown".into(), |t| t.to_string())
        )
        .unwrap();
    }
    for p in &a.pairs {
        writeln!(
            out,
            "\n{} vs {} · {} gains · {} regressions",
            p.candidate, a.agents[0].label, p.gains, p.regressions
        )
        .unwrap();
        writeln!(
            out,
            "  Elapsed {} · tokens {}",
            pct(p.elapsed_change_pct),
            pct(p.token_change_pct)
        )
        .unwrap();
        writeln!(
            out,
            "  {} timed pairs · {} faster · {} slower · {} tied",
            p.timed_pairs, p.faster, p.slower, p.tied
        )
        .unwrap();
        if let Some(e) = &p.largest_effect {
            writeln!(
                out,
                "  Excluding the largest time gap ({}) · elapsed {}",
                e.task,
                pct(e.without_task_change_pct)
            )
            .unwrap();
        }
    }
    out.push_str("\nSmall JavaScript trace suite only. Cost and review time are unknown.");
    out
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn number(n: f64) -> String {
    let fixed = format!("{:.4}", n.abs());
    let (whole, decimal) = fixed.split_once('.').unwrap();
    let mut out = if n < 0. {
        "-".to_owned()
    } else {
        String::new()
    };
    for (i, c) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i) % 3 == 0 {
            out.push(',')
        }
        out.push(c);
    }
    let decimal = decimal.trim_end_matches('0');
    if !decimal.is_empty() {
        out.push('.');
        out.push_str(decimal)
    }
    out
}

fn count(n: Option<i64>) -> String {
    n.map_or_else(|| "Unknown".into(), |n| number(n as f64))
}
fn seconds(ms: Option<f64>) -> String {
    ms.map_or_else(|| "Unknown".into(), |n| format!("{} s", number(n / 1000.)))
}
fn duration(ms: Option<i64>) -> String {
    seconds(ms.map(|x| x as f64))
}

fn percent(n: Option<f64>) -> String {
    let Some(n) = n else { return "Unknown".into() };
    if n == 0. {
        return "0%".into();
    }
    let sign = if n < 0. { "−" } else { "+" };
    let value = if n.abs() < 0.05 {
        "&lt;0.1".into()
    } else {
        format!("{:.1}", n.abs())
    };
    format!("{sign}{value}%")
}
fn plural(n: usize, word: &str) -> String {
    format!("{n} {word}{}", if n == 1 { "" } else { "s" })
}

fn finding(base: &Agent, other: &Agent, p: &Pair) -> String {
    if base.incomplete + other.incomplete > 0 {
        return "Incomplete run. Compare the recorded observations below.".into();
    }
    let score = match other.accepted.cmp(&base.accepted) {
        std::cmp::Ordering::Equal => "Equal pass counts",
        std::cmp::Ordering::Less => "Fewer tasks passed",
        std::cmp::Ordering::Greater => "More tasks passed",
    };
    if p.regressions > 0 {
        return format!("{score}, {}.", plural(p.regressions, "regression"));
    }
    match p.elapsed_change_pct {
        None => format!("{score}. Time change unknown."),
        Some(0.) => format!("{score}, equal total time."),
        Some(diff) => format!(
            "{score}, <em>{} {} time</em>.",
            percent(Some(diff.abs())).trim_start_matches('+'),
            if diff < 0. { "less" } else { "more" }
        ),
    }
}

fn observation(out: &mut String, x: &Agent, i: usize, max: i64) {
    let obs = &x.results[i];
    let width = 100. * obs.elapsed_ms.unwrap_or(0) as f64 / max.max(1) as f64;
    let (class, verdict) = match obs.status {
        Status::Accepted => ("accepted", "Passed"),
        Status::Failed => ("failed", "Failed"),
        Status::Incomplete => ("incomplete", "Incomplete"),
    };
    writeln!(
        out,
        r#"<div class="row"><b>{}</b>
<span class="track" aria-hidden="true"><i style="width:{width}%"></i></span>
<span>{}</span><span class="{class}">{verdict}</span>
<span>{}<span class="unit"> tokens</span></span></div>"#,
        escape(&x.label),
        duration(obs.elapsed_ms),
        count(obs.tokens)
    )
    .unwrap();
}

fn comparison(out: &mut String, a: &Analysis, i: usize, p: &Pair) {
    let base = &a.agents[0];
    let other = &a.agents[i];
    let max = base
        .results
        .iter()
        .chain(&other.results)
        .filter_map(|r| r.elapsed_ms)
        .max()
        .unwrap_or(0);
    writeln!(
        out,
        r#"<section id="pair-{i}">
<div class="eyebrow">Paired tasks / {i:02}</div>
<h2>{} <small>vs</small> {}</h2>"#,
        escape(&other.requested),
        escape(&base.requested)
    )
    .unwrap();
    if a.pairs.len() > 1 {
        writeln!(out, "<h3>{}</h3>", finding(base, other, p)).unwrap()
    }
    writeln!(
        out,
        r#"<div class="stats">
<div>Correctness<b>{} · {}</b></div>
<div>Observed time<b>{}</b></div>
<div>Reported tokens<b>{}</b></div>
<div>Cost<b>Unknown</b></div></div>"#,
        plural(p.gains, "gain"),
        plural(p.regressions, "regression"),
        percent(p.elapsed_change_pct),
        percent(p.token_change_pct)
    )
    .unwrap();
    if p.timed_pairs == 0 {
        out.push_str("<p>No tasks have timing data for both agents.</p>")
    } else {
        writeln!(
            out,
            "<p>{} was faster on {} of {} timed tasks, slower on {} and tied on {}.</p>",
            escape(&other.label),
            p.faster,
            p.timed_pairs,
            p.slower,
            p.tied
        )
        .unwrap();
    }
    out.push_str("<aside><strong>Sensitivity</strong> ");
    if let Some(e) = &p.largest_effect {
        write!(out,
"Largest absolute time gap on <b>{}</b> ({}{}). Without this task, total time change is <b>{}</b>.",
escape(&e.task),
if e.delta_ms > 0 { "+" } else { "" },
duration(Some(e.delta_ms)),
percent(e.without_task_change_pct),
)
        .unwrap();
    } else {
        out.push_str("Unknown. No largest time gap was reported.")
    }
    writeln!(out,r#"</aside>
<figure><figcaption class="row"><span>Agent</span><span>Elapsed · 0 to {}</span><span>Time</span><span>Result</span><span>Tokens</span></figcaption>"#,if max>0{duration(Some(max))}else{"—".into()}).unwrap();
    for (j, id) in a.tasks.iter().enumerate() {
        writeln!(out, r#"<div class="task"><h4>{}</h4>"#, escape(id)).unwrap();
        observation(out, base, j, max);
        observation(out, other, j, max);
        out.push_str("</div>");
    }
    out.push_str("</figure>");
    if a.pairs.len() > 1 {
        out.push_str(r##"<a href="#summary">Back to summary ↑</a>"##)
    }
    out.push_str("</section>");
}

fn html(a: &Analysis) -> Result<String, String> {
    let base = &a.agents[0];
    let (title, subtitle) = if a.pairs.len() == 1 {
        (
            finding(base, &a.agents[1], &a.pairs[0]),
            format!("{} compared with ", escape(&a.agents[1].requested)),
        )
    } else {
        (
            format!("{} comparisons against one baseline", a.pairs.len()),
            "Baseline · ".into(),
        )
    };
    let mut out = format!(
        r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PatchTally | Paired results</title><style>{CSS}</style></head>
<body><main>
<header><strong>PatchTally</strong><span>JavaScript trace · {}</span></header>
<div class="lead"><div class="eyebrow">{}{} tasks · {} agents · {} calls / {} assigned</div>
<h1>{title}</h1><p>{subtitle}{}</p></div>
<section id="summary"><h2>Run summary</h2>
<table><thead><tr><th>Requested agent</th>"#,
        escape(&a.suite),
        if a.synthetic {
            "Synthetic example · "
        } else {
            ""
        },
        a.tasks.len(),
        a.agents.len(),
        a.calls,
        a.assigned,
        escape(&base.requested)
    );
    let headers = [
        "Passed",
        "Failed",
        "Incomplete",
        "Total time",
        "Mean",
        "Median",
        "Tokens",
    ];
    for h in headers {
        write!(out, "<th>{h}</th>").unwrap()
    }
    out.push_str("</tr></thead><tbody>");
    for (i, x) in a.agents.iter().enumerate() {
        let mut link = escape(&x.requested);
        if i != 0 {
            link = format!(r##"<a href="#pair-{i}">{link} ↓</a>"##)
        }
        write!(
            out,
            r#"<tr><th scope="row">{link} <small>{}{}</small></th>"#,
            escape(&x.label),
            if i == 0 { " · Baseline" } else { "" }
        )
        .unwrap();
        let cells = [
            format!("{} / {}", x.accepted, a.tasks.len()),
            x.failed.to_string(),
            x.incomplete.to_string(),
            duration(x.total_ms),
            seconds(x.mean_ms),
            seconds(x.median_ms),
            count(x.tokens),
        ];
        for (h, v) in headers.into_iter().zip(cells) {
            write!(out, r#"<td data-label="{h}">{v}</td>"#).unwrap();
        }
        out.push_str("</tr>");
    }
    out.push_str("</tbody></table><p>Each task runs at most once per agent. Passes require an exact answer after trimming outer whitespace. Incomplete tasks may include skipped calls.</p></section>");
    for (i, x) in a.agents.iter().enumerate().skip(1) {
        let p = a
            .pairs
            .iter()
            .find(|p| p.candidate == x.label)
            .ok_or("Missing comparison")?;
        comparison(&mut out, a, i, p);
    }
    out.push_str("<footer>");
    if a.synthetic {
        out.push_str("Synthetic example. All times, results and token counts are illustrative.<br>")
    }
    out.push_str("Changes compare candidate totals with baseline totals. Unknown means data is missing or a percentage cannot be calculated. Elapsed time includes local and network overhead. Token accounting can vary by provider. Cost and review time are unknown.<br>
Agent names reflect requests. This small trace suite measures neither repository editing nor general model quality.</footer>
</main></body></html>");
    Ok(out)
}

const CSS: &str = r#"
*{box-sizing:border-box}
body{margin:0;background:#f7f7ef;color:#212e29;font:15px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
main{max-width:1080px;margin:auto;padding:0 4% 40px}
header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;padding:22px 0;font-size:13px}
header strong{font-size:22px;letter-spacing:-1px}
header strong:before{content:"";display:inline-block;width:17px;height:17px;margin-right:10px;background:repeating-linear-gradient(90deg,#146650 0 3px,transparent 3px 5px);transform:skew(-15deg)}
.lead,section{padding:clamp(18px,3vw,34px);border-radius:15px}
.lead{background:#192e28;color:#fff}
.eyebrow,figcaption,thead{font-size:12px;font-weight:650;color:#53675e}
.eyebrow{text-transform:uppercase;letter-spacing:.11em}
.lead .eyebrow,em{color:#d7ef81;font-style:normal}
h1,h2,h3,h4,figure,p{margin:0}
h1,h2{line-height:1.12;letter-spacing:-.04em}
h1{font-size:clamp(31px,4vw,48px);margin:14px 0 10px}
h2{font-size:clamp(23px,3vw,30px);margin:6px 0 20px}
h3{margin-bottom:14px}h3 em,a,.accepted{color:#11684f}
a{text-underline-offset:4px}
section{background:white;border:1px solid #dcdfd5;margin-top:18px}
table{border-collapse:collapse;width:100%;font-size:14px}
td,th{text-align:right;padding:11px 5px;border-bottom:1px solid #e3e6df}
th:first-child{text-align:left;max-width:200px}
small,p,footer,.incomplete{color:#55635d}
small{font-weight:400;letter-spacing:0}
th small{display:block;font-size:13px}
p,footer,aside{font-size:14px;margin-top:16px}
.lead p{color:#eef3ee;font-size:17px;margin:0}
.stats{display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:12px;font-size:13px}
.stats b{display:block;font-size:17px}
aside{padding:14px;background:#edf5ed;border-left:3px solid #26745e;margin-bottom:22px}
aside strong{margin-right:9px}
.row{display:grid;grid-template-columns:16% 1fr 15% 15% 16%;text-align:right;align-items:center;font-size:14px;gap:6px;margin:5px 0}
.row>:first-child,.row>:nth-child(2){text-align:left}
.task{padding:10px 0;border-top:1px solid #dfe5df;break-inside:avoid}
.track{height:11px;background:#eff1eb;border-radius:2px}
i{display:block;height:100%;background:#76837d;border-radius:2px}
.row:last-child i{background:#147259}
.failed{color:#a54225}
.unit{display:none}
@media screen and (max-width:850px){
table,tbody,th{display:block}thead,figcaption.row{display:none}
tr{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:15px}
th:first-child{grid-column:1/-1;max-width:none}
td{text-align:left;border:0;padding:0}
td:before{content:attr(data-label);display:block;font-size:12px;color:#55635d}
.stats{grid-template-columns:1fr 1fr}
.row{grid-template-columns:1fr 1fr 1fr;gap:3px;font-size:13px;margin:10px 0}
.track{grid-row:2;grid-column:1/-1}
.row>:last-child{grid-row:3;grid-column:1/-1;font-size:12px}
.unit{display:inline}
}
@media print{
body{background:white;font-size:9pt;line-height:1.25;print-color-adjust:exact}
header{padding:6px 0}
header strong{font-size:16px}
.lead p{font-size:10pt}
p,footer,aside{margin-top:7px}
aside{margin-bottom:6px;padding:7px}
.row{margin:3px 0}
th small,.eyebrow{font-size:8pt}
tr{break-inside:avoid}
main{max-width:none;padding:0}
.lead,section{padding:10px;margin:0;border:none}
h1{font-size:19pt;margin:6px 0}h2{font-size:14pt;margin:4px 0 7px}
td,th,.task{padding:4px 2px}
table,.row,p,aside,footer,.stats b{font-size:9pt}
section+section+section{break-before:page}
a{color:inherit;text-decoration:none}
.track i{border-top:8px solid #76837d}
.row:last-child i{border-color:#147259}
}"#;

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn paired_metrics_preserve_ties_and_zeroes() {
        let sample = |label: &str, times: [i64; 4], failed: usize| {
            agent(
                label.into(),
                label.into(),
                times
                    .into_iter()
                    .enumerate()
                    .map(|(i, t)| Observation {
                        status: if i == failed {
                            Status::Failed
                        } else {
                            Status::Accepted
                        },
                        elapsed_ms: Some(t),
                        tokens: Some(0),
                    })
                    .collect(),
            )
        };
        let base = sample("base", [20, 2, 8, 3], 0);
        let other = sample("other", [10, 12, 8, 2], 1);
        assert_eq!(base.median_ms, Some(5.5));
        assert_eq!(base.mean_ms, Some(8.25));
        assert_eq!(base.tokens, Some(0));
        let p = compare(
            &["z".into(), "a".into(), "b".into(), "c".into()],
            &base,
            &other,
        );
        assert_eq!(
            (p.gains, p.regressions, p.faster, p.slower, p.tied),
            (1, 1, 2, 1, 1)
        );
        assert_eq!(p.token_change_pct, None);
        let e = p.largest_effect.unwrap();
        assert_eq!(e.task, "z");
        assert_eq!(e.delta_ms, -10);
        assert_eq!(e.without_task_change_pct, Some(9. / 13. * 100.));
    }

    #[test]
    fn demo_and_html_escape() {
        let mut v = demo();
        assert_eq!(v["pairs"][0]["gains"], 1);
        assert_eq!(v["pairs"][0]["regressions"], 1);
        assert!(render(&v, "text").unwrap().contains("SYNTHETIC"));
        assert_eq!(
            crate::json(render(&v, "json").unwrap().as_bytes()).unwrap(),
            v
        );
        v["agents"][1]["requested"] = json!("</style><script>alert(\"x\")</script>&");
        v["agents"][1]["results"][0]["prompt"] = json!("PRIVATE");
        let page = render(&v, "html").unwrap();
        for token in [
            "Synthetic example",
            "Equal pass counts, 1 regression",
            "default-src 'none'",
            "width:100%",
            "&lt;script&gt;alert(&quot;x&quot;)",
            "Cost<b>Unknown",
        ] {
            assert!(page.contains(token), "{token}");
        }
        assert!(!page.contains("<script") && !page.contains("PRIVATE"));
    }

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let save = |name: &str, v: Value| {
            fs::write(dir.path().join(name), format!("\u{feff}{v}\r\n")).unwrap()
        };
        save(
            "plan.json",
            json!({"maxCalls":10,"agents":[{"label":"codex-1","requested":"codex"},{"label":"custom-2","requested":"custom"}]}),
        );
        let good = json!({"status":"accepted","attempts":[{"costMicros":null,"reviewSeconds":null,"tokens":null}]});
        let mut stop = good.clone();
        stop["status"] = json!("incomplete");
        let skip = json!({"status":"incomplete","attempts":[]});
        let ids = task_ids();
        let mut journal = String::from("\u{feff}");
        for (i, (k, task)) in [(0, 0), (1, 0), (1, 1), (0, 1), (0, 2), (0, 3), (0, 4)]
            .into_iter()
            .enumerate()
        {
            let name = ["codex-1", "custom-2"][k];
            let pending = json!({"call":i+1,"agent":name,"task":ids[task],"state":"pending"});
            let end = if i == 2 {
                json!({"call":3,"agent":name,"task":ids[task],"state":"incomplete","elapsedMs":5,"error":"response","run":stop})
            } else {
                json!({"call":i+1,"agent":name,"task":ids[task],"state":"finished","elapsedMs":0,"error":null,"run":good})
            };
            write!(journal, "{pending}\r\n{end}\r\n").unwrap();
        }
        fs::write(dir.path().join("events.jsonl"), journal).unwrap();
        save(
            "summary.json",
            json!({"assigned":10,"calls":7,"agents":[
            {"label":"codex-1","requested":"codex","accepted":5,"failed":0,"incomplete":0,"error":null},
            {"label":"custom-2","requested":"custom","accepted":1,"failed":0,"incomplete":4,"error":"response"}]}),
        );
        let rows=ids.iter().enumerate().map(|(i,id)|json!({"id":id,"baseline":good,"candidate":match i{0=>&good,1=>&stop,_=>&skip}})).collect::<Vec<_>>();
        save(
            "custom-2.json",
            json!({"version":1,"synthetic":false,"commit":"js-trace-v1","environment":"isolated-cwd","evaluator":"trimmed-exact-v1","baseline":"codex-1","candidate":"custom-2","tasks":rows}),
        );
        dir
    }

    #[test]
    fn replay_stopped_custom_agent_without_profile() {
        let tmp = fixture();
        let dir = tmp.path();
        fs::write(dir.join("analysis.json"), "PRIVATE").unwrap();
        let v = analyze(dir).unwrap();
        assert_eq!(v["calls"], 7);
        assert_eq!(v["agents"][1]["results"][1]["elapsedMs"], 5);
        assert!(v["agents"][1]["results"][2]["elapsedMs"].is_null());
        assert!(v["agents"][1]["totalMs"].is_null());
        assert_eq!(v["pairs"][0]["timedPairs"], 1);
        assert_eq!(v["pairs"][0]["tied"], 1);
        let page = render(&v, "html").unwrap();
        assert!(page.contains("Incomplete run") && page.contains("No largest time gap"));
        assert!(!page.contains("PRIVATE"));
    }

    #[test]
    fn reject_tampering_and_unresolved_calls() {
        let tmp = fixture();
        let dir = tmp.path();
        for (file, from, to) in [
            (
                "plan.json",
                r#""maxCalls":10"#,
                r#""maxCalls":10,"maxCalls":10"#,
            ),
            ("plan.json", "codex-1", "../PRIVATE"),
            ("events.jsonl", "custom-2", "codex-1"),
            ("events.jsonl", r#""elapsedMs":0"#, r#""elapsedMs":0.5"#),
            ("events.jsonl", "response", "execution"),
            ("summary.json", r#""calls":7"#, r#""calls":8"#),
            ("custom-2.json", "accepted", "failed"),
            (
                "custom-2.json",
                r#""attempts":[]"#,
                r#""attempts":[{"costMicros":null,"reviewSeconds":null,"tokens":null}]"#,
            ),
        ] {
            let path = dir.join(file);
            let old = fs::read_to_string(&path).unwrap();
            let new = old.replacen(from, to, 1);
            assert_ne!(old, new);
            fs::write(&path, new).unwrap();
            assert!(!analyze(dir).unwrap_err().contains("PRIVATE"));
            fs::write(path, old).unwrap();
        }
        let path = dir.join("events.jsonl");
        let journal = fs::read_to_string(&path).unwrap();
        let mut lines: Vec<_> = journal.lines().collect();
        fs::write(&path, format!("{journal}{{}}\n")).unwrap();
        assert!(analyze(dir).is_err());
        lines.pop();
        fs::write(&path, lines.join("\n")).unwrap();
        assert!(analyze(dir).is_err());
    }

    #[test]
    fn only_metered_providers_have_token_counts() {
        let event =
            json!({"elapsedMs":1,"error":null,"run":{"status":"failed","attempts":[{"tokens":0}]}});
        assert!(terminal(&event, "custom", 5).is_none());
        assert!(terminal(&event, "codex", 5).is_some());
        assert!(terminal(&event, "codex", 0).is_none());
    }
}

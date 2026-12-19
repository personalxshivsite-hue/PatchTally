//! Strict study validation, paired comparisons and offline CLI reports.
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fmt::Write;

// Keep aggregate arithmetic interoperable with JSON consumers using binary64.
const MAX_SAFE: u64 = (1 << 53) - 1;
const METRICS: [(&str, u64); 3] = [
    ("costMicros", 1_000_000_000_000_000),
    ("reviewSeconds", 31_536_000),
    ("tokens", 1_000_000_000_000),
];

fn exact(value: &Value, path: &str, keys: &[&str]) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| format!("{path} must be an object"))?;
    if obj.len() != keys.len() || keys.iter().any(|k| !obj.contains_key(*k)) {
        return Err(format!(
            "{path} must be an object with exactly these keys: {}",
            keys.join(", ")
        ));
    }
    Ok(())
}

fn identifier<'a>(value: &'a Value, path: &str) -> Result<&'a str, String> {
    value
        .as_str()
        .filter(|s| {
            s.len() <= 64
                && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && !s.ends_with('.')
                && !s.contains("..")
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        })
        .ok_or_else(|| format!("{path} must be a safe identifier of 1-64 ASCII characters"))
}

fn array<'a>(value: &'a Value, path: &str, limit: usize) -> Result<&'a [Value], String> {
    let items = value
        .as_array()
        .ok_or_else(|| format!("{path} must be an array"))?;
    if items.len() > limit {
        return Err(format!(
            "{path} must be an array with at most {limit} items"
        ));
    }
    Ok(items)
}

struct Metrics {
    accepted: usize,
    critical: usize,
    incomplete: usize,
    attempts: usize,
    totals: [Option<u64>; 3],
}

impl Metrics {
    fn new() -> Self {
        Self {
            accepted: 0,
            critical: 0,
            incomplete: 0,
            attempts: 0,
            totals: [Some(0); 3],
        }
    }

    fn add_run(&mut self, run: &Value, path: &str, budget: &mut usize) -> Result<Value, String> {
        exact(run, path, &["status", "attempts"])?;
        let status = &run["status"];
        match status.as_str() {
            Some("accepted") => self.accepted += 1,
            Some("critical") => self.critical += 1,
            Some("incomplete") => self.incomplete += 1,
            Some("failed") => (),
            _ => {
                return Err(format!(
                    "{path}.status must be accepted, failed, critical, or incomplete"
                ))
            }
        }
        let attempts = array(&run["attempts"], &format!("{path}.attempts"), 100)?;
        if attempts.is_empty() {
            if status != "incomplete" {
                return Err(format!(
                    "{path}.attempts must be nonempty unless the run is incomplete"
                ));
            }
            self.totals = [None; 3];
        }
        *budget += attempts.len();
        if *budget > 10_000 {
            return Err("study.tasks must be no more than 10000 attempts in total".into());
        }
        self.attempts += attempts.len();
        let mut normalized = Vec::with_capacity(attempts.len());
        for (i, attempt) in attempts.iter().enumerate() {
            let at = format!("{path}.attempts[{i}]");
            exact(attempt, &at, &METRICS.map(|(k, _)| k))?;
            let mut row = json!({});
            for ((key, max), total) in METRICS.into_iter().zip(&mut self.totals) {
                if attempt[key].is_null() {
                    *total = None;
                    row[key] = Value::Null;
                    continue;
                }
                // JSON numbers such as 1.0 and 1e2 are integers in the study schema.
                let n = attempt[key].as_f64()
                    .filter(|v| v.fract()==0.0 && *v>=0.0 && *v<=max as f64)
                    .ok_or_else(||format!("{at}.{key} must be null or a nonnegative safe integer no greater than {max}"))? as u64;
                row[key] = n.into();
                *total = total.map(|sum| sum + n).filter(|sum| *sum <= MAX_SAFE);
            }
            normalized.push(row);
        }
        Ok(json!({"status":status, "attempts":normalized}))
    }

    fn report(&self) -> Value {
        let [cost, review, tokens] = self.totals;
        let per = match (cost, self.accepted as u64) {
            (None, _) | (_, 0) => Value::Null,
            (Some(c), n) if c % n == 0 => json!(c / n),
            (Some(c), n) => json!(c as f64 / n as f64),
        };
        json!({"accepted":self.accepted,"critical":self.critical,"incomplete":self.incomplete,
            "attempts":self.attempts,"costMicros":cost,"reviewSeconds":review,"tokens":tokens,
            "costPerAcceptedMicros":per})
    }
}

fn decision(
    b: &Metrics,
    c: &Metrics,
    regressions: usize,
    verified: bool,
) -> (&'static str, Vec<String>) {
    let mut reasons = Vec::new();
    if c.critical > 0 {
        reasons.push(format!(
            "{} candidate run(s) had critical findings",
            c.critical
        ));
    }
    if regressions > 0 {
        reasons.push(format!(
            "{regressions} baseline-accepted task(s) failed with the candidate"
        ));
    }
    if !reasons.is_empty() {
        return ("reject", reasons);
    }
    if b.incomplete + c.incomplete > 0 {
        reasons.push("one or more runs are incomplete".into());
    }
    if b.totals[..2].contains(&None) || c.totals[..2].contains(&None) {
        reasons.push("cost or review-time measurements are missing or overflowed".into());
    }
    if !reasons.is_empty() {
        return ("inconclusive", reasons);
    }
    if c.accepted < b.accepted {
        reasons.push("candidate accepted fewer tasks than baseline".into());
    }
    if c.accepted == 0 {
        reasons.push("candidate accepted no tasks".into());
    }
    if c.totals[1] > b.totals[1] {
        reasons.push("candidate required more review time than baseline".into());
    }
    if c.totals[0] >= b.totals[0] {
        reasons.push("candidate did not reduce aggregate measured cost".into());
    }
    if reasons.is_empty() {
        reasons.push("candidate costs less with no accepted-task or review-time loss; inspect the paired evidence".into());
        if verified {
            return ("review", reasons);
        }
        reasons.push("review requires provider charges on both sides".into());
    }
    ("inconclusive", reasons)
}

pub fn compare(study: &Value, redact: bool) -> Result<Value, String> {
    let mut keys = vec![
        "version",
        "synthetic",
        "commit",
        "evaluator",
        "environment",
        "baseline",
        "candidate",
        "tasks",
    ];
    if study.get("costBasis").is_some() {
        keys.insert(0, "costBasis");
    }
    exact(study, "study", &keys)?;
    if study["version"].as_f64() != Some(1.0) {
        return Err("study.version must be the number 1".into());
    }
    let synthetic = study["synthetic"]
        .as_bool()
        .ok_or("study.synthetic must be a boolean")?;
    let mut clean = json!({"version":1,"synthetic":synthetic});
    if let Some(basis) = study.get("costBasis") {
        if basis != "provider" && basis != "estimate" {
            return Err("study.costBasis must be provider or estimate".into());
        }
        clean["costBasis"] = basis.clone();
    }
    if study["baseline"] == study["candidate"] {
        return Err("study.candidate must be distinct from baseline".into());
    }
    let tasks = array(&study["tasks"], "study.tasks", 1000)?;
    if tasks.is_empty() {
        return Err("study.tasks must be a nonempty array".into());
    }
    let mut pairs = Vec::with_capacity(tasks.len());
    let mut ids = HashSet::new();
    let (mut b, mut c) = (Metrics::new(), Metrics::new());
    let (mut budget, mut regressions, mut gains) = (0, 0usize, 0usize);
    for (i, task) in tasks.iter().enumerate() {
        let path = format!("study.tasks[{i}]");
        exact(task, &path, &["id", "baseline", "candidate"])?;
        let id = identifier(&task["id"], &format!("{path}.id"))?;
        ids.insert(id);
        let baseline = b.add_run(&task["baseline"], &format!("{path}.baseline"), &mut budget)?;
        let candidate = c.add_run(
            &task["candidate"],
            &format!("{path}.candidate"),
            &mut budget,
        )?;
        match (baseline["status"].as_str(), candidate["status"].as_str()) {
            (Some("accepted"), Some("failed")) => regressions += 1,
            (Some("failed" | "critical"), Some("accepted")) => gains += 1,
            _ => (),
        }
        let label = if redact {
            format!("task-{}", i + 1)
        } else {
            id.to_owned()
        };
        pairs.push(json!({"id":label,"baseline":baseline,"candidate":candidate}));
    }
    if ids.len() != tasks.len() {
        return Err("study.tasks must be tasks with unique ids".into());
    }
    for key in [
        "commit",
        "evaluator",
        "environment",
        "baseline",
        "candidate",
    ] {
        let raw = identifier(&study[key], &format!("study.{key}"))?;
        clean[key] = match (redact, key) {
            (false, _) => raw,
            (true, "baseline" | "candidate") => key,
            _ => "hidden",
        }
        .into();
    }
    clean["tasks"] = Value::Array(pairs);
    let (verdict, reasons) = decision(
        &b,
        &c,
        regressions,
        synthetic || study["costBasis"] == "provider",
    );
    Ok(
        json!({"study":clean,"baseline":b.report(),"candidate":c.report(),"regressions":regressions,"gains":gains,"verdict":verdict,"reasons":reasons}),
    )
}

const ROWS: [(&str, &str, &str); 8] = [
    ("accepted", "Accepted", "Accepted outcomes"),
    ("critical", "Critical", "Critical outcomes"),
    ("incomplete", "Incomplete", "Incomplete outcomes"),
    ("attempts", "Attempts", "Attempts"),
    (
        "costMicros",
        "Cost (USD)",
        "Total cost<span>USD, from recorded micro-units</span>",
    ),
    (
        "costPerAcceptedMicros",
        "Per accepted (USD)",
        "Cost per accepted outcome<span>USD</span>",
    ),
    ("reviewSeconds", "Review (seconds)", "Review time"),
    ("tokens", "Tokens", "Token use"),
];

pub fn render(report: &Value, format: &str) -> Result<String, String> {
    match format {
        "json" => serde_json::to_string_pretty(report).map_err(|e| e.to_string()),
        "html" => Ok(html(report)),
        "text" | "markdown" => Ok(summary(report, format == "markdown")),
        _ => Err("Unsupported output format".into()),
    }
}

fn summary(r: &Value, markdown: bool) -> String {
    let study = &r["study"];
    let header = if markdown { "## " } else { "" };
    let verdict = r["verdict"].as_str().unwrap_or_default().to_uppercase();
    let source = if study["synthetic"] == true {
        "SYNTHETIC"
    } else {
        study["costBasis"].as_str().unwrap_or("unverified basis")
    };
    let mut out = format!("{header}PatchTally / {verdict} / {source}\n\n{} paired tasks · {} regressions · {} gains\n\n", study["tasks"].as_array().map_or(0,Vec::len), r["regressions"],r["gains"]);
    out.push_str("| Measure                   |       Baseline |      Candidate |\n|:--------------------------|---------------:|---------------:|\n");
    for (key, label, _) in ROWS {
        let cell = |side: &str| match r[side][key].as_f64() {
            None => "unknown".to_owned(),
            Some(n) if key.ends_with("Micros") => format!("{:.6}", n / 1e6),
            Some(n) => n.to_string(),
        };
        writeln!(
            out,
            "| {label:<25} | {:>14} | {:>14} |",
            cell("baseline"),
            cell("candidate")
        )
        .unwrap();
    }
    out.push('\n');
    for reason in r["reasons"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        writeln!(out, "- {reason}").unwrap();
    }
    out.push_str("\nDescriptive comparison only. Verify the evidence before rollout.");
    out
}

fn count(n: u64) -> String {
    if n < 1000 {
        n.to_string()
    } else {
        format!("{},{:03}", count(n / 1000), n % 1000)
    }
}

fn money(micros: u64) -> String {
    let fraction = format!("{:06}", micros % 1_000_000);
    let places = fraction.trim_end_matches('0').len().max(2);
    format!("${}.{}", count(micros / 1_000_000), &fraction[..places])
}

fn display(key: &str, value: &Value) -> String {
    let Some(n) = value.as_f64() else {
        return "—".into();
    };
    let n = n.round() as u64;
    match key {
        "costMicros" | "costPerAcceptedMicros" => money(n),
        "reviewSeconds" if n >= 3600 => format!("{}h {:02}m {:02}s", n / 3600, n / 60 % 60, n % 60),
        "reviewSeconds" if n >= 60 => format!("{}m {:02}s", n / 60, n % 60),
        "reviewSeconds" => format!("{n}s"),
        _ => count(n),
    }
}

// Only fixed labels and numeric data enter the HTML, even from an unredacted report.
fn spend(label: &str, run: &Value) -> String {
    let attempts = run["attempts"].as_array().map_or(&[][..], Vec::as_slice);
    let n = attempts.len();
    let suffix = if n == 1 { "attempt" } else { "attempts" };
    let (mut known, mut total) = (0, 0u64);
    for cost in attempts.iter().filter_map(|a| a["costMicros"].as_u64()) {
        known += 1;
        total = total.saturating_add(cost);
    }
    let (kind, value, detail) = if n == 0 {
        ("empty", "No attempts".into(), "No spend recorded".into())
    } else if total > MAX_SAFE {
        (
            "unknown",
            "Unavailable".into(),
            "Cost exceeds numeric precision".into(),
        )
    } else if known == n {
        (
            "known",
            money(total),
            format!("{n} {suffix} · retries included"),
        )
    } else if known == 0 {
        (
            "unknown",
            "Unknown".into(),
            format!("No cost recorded for {n} {suffix}"),
        )
    } else {
        (
            "partial",
            format!("Partial · {}", money(total)),
            format!("Known for {known} of {n} attempts"),
        )
    };
    format!(
        r#"<div class="spend-side spend-{kind}">
    <div class="spend-heading"><strong>{label}</strong><span>{n} {suffix}</span></div>
    <strong class="spend-value">{value}</strong>
    <span class="spend-detail">{detail}</span>
  </div>"#
    )
}

fn status(run: &Value) -> &'static str {
    match run["status"].as_str() {
        Some("accepted") => "Accepted",
        Some("failed") => "Failed",
        Some("critical") => "Critical",
        _ => "Incomplete",
    }
}

fn pair_card(i: usize, pair: &Value) -> String {
    let (b, c) = (&pair["baseline"], &pair["candidate"]);
    let (before, after) = (status(b), status(c));
    let change = if before == after {
        "Unchanged".into()
    } else {
        format!("{before} → {after}")
    };
    let outcome = |label: &str, name: &str| {
        format!(
            r#"<div class="outcome"><span class="outcome-name">{label}</span><span class="status status-{}">{name}</span></div>"#,
            name.to_lowercase()
        )
    };
    format!(
        r#"<article class="pair-card">
    <div class="pair-title"><span>Pair {i:02}</span><span class="pair-change">{change}</span></div>
    <div class="pair-values">
      {}
      <span class="arrow" aria-hidden="true">→</span>
      {}
    </div>
    <div class="pair-spend" aria-label="Task cost across attempts">
      {}
      {}
    </div>
  </article>"#,
        outcome("Baseline", before),
        outcome("Candidate", after),
        spend("Baseline", b),
        spend("Candidate", c)
    )
}

fn cost_change(b: &Value, c: &Value) -> (&'static str, String, String) {
    let (Some(b), Some(c)) = (b.as_u64(), c.as_u64()) else {
        return (
            "unknown",
            "Unavailable".into(),
            "Missing totals · no change inferred".into(),
        );
    };
    let totals = format!("{} baseline → {} candidate", money(b), money(c));
    match c.cmp(&b) {
        std::cmp::Ordering::Equal => ("same", "$0.00".into(), format!("Same spend · {totals}")),
        std::cmp::Ordering::Less => (
            "saving",
            format!("−{}", money(b - c)),
            format!("Candidate cost less · {totals}"),
        ),
        std::cmp::Ordering::Greater => (
            "increase",
            format!("+{}", money(c - b)),
            format!("Candidate cost more · {totals}"),
        ),
    }
}

fn html(r: &Value) -> String {
    let (b, c, study) = (&r["baseline"], &r["candidate"], &r["study"]);
    let tasks = study["tasks"].as_array().map_or(&[][..], Vec::as_slice);
    let n = tasks.len();
    let noun = if n == 1 { "task" } else { "tasks" };
    let basis = if study["synthetic"] == true {
        "Synthetic data"
    } else {
        match study["costBasis"].as_str() {
            Some("provider") => "Reported charges",
            Some("estimate") => "Estimates",
            _ => "Unverified basis",
        }
    };
    let (verdict, description) = match r["verdict"].as_str() {
        Some("reject") => (
            "Reject candidate",
            "The candidate has a blocking regression signal.",
        ),
        Some("review") => ("Human review", "The candidate is ready for a human review."),
        _ => (
            "Inconclusive",
            "The available evidence does not settle the comparison.",
        ),
    };
    let (kind, change, detail) = cost_change(&b["costMicros"], &c["costMicros"]);
    let mut rows = String::new();
    for (key, _, label) in ROWS {
        write!(
            rows,
            r#"
    <div class="ledger-row" role="row">
      <div class="ledger-label" role="cell">{label}</div>
      <div class="ledger-value" role="cell">{}</div>
      <div class="ledger-value candidate-value" role="cell">{}</div>
    </div>"#,
            display(key, &b[key]),
            display(key, &c[key])
        )
        .unwrap();
    }
    let pairs: String = tasks
        .iter()
        .enumerate()
        .map(|(i, t)| pair_card(i + 1, t))
        .collect();
    let before = b["accepted"].as_u64().unwrap_or_default();
    let after = c["accepted"].as_u64().unwrap_or_default();
    let before_price = display("costPerAcceptedMicros", &b["costPerAcceptedMicros"]);
    let after_price = display("costPerAcceptedMicros", &c["costPerAcceptedMicros"]);
    let accepted = count(after);
    let paired = count(n as u64);
    let gains = display("gains", &r["gains"]);
    let regressions = display("regressions", &r["regressions"]);
    const HEAD: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="description" content="A private, paired outcome and cost report from PatchTally.">
  <title>PatchTally — comparison report</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #20201e;
      --muted: #706f69;
      --line: #e6e4dd;
      --paper: #fbfaf7;
      --card: #fff;
      --green: #14765f;
      --green-wash: #e9f5ef;
      --red: #a33e37;
      --red-wash: #fbefed;
      --gold: #8e671d;
      --gold-wash: #faf3df;
      --accent: #d8f06d;
      --shadow: 0 16px 50px rgb(39 37 29 / 7%);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--paper);
      color: var(--ink);
      font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .shell { max-width: 1080px; margin: 0 auto; padding: 28px 28px 64px; }
    .masthead { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 28px; }
    .brand { display: flex; align-items: center; gap: 11px; font-size: 14px; font-weight: 760; letter-spacing: -.03em; }
    .brand-mark { display: grid; width: 30px; height: 30px; place-items: center; border-radius: 9px; background: var(--ink); color: var(--accent); font-size: 17px; font-weight: 850; }
    .private-tag, .synthetic-tag { border: 1px solid var(--line); border-radius: 999px; padding: 6px 10px; color: var(--muted); background: rgb(255 255 255 / 64%); font-size: 11px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; }
    .hero { position: relative; overflow: hidden; border: 1px solid #282925; border-radius: 24px; padding: clamp(26px, 5vw, 54px); background: #252723; color: #faf9f4; box-shadow: var(--shadow); }
    .hero::after { position: absolute; top: -105px; right: -65px; width: 340px; height: 340px; border: 1px solid rgb(216 240 109 / 24%); border-radius: 50%; content: ""; box-shadow: 0 0 0 40px rgb(216 240 109 / 3%), 0 0 0 82px rgb(216 240 109 / 3%); pointer-events: none; }
    .hero-top { position: relative; z-index: 1; display: flex; align-items: flex-start; justify-content: space-between; gap: 26px; }
    .eyebrow { margin: 0 0 14px; color: var(--accent); font-size: 11px; font-weight: 760; letter-spacing: .16em; text-transform: uppercase; }
    h1 { max-width: 620px; margin: 0; font-size: clamp(31px, 5vw, 54px); line-height: 1.02; letter-spacing: -.055em; }
    .hero-copy { max-width: 560px; margin: 15px 0 0; color: #c8c8bf; font-size: 15px; }
    .verdict { flex: 0 0 auto; display: flex; align-items: center; gap: 9px; border: 1px solid rgb(255 255 255 / 15%); border-radius: 999px; padding: 9px 13px; background: rgb(255 255 255 / 6%); color: #f7f5ec; font-size: 12px; font-weight: 690; }
    .verdict-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 12px rgb(216 240 109 / 55%); }
    .hero-foot { position: relative; z-index: 1; display: flex; align-items: center; gap: 10px; margin-top: 31px; color: #b9bab0; font-size: 12px; }
    .hero-foot .synthetic-tag { padding: 4px 8px; border-color: rgb(255 255 255 / 18%); background: transparent; color: #e0dfd5; font-size: 10px; }
    .overview { display: grid; grid-template-columns: 1.15fr .8fr .8fr 1.3fr; gap: 14px; margin: 16px 0 46px; }
    .stat { min-height: 119px; border: 1px solid var(--line); border-radius: 17px; padding: 20px; background: var(--card); }
    .stat.primary { border-color: #d8e2ad; background: #f4f8e8; }
    .stat-label { color: var(--muted); font-size: 12px; font-weight: 620; }
    .stat-value { overflow-wrap:anywhere; margin-top: 10px; font-size: clamp(27px, 4vw, 38px); font-weight: 760; line-height: 1; letter-spacing: -.05em; font-variant-numeric: tabular-nums; }
    .denominator { color: #75776c; font-size: .48em; font-weight: 600; }
    .stat-detail { margin-top: 8px; color: var(--muted); font-size: 12px; }
    .cost-stat { border-color: #d8e2ad; background: #f4f8e8; }
    .cost-stat.increase { border-color: #e6c8c3; background: #fcf3f1; }
    .cost-stat.increase .stat-value { color: var(--red); }
    .cost-stat.saving .stat-value { color: var(--green); }
    .cost-stat.same .stat-value, .cost-stat.unknown .stat-value { font-size: clamp(22px, 3.2vw, 31px); }
    .section-head { display: flex; align-items: end; justify-content: space-between; gap: 18px; margin: 0 0 16px; }
    .section-kicker { margin: 0 0 5px; color: var(--muted); font-size: 10px; font-weight: 760; letter-spacing: .14em; text-transform: uppercase; }
    h2 { margin: 0; font-size: 24px; letter-spacing: -.04em; }
    .section-note { color: var(--muted); font-size: 12px; }
    .ledger { overflow: hidden; border: 1px solid var(--line); border-radius: 17px; background: var(--card); }
    .ledger-head, .ledger-row { display: grid; grid-template-columns: minmax(170px, 1.6fr) 1fr 1fr; align-items: center; gap: 20px; padding: 13px 20px; }
    .ledger-head { border-bottom: 1px solid var(--line); background: #f5f4f0; color: var(--muted); font-size: 10px; font-weight: 750; letter-spacing: .11em; text-transform: uppercase; }
    .ledger-row { min-height: 54px; border-bottom: 1px solid #f0efeb; font-size: 13px; }
    .ledger-row:last-child { border-bottom: 0; }
    .ledger-label { font-weight: 620; }
    .ledger-label span { display: block; margin-top: 2px; color: var(--muted); font-size: 10px; font-weight: 450; }
    .ledger-value { overflow-wrap:anywhere; min-width:0; color: #5d5c56; font-variant-numeric: tabular-nums; }
    .candidate-value { color: var(--ink); font-weight: 700; }
    .paired { margin-top: 46px; }
    .pair-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; }
    .pair-card { min-width: 0; border: 1px solid var(--line); border-radius: 15px; padding: 16px 18px; background: var(--card); }
    .pair-title { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 14px; color: var(--muted); font-size: 11px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; }
    .pair-change { color: var(--ink); letter-spacing: 0; text-transform: none; }
    .pair-values { display: grid; grid-template-columns: 1fr 24px 1fr; align-items: center; gap: 9px; }
    .pair-spend { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; margin-top: 15px; border-top: 1px solid #efeee9; padding-top: 12px; }
    .spend-side { min-width: 0; }
    .spend-heading { display: flex; justify-content: space-between; gap: 5px; color: var(--muted); font-size: 10px; }
    .spend-heading span { text-align: right; }
    .spend-value { display: block; overflow-wrap: anywhere; margin-top: 4px; font-size: 13px; font-weight: 740; font-variant-numeric: tabular-nums; }
    .spend-detail { display: block; margin-top: 2px; color: var(--muted); font-size: 10px; }
    .spend-partial .spend-value, .spend-unknown .spend-value { color: var(--gold); }
    .spend-empty .spend-value { color: var(--muted); }
    .outcome { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
    .outcome-name { overflow: hidden; color: var(--muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
    .status { border-radius: 999px; padding: 4px 8px; font-size: 10px; font-weight: 730; text-transform: capitalize; white-space: nowrap; }
    .status-accepted { background: var(--green-wash); color: var(--green); }
    .status-failed, .status-critical { background: var(--red-wash); color: var(--red); }
    .status-incomplete { background: var(--gold-wash); color: var(--gold); }
    .arrow { color: #aaa9a2; text-align: center; }
    .empty-state { border: 1px dashed #d4d2c9; border-radius: 15px; padding: 28px; color: var(--muted); text-align: center; }
    .decision { display: grid; grid-template-columns: auto 1fr; gap: 15px; align-items: start; margin-top: 34px; border-top: 1px solid var(--line); padding-top: 22px; }
    .decision-mark { display: grid; width: 34px; height: 34px; place-items: center; border-radius: 11px; background: #eeede8; color: #53534e; font-size: 15px; font-weight: 800; }
    .decision h2 { font-size: 16px; letter-spacing: -.02em; }
    .decision p { margin: 4px 0 0; color: var(--muted); font-size: 13px; }
    footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-top: 42px; color: #8a8982; font-size: 11px; }
    @media (max-width: 700px) {
      .shell { padding: 18px 15px 42px; }
      .masthead { margin-bottom: 17px; }
      .hero { border-radius: 19px; }
      .hero-top { display: block; }
      .verdict { display: inline-flex; margin-top: 19px; }
      .overview { grid-template-columns: 1fr 1fr; gap: 9px; margin-bottom: 36px; }
      .stat { min-height: 98px; padding: 15px; }
      .stat.primary { grid-column: 1 / -1; }
      .ledger-head, .ledger-row { grid-template-columns: minmax(120px, 1.4fr) .8fr .8fr; gap: 9px; padding-right: 12px; padding-left: 12px; }
      .ledger-head { font-size: 9px; }
      .ledger-row { font-size: 11px; }
      .ledger-label span { font-size: 9px; }
      .section-head { align-items: start; flex-direction: column; gap: 5px; }
      .pair-list { grid-template-columns: 1fr; }
      .pair-values { grid-template-columns: 1fr 18px 1fr; gap: 5px; }
      .pair-spend { gap: 7px; }
    }
    @media (max-width: 390px) {
      .pair-spend { grid-template-columns: 1fr; }
      .spend-side + .spend-side { border-top: 1px dashed var(--line); padding-top: 8px; }
    }
    @media print {
      body { background: #fff; }
      .shell { max-width: none; padding: 0; }
      .hero, .stat, .ledger, .pair-card { box-shadow: none; break-inside: avoid; }
      .hero { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    }
  </style>
</head>
"#;
    format!(
        r#"{HEAD}<body>
  <main class="shell">
    <header class="masthead">
      <div class="brand"><span class="brand-mark" aria-hidden="true">P</span><span>PatchTally</span></div>
      <div class="private-tag">Private view · identifiers omitted</div>
    </header>

    <section class="hero" aria-labelledby="report-title">
      <div class="hero-top">
        <div>
          <p class="eyebrow">Paired evaluation report</p>
          <h1 id="report-title">{before} → {after} accepted</h1>
          <p class="hero-copy">Cost per accepted fix went from {before_price} to {after_price}. A dash indicates missing evidence or no accepted fixes.</p>
        </div>
        <div class="verdict"><span class="verdict-dot" aria-hidden="true"></span>{verdict}</div>
      </div>
      <div class="hero-foot">{n} paired {noun} <span aria-hidden="true">·</span> <span class="synthetic-tag">{basis}</span></div>
    </section>

    <section class="overview" aria-label="Outcome summary">
      <article class="stat primary">
        <div class="stat-label">Candidate accepted</div>
        <div class="stat-value">{accepted}<span class="denominator"> / {paired}</span></div>
        <div class="stat-detail">Accepted paired outcomes</div>
      </article>
      <article class="stat">
        <div class="stat-label">Improvements</div>
        <div class="stat-value">{gains}</div>
        <div class="stat-detail">Reported task gains</div>
      </article>
      <article class="stat">
        <div class="stat-label">Regressions</div>
        <div class="stat-value">{regressions}</div>
        <div class="stat-detail">Reported task regressions</div>
      </article>
      <article class="stat cost-stat {kind}">
        <div class="stat-label">Total cost change</div>
        <div class="stat-value">{change}</div>
        <div class="stat-detail">{detail}</div>
      </article>
    </section>

    <section aria-labelledby="accounting-title">
      <div class="section-head">
        <div><p class="section-kicker">Resource accounting</p><h2 id="accounting-title">Totals across attempts</h2></div>
        <div class="section-note">Baseline and candidate totals · retries included</div>
      </div>
      <div class="ledger" role="table" aria-label="Baseline and candidate accounting">
        <div class="ledger-head" role="row"><div role="columnheader">Measure</div><div role="columnheader">Baseline</div><div role="columnheader">Candidate</div></div>
        {rows}
      </div>
    </section>

    <section class="paired" aria-labelledby="paired-title">
      <div class="section-head">
        <div><p class="section-kicker">Task by task</p><h2 id="paired-title">Outcomes, paired.</h2></div>
        <div class="section-note">Per-side spend sums every attempt, including retries</div>
      </div>
      <div class="pair-list">{pairs}</div>
    </section>

    <section class="decision" aria-label="Decision summary">
      <div class="decision-mark" aria-hidden="true">✓</div>
      <div><h2>Decision snapshot</h2><p>{description} Free-text notes and source identifiers are omitted from this privacy-conscious export.</p></div>
    </section>
    <footer><span>PatchTally · paired evaluation</span><span>Self-contained report · no scripts · no external assets</span></footer>
  </main>
</body>
</html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn study() -> Value {
        json!({
            "version":1,"synthetic":false,"costBasis":"provider",
            "commit":"sensitive-commit","evaluator":"sensitive-grader",
            "environment":"sensitive-host","baseline":"sensitive-a","candidate":"sensitive-b",
            "tasks":[{"id":"sensitive-task",
                "baseline":{"status":"accepted","attempts":[{"costMicros":750000,"reviewSeconds":3723,"tokens":1}]},
                "candidate":{"status":"accepted","attempts":[{"costMicros":250000,"reviewSeconds":10,"tokens":null}]}
            }]
        })
    }

    #[test]
    fn review_requires_reliable_charges_but_tokens_are_optional() {
        let mut s = study();
        let r = compare(&s, false).unwrap();
        assert_eq!(r["study"], s);
        assert_eq!(r["verdict"], "review");
        assert!(r["candidate"]["tokens"].is_null());
        s["costBasis"] = json!("estimate");
        let r = compare(&s, false).unwrap();
        assert_eq!(r["verdict"], "inconclusive");
        assert_eq!(
            r["reasons"][1],
            "review requires provider charges on both sides"
        );
        s["synthetic"] = json!(true);
        assert_eq!(compare(&s, false).unwrap()["verdict"], "review");
    }

    #[test]
    fn critical_and_regressed_pairs_block_even_when_measurements_are_missing() {
        let mut s = study();
        let mut second = s["tasks"][0].clone();
        second["id"] = json!("second");
        second["candidate"]["status"] = json!("critical");
        s["tasks"].as_array_mut().unwrap().push(second);
        s["tasks"][0]["candidate"]["status"] = json!("failed");
        s["tasks"][0]["candidate"]["attempts"][0]["reviewSeconds"] = Value::Null;
        let r = compare(&s, true).unwrap();
        assert_eq!(r["verdict"], "reject");
        assert_eq!(r["regressions"], 1);
        assert_eq!(r["reasons"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn missing_attempts_and_partial_costs_stay_unknown() {
        let mut s = study();
        s["tasks"][0]["baseline"] = json!({"status":"incomplete","attempts":[]});
        s["tasks"][0]["candidate"]["attempts"]
            .as_array_mut()
            .unwrap()
            .push(json!({"costMicros":null,"reviewSeconds":5,"tokens":0}));
        let r = compare(&s, true).unwrap();
        assert_eq!(r["verdict"], "inconclusive");
        assert_eq!(r["gains"], 0);
        assert_eq!(r["candidate"]["attempts"], 2);
        assert_eq!(r["candidate"]["reviewSeconds"], 15);
        assert!(r["baseline"]["reviewSeconds"].is_null());
        assert!(r["candidate"]["costMicros"].is_null());
        let page = html(&r);
        assert!(page.contains("Partial · $0.25"));
        assert!(page.contains("No attempts"));
    }

    #[test]
    fn aggregate_overflow_does_not_discard_other_metrics() {
        let mut s = study();
        let row = json!({"costMicros":1e15,"reviewSeconds":5.0,"tokens":0});
        s["tasks"][0]["candidate"]["attempts"] = Value::Array(vec![row; 10]);
        let r = compare(&s, true).unwrap();
        assert_eq!(r["verdict"], "inconclusive");
        assert!(r["candidate"]["costMicros"].is_null());
        assert_eq!(r["candidate"]["reviewSeconds"], 50);
        assert!(html(&r).contains("Cost exceeds numeric precision"));
    }

    #[test]
    fn identifiers_and_unknown_fields_are_checked_before_masking() {
        let mut s = study();
        s["tasks"][0]["id"] = json!("private..id");
        assert!(compare(&s, true).unwrap_err().contains("study.tasks[0].id"));
        let mut s = study();
        let duplicate = s["tasks"][0].clone();
        s["tasks"].as_array_mut().unwrap().push(duplicate);
        assert!(compare(&s, true).unwrap_err().contains("unique ids"));
        let mut s = study();
        s["tasks"][0]["baseline"]["attempts"][0]["private"] = json!("secret");
        let error = compare(&s, true).unwrap_err();
        assert!(error.contains("exactly these keys"));
        assert!(!error.contains("private"));
    }

    #[test]
    fn budget_is_shared_across_both_sides_and_all_tasks() {
        let mut s = study();
        let mut tasks = Vec::new();
        for i in 0..51 {
            let mut pair = s["tasks"][0].clone();
            pair["id"] = json!(format!("task-{i}"));
            for side in ["baseline", "candidate"] {
                pair[side]["attempts"] = Value::Array(vec![pair[side]["attempts"][0].clone(); 100]);
            }
            tasks.push(pair);
        }
        s["tasks"] = Value::Array(tasks);
        assert!(compare(&s, true).unwrap_err().contains("10000 attempts"));
    }

    #[test]
    fn reports_do_not_expose_input_identifiers() {
        let r = compare(&study(), true).unwrap();
        assert_eq!(r["study"]["tasks"][0]["id"], "task-1");
        assert_eq!(r["study"]["commit"], "hidden");
        for format in ["text", "markdown", "json", "html"] {
            assert!(!render(&r, format).unwrap().contains("sensitive-"));
        }
        let page = html(&compare(&study(), false).unwrap());
        assert!(page.contains("1h 02m 03s"));
        assert!(page.contains("default-src 'none'"));
        assert!(!page.contains("<script"));
        assert!(!page.contains("sensitive-commit"));
    }
}

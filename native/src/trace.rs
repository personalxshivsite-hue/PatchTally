//! Legacy trace matrix, repeated trace trials and the two-policy Codex plan.
use crate::{
    analysis, compare,
    io_util::{create, pretty, save, write},
    policy, process, providers, trials,
};
use serde_json::{json, Value};
use std::{path::Path, time::Instant};
type Result<T> = std::result::Result<T, String>;

fn dispatch(
    name: &str,
    prompt: &str,
    custom: Option<&Value>,
    effort: Option<&str>,
) -> std::result::Result<(String, Option<u64>), &'static str> {
    let (mut cmd, bytes) =
        providers::build(name, &format!("Use no tools. {prompt}"), custom, effort)
            .map_err(|_| "execution")?;
    let cwd = tempfile::tempdir().map_err(|_| "execution")?;
    let (code, output) =
        process::run(cmd.current_dir(cwd.path()), &bytes, 90).map_err(|_| "execution")?;
    if code != 0 {
        return Err("execution");
    }
    let text = std::str::from_utf8(&output).map_err(|_| "response")?;
    let (answer, tokens) = providers::parse(name, text).map_err(|_| "response")?;
    if providers::trim(&answer).is_empty() {
        return Err("response");
    }
    Ok((answer, tokens.filter(|x| *x <= 1_000_000_000_000)))
}
fn outcome(status: &str, tokens: Option<u64>) -> Value {
    json!({"status":status,"attempts":[{"tokens":tokens,"reviewSeconds":null,"costMicros":null}]})
}
fn empty() -> Value {
    json!({"status":"incomplete","attempts":[]})
}
pub fn matrix(
    spec: &str,
    out: &Path,
    cap: usize,
    custom: Option<&Value>,
    repeat: Option<(usize, u64)>,
) -> Result<Value> {
    let names: Vec<String> = spec.split(',').map(str::to_owned).collect();
    let labels = providers::lineup(&names)?;
    let n = names.len();
    let tasks = providers::tasks();
    let (rounds, seed) = repeat.unwrap_or((1, 0));
    if rounds == 0 || cap > 10000 || rounds.checked_mul(n * tasks.len()) != Some(cap) {
        return Err("Authorize exactly agents × tasks × rounds calls (limit 10000)".into());
    }
    if names.iter().any(|s| s == "custom") != custom.is_some() {
        return Err("Use exactly one profile with custom".into());
    }
    for name in &names {
        for (_, prompt, _) in &tasks {
            let _ = providers::build(name, &format!("Use no tools. {prompt}"), custom, None)?;
        }
    }
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(out)
        .map_err(|_| "Expected a new output directory")?;
    let meta: Vec<_> = names
        .iter()
        .zip(&labels)
        .map(|(name, label)| json!({"label":label,"requested":name}))
        .collect();
    let mut plan = json!({"maxCalls":cap,"agents":meta});
    let mut order = vec![];
    if repeat.is_some() {
        plan["seed"] = json!(seed);
        plan["repeats"] = json!(rounds);
        order = trials::schedule(tasks.len(), n, rounds, seed);
    } else {
        for i in 0..tasks.len() {
            for j in 0..n {
                order.push((0, i, (i + j) % n))
            }
        }
    }
    save(&out.join("plan.json"), &pretty(&plan))?;
    let mut journal = create(&out.join("events.jsonl"))?;
    let mut runs = vec![vec![empty(); tasks.len()]; n];
    let mut errors = vec![None; n];
    let mut rows = vec![];
    let mut calls = 0;
    for (round, i, a) in order {
        let (task, prompt, expected) = tasks[i];
        let mut row = json!({"agent":labels[a],"task":task,"round":round,"elapsedMs":null,"status":"incomplete","tokens":null});
        if errors[a].is_some() {
            row["reason"] = json!("skipped");
            rows.push(row);
            continue;
        }
        calls += 1;
        let mut event = json!({"call":calls,"agent":labels[a],"task":task,"state":"pending"});
        if repeat.is_some() {
            event["round"] = json!(round)
        }
        write(&mut journal, &event.to_string())?;
        let start = Instant::now();
        let (status, tokens) = match dispatch(&names[a], prompt, custom, None) {
            Ok((answer, tokens)) => (
                if providers::trim(&answer) == expected {
                    "accepted"
                } else {
                    "failed"
                },
                tokens,
            ),
            Err(e) => {
                errors[a] = Some(e);
                ("incomplete", None)
            }
        };
        let elapsed = start.elapsed().as_millis();
        runs[a][i] = outcome(status, tokens);
        event["state"] = json!(if errors[a].is_some() {
            "incomplete"
        } else {
            "finished"
        });
        event["error"] = json!(errors[a]);
        event["elapsedMs"] = json!(elapsed);
        event["run"] = runs[a][i].clone();
        write(&mut journal, &event.to_string())?;
        row["elapsedMs"] = json!(elapsed);
        row["status"] = json!(status);
        row["tokens"] = json!(tokens);
        row["reason"] = json!(errors[a]);
        row["call"] = json!(calls);
        rows.push(row);
    }
    drop(journal);
    if repeat.is_some() {
        let data = json!({"version":1,"commit":"js-trace-v1","seed":seed,"repeats":rounds,"calls":calls,"tasks":tasks.iter().map(|t|t.0).collect::<Vec<_>>(),"agents":labels,"trials":rows});
        save(&out.join("results.json"), &pretty(&data))?;
        return trials::finish(out, &data);
    }
    let mut links = String::new();
    for a in 1..n {
        let pairs: Vec<_> = tasks
            .iter()
            .enumerate()
            .map(|(i, t)| json!({"id":t.0,"baseline":runs[0][i],"candidate":runs[a][i]}))
            .collect();
        let study = json!({"version":1,"synthetic":false,"commit":"js-trace-v1","environment":"isolated-cwd","evaluator":"trimmed-exact-v1","baseline":labels[0],"candidate":labels[a],"tasks":pairs});
        let report = compare::compare(&study, false)?;
        save(&out.join(format!("{}.json", labels[a])), &pretty(&study))?;
        save(
            &out.join(format!("{}.html", labels[a])),
            &compare::render(&report, "html")?,
        )?;
        links.push_str(&format!(
            r#"<a href="{0}.html">{0} comparison</a> "#,
            labels[a]
        ));
    }
    let agents: Vec<_> = meta
        .into_iter()
        .enumerate()
        .map(|(a, mut entry)| {
            for status in ["accepted", "failed", "incomplete"] {
                entry[status] = json!(runs[a].iter().filter(|x| x["status"] == status).count());
            }
            entry["error"] = json!(errors[a]);
            entry
        })
        .collect();
    let result = json!({"calls":calls,"assigned":cap,"agents":agents});
    save(&out.join("summary.json"), &pretty(&result))?;
    let audit = analysis::analyze(out)?;
    save(&out.join("analysis.json"), &pretty(&audit))?;
    let page = analysis::render(&audit, "html")?;
    save(&out.join("analysis.html"), &page)?;
    save(
        &out.join("index.html"),
        &page.replace("</main>", &format!("<nav>{links}</nav></main>")),
    )?;
    Ok(result)
}

pub fn codex(plan: &Value, out: &Path) -> Result<Value> {
    if plan.as_object().map(|obj| obj.len()) != Some(3)
        || plan["maxCalls"] != 10
        || !plan.as_object().unwrap().contains_key("baseline")
        || !plan.as_object().unwrap().contains_key("candidate")
    {
        return Err("Expected two policies and maxCalls 10".into());
    }
    let p = [
        policy::route(&plan["baseline"])?,
        policy::route(&plan["candidate"])?,
    ];
    if p[0] == p[1] {
        return Err("Expected two distinct policies".into());
    }
    let labels = p.each_ref().map(|x| {
        format!(
            "{}-{}",
            x["model"].as_str().unwrap(),
            x["effort"].as_str().unwrap()
        )
    });
    let tasks = providers::tasks();
    let mut study = json!({"version":1,"synthetic":false,"commit":"js-trace-v1","environment":"codex-exec-ephemeral","evaluator":"exact-v1","baseline":labels[0],"candidate":labels[1],"tasks":tasks.iter().map(|t|json!({"id":t.0,"baseline":empty(),"candidate":empty()})).collect::<Vec<_>>()});
    let mut writer = create(out)?;
    let mut log_path = out.as_os_str().to_owned();
    log_path.push(".events.jsonl");
    let mut log = create(Path::new(&log_path))?;
    let mut calls = 0;
    let mut failed = false;
    'outer: for (i, (id, prompt, expected)) in tasks.iter().enumerate() {
        for a in [i % 2, 1 - i % 2] {
            calls += 1;
            let arm = ["baseline", "candidate"][a];
            let mut event = json!({"call":calls,"arm":arm,"task":id,"state":"pending"});
            write(&mut log, &event.to_string())?;
            let name = format!("codex={}", p[a]["model"].as_str().unwrap());
            let result = match dispatch(&name, prompt, None, p[a]["effort"].as_str()) {
                Ok((answer, tokens)) => outcome(
                    if answer == *expected {
                        "accepted"
                    } else {
                        "failed"
                    },
                    tokens,
                ),
                Err(_) => {
                    failed = true;
                    outcome("incomplete", None)
                }
            };
            study["tasks"][i][arm] = result.clone();
            event["state"] = json!(if failed { "incomplete" } else { "finished" });
            if !failed {
                event["run"] = result
            }
            write(&mut log, &event.to_string())?;
            if failed {
                break 'outer;
            }
        }
    }
    write(&mut writer, &pretty(&study))?;
    Ok(json!({"calls":calls,"failed":failed}))
}

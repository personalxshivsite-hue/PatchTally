//! Offline deterministic editor. All usage and charges are synthetic.
use std::{env, fs, io, path::Path};

fn main() {
    let agent = env::args().nth(1).unwrap();
    let task = io::read_to_string(io::stdin()).unwrap();
    let round = env::var("PATCHTALLY_ROUND").unwrap();
    let id = env::var("PATCHTALLY_TRIAL_ID").unwrap();
    assert!(!Path::new(".git").exists());
    let operator = match (agent.as_str(), task.as_str(), round.as_str()) {
        ("baseline", "sum", _) | ("candidate", "sum", "1") => "+",
        ("candidate", "product", _) => "*",
        _ => "-",
    };
    let file = format!("{task}.rs");
    let src = fs::read_to_string(&file).unwrap();
    assert!(src.contains("{ 0 }"));
    fs::write(file, src.replace("{ 0 }", &format!("{{ a {operator} b }}"))).unwrap();
    println!(
        r#"{{"requestId":"synthetic-{id}","inputTokens":11,"outputTokens":3,"estimatedCostMicros":17}}"#
    );
}

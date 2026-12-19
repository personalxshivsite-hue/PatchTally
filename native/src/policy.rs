//! Deterministic task routing, batch planning and durable local admission.
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Map, Value};
use std::{collections::HashSet, fs::OpenOptions, time::Duration};

const TASKS: &[&str] = &[
    "exploration",
    "routine",
    "implementation",
    "complex",
    "architecture",
];
const MAX_SAFE: i64 = (1 << 53) - 1;

fn route_record<'a>(
    input: &'a Value,
    label: &str,
    keys: &[&str],
) -> Result<&'a Map<String, Value>, String> {
    let obj = input
        .as_object()
        .ok_or_else(|| format!("{label} must be a plain object"))?;
    if obj.keys().any(|k| !keys.contains(&k.as_str())) {
        return Err(format!("{label} contains an unsupported key"));
    }
    Ok(obj)
}

pub fn route(v: &Value) -> Result<Value, String> {
    let input = route_record(v, "input", &["taskClass", "rules"])?;
    let class = input
        .get("taskClass")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let mut selected = match class {
        "exploration" | "routine" => ("gpt-6-luna", "high"),
        "implementation" => ("gpt-6-sol", "high"),
        "complex" => ("gpt-6-astra", "high"),
        "architecture" => ("gpt-6-astra", "xhigh"),
        _ => return Err("input.taskClass is not supported".into()),
    };
    if let Some(rules) = input.get("rules") {
        // Validate every override, including the ones this call won't use.
        for (key, rule) in route_record(rules, "input.rules", TASKS)? {
            let label = format!("input.rules.{key}");
            route_record(rule, &label, &["model", "effort"])?;
            let model = match rule["model"].as_str() {
                Some(m @ ("gpt-6-luna" | "gpt-6-sol" | "gpt-6-astra")) => m,
                _ => return Err(format!("{label}.model is not allowlisted")),
            };
            let effort = match rule["effort"].as_str() {
                Some(e @ ("high" | "xhigh")) => e,
                _ => return Err(format!("{label}.effort is not allowlisted")),
            };
            if key == class {
                selected = (model, effort);
            }
        }
    }
    Ok(json!({"model":selected.0,"effort":selected.1}))
}

fn exact_record(v: &Value, path: &str, keys: &[&str]) -> Result<(), String> {
    let obj = v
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

fn micros(v: &Value, path: &str) -> Result<i64, String> {
    // Match Number.isSafeInteger, including integral JSON decimals and exponents.
    v.as_f64()
        .filter(|n| (0.0..=MAX_SAFE as f64).contains(n) && n.fract() == 0.0)
        .map(|n| n as i64)
        .ok_or_else(|| format!("{path} must be a nonnegative safe integer number of micro-USD"))
}

fn commitment(v: &Value, path: &str) -> Result<Option<i64>, String> {
    (!v.is_null()).then(|| micros(v, path)).transpose()
}

fn dispatch_id(id: &str) -> bool {
    id.len() <= 64
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

pub fn budget(v: &Value) -> Result<Value, String> {
    exact_record(
        v,
        "budget",
        &["capMicros", "settledMicros", "pendingMicros", "items"],
    )?;
    let cap = micros(&v["capMicros"], "budget.capMicros")?;
    let settled = commitment(&v["settledMicros"], "budget.settledMicros")?;
    let pending = commitment(&v["pendingMicros"], "budget.pendingMicros")?;
    let raw = v["items"]
        .as_array()
        .ok_or("budget.items must be an array")?;
    if raw.len() > 10_000 {
        return Err("budget.items must be an array with at most 10000 items".into());
    }
    let mut items = Vec::with_capacity(raw.len());
    for (index, item) in raw.iter().enumerate() {
        let path = format!("budget.items[{index}]");
        exact_record(item, &path, &["id", "upperBoundMicros"])?;
        let id = item["id"]
            .as_str()
            .filter(|s| dispatch_id(s) && !s.ends_with('.') && !s.contains(".."))
            .ok_or_else(|| {
                format!("{path}.id must be a safe identifier of 1-64 ASCII characters")
            })?;
        let bound = commitment(
            &item["upperBoundMicros"],
            &format!("{path}.upperBoundMicros"),
        )?;
        items.push((id, bound));
    }
    let mut seen = HashSet::new();
    if items.iter().any(|(id, _)| !seen.insert(*id)) {
        return Err("budget.items must be items with unique ids".into());
    }

    // Two safe integers always fit i64. Suppress unrepresentable totals on output.
    let total = settled.zip(pending).map(|(s, p)| s + p);
    let committed = total.filter(|&n| n <= MAX_SAFE);
    let (status, mut remaining, block) = match total {
        None => ("blocked", None, "unknown_commitments"),
        Some(n) if n > cap => ("over_cap", None, "commitments_over_cap"),
        Some(n) => ("ready", Some(cap - n), ""),
    };
    let mut dispatch = Vec::new();
    let mut held = Vec::new();
    let mut planned = 0;
    for (id, bound) in items {
        let reason = match (&mut remaining, bound) {
            (None, _) => block,
            (_, None) => "missing_upper_bound",
            (Some(left), Some(n)) if n <= *left => {
                *left -= n;
                planned += n;
                dispatch.push(json!({"id":id, "upperBoundMicros":n}));
                continue;
            }
            _ => "cap_exceeded",
        };
        held.push(json!({"id":id, "reason":reason}));
    }
    Ok(json!({
        "status":status, "capMicros":cap, "settledMicros":settled, "pendingMicros":pending,
        "committedMicros":committed, "plannedMicros":planned, "upperBoundMicros":committed.map(|n| n+planned),
        "remainingMicros":remaining, "dispatch":dispatch, "held":held
    }))
}

fn units(s: &str) -> Result<i64, &'static str> {
    if s.len() <= 16 && (s == "0" || !s.starts_with('0')) && s.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(n @ 0..=MAX_SAFE) = s.parse::<i64>() {
            return Ok(n);
        }
    }
    Err("Expected integer micro-USD")
}

struct Snapshot {
    spent: i64,
    pending: i64,
    frozen: bool,
}

fn snapshot(db: &Connection) -> rusqlite::Result<Snapshot> {
    db.query_row(
        "SELECT coalesce(sum(actual),0),
                coalesce(sum(CASE WHEN actual IS NULL THEN bound ELSE 0 END),0),
                count(*) FILTER (WHERE actual>bound)
         FROM holds",
        [],
        |row| {
            Ok(Snapshot {
                spent: row.get(0)?,
                pending: row.get(1)?,
                frozen: row.get::<_, i64>(2)? > 0,
            })
        },
    )
}

pub fn ledger(args: &[String]) -> Result<Value, String> {
    run_ledger(args).map_err(|err| err.to_string())
}

fn run_ledger(args: &[String]) -> Result<Value, Box<dyn std::error::Error>> {
    let op = args.first().map(String::as_str).unwrap_or_default();
    if !matches!(
        (op, args.len()),
        ("init", 3) | ("status", 2) | ("reserve" | "settle", 4)
    ) || args[1].is_empty()
        || args[1] == ":memory:"
    {
        return Err("Invalid ledger arguments".into());
    }
    let path = &args[1];
    if args.len() == 4 && !dispatch_id(&args[2]) {
        return Err("Invalid dispatch ID".into());
    }
    let initial = if op == "init" {
        let cap = units(&args[2])?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options.open(path)?;
        Some(cap)
    } else {
        None
    };
    // Only init can create a file. Keep the check, insert and result in one write transaction.
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.pragma_update(None, "synchronous", "FULL")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some(cap) = initial {
        tx.execute_batch(
            "CREATE TABLE limits(cap INTEGER NOT NULL) STRICT;
             CREATE TABLE holds(id TEXT PRIMARY KEY, bound INTEGER NOT NULL, actual INTEGER) STRICT;"
        )?;
        tx.execute("INSERT INTO limits VALUES (?)", [cap])?;
    }
    let cap: i64 = tx.query_row("SELECT cap FROM limits", [], |row| row.get(0))?;
    if !(0..=MAX_SAFE).contains(&cap) {
        return Err("Invalid ledger cap".into());
    }
    let mut permit = false;
    if op == "reserve" {
        let amount = units(&args[3])?;
        if amount == 0 {
            return Err("A positive bound is required".into());
        }
        let s = snapshot(&tx)?;
        if !s.frozen
            && i128::from(s.spent) + i128::from(s.pending) + i128::from(amount) <= i128::from(cap)
        {
            permit = tx.execute(
                "INSERT OR IGNORE INTO holds(id,bound) VALUES (?,?)",
                params![args[2], amount],
            )? == 1;
        }
    } else if op == "settle" {
        let actual = units(&args[3])?;
        let row: Option<Option<i64>> = tx
            .query_row("SELECT actual FROM holds WHERE id=?", [&args[2]], |row| {
                row.get(0)
            })
            .optional()?;
        if row.is_none() || row.flatten().is_some_and(|prior| prior != actual) {
            return Err("Unknown or conflicting settlement".into());
        }
        tx.execute(
            "UPDATE holds SET actual=? WHERE id=?",
            params![actual, args[2]],
        )?;
    }
    let s = snapshot(&tx)?;
    tx.commit()?;
    Ok(
        json!({"permit":permit, "capMicros":cap.to_string(), "settledMicros":s.spent.to_string(),
              "pendingMicros":s.pending.to_string(), "frozen":s.frozen}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routing_defaults_and_overrides() {
        for (class, model, effort) in [
            ("exploration", "gpt-6-luna", "high"),
            ("routine", "gpt-6-luna", "high"),
            ("implementation", "gpt-6-sol", "high"),
            ("complex", "gpt-6-astra", "high"),
            ("architecture", "gpt-6-astra", "xhigh"),
        ] {
            assert_eq!(
                route(&json!({"taskClass":class})).unwrap(),
                json!({"model":model,"effort":effort})
            );
        }
        let choice = json!({"model":"gpt-6-astra","effort":"xhigh"});
        let mut input = json!({"taskClass":"routine","rules":{"routine":choice}});
        assert_eq!(route(&input).unwrap(), choice);
        input["taskClass"] = json!("implementation");
        assert_eq!(route(&input).unwrap()["model"], "gpt-6-sol");
    }

    #[test]
    fn validate_even_unused_rules() {
        for invalid in [
            json!([]),
            json!({}),
            json!({"taskClass":"other"}),
            json!({"taskClass":"routine","extra":false}),
            json!({"taskClass":"routine","rules":null}),
            json!({"taskClass":"routine","rules":{"other":{}}}),
            json!({"taskClass":"routine","rules":{"complex":{"model":"other","effort":"high"}}}),
            json!({"taskClass":"routine","rules":{"complex":{"model":"gpt-6-sol","effort":"low"}}}),
            json!({"taskClass":"routine","rules":{"complex":{"model":"gpt-6-sol","effort":"high","extra":1}}}),
        ] {
            assert!(route(&invalid).is_err(), "{invalid}");
        }
    }

    fn batch() -> Value {
        json!({"capMicros":100,"settledMicros":20,"pendingMicros":10,"items":[
            {"id":"a.b","upperBoundMicros":40},{"id":"b","upperBoundMicros":40},
            {"id":"c","upperBoundMicros":null},{"id":"d","upperBoundMicros":30},
            {"id":"e","upperBoundMicros":0}
        ]})
    }

    #[test]
    fn ordered_batch_keeps_later_jobs_that_fit() {
        assert_eq!(
            budget(&batch()).unwrap(),
            json!({
                "status":"ready","capMicros":100,"settledMicros":20,"pendingMicros":10,
                "committedMicros":30,"plannedMicros":70,"upperBoundMicros":100,"remainingMicros":0,
                "dispatch":[{"id":"a.b","upperBoundMicros":40},{"id":"d","upperBoundMicros":30},{"id":"e","upperBoundMicros":0}],
                "held":[{"id":"b","reason":"cap_exceeded"},{"id":"c","reason":"missing_upper_bound"}]
            })
        );
        let mut input = batch();
        input["items"] = json!([]);
        assert_eq!(budget(&input).unwrap()["remainingMicros"], 70);
    }

    #[test]
    fn unknown_and_excess_commitments_hold_all_jobs() {
        for (field, value, status, reason, committed) in [
            (
                "settledMicros",
                Value::Null,
                "blocked",
                "unknown_commitments",
                Value::Null,
            ),
            (
                "pendingMicros",
                Value::Null,
                "blocked",
                "unknown_commitments",
                Value::Null,
            ),
            (
                "capMicros",
                json!(29),
                "over_cap",
                "commitments_over_cap",
                json!(30),
            ),
            (
                "pendingMicros",
                json!(MAX_SAFE),
                "over_cap",
                "commitments_over_cap",
                Value::Null,
            ),
        ] {
            let mut input = batch();
            input[field] = value;
            let plan = budget(&input).unwrap();
            assert_eq!(plan["status"], status);
            assert_eq!(plan["dispatch"], json!([]));
            assert_eq!(plan["plannedMicros"], 0);
            assert_eq!(plan["upperBoundMicros"], committed);
            assert_eq!(plan["committedMicros"], committed);
            assert!(plan["remainingMicros"].is_null());
            let held = plan["held"].as_array().unwrap();
            assert_eq!(held.len(), 5);
            assert!(held.iter().all(|item| item["reason"] == reason));
        }
    }

    #[test]
    fn enforce_budget_schema_and_safe_numbers() {
        for value in [json!(-1), json!(1.5), json!("1"), json!(MAX_SAFE + 1)] {
            for field in ["capMicros", "settledMicros", "pendingMicros"] {
                let mut input = batch();
                input[field] = value.clone();
                assert!(budget(&input).unwrap_err().contains("safe integer"));
            }
            let mut input = batch();
            input["items"][0]["upperBoundMicros"] = value;
            assert!(budget(&input).unwrap_err().contains("safe integer"));
        }
        for id in ["", ".a", "a.", "a..b", "../x", "a b", "é", &"a".repeat(65)] {
            let mut input = batch();
            input["items"][0]["id"] = json!(id);
            assert!(budget(&input).unwrap_err().contains("safe identifier"));
        }
        let mut input = batch();
        input["items"][0]["id"] = json!("b");
        assert!(budget(&input).unwrap_err().contains("unique ids"));
        input["items"][0]["extra"] = json!(true);
        assert!(budget(&input).unwrap_err().contains("exactly"));
        input["items"] = Value::Array(vec![Value::Null; 10001]);
        assert!(budget(&input).unwrap_err().contains("10000"));
        input["extra"] = json!(true);
        assert!(budget(&input).unwrap_err().contains("exactly"));
    }

    fn call(args: &[&str]) -> Result<Value, String> {
        ledger(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn ledger_requires_explicit_initialization_and_canonical_amounts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cap.db");
        let db = path.to_str().unwrap();
        for value in ["", "01", "-1", "+1", "1.0", " 1", "9007199254740992"] {
            assert!(call(&["init", db, value]).is_err());
        }
        assert!(call(&["status", db]).is_err());
        assert!(!path.exists());
        call(&["init", db, "10"]).unwrap();
        assert!(call(&["init", db, "20"]).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(call(&["reserve", db, "a", "0"]).is_err());
        assert!(call(&["reserve", db, ".a", "1"]).is_err());
        assert!(call(&["settle", db, "unknown", "1"]).is_err());
        assert_eq!(call(&["reserve", db, "a", "10"]).unwrap()["permit"], true);
        assert_eq!(
            call(&["settle", db, "a", "0"]).unwrap()["pendingMicros"],
            "0"
        );
        assert_eq!(call(&["reserve", db, "a", "10"]).unwrap()["permit"], false);
        assert_eq!(call(&["reserve", db, "b", "10"]).unwrap()["permit"], true);
    }

    #[test]
    fn breached_settlements_keep_exact_totals_above_js_safe_range() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cap.db");
        let db = path.to_str().unwrap();
        call(&["init", db, "2"]).unwrap();
        for id in ["a", "b"] {
            assert_eq!(call(&["reserve", db, id, "1"]).unwrap()["permit"], true);
        }
        call(&["settle", db, "a", &MAX_SAFE.to_string()]).unwrap();
        let state = call(&["settle", db, "b", "2"]).unwrap();
        assert_eq!(state["settledMicros"], "9007199254740993");
        assert_eq!(state["pendingMicros"], "0");
        assert_eq!(state["frozen"], true);
    }

    #[test]
    fn concurrent_ledger_reservations_and_breach_freeze() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cap.db");
        let db = path.to_str().unwrap();
        call(&["init", db, "100"]).unwrap();
        let permits = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..12)
                .map(|i| {
                    scope.spawn(move || {
                        call(&["reserve", db, &i.to_string(), "15"]).unwrap()["permit"] == true
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(permits.iter().filter(|&&p| p).count(), 6);
        assert_eq!(call(&["status", db]).unwrap()["pendingMicros"], "90");
        let id = permits.iter().position(|&p| p).unwrap().to_string();
        assert_eq!(call(&["reserve", db, &id, "1"]).unwrap()["permit"], false);
        for _ in 0..2 {
            assert_eq!(
                call(&["settle", db, &id, "16"]).unwrap(),
                json!({"permit":false,"capMicros":"100","settledMicros":"16","pendingMicros":"75","frozen":true})
            );
        }
        assert!(call(&["settle", db, &id, "0"]).is_err());
        assert_eq!(call(&["reserve", db, "new", "1"]).unwrap()["permit"], false);
    }
}

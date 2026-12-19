//! Streaming Codex rollout accounting. Only aggregate fields escape the inspector.
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{BufRead, Read};

const LINE_BYTES: usize = 8 * 1024 * 1024;
const TURN_BYTES: usize = 8 * 1024 * 1024;
const TURN_COUNT: usize = 100_000;
const MAX_SAFE: u64 = (1 << 53) - 1;

const KEYS: [&str; 5] = [
    "input_tokens",
    "cached_input_tokens",
    "output_tokens",
    "reasoning_output_tokens",
    "total_tokens",
];
type Usage = [Option<u64>; KEYS.len()];

fn safe_add(a: u64, b: u64) -> Option<u64> {
    a.checked_add(b).filter(|&sum| sum <= MAX_SAFE)
}

fn read_usage(value: &Value, invalid: &mut bool) -> Option<Usage> {
    let fields = value.as_object()?;
    let mut seen = false;
    let usage = KEYS.map(|key| {
        let field = fields.get(key)?;
        seen = true;
        let counter = field
            .as_f64()
            .filter(|&n| n >= 0.0 && n <= MAX_SAFE as f64 && n.fract() == 0.0)
            .map(|n| n as u64);
        *invalid |= counter.is_none();
        counter
    });
    let [input, cached, output, reasoning, total] = usage;
    *invalid |= matches!((input, cached), (Some(i), Some(c)) if c > i)
        || matches!((output, reasoning), (Some(o), Some(r)) if r > o)
        || matches!((input, output, total), (Some(i), Some(o), Some(t)) if safe_add(i,o) != Some(t));
    seen.then_some(usage)
}

// ECMAScript trim includes the BOM but excludes NEXT LINE.
fn blank(s: &str) -> bool {
    s.chars()
        .all(|c| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}

fn id(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !blank(s))
}

#[derive(Default)]
struct Deltas {
    ids: HashSet<String>,
    bytes: usize,
    missing_id: bool,
    duplicate: bool,
    sum: Option<Usage>,
}

impl Deltas {
    fn add(&mut self, turn: Option<&str>, usage: Usage) -> Result<(), &'static str> {
        match turn {
            None => self.missing_id = true,
            Some(key) if self.ids.contains(key) => self.duplicate = true,
            Some(key) => {
                if self.ids.len() >= TURN_COUNT || key.len() > TURN_BYTES - self.bytes {
                    return Err("turn ID limit exceeded");
                }
                self.bytes += key.len();
                self.ids.insert(key.to_owned());
            }
        }
        if let Some(sum) = &mut self.sum {
            for (field, next) in sum.iter_mut().zip(usage) {
                *field = field.zip(next).and_then(|(a, b)| safe_add(a, b));
            }
        } else {
            self.sum = Some(usage);
        }
        Ok(())
    }
}

#[derive(Default)]
struct Inspection {
    lines: u64,
    records: u64,
    events: u64,
    session: Option<String>,
    mixed_sessions: bool,
    snapshot: Option<Usage>,
    previous: Usage,
    decreasing: bool,
    invalid: bool,
    missing_usage: bool,
    missing_snapshot: bool,
    delta_count: u64,
    deltas: Deltas,
    delta_error: Option<&'static str>,
}

impl Inspection {
    fn session_id(&mut self, value: &Value) {
        if let Some(key) = id(value) {
            match &self.session {
                Some(first) => self.mixed_sessions |= first != key,
                None => self.session = Some(key.to_owned()),
            }
        }
    }

    fn record(&mut self, record: &Value) {
        self.records += 1;
        let payload = &record["payload"];
        self.session_id(&record["session_id"]);
        self.session_id(&payload["session_id"]);
        let token = match record["type"].as_str() {
            Some("session_meta") => {
                self.session_id(&payload["id"]);
                return;
            }
            Some("event_msg") if payload["type"] == "token_count" => payload,
            Some("token_count") if payload.is_object() => payload,
            Some("token_count") => record,
            _ => return,
        };
        self.events += 1;
        let info = if token["info"].is_object() {
            &token["info"]
        } else {
            token
        };
        let snapshot = read_usage(&info["total_token_usage"], &mut self.invalid);
        let last = read_usage(&info["last_token_usage"], &mut self.invalid);
        self.missing_usage |= snapshot.is_none() && last.is_none();
        self.missing_snapshot |= snapshot.is_none();

        if let Some(current) = snapshot {
            if self.snapshot.is_none() {
                // Once cumulative data exists, delta IDs cannot affect the result.
                self.deltas = Deltas::default();
            }
            // Compare against the last observation of each field, even across gaps.
            for (previous, next) in self.previous.iter_mut().zip(current) {
                if let Some(n) = next {
                    self.decreasing |= previous.is_some_and(|p| n < p);
                    *previous = Some(n);
                }
            }
            self.snapshot = Some(current);
        }
        if let Some(usage) = last {
            self.delta_count += 1;
            if self.snapshot.is_none() {
                let turn = id(&token["turn_id"])
                    .or_else(|| id(&info["turn_id"]))
                    .or_else(|| id(&token["turn"]["id"]))
                    .or_else(|| id(&record["turn_id"]));
                // A later snapshot supersedes all last-only observations.
                if self.delta_error.is_none() {
                    self.delta_error = self.deltas.add(turn, usage).err();
                }
            }
        }
    }

    fn report(self) -> Value {
        let malformed = self.lines - self.records;
        let sessions = u8::from(self.session.is_some()) + u8::from(self.mixed_sessions);
        let has_delta = self.delta_count > 0;
        let ambiguous = self.snapshot.is_none()
            && self.delta_count > 1
            && (self.deltas.missing_id || self.deltas.duplicate);
        let mixed_modes = self.snapshot.is_some() && has_delta && self.missing_snapshot;
        let fatal = ambiguous
            || self.decreasing
            || self.invalid
            || malformed > 0
            || sessions != 1
            || mixed_modes;
        let source = match (self.snapshot.is_some(), has_delta, fatal) {
            (false, false, _) => "none",
            (_, _, true) => "unknown",
            (true, _, _) => "cumulative_snapshot",
            _ => "last_usage_reports",
        };
        let usage = self
            .snapshot
            .or(self.deltas.sum)
            .filter(|_| !fatal)
            .unwrap_or_default();
        let [input, cached, output, reasoning, total] = usage;
        let total = total.or_else(|| safe_add(input?, output?));
        let fresh = input.zip(cached).and_then(|(i, c)| i.checked_sub(c));
        let incomplete = self.missing_usage
            || (has_delta && self.snapshot.is_none())
            || (source != "none" && [input, cached, output, reasoning, total].contains(&None));
        let issues: Vec<_> = [
            (ambiguous, "ambiguous_last_usage"),
            (self.decreasing, "decreasing_counters"),
            (incomplete, "incomplete_usage"),
            (self.invalid, "invalid_counters"),
            (malformed > 0, "malformed_json"),
            (sessions == 0, "missing_session_id"),
            (self.mixed_sessions, "mixed_sessions"),
            (mixed_modes, "mixed_usage_modes"),
            (self.events == 0, "no_usage"),
        ]
        .into_iter()
        .filter_map(|(present, name)| present.then_some(name))
        .collect();

        json!({
            "format": "codex-rollout-jsonl",
            "lines": self.lines, "records": self.records, "malformedLines": malformed,
            "tokenCountEvents": self.events, "sessionCount": sessions,
            "source": source, "complete": issues.is_empty(), "issues": issues,
            "tokens": {
                "inputTokens": input, "cachedInputTokens": cached, "freshInputTokens": fresh,
                "outputTokens": output, "reasoningOutputTokens": reasoning, "totalTokens": total
            }
        })
    }
}

// JSON.parse accepts numbers like 1e400 as Infinity. serde_json rejects
// them when building a Value. Validate the entire syntax without converting
// numbers first, then retry with null (also an invalid counter) for infinities.
fn parse_line(text: &str) -> Option<Value> {
    if let Ok(parsed) = serde_json::from_str(text) {
        return Some(parsed);
    }
    serde_json::from_str::<serde::de::IgnoredAny>(text).ok()?;
    let bytes = text.as_bytes();
    let mut fixed = String::new();
    let mut copied = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                i += 1;
                while i < bytes.len() && bytes[i] != b'"' {
                    i += if bytes[i] == b'\\' { 2 } else { 1 };
                }
                i += 1;
            }
            b'-' | b'0'..=b'9' => {
                let start = i;
                while i < bytes.len()
                    && matches!(bytes[i], b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E')
                {
                    i += 1;
                }
                if text[start..i].parse::<f64>().ok()?.is_infinite() {
                    fixed.push_str(&text[copied..start]);
                    fixed.push_str("null");
                    copied = i;
                }
            }
            _ => i += 1,
        }
    }
    if copied == 0 {
        return None;
    }
    fixed.push_str(&text[copied..]);
    serde_json::from_str(&fixed).ok()
}

pub fn inspect<R: BufRead>(mut reader: R) -> Result<Value, &'static str> {
    let mut state = Inspection::default();
    let mut line = Vec::new();
    let mut first = true;
    loop {
        line.clear();
        // Allow a terminating LF beyond the byte limit. CR counts toward it.
        let bytes = reader
            .by_ref()
            .take(LINE_BYTES as u64 + 1)
            .read_until(b'\n', &mut line)
            .map_err(|_| "input read failed")?;
        if bytes == 0 {
            break;
        }
        if line.last() == Some(&b'\n') {
            line.pop();
        }
        if line.len() > LINE_BYTES {
            return Err("line exceeds 8 MiB");
        }
        let mut text = std::str::from_utf8(&line).map_err(|_| "invalid UTF-8")?;
        if first {
            text = text.strip_prefix('\u{feff}').unwrap_or(text);
            first = false;
        }
        if blank(text) {
            continue;
        }
        state.lines += 1;
        if let Some(record @ Value::Object(_)) = parse_line(text) {
            state.record(&record);
        }
    }
    if state.snapshot.is_none() {
        if let Some(error) = state.delta_error {
            return Err(error);
        }
    }
    Ok(state.report())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufReader;

    fn report(text: &str) -> Value {
        inspect(BufReader::with_capacity(3, text.as_bytes())).unwrap()
    }

    #[test]
    fn infinite_numbers_are_invalid_counters_but_valid_json() {
        let result = report(
            r#"{"session_id":"a\"1e400","n":-1e400}
{"session_id":"a\"1e400","type":"token_count","total_token_usage":{"input_tokens":1e400}}"#,
        );
        assert_eq!(
            result["issues"],
            json!(["incomplete_usage", "invalid_counters"])
        );
        assert_eq!(report(r#"{"x":01e400}"#)["malformedLines"], 1);
        assert_eq!(
            parse_line(r#"{"x":"1e400","n":1e400}"#).unwrap()["x"],
            "1e400"
        );
    }

    #[test]
    fn latest_snapshot_wins_and_derives_total() {
        let result = report(concat!(
            "\u{feff}{\"type\":\"session_meta\",\"payload\":{\"id\":\"secret\"}}\r\n",
            " \u{a0}\r\n",
            r#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":3},"last_token_usage":{"input_tokens":3}}}}"#,
            "\n",
            r#"{"type":"token_count","total_token_usage":{"input_tokens":1e1,"cached_input_tokens":6.0,"output_tokens":3,"reasoning_output_tokens":0},"last_token_usage":{"input_tokens":7}}"#
        ));
        assert_eq!(
            result,
            json!({
                "format":"codex-rollout-jsonl","lines":3,"records":3,"malformedLines":0,
                "tokenCountEvents":2,"sessionCount":1,"source":"cumulative_snapshot",
                "complete":true,"issues":[],
                "tokens":{"inputTokens":10,"cachedInputTokens":6,"freshInputTokens":4,
                          "outputTokens":3,"reasoningOutputTokens":0,"totalTokens":13}
            })
        );
    }

    #[test]
    fn fatal_issues_are_ordered_and_clear_all_totals() {
        let result = report(
            r#"{"type":"token_count","session_id":"a","total_token_usage":{"input_tokens":7}}
{"type":"token_count","payload":{"session_id":"b","total_token_usage":{"output_tokens":2}}}
{"type":"token_count","total_token_usage":{"input_tokens":6},"last_token_usage":{"output_tokens":-1}}
{"type":"token_count","last_token_usage":{"input_tokens":1}}
[]
not-json"#,
        );
        assert_eq!(
            result["issues"],
            json!([
                "decreasing_counters",
                "incomplete_usage",
                "invalid_counters",
                "malformed_json",
                "mixed_sessions",
                "mixed_usage_modes"
            ])
        );
        assert_eq!(result["malformedLines"], 2);
        assert_eq!(result["source"], "unknown");
        assert!(result["tokens"]
            .as_object()
            .unwrap()
            .values()
            .all(Value::is_null));
    }

    #[test]
    fn missing_and_duplicate_ids_only_matter_for_multiple_reports() {
        let single =
            r#"{"type":"token_count","session_id":"s","last_token_usage":{"input_tokens":1}}"#;
        assert_eq!(report(single)["tokens"]["inputTokens"], 1);
        let named = r#"{"type":"token_count","session_id":"s","turn_id":"abc","last_token_usage":{"input_tokens":2}}"#;
        for other in [single, named] {
            assert_eq!(
                report(&format!("{named}\n{other}"))["issues"],
                json!(["ambiguous_last_usage", "incomplete_usage"])
            );
        }
    }

    #[test]
    fn delta_sums_require_safe_and_present_fields() {
        let result = report(
            r#"{"type":"token_count","session_id":"s","turn":{"id":"a"},"last_token_usage":{"input_tokens":9007199254740991,"output_tokens":4,"reasoning_output_tokens":1}}
{"type":"token_count","info":{"turn_id":"b","last_token_usage":{"input_tokens":1,"output_tokens":2}}}"#,
        );
        assert_eq!(result["source"], "last_usage_reports");
        assert_eq!(result["issues"], json!(["incomplete_usage"]));
        assert_eq!(result["tokens"]["outputTokens"], 6);
        for key in ["inputTokens", "totalTokens", "reasoningOutputTokens"] {
            assert!(result["tokens"][key].is_null());
        }
    }

    #[test]
    fn invalid_counters_include_type_range_and_subset_errors() {
        for usage in [
            json!({"input_tokens":null}),
            json!({"input_tokens":"1"}),
            json!({"input_tokens":1.5}),
            json!({"input_tokens":9007199254740992u64}),
            json!({"input_tokens":1,"cached_input_tokens":2}),
            json!({"output_tokens":1,"reasoning_output_tokens":2}),
            json!({"input_tokens":1,"output_tokens":2,"total_tokens":4}),
        ] {
            let record = json!({"type":"token_count","total_token_usage":usage});
            assert_eq!(
                report(&record.to_string())["issues"],
                json!(["incomplete_usage", "invalid_counters", "missing_session_id"])
            );
        }
    }

    #[test]
    fn empty_and_missing_usage_are_distinct() {
        assert_eq!(
            report("")["issues"],
            json!(["missing_session_id", "no_usage"])
        );
        let result = report(r#"{"session_id":"s","type":"token_count","total_token_usage":{}}"#);
        assert_eq!(result["source"], "none");
        assert_eq!(result["issues"], json!(["incomplete_usage"]));
    }

    #[test]
    fn strict_utf8_and_line_size_exclude_only_lf() {
        assert!(inspect(&b"{}\n\xff"[..]).is_err());
        let mut line = vec![b' '; LINE_BYTES];
        line[..2].copy_from_slice(b"{}");
        line.push(b'\n');
        assert_eq!(inspect(line.as_slice()).unwrap()["records"], 1);
        line.insert(LINE_BYTES, b'\r');
        assert!(inspect(line.as_slice()).is_err());
        line.pop();
        assert!(inspect(line.as_slice()).is_err());
    }

    #[test]
    fn duplicate_ids_do_not_spend_the_id_budget_twice() {
        let mut deltas = Deltas::default();
        let key = "å".repeat(TURN_BYTES / 2);
        deltas.add(Some(&key), Usage::default()).unwrap();
        deltas.add(Some(&key), Usage::default()).unwrap();
        assert!(deltas.add(Some("x"), Usage::default()).is_err());
        let mut many = Deltas::default();
        for n in 0..TURN_COUNT {
            many.add(Some(&n.to_string()), Usage::default()).unwrap();
        }
        assert!(many.add(Some("x"), Usage::default()).is_err());
    }
}

//! Aggregate reconciliation and offline verification of signed, scoped call records.
use ed25519_dalek::{Signature, VerifyingKey};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const MAX_RECORDS: usize = 10_000;
const MAX_COST: u64 = 1_000_000_000_000_000;
const SAFE_INTEGER: i128 = (1 << 53) - 1;

fn exact(value: &Value, keys: &[&str]) -> Result<(), String> {
    match value.as_object() {
        Some(map) if map.len() == keys.len() && keys.iter().all(|k| map.contains_key(*k)) => Ok(()),
        _ => Err(format!(
            "expected object with exactly these fields: {}",
            keys.join(", ")
        )),
    }
}

fn records(value: &Value) -> Result<&[Value], String> {
    match value.as_array() {
        Some(rows) if rows.len() <= MAX_RECORDS => Ok(rows),
        _ => Err(format!(
            "expected an array of at most {MAX_RECORDS} records"
        )),
    }
}

fn identifier(value: &Value) -> Result<&str, String> {
    let id = value.as_str().unwrap_or_default();
    if id.len() <= 64
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
        && !id.contains("..")
        && !id.ends_with('.')
    {
        Ok(id)
    } else {
        Err("expected a safe identifier of 1-64 ASCII characters".into())
    }
}

#[derive(Default)]
struct Side<'a> {
    amounts: BTreeMap<&'a str, BTreeSet<Option<u64>>>,
    duplicates: usize,
    conflicts: usize,
    unknown: usize,
    sum: i128,
}

impl<'a> Side<'a> {
    fn parse(rows: &'a [Value], amount_key: &str) -> Result<Self, String> {
        let mut side = Self::default();
        for row in rows {
            exact(row, &["id", amount_key])?;
            let id = identifier(&row["id"])?;
            // Match JS Number.isSafeInteger semantics for legacy JSON (e.g. 1.0).
            let amount = match &row[amount_key] {
                Value::Null => None,
                value => Some(
                    value
                        .as_f64()
                        .filter(|x| x.fract() == 0.0 && (0.0..=MAX_COST as f64).contains(x))
                        .ok_or("invalid amount in micro-units")? as u64,
                ),
            };
            if !side.amounts.entry(id).or_default().insert(amount) {
                side.duplicates += 1;
            }
        }
        for values in side.amounts.values() {
            if values.len() > 1 {
                side.conflicts += 1;
                side.unknown += 1;
            } else if let Some(Some(value)) = values.first() {
                side.sum += i128::from(*value);
            } else {
                side.unknown += 1;
            }
        }
        Ok(side)
    }

    fn total(&self) -> Option<i64> {
        (self.unknown == 0 && self.sum <= SAFE_INTEGER).then_some(self.sum as i64)
    }
}

pub fn reconcile(input: &Value) -> Result<Value, String> {
    exact(input, &["version", "providerCharges", "localEstimates"])?;
    if input["version"].as_f64() != Some(1.0) {
        return Err("expected version 1".into());
    }
    let charges = records(&input["providerCharges"])?;
    let estimates = records(&input["localEstimates"])?;
    let p = Side::parse(charges, "costMicros")?;
    let l = Side::parse(estimates, "estimatedCostMicros")?;
    let mut common = 0;
    let mut conflicts = p.conflicts + l.conflicts;
    let mut comparable = 0;
    let mut differing = 0;
    // Up to 10^19 micros per side. Check JS representability after cancellation.
    let mut difference = 0i128;
    for (id, provider) in &p.amounts {
        let Some(local) = l.amounts.get(id) else {
            continue;
        };
        common += 1;
        if provider.len() > 1 && local.len() > 1 {
            conflicts -= 1;
        }
        if provider.len() == 1 && local.len() == 1 {
            if let (Some(Some(cost)), Some(Some(estimate))) = (provider.first(), local.first()) {
                comparable += 1;
                differing += usize::from(cost != estimate);
                difference += i128::from(*cost) - i128::from(*estimate);
            }
        }
    }
    let p_only = p.amounts.len() - common;
    let l_only = l.amounts.len() - common;
    let overflow = p.sum > SAFE_INTEGER || l.sum > SAFE_INTEGER || difference.abs() > SAFE_INTEGER;
    let delta = (comparable > 0 && difference.abs() <= SAFE_INTEGER).then_some(difference as i64);
    let issues: Vec<_> = [
        (overflow, "aggregate_overflow"),
        (l.conflicts > 0, "local_conflicts"),
        (l.duplicates > 0, "local_duplicates"),
        (charges.is_empty() && estimates.is_empty(), "no_records"),
        (p.conflicts > 0, "provider_conflicts"),
        (p.duplicates > 0, "provider_duplicates"),
        (l.unknown > 0, "unknown_local_estimates"),
        (p.unknown > 0, "unknown_provider_amounts"),
        (l_only > 0, "unmatched_local_ids"),
        (p_only > 0, "unmatched_provider_ids"),
    ]
    .into_iter()
    .filter_map(|(set, code)| set.then_some(code))
    .collect();
    let complete = common > 0 && p_only + l_only + p.unknown + l.unknown == 0 && !overflow;
    Ok(json!({
        "format":"patchtally-charge-reconciliation",
        "providerRecords":charges.len(), "localRecords":estimates.len(),
        "providerUniqueIds":p.amounts.len(), "localUniqueIds":l.amounts.len(),
        "providerDuplicates":p.duplicates, "localDuplicates":l.duplicates,
        "providerConflictIds":p.conflicts, "localConflictIds":l.conflicts,
        "conflictIds":conflicts, "commonIds":common,
        "providerOnlyIds":p_only, "localOnlyIds":l_only,
        "comparableIds":comparable, "unknownProviderAmounts":p.unknown,
        "unknownLocalEstimates":l.unknown, "differingIds":differing,
        "providerTotalMicros":p.total(), "localEstimateTotalMicros":l.total(),
        "comparableDifferenceMicros":delta, "complete":complete, "issues":issues
    }))
}

#[derive(Default)]
struct Calls<'a> {
    rows: Vec<Value>,
    usage: BTreeMap<&'a str, (u64, u64)>,
    missing_ids: usize,
    unknown_usage: usize,
}

fn calls<'a>(input: &'a Value, amount_key: &str) -> Result<Calls<'a>, String> {
    exact(
        input,
        &["version", "provider", "account", "currency", "calls"],
    )?;
    if input["version"].as_u64() != Some(1) {
        return Err("expected billing version 1".into());
    }
    identifier(&input["provider"])?;
    identifier(&input["account"])?;
    let currency = input["currency"].as_str().unwrap_or_default();
    if currency.len() != 3 || !currency.bytes().all(|c| c.is_ascii_uppercase()) {
        return Err("expected a three-letter uppercase currency".into());
    }
    let mut result = Calls::default();
    for row in records(&input["calls"])? {
        exact(
            row,
            &["requestId", "inputTokens", "outputTokens", amount_key],
        )?;
        for (field, max) in [
            ("inputTokens", SAFE_INTEGER as u64),
            ("outputTokens", SAFE_INTEGER as u64),
            (amount_key, MAX_COST),
        ] {
            if !row[field].is_null() && row[field].as_u64().is_none_or(|v| v > max) {
                return Err(format!("invalid integer in {field}"));
            }
        }
        let tokens = row["inputTokens"]
            .as_u64()
            .zip(row["outputTokens"].as_u64());
        if tokens.is_none() {
            result.unknown_usage += 1;
        }
        if row["requestId"].is_null() {
            result.missing_ids += 1;
            continue;
        }
        let id = identifier(&row["requestId"])?;
        if let Some(usage) = tokens {
            result.usage.insert(id, usage);
        }
        result
            .rows
            .push(json!({"id":id, (amount_key):row[amount_key]}));
    }
    Ok(result)
}

/// Trust comes from the independently supplied public key, never the export.
pub fn verify(
    local: &Value,
    statement: &[u8],
    signature_hex: &str,
    key_hex: &str,
) -> Result<Value, String> {
    let mut key = [0u8; 32];
    let mut signature = [0u8; 64];
    hex::decode_to_slice(key_hex.trim(), &mut key).map_err(|_| "invalid public key hex")?;
    hex::decode_to_slice(signature_hex.trim(), &mut signature)
        .map_err(|_| "invalid signature hex")?;
    let key = VerifyingKey::from_bytes(&key).map_err(|_| "invalid Ed25519 public key")?;
    key.verify_strict(statement, &Signature::from_bytes(&signature))
        .map_err(|_| "billing statement signature verification failed")?;
    let provider = crate::json(statement).map_err(|_| "invalid signed statement JSON")?;
    let p = calls(&provider, "costMicros")?;
    let l = calls(local, "estimatedCostMicros")?;
    let mut issues = Vec::new();
    for (field, issue) in [
        ("provider", "provider_mismatch"),
        ("account", "account_mismatch"),
        ("currency", "currency_mismatch"),
    ] {
        if provider[field] != local[field] {
            issues.push(json!(issue));
        }
    }
    if p.missing_ids > 0 {
        issues.push(json!("missing_provider_request_ids"));
    }
    if l.missing_ids > 0 {
        issues.push(json!("missing_local_request_ids"));
    }
    // Do not join unrelated scopes or silently exclude unidentified calls from totals.
    let mut report = json!({
        "format": "patchtally-billing-verification",
        "signatureValid": true, "verified": false, "reconciliation": null,
        "providerCalls": p.rows.len() + p.missing_ids,
        "localCalls": l.rows.len() + l.missing_ids,
        "missingProviderIds": p.missing_ids, "missingLocalIds": l.missing_ids,
        "unknownProviderUsage": p.unknown_usage, "unknownLocalUsage": l.unknown_usage,
        "differingUsageIds": null
    });
    if issues.is_empty() {
        let amounts = reconcile(&json!({
            "version":1, "providerCharges":p.rows, "localEstimates":l.rows
        }))?;
        issues.extend_from_slice(
            amounts["issues"]
                .as_array()
                .ok_or("invalid reconciliation")?,
        );
        if amounts["differingIds"] != 0 {
            issues.push(json!("cost_mismatch"));
        }
        // A duplicated ID cannot establish one-to-one usage, even if amounts match.
        if amounts["providerDuplicates"] == 0
            && amounts["localDuplicates"] == 0
            && amounts["conflictIds"] == 0
        {
            let differing = p
                .usage
                .iter()
                .filter(|(id, usage)| {
                    l.usage
                        .get(**id)
                        .is_some_and(|local_usage| local_usage != *usage)
                })
                .count();
            report["differingUsageIds"] = json!(differing);
            if differing > 0 {
                issues.push(json!("usage_mismatch"));
            }
        }
        report["reconciliation"] = amounts;
    }
    if p.unknown_usage > 0 {
        issues.push(json!("unknown_provider_usage"));
    }
    if l.unknown_usage > 0 {
        issues.push(json!("unknown_local_usage"));
    }
    report["verified"] = json!(issues.is_empty() && report["reconciliation"]["complete"] == true);
    report["issues"] = Value::Array(issues);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    const STATEMENT: &[u8] = include_bytes!("../../examples/billing-synthetic/statement.json");
    const SIGNATURE: &str = include_str!("../../examples/billing-synthetic/signature.hex");
    const KEY: &str = include_str!("../../examples/billing-synthetic/key.hex");

    fn local() -> Value {
        crate::json(include_bytes!(
            "../../examples/billing-synthetic/calls.json"
        ))
        .unwrap()
    }

    fn check(input: &Value) -> Value {
        verify(input, STATEMENT, SIGNATURE, KEY).unwrap()
    }

    fn with_signed_bytes(input: &Value, bytes: &[u8]) -> Result<Value, String> {
        let signer = SigningKey::from_bytes(&[42; 32]);
        verify(
            input,
            bytes,
            &hex::encode(signer.sign(bytes).to_bytes()),
            &hex::encode(signer.verifying_key().as_bytes()),
        )
    }

    #[test]
    fn legacy_matches_example_including_duplicates_and_positive_delta() {
        let result =
            reconcile(&crate::json(include_bytes!("../../examples/reconcile.json")).unwrap())
                .unwrap();
        assert_eq!(
            result,
            json!({
                "format":"patchtally-charge-reconciliation",
                "providerRecords":3,"localRecords":2, "providerUniqueIds":2,"localUniqueIds":2,
                "providerDuplicates":1,"localDuplicates":0, "providerConflictIds":0,"localConflictIds":0,
                "conflictIds":0,"commonIds":2, "providerOnlyIds":0,"localOnlyIds":0,
                "comparableIds":2,"unknownProviderAmounts":0,"unknownLocalEstimates":0,
                "differingIds":2,"providerTotalMicros":1950,"localEstimateTotalMicros":1900,
                "comparableDifferenceMicros":50,"complete":true,"issues":["provider_duplicates"]
            })
        );
    }

    #[test]
    fn conflicts_count_once_across_sides_and_hide_unknown_totals() {
        let result = reconcile(&json!({"version":1,
            "providerCharges":[{"id":"x","costMicros":10},{"id":"x","costMicros":null},{"id":"x","costMicros":null}],
            "localEstimates":[{"id":"x","estimatedCostMicros":2},{"id":"x","estimatedCostMicros":3},{"id":"y","estimatedCostMicros":0}]
        })).unwrap();
        assert_eq!(result["conflictIds"], 1);
        assert!(result["providerTotalMicros"].is_null());
        assert!(result["localEstimateTotalMicros"].is_null());
        assert!(result["comparableDifferenceMicros"].is_null());
        assert_eq!(
            result["issues"],
            json!([
                "local_conflicts",
                "provider_conflicts",
                "provider_duplicates",
                "unknown_local_estimates",
                "unknown_provider_amounts",
                "unmatched_local_ids"
            ])
        );
    }

    #[test]
    fn large_opposing_differences_cancel_exactly() {
        let p: Vec<_> = (0..20)
            .map(|i| json!({"id":i.to_string(),"costMicros":if i<10 {MAX_COST} else {0}}))
            .collect();
        let l: Vec<_> = (0..20)
            .map(|i| json!({"id":i.to_string(),"estimatedCostMicros":if i>=10 {MAX_COST} else {0}}))
            .collect();
        let r = reconcile(&json!({"version":1,"providerCharges":p,"localEstimates":l})).unwrap();
        assert_eq!(r["comparableDifferenceMicros"], 0);
        assert_eq!(r["issues"], json!(["aggregate_overflow"]));
        assert_eq!(r["complete"], false);
    }

    #[test]
    fn signed_fixture_joins_by_id_and_returns_only_aggregates() {
        let mut input = local();
        input["calls"].as_array_mut().unwrap().reverse();
        let report = check(&input);
        assert_eq!(report["verified"], true);
        assert_eq!(report["reconciliation"]["providerTotalMicros"], 170);
        assert!(!report.to_string().contains("synthetic"));
    }

    #[test]
    fn exact_signature_and_independent_key_required() {
        let mut changed = STATEMENT.to_vec();
        changed.push(b' ');
        assert!(verify(&local(), &changed, SIGNATURE, KEY).is_err());
        let other_key = SigningKey::from_bytes(&[42; 32]).verifying_key();
        assert!(verify(
            &local(),
            STATEMENT,
            SIGNATURE,
            &hex::encode(other_key.as_bytes())
        )
        .is_err());
        assert!(verify(&local(), STATEMENT, "", KEY).is_err());
    }

    #[test]
    fn wrong_scope_or_unknown_evidence_cannot_verify() {
        for field in ["account", "provider", "currency"] {
            let mut input = local();
            input[field] = json!("EUR");
            let report = check(&input);
            assert_eq!(report["verified"], false);
            assert!(report["reconciliation"].is_null());
        }
        for field in [
            "requestId",
            "inputTokens",
            "outputTokens",
            "estimatedCostMicros",
        ] {
            let mut input = local();
            input["calls"][0][field] = Value::Null;
            assert_eq!(check(&input)["verified"], false);
        }
    }

    #[test]
    fn duplicate_extra_or_missing_rows_on_either_side_fail() {
        for signed in [true, false] {
            for how in ["repeat", "extra", "missing", "conflict"] {
                let mut input = local();
                let mut provider = crate::json(STATEMENT).unwrap();
                let rows = if signed { &mut provider } else { &mut input }["calls"]
                    .as_array_mut()
                    .unwrap();
                let mut extra = rows[0].clone();
                match how {
                    "missing" => {
                        rows.pop();
                    }
                    "extra" => {
                        extra["requestId"] = json!("new");
                        rows.push(extra);
                    }
                    "conflict" => {
                        extra[if signed {
                            "costMicros"
                        } else {
                            "estimatedCostMicros"
                        }] = json!(12);
                        rows.push(extra);
                    }
                    _ => rows.push(extra),
                }
                assert_eq!(
                    with_signed_bytes(&input, provider.to_string().as_bytes()).unwrap()["verified"],
                    false
                );
            }
        }
    }

    #[test]
    fn equal_aggregate_cost_and_usage_do_not_mask_discrepancies() {
        let mut input = local();
        input["calls"][0]["estimatedCostMicros"] = json!(119);
        input["calls"][1]["estimatedCostMicros"] = json!(51);
        input["calls"][0]["inputTokens"] = json!(79);
        input["calls"][1]["inputTokens"] = json!(7);
        let report = check(&input);
        assert_eq!(report["verified"], false);
        assert_eq!(report["issues"], json!(["cost_mismatch", "usage_mismatch"]));
        assert_eq!(report["reconciliation"]["comparableDifferenceMicros"], 0);
    }

    #[test]
    fn neither_an_empty_pair_nor_identical_unknowns_can_verify() {
        let mut input = local();
        let mut provider = crate::json(STATEMENT).unwrap();
        for file in [&mut input, &mut provider] {
            file["calls"][0]["inputTokens"] = Value::Null;
        }
        let report = with_signed_bytes(&input, provider.to_string().as_bytes()).unwrap();
        assert_eq!(report["verified"], false);
        assert_eq!(report["unknownProviderUsage"], 1);
        input["calls"] = json!([]);
        provider["calls"] = json!([]);
        let empty = with_signed_bytes(&input, provider.to_string().as_bytes()).unwrap();
        assert_eq!(empty["verified"], false);
        assert_eq!(empty["issues"], json!(["no_records"]));
    }

    #[test]
    fn duplicate_json_keys_cannot_hide_another_charge() {
        let ambiguous = std::str::from_utf8(STATEMENT).unwrap().replacen(
            r#""costMicros":"#,
            r#""costMicros":999,"costMicros":"#,
            1,
        );
        assert!(with_signed_bytes(&local(), ambiguous.as_bytes()).is_err());
    }

    #[test]
    fn malformed_evidence_is_rejected_even_if_signed() {
        for value in [json!(-1), json!(0.5), json!(MAX_COST + 1), json!("1")] {
            let mut provider = crate::json(STATEMENT).unwrap();
            provider["calls"][0]["costMicros"] = value;
            assert!(with_signed_bytes(&local(), provider.to_string().as_bytes()).is_err());
        }
        let mut input = local();
        input["calls"][0]["extra"] = json!(1);
        assert!(verify(&input, STATEMENT, SIGNATURE, KEY).is_err());
    }
}

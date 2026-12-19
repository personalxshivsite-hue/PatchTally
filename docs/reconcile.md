# Provider charge reconciliation

`src/reconcile.ts` exports `reconcile(input: unknown)`. It validates a JSON-like
value at runtime, matches provider request charges to local cost estimates by
ID, and returns counts and totals without echoing IDs or source records.

## Input

```json
{
  "version": 1,
  "providerCharges": [
    { "id": "request-001", "costMicros": 1210 }
  ],
  "localEstimates": [
    { "id": "request-001", "estimatedCostMicros": 1200 }
  ]
}
```

Each provider record has exactly `id` and `costMicros`; each local estimate has
exactly `id` and `estimatedCostMicros`. Amounts are `null` when unknown or a
nonnegative safe integer up to 1,000,000,000,000,000 micro-units. IDs use the
same 1–64 character safe ASCII identifier format as PatchTally study IDs.
Arrays are limited to 10,000 dense records per side. Objects must be plain
objects with exactly the documented enumerable data fields.

The input is request-level data: each ID is expected to identify one request
total on each side. Repeated records with the same ID and same amount are
deduplicated. The repeated rows are counted, but never added again. If one ID
has different amounts on the same side, that side's ID is conflicted and its
amount is unknown; the reconciler does not guess which value is correct or sum
the records.

## Output and interpretation

The result contains only aggregate numbers, a completeness flag, and fixed
issue codes. `providerTotalMicros` and `localEstimateTotalMicros` are `null` if
that side has any conflicting ID, unknown amount, or aggregate overflow.
`comparableDifferenceMicros` sums `provider charge - local estimate` for IDs
with one known amount on both sides; it is `null` when there are no comparable
IDs or the sum overflows. Check `comparableIds` to see how many requests the
difference covers.

`commonIds`, `providerOnlyIds`, and `localOnlyIds` describe ID-set overlap.
Conflict counts are reported separately and can overlap those set counts.
Unknown amount counts include conflicting IDs and IDs explicitly marked with
`null`. Exact duplicate rows add issue codes but do not make otherwise complete
data incomplete. `complete` is true only when both sides cover the same
nonempty ID set, every amount is unambiguous and known, and all totals fit in
JavaScript's safe integer range.

Validation throws `TypeError` for malformed input. Valid but incomplete or
conflicting data returns a report with `complete: false` and issue codes such
as `provider_conflicts`, `unknown_local_estimates`, or
`unmatched_provider_ids`. No request IDs are included in the result.

Use a separate reconciliation input per provider, account and currency. IDs are matched within one file. Reusing request IDs across providers can otherwise pair unrelated charges.
